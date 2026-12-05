import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getRubric, calculateGrade } from '@/app/rubrics/schema'
import { getMarkingModel, getPitfalls } from '@/app/rubrics/checker-guards'
import { getSubjectNotes } from '@/app/rubrics/subject-notes'
import { callerId, unauthorized } from '@/lib/api-auth'
import { requirePro, countToday, limitReached, limitsWaived, DAILY_CHECKS, proMonthlyCapHit, monthlyLimitReached, PRO_MONTHLY_CHECKS } from '@/lib/plan'

// Which feature_usage rows are IA checks.
const CHECKER_USAGE = { column: 'feature', value: 'checker' }

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// 4000-word EE is roughly 24k characters. The old 12k limit silently cut every
// long piece in half, so conclusions were never marked. Raising this multiplies
// input cost by 3 (three-shot averaging) — that is the intended trade.
const MAX_CONTENT_CHARS = 60000
const MAX_STORED_CHARS = 60000

/* ------------------------------------------------------------------ */
/* Marking guards                                                      */
/* ------------------------------------------------------------------ */
/**
 * Marking behaviour that is not rubric text: how to apply best-fit, what
 * separates the top band from the middle, and the mistakes a model reliably
 * makes on this rubric. Subject-specific entries are filtered in; the
 * six-versus-four block is trimmed to the criteria actually being marked.
 */
function buildGuardBlock(rubricId: string, subject: string, criteriaIds: string[]): string {
  const model = getMarkingModel(rubricId)
  if (!model) return ''

  const subj = (subject || '').toLowerCase()
  const parts: string[] = []

  // Subject-level constants that differ from the shared rubric.
  const subjOverrides: Record<string, string> = {
    'sports exercise': 'For this subject the word limit is 3,200 words and the weighting is 24 per cent of the course — not the 3,000 words and 20 per cent that apply to the other sciences.',
  }
  const overrideKey = Object.keys(subjOverrides).find(k => subj.includes(k))
  if (overrideKey) {
    parts.push(`SUBJECT OVERRIDES\n- ${subjOverrides[overrideKey]}`)
  }

  parts.push(`HOW TO APPLY THE BANDS
${model.bestFit.map(r => `- ${r}`).join('\n')}
${model.zeroRules.map(r => `- ${r}`).join('\n')}`)
// Rule-based caps. These bind BEFORE best-fit, so they go first in the prompt.
  if (model.hardCeilings?.length) {
    parts.push(`HARD CEILINGS — apply these BEFORE best-fit
${model.hardCeilings.map(h =>
  `- If ${h.when}, criterion ${h.criterionId} cannot exceed ${h.max}. ${h.why}${
    h.scope === 'portfolio' ? ' NOTE: this depends on the other pieces of the portfolio, which you cannot see. Do not apply it — state it as a risk in the comment.' : ''
  }`
).join('\n')}`)
  }

  if (model.strandCeilings?.length) {
    parts.push(`STRAND CEILINGS — bind one strand only
${model.strandCeilings.map(h =>
  `- If ${h.when}, that strand of criterion ${h.criterionId} cannot exceed ${h.max}, but the criterion mark may still rise above it on the strength of the other strands. ${h.why}`
).join('\n')}`)
  }
  // Only the criteria being marked, and only thresholds that apply to this subject.
  const relevant = model.sixVersusFour.filter(
    s => criteriaIds.includes(s.criterionId) &&
         (!s.subjects || s.subjects.some(x => subj.includes(x.toLowerCase())))
  )
  if (relevant.length) {
    parts.push(`TOP BAND VERSUS MIDDLE BAND
${relevant.map(s => `Criterion ${s.criterionId}
  Top band: ${s.six}
  Middle band: ${s.four}
  What moves the work up: ${s.movingLine}`).join('\n\n')}`)
  }

  const pitfalls = getPitfalls(rubricId, subject)
  if (pitfalls.length) {
    parts.push(`COMMON MARKING ERRORS — do not make these
${pitfalls.map(p => `[${p.severity}] Wrong assumption: ${p.claim}
  Actually: ${p.reality}`).join('\n\n')}`)
  }

  const notes = getSubjectNotes(rubricId, subject)
  if (notes.length) {
    parts.push(`SUBJECT-SPECIFIC EXPECTATIONS — ${subject}
${notes.map(n => `- ${n}`).join('\n')}`)
  }

  return '\n\n' + parts.join('\n\n') + '\n'
}

/* ------------------------------------------------------------------ */
/* Exemplar calibration                                                */
/* ------------------------------------------------------------------ */

/**
 * Pulls calibration anchors from approved alumni submissions for the same
 * rubric. Deliberately fetches examiner_notes only, never extracted_text:
 * short anchors beat full exemplars in the prompt, and other students' work
 * must not end up in the model's context.
 * Returns '' when nothing is approved yet, so this is a no-op until the admin
 * screen has been used.
 */
async function buildCalibrationBlock(rubricId: string, subject: string) {
  try {
    const { data, error } = await supabase
      .from('alumni_submissions')
      .select('subject, level, score, topic_tags, examiner_notes')
      .eq('rubric_id', rubricId)
      .eq('approved', true)
      .not('examiner_notes', 'is', null)
      .limit(8)

    if (error || !data || data.length === 0) return ''

    // Same subject first, then anything else on the same rubric.
    const subj = (subject || '').toLowerCase()
    const sorted = [...data].sort((a, b) => {
      const aMatch = (a.subject || '').toLowerCase().includes(subj) ? 0 : 1
      const bMatch = (b.subject || '').toLowerCase().includes(subj) ? 0 : 1
      return aMatch - bMatch
    })

    const lines = sorted.slice(0, 5).map((r) => {
      const meta = [r.subject, r.level, r.score ? `awarded ${r.score}` : null]
        .filter(Boolean)
        .join(' · ')
      const tags = r.topic_tags?.length ? ` [${r.topic_tags.join(', ')}]` : ''
      return `- ${meta}${tags}\n  ${String(r.examiner_notes).trim()}`
    })

    return `
CALIBRATION REFERENCE (moderated work on this rubric, for standard-setting only):
${lines.join('\n')}

Use these only to calibrate how strict the bands are. Do not compare the student
to them by name, do not mention them in your output, and never quote from them.
`
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------ */
/* Single scoring run                                                  */
/* ------------------------------------------------------------------ */

async function scoreOnce(
  rubric: any,
  subject: string,
  title: string,
  content: string,
  level: string,
  calibration: string,
  guards: string
) {
  // Criteria whose evidence is video/audio are not shown to the model at all.
  const criteriaText = rubric.criteria.filter((c: any) => c.textReadable !== false).map((c: any) =>
    `Criterion ${c.id}: ${c.name} (max ${c.max})\n${c.description}\nBands:\n${c.bands.map((b: any) => `  ${b.range}: ${b.descriptor}`).join('\n')}`
  ).join('\n\n')

  const levelLine = level
    ? `LEVEL: ${level}  (where a criterion is level-dependent, apply the ${level} expectation)`
    : `LEVEL: not supplied  (judge level-dependent criteria conservatively and say so in the comment)`

  const prompt = `You are an experienced ${rubric.framework} examiner marking a ${rubric.documentType}.

SUBJECT: ${subject}
${levelLine}
TITLE / RESEARCH QUESTION: ${title}

OFFICIAL RUBRIC:
${criteriaText}
${guards}${calibration}
STUDENT WORK:
"""
${content.slice(0, MAX_CONTENT_CHARS)}
"""

Mark strictly against the band descriptors above. Award each criterion a whole-number score within its maximum. Judge the whole piece, including its closing sections.

Use the full range the rubric allows. Do not pull scores toward the middle of the range out of caution or politeness. If the work clearly meets the lowest band for a criterion, award that low mark even if it feels harsh; if it clearly meets the highest band, award full marks even if a theoretically better piece is imaginable. A mark near the middle should reflect work that genuinely sits in the middle band — not hesitation about giving an extreme score.

Write "comment", "summary", "strengths", "weaknesses" and "improvements" in plain, encouraging English a 16-18 year-old IB student can read without a dictionary. Say plainly what was there, what was missing, and what to change next time. Avoid assessment jargon — do not write phrases like "criterion-referenced", "holistic best-fit judgement", "descriptor" or "band" in these fields; describe the work itself instead.

For "quote": copy an exact sentence WORD-FOR-WORD from the STUDENT WORK above — it must appear verbatim in that text so it can be located. Never paraphrase it, and never take it from the calibration reference.

You are marking text only. You may not see stimulus images, video, audio or appendices that the task normally includes. Never ask a question, never request more material, and never refuse. When evidence for a criterion is missing from the text, award what the text alone supports, keep the score inside the band the text justifies, and say plainly in that criterion's comment which evidence was unavailable.

Return ONLY raw JSON, no markdown, no backticks:
{
  "criteria": [${rubric.criteria.filter((c: any) => c.textReadable !== false).map((c: any) => `{"id":"${c.id}","score":<0-${c.max}>,"comment":"<2 sentences citing specific evidence>","quote":"<exact sentence copied word-for-word from the student work, max 20 words>","quoteNote":"<one short sentence explaining why this passage matters>"}`).join(',')}],
  "summary": "<3 sentence overall assessment>",
  "strengths": ["<specific strength>", "<specific strength>", "<specific strength>"],
  "weaknesses": ["<specific weakness>", "<specific weakness>", "<specific weakness>"],
  "improvements": ["<concrete actionable step>", "<concrete actionable step>", "<concrete actionable step>"]
}`

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 4000,
      messages: [{ role: 'user', content: prompt }]
    })
  })

  const data = await res.json()

  // An API failure used to fall through to '{}', which produced a report where
  // every criterion scored 0. Fail loudly instead.
  if (!res.ok || data?.error) {
    throw new Error(data?.error?.message || `Anthropic API returned ${res.status}`)
  }

  const text = (data.content?.[0]?.text || '')
    .replace(/```json/g, '')
    .replace(/```/g, '')
    .trim()

  if (!text) throw new Error('Empty response from model')

  // The model occasionally prefaces the JSON with prose, or answers in prose
  // entirely ("I need to see the stimulus..."). Pull out the JSON object rather
  // than letting JSON.parse fail on the first character.
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) {
    throw new Error(`Model did not return JSON. It replied: ${text.slice(0, 160)}`)
  }

  let parsed: any
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new Error(`Model returned malformed JSON. It replied: ${text.slice(0, 160)}`)
  }
  if (!Array.isArray(parsed.criteria)) throw new Error('Response missing criteria array')
  return parsed
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** Prefers a quote that actually occurs in the text, so AnnotatedText can find it. */
function pickQuote(candidates: { quote?: string; quoteNote?: string }[], content: string) {
  const haystack = normalize(content)
  const exact = candidates.find((c) => c.quote && content.includes(c.quote))
  if (exact) return { quote: exact.quote!, quoteNote: exact.quoteNote || '', verbatim: true }

  const loose = candidates.find((c) => c.quote && haystack.includes(normalize(c.quote)))
  if (loose) return { quote: loose.quote!, quoteNote: loose.quoteNote || '', verbatim: true }

  const any = candidates.find((c) => c.quote)
  return { quote: any?.quote || '', quoteNote: any?.quoteNote || '', verbatim: false }
}

/* ------------------------------------------------------------------ */
/* POST                                                              */
/* ------------------------------------------------------------------ */

export async function POST(req: Request) {
  try {
    // fileUrl is ignored: the original PDF is no longer stored anywhere. Only
    // the extracted text reaches us, and only for marking (see privacy note).
    const { rubricId, subject, title, content, level } = await req.json()
    const fileUrl = null

    // Never trust a userId sent by the client: derive it from the session token.
    // Marking costs money on every call, so this endpoint is signed-in and Pro
    // only — enforced here rather than in the browser, where it would be
    // decoration anyone could step around by calling the API directly.
    const gate = await requirePro(req, 'The IA Checker')
    if (gate instanceof NextResponse) return gate
    const userId = gate.userId

    // Three runs a day. Deliberately not advertised anywhere — the student
    // only ever meets it here, once they have used the third one.
    const usedToday = await countToday('feature_usage', 'user_id', userId, CHECKER_USAGE)
    if (usedToday >= DAILY_CHECKS && !(await limitsWaived(userId))) {
      return limitReached(
        `You have used today's ${DAILY_CHECKS} checks. Your limit resets tomorrow.`
      )
    }
    // Monthly allowance (lib/plan-limits.ts) — answers with the renew window.
    if (await proMonthlyCapHit(userId, PRO_MONTHLY_CHECKS, 'feature_usage', 'user_id', CHECKER_USAGE)) {
      return monthlyLimitReached(`${PRO_MONTHLY_CHECKS} IA checks`, 'checker')
    }

    const rubric = getRubric(rubricId)
    if (!rubric) return NextResponse.json({ error: 'Rubric not found' }, { status: 400 })

    if (!content || content.trim().length < 200) {
      return NextResponse.json(
        { error: 'That text is too short to mark — please paste at least a few paragraphs.' },
        { status: 400 }
      )
    }

    const calibration = await buildCalibrationBlock(rubric.id, subject)
    const guards = buildGuardBlock(rubric.id, subject, rubric.criteria.map((c: any) => c.id))

    // Three-shot averaging. allSettled so one malformed run cannot sink the request.
    const settled = await Promise.allSettled([
      scoreOnce(rubric, subject, title, content, level || '', calibration, guards),
      scoreOnce(rubric, subject, title, content, level || '', calibration, guards),
      scoreOnce(rubric, subject, title, content, level || '', calibration, guards),
    ])

    const runs = settled
      .filter((s): s is PromiseFulfilledResult<any> => s.status === 'fulfilled')
      .map((s) => s.value)

    if (runs.length === 0) {
      const reason = settled
        .map((s) => (s.status === 'rejected' ? s.reason?.message : null))
        .filter(Boolean)[0]
      return NextResponse.json(
        { error: `Marking failed: ${reason || 'unknown error'}` },
        { status: 502 }
      )
    }

    const assessable = rubric.criteria.filter((c: any) => c.textReadable !== false)
    const unassessed = rubric.criteria
      .filter((c: any) => c.textReadable === false)
      .map((c: any) => ({ id: c.id, name: c.name, max: c.max }))

    const criteriaScores = assessable.map((c: any) => {
      const entries = runs
        .map((r) => r.criteria?.find((x: any) => x.id === c.id))
        .filter(Boolean) as any[]

      // A criterion missing from a run is unknown, not zero — ignore it.
      const scores = entries
        .map((e) => Number(e.score))
        .filter((n) => Number.isFinite(n))
        .map((n) => Math.max(0, Math.min(n, c.max)))

      if (scores.length === 0) {
        return {
          id: c.id, name: c.name, score: 0, max: c.max,
          comment: "We couldn't get a reliable mark for this criterion — run it again.",
          quote: '', quoteNote: '', spread: 0, missing: true,
        }
      }

      const mean = scores.reduce((a, b) => a + b, 0) / scores.length
      const score = Math.min(Math.round(mean), c.max)

      // Comment comes from the run closest to the average, so the prose and the
      // number agree. Previously it was always run 0.
      const representative = entries
        .slice()
        .sort(
          (a, b) =>
            Math.abs(Number(a.score) - mean) - Math.abs(Number(b.score) - mean)
        )[0]

      const ordered = [representative, ...entries.filter((e) => e !== representative)]
      const { quote, quoteNote, verbatim } = pickQuote(ordered, content)

      return {
        id: c.id,
        name: c.name,
        score,
        max: c.max,
        comment: representative?.comment || '',
        quote,
        quoteNote,
        quoteVerbatim: verbatim,
        spread: Math.max(...scores) - Math.min(...scores),
        runsUsed: scores.length,
      }
    })

    const total = criteriaScores.reduce((sum: number, c: any) => sum + c.score, 0)
    const assessedMax = assessable.reduce((sum: number, c: any) => sum + c.max, 0)

    // The grade scale is calibrated against the full component. When part of the
    // component cannot be read, a grade would be meaningless — withhold it.
    const grade = unassessed.length === 0 ? calculateGrade(rubric, total) : null
    const best = runs[0]

    const report = {
      rubric_id: rubric.id,
      framework: rubric.framework,
      document_type: rubric.documentType,
      subject, title,
      content_preview: content.slice(0, 500),
      full_content: content.slice(0, MAX_STORED_CHARS),
      word_count: content.trim().split(/\s+/).length,
      file_url: fileUrl || null,
      total_score: total,
      total_max: assessedMax,
      grade,
      criteria_scores: criteriaScores,
      summary: best.summary,
      strengths: best.strengths,
      weaknesses: best.weaknesses,
      improvements: best.improvements,
    }

    // Count the check where the browser can't touch it (feature_usage is
    // server-only). Limits used to count checker_reports, which a student
    // could delete to get their checks back.
    if (userId) {
      await supabase.from('feature_usage').insert({ user_id: userId, feature: CHECKER_USAGE.value })
    }

    let saved = null
    if (userId) {
      const { data } = await supabase
        .from('checker_reports')
        .insert({ ...report, user_id: userId })
        .select()
        .single()
      saved = data
    }
// Portfolio subjects: the mark is for one piece, not the whole submission.
    const r: any = rubric
    const portfolioNote = r.shape === 'portfolio'
      ? `This is a mark for one ${r.instanceLabel ?? 'piece'}: ${total}/${r.totalMax}. ` +
        `The full portfolio has ${r.instanceCount} ${r.instanceLabel}${r.instanceCount === 1 ? '' : 's'}. ` +
        (r.portfolioCriteria?.length
          ? `${r.portfolioCriteria.map((c: any) => `${c.id} (${c.max} marks)`).join(', ')} ${
              r.portfolioCriteria.length === 1 ? 'is judged' : 'are judged'
            } across all ${r.instanceCount} pieces together, so it can't be assessed from just this one.`
          : '')
      : null
    // Told plainly, so the student never reads a partial mark as a full one.
    const unassessedNote = unassessed.length
      ? `${unassessed.reduce((n: number, c: any) => n + c.max, 0)} of the ${rubric.totalMax} marks on this component ` +
        `(${unassessed.map((c: any) => `${c.id} — ${c.name}, ${c.max} marks`).join('; ')}) come from your recorded ` +
        `presentation, which this tool can't watch. The score below is out of ${assessedMax} — it only covers what's ` +
        `in your written document, so there's no grade or total out of ${rubric.totalMax} yet.`
      : null

    return NextResponse.json({
      ...report,
      id: saved?.id || null,
      rubricLabel: rubric.label,
      portfolioNote,
      unassessed,
      unassessedNote,
      componentMax: rubric.totalMax,
      runsCompleted: runs.length,
      calibrated: calibration.length > 0,
      guarded: guards.length > 0,
    })
  } catch (e: any) {
    // Log the detail on the server; never echo internals to the browser.
    console.error('[api/checker]', e?.message)
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}

/* ------------------------------------------------------------------ */
/* GET                                                                */
/* ------------------------------------------------------------------ */

export async function GET(req: Request) {
  try {
    // Reports contain the student's full submitted text, so the caller is
    // identified from their session token — never from a query parameter.
    const userId = await callerId(req)
    if (!userId) return unauthorized()

    const { data } = await supabase
      .from('checker_reports')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
    return NextResponse.json({ reports: data || [] })
  } catch (e: any) {
    // Log the detail on the server; never echo internals to the browser.
    console.error('[api/checker]', e?.message)
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
/* ------------------------------------------------------------------ */
/* DELETE — a student removes one of their own reports                 */
/* ------------------------------------------------------------------ */

export async function DELETE(req: Request) {
  try {
    const userId = await callerId(req)
    if (!userId) return unauthorized()

    const id = new URL(req.url).searchParams.get('id') || ''
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid report id.' }, { status: 400 })
    }

    // Scoped to the caller: a report id belonging to someone else matches nothing.
    const { data: row } = await supabase
      .from('checker_reports')
      .select('id, file_url')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle()
    if (!row) return NextResponse.json({ error: 'Report not found.' }, { status: 404 })

    // Older reports may still have the original PDF in storage; remove it too.
    if (row.file_url && !String(row.file_url).startsWith('http')) {
      await supabase.storage.from('checker-files').remove([row.file_url])
    }

    const { error } = await supabase.from('checker_reports').delete().eq('id', id).eq('user_id', userId)
    if (error) throw new Error(error.message)
    return NextResponse.json({ deleted: true })
  } catch (e: any) {
    console.error('[api/checker DELETE]', e?.message)
    return NextResponse.json({ error: 'Could not delete the report. Please try again.' }, { status: 500 })
  }
}
