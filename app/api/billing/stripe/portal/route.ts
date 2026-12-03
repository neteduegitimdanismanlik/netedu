import { NextResponse } from 'next/server'
import { requireUser, admin } from '@/lib/plan'
import { getStripe } from '@/lib/stripe'

/**
 * Opens Stripe's hosted Customer Portal, where the student/parent can cancel,
 * switch monthly <-> annual, update their card and download invoices.
 * Whatever they change there comes back to us through the webhook.
 */
export async function POST(req: Request) {
  try {
    const gate = await requireUser(req)
    if (gate instanceof NextResponse) return gate

    const { data: row } = await admin
      .from('subscriptions')
      .select('provider_customer_ref')
      .eq('user_id', gate.userId)
      .eq('provider', 'stripe')
      .not('provider_customer_ref', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (!row?.provider_customer_ref) {
      return NextResponse.json({ error: 'No Stripe subscription found' }, { status: 404 })
    }

    const origin = new URL(req.url).origin
    const portal = await getStripe().billingPortal.sessions.create({
      customer: row.provider_customer_ref,
      return_url: `${origin}/dashboard`,
    })

    return NextResponse.json({ url: portal.url })
  } catch (e: any) {
    console.error('Stripe portal failed', e?.message)
    return NextResponse.json({ error: e?.message || 'Could not open billing portal' }, { status: 500 })
  }
}
