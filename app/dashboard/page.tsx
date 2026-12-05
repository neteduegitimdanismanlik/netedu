'use client'
import Link from 'next/link'
import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { authHeaders } from '@/lib/session'

export default function Dashboard() {
  const [user, setUser] = useState<any>(null)
  const [profile, setProfile] = useState<any>(null)
  const [parentEmail, setParentEmail] = useState('')
  const [inviting, setInviting] = useState(false)
  const [inviteSuccess, setInviteSuccess] = useState('')
  const [showInvite, setShowInvite] = useState(false)

  useEffect(() => {
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) { window.location.href = '/auth'; return }
      setUser(data.user)
      const { data: profileData } = await supabase
        .from('profiles').select('*').eq('id', data.user.id).single()
      setProfile(profileData)
    }).catch(() => {
      // The session check itself can fail outright (a network blip, an
      // expired/invalid token) rather than just resolving with no user.
      // Without this, that case never ran the redirect above and the page
      // sat on "Loading..." forever — which is exactly what a logged-out
      // visitor landing here via the logo or a stale "Dashboard" link saw.
      window.location.href = '/auth'
    })
  }, [])

  async function inviteParent() {
    // Stored lower-case: the parent panel matches this against the address
    // the parent signs in with, and e-mail case shouldn't decide access.
    const email = parentEmail.trim().toLowerCase()
    if (!email) return
    setInviting(true)
    const { data: existing } = await supabase
      .from('parent_links')
      .select('*')
      .eq('student_id', user.id)
      .eq('parent_email', email)
      .maybeSingle()

    if (!existing) {
      await supabase.from('parent_links').insert({
        student_id: user.id,
        parent_email: email,
        status: 'accepted'
      })
    }

    // The route now requires a signed-in caller (it used to be open to anyone).
    const res = await fetch('/api/parent-invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify({ parentEmail: email })
    })
    const result = await res.json().catch(() => ({}))

    setInviteSuccess(
      res.ok
        ? `Invitation sent to ${email}! They can sign up with this address and open the Parent Panel.`
        : `${email} is linked, but the e-mail didn't go out (${result.error || 'try again later'}). They can still sign up with this address and open the Parent Panel.`
    )
    setParentEmail('')
    setShowInvite(false)
    setInviting(false)
  }

  // Stripe's hosted Customer Portal: cancel, switch monthly/annual, update card, invoices.
  async function manageSubscription() {
    const res = await fetch('/api/billing/stripe/portal', { method: 'POST', headers: await authHeaders() })
    const d = await res.json().catch(() => ({}))
    if (res.ok && d.url) {
      window.location.href = d.url
      return
    }
    alert(
      res.status === 404
        ? 'We could not find a card subscription on this account. If you think this is wrong, e-mail info@neteduapp.com.'
        : 'Could not open subscription settings. Please try again.'
    )
  }

  async function signOut() {
    await supabase.auth.signOut()
    window.location.href = '/'
  }

  if (!user) return (
    <div className="min-h-screen flex items-center justify-center">
      <p className="text-gray-400">Loading...</p>
    </div>
  )

  return (
    <main className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between">
        <Link href="/dashboard" className="flex items-center gap-2">
          <div className="w-8 h-8 bg-indigo-900 rounded-lg flex items-center justify-center">
            <span className="text-white text-sm font-bold">N</span>
          </div>
          <span className="font-semibold text-indigo-900 text-base">NetEdu</span>
        </Link>
        <div className="flex items-center gap-4">
          {profile?.plan === 'pro' ? (
            <button onClick={manageSubscription} className="text-xs text-indigo-700 font-medium hover:underline">
              Manage subscription
            </button>
          ) : profile?.plan !== 'unlimited' ? (
            <Link href="/pricing" className="text-xs text-indigo-700 font-medium hover:underline">Upgrade ✨</Link>
          ) : null}
          <span className="text-xs text-gray-400 hidden sm:block">{user?.email}</span>
          <button onClick={signOut} className="text-xs text-gray-500 border border-gray-200 px-3 py-1.5 rounded-lg hover:bg-gray-50">Sign out</button>
        </div>
      </nav>

      <div className="max-w-5xl mx-auto px-6 py-8">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-gray-900 mb-1">Welcome back! 👋</h1>
          <p className="text-sm text-gray-500">Your university journey dashboard.</p>
        </div>

        {inviteSuccess && (
          <div className="bg-green-50 border border-green-200 rounded-xl p-4 mb-6">
            <p className="text-sm text-green-700">✅ {inviteSuccess}</p>
          </div>
        )}

        {profile && (
          <div className="bg-white rounded-2xl border border-indigo-100 p-6 mb-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-semibold text-gray-800">Your Profile</h2>
              <Link href="/onboarding" className="text-xs text-indigo-700 hover:underline">Update →</Link>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-gray-50 rounded-xl p-3 text-center">
                <div className="text-lg font-bold text-indigo-900">{profile.gpa}</div>
                <div className="text-xs text-gray-400">GPA</div>
              </div>
              <div className="bg-gray-50 rounded-xl p-3 text-center">
                <div className="text-sm font-bold text-indigo-700">{profile.grade}</div>
                <div className="text-xs text-gray-400">Grade</div>
              </div>
              <div className="bg-gray-50 rounded-xl p-3 text-center">
                <div className="text-sm font-bold text-gray-700 truncate">{profile.target_university || '—'}</div>
                <div className="text-xs text-gray-400">Target University</div>
              </div>
              <div className="bg-gray-50 rounded-xl p-3 text-center">
                <div className="text-sm font-bold text-gray-700 truncate">{profile.target_department || '—'}</div>
                <div className="text-xs text-gray-400">Department</div>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-6">
          {/* Main tools: what the platform is for this exam season. */}
          <div className="md:col-span-3 md:order-2 flex flex-col gap-6">
            <div className="bg-white rounded-2xl border border-gray-100 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="font-semibold text-gray-800">Roadmap</h2>
                <p className="text-sm text-gray-500">Your step-by-step plan to reach your target university.</p>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                {!profile && (
                  <Link href="/onboarding" className="text-sm bg-indigo-900 text-white px-4 py-2 rounded-xl hover:bg-indigo-800">
                    Build my profile →
                  </Link>
                )}
                <Link href="/roadmap" className="text-sm border border-indigo-200 text-indigo-900 px-4 py-2 rounded-xl hover:bg-indigo-50">
                  View my roadmap →
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <Link href="/match" className="group bg-white border-2 border-indigo-100 rounded-2xl p-5 flex flex-col min-h-[210px] hover:border-indigo-300 transition-colors">
                <div className="w-10 h-10 bg-blue-100 rounded-xl flex items-center justify-center mb-3 text-xl">🎯</div>
                <h2 className="text-lg font-bold text-gray-900 mb-1">University Match</h2>
                <p className="text-sm text-gray-600 leading-relaxed mb-2">
                  See which universities you can apply to with your IB points and Higher Level subjects.
                </p>
                <p className="text-xs text-gray-400 mb-4">79 universities · 8 countries · 2027 entry</p>
                <span className="mt-auto inline-block self-start bg-indigo-900 text-white px-4 py-2 rounded-xl text-sm font-semibold group-hover:bg-indigo-800">
                  Find my universities →
                </span>
              </Link>
              <Link href="/coach" className="group bg-white border-2 border-indigo-100 rounded-2xl p-5 flex flex-col min-h-[210px] hover:border-indigo-300 transition-colors">
                <div className="w-10 h-10 bg-orange-100 rounded-xl flex items-center justify-center mb-3 text-xl">✍️</div>
                <h2 className="text-lg font-bold text-gray-900 mb-1">Coach Corner</h2>
                <p className="text-sm text-gray-600 leading-relaxed mb-2">
                  Get your IA and Extended Essay marked against the official IB criteria before you submit.
                </p>
                <p className="text-xs text-gray-400 mb-4">IA Checker · Topic Finder · Oral exam prep · Interview practice</p>
                <span className="mt-auto inline-block self-start bg-indigo-900 text-white px-4 py-2 rounded-xl text-sm font-semibold group-hover:bg-indigo-800">
                  Open Coach Corner →
                </span>
              </Link>
            </div>

          </div>

          {/* Not open yet: shown so students know they're coming, but not clickable. */}
          <aside className="md:col-span-1 md:order-1 flex flex-col gap-3">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Coming soon</p>
            {[
              { icon: '📁', title: 'Portfolio', desc: 'Certificates and projects' },
              { icon: '🎓', title: 'Alumni Corner', desc: 'Students who got in' },
              { icon: '🌍', title: 'CAS Activities', desc: 'Projects and volunteering' },
            ].map((b) => (
              <div key={b.title} aria-disabled="true" className="bg-white/60 rounded-xl border border-dashed border-gray-200 p-3 flex items-center gap-3 cursor-default select-none">
                <span className="text-lg opacity-60">{b.icon}</span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-500">{b.title}</p>
                  <p className="text-xs text-gray-400 leading-snug">{b.desc}</p>
                </div>
                <span className="ml-auto shrink-0 text-[10px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-full">Soon</span>
              </div>
            ))}
          </aside>
        </div>

        <div className="bg-white rounded-2xl border border-gray-100 p-6">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h2 className="font-semibold text-gray-800">Parent Panel</h2>
              <p className="text-sm text-gray-500 mt-0.5">Invite your parent to track your progress.</p>
            </div>
            <button onClick={() => setShowInvite(!showInvite)}
              className="text-xs bg-indigo-900 text-white px-3 py-1.5 rounded-full hover:bg-indigo-800">
              Invite parent →
            </button>
          </div>
          {showInvite && (
            <div className="mt-4 flex gap-3">
              <input value={parentEmail} onChange={e => setParentEmail(e.target.value)}
                placeholder="Parent's email address"
                className="flex-1 px-4 py-2.5 border border-gray-200 rounded-xl text-sm outline-none focus:border-indigo-500" />
              <button onClick={inviteParent} disabled={inviting || !parentEmail}
                className="bg-indigo-900 text-white px-5 py-2.5 rounded-xl text-sm font-medium disabled:opacity-50">
                {inviting ? 'Sending...' : 'Send invite'}
              </button>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}