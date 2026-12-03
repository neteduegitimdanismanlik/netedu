'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { BillingInterval } from '@/lib/billing-config'
import { supabase } from '@/lib/supabase'

/**
 * Sends the student to Stripe's hosted Checkout page. Card details go
 * straight to Stripe. Pro is granted only by the webhook, never here.
 */
export function StripeCheckoutButton({
  interval,
  label = 'Upgrade to Pro →',
  className = 'w-full py-3 rounded-xl text-sm font-medium bg-indigo-900 text-white hover:bg-indigo-800 text-center block disabled:opacity-50',
}: {
  interval: BillingInterval
  label?: string
  className?: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function start() {
    setBusy(true)
    try {
      const { data } = await supabase.auth.getSession()
      const token = data.session?.access_token
      if (!token) {
        router.push('/auth?next=/pricing')
        return
      }

      const res = await fetch('/api/billing/stripe/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ interval }),
      })
      const json = await res.json().catch(() => ({}))

      if (res.ok && json.url) {
        window.location.href = json.url
        return
      }
      alert(json.error || 'Ödeme başlatılamadı, birazdan tekrar dene.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <button onClick={start} disabled={busy} className={className}>
      {busy ? 'Yönlendiriliyor…' : label}
    </button>
  )
}
