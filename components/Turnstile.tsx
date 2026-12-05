'use client'
import { useEffect, useRef } from 'react'

/**
 * Cloudflare Turnstile ("I'm not a robot", usually invisible).
 *
 * Renders nothing until NEXT_PUBLIC_TURNSTILE_SITE_KEY is set, so the site
 * works exactly as before until Turnstile is configured. Supabase checks the
 * token server-side once CAPTCHA protection is switched on in
 * Supabase > Authentication > Attack Protection — turn that on only AFTER
 * this is deployed with the site key, or sign-in breaks.
 *
 * Tokens are single-use: the parent bumps `resetKey` after every attempt.
 */
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string
      reset: (id?: string) => void
      remove: (id?: string) => void
    }
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

function loadScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  if (window.turnstile) return Promise.resolve()
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`)
  if (existing) {
    return new Promise((res) => existing.addEventListener('load', () => res(), { once: true }))
  }
  return new Promise((res, rej) => {
    const s = document.createElement('script')
    s.src = SCRIPT_SRC
    s.async = true
    s.defer = true
    s.onload = () => res()
    s.onerror = () => rej(new Error('Turnstile failed to load'))
    document.head.appendChild(s)
  })
}

export default function Turnstile({
  onToken,
  resetKey = 0,
}: {
  onToken: (token: string) => void
  resetKey?: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const widget = useRef<string | null>(null)
  const cb = useRef(onToken)
  cb.current = onToken

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return
    let cancelled = false
    loadScript()
      .then(() => {
        if (cancelled || !box.current || !window.turnstile) return
        widget.current = window.turnstile.render(box.current, {
          sitekey: TURNSTILE_SITE_KEY,
          callback: (t: string) => cb.current(t),
          'expired-callback': () => cb.current(''),
          'error-callback': () => cb.current(''),
        })
      })
      .catch(() => cb.current(''))
    return () => {
      cancelled = true
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current)
      widget.current = null
    }
  }, [])

  useEffect(() => {
    if (!resetKey || !widget.current || !window.turnstile) return
    cb.current('')
    window.turnstile.reset(widget.current)
  }, [resetKey])

  if (!TURNSTILE_SITE_KEY) return null
  return <div ref={box} className="min-h-[65px]" />
}
