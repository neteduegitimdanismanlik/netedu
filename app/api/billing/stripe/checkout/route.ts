import { NextResponse } from 'next/server'
import { requireUser, admin } from '@/lib/plan'
import { getStripe, stripePriceFor, type StripeInterval } from '@/lib/stripe'

/**
 * Starts a Pro subscription on Stripe's hosted Checkout page and returns its
 * URL. Card details never touch our servers.
 *
 * Nothing here grants Pro. profiles.plan only changes in the webhook
 * (app/api/billing/stripe/webhook), after Stripe itself confirms payment.
 *
 * Managed Payments (Stripe as merchant of record — it handles VAT/sales tax)
 * is requested explicitly per session, so behaviour doesn't depend on an
 * account-level default.
 */
export async function POST(req: Request) {
  try {
    const gate = await requireUser(req)
    if (gate instanceof NextResponse) return gate
    const userId = gate.userId

    const body = await req.json().catch(() => ({}))
    const interval: StripeInterval = body.interval
    if (interval !== 'monthly' && interval !== 'annual') {
      return NextResponse.json({ error: 'interval must be "monthly" or "annual"' }, { status: 400 })
    }

    const price = stripePriceFor(interval)
    if (!price) {
      return NextResponse.json({ error: `No Stripe price configured for ${interval} yet.` }, { status: 500 })
    }

    // Already Pro through Stripe? Don't sell a second subscription.
    const { data: existing } = await admin
      .from('subscriptions')
      .select('provider_customer_ref, status')
      .eq('user_id', userId)
      .eq('provider', 'stripe')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (existing?.status === 'active') {
      return NextResponse.json(
        { error: 'You already have an active Pro subscription.', alreadyActive: true },
        { status: 409 }
      )
    }

    const { data: userData } = await admin.auth.admin.getUserById(userId)
    const email = userData?.user?.email || undefined

    // Return to whichever host started checkout (localhost while testing,
    // the real domain in production).
    const origin = new URL(req.url).origin

    const params: Record<string, unknown> = {
      mode: 'subscription',
      line_items: [{ price, quantity: 1 }],
      client_reference_id: userId,
      metadata: { userId },
      subscription_data: { metadata: { userId } },
      success_url: `${origin}/dashboard?checkout=success`,
      cancel_url: `${origin}/pricing?checkout=canceled`,
      managed_payments: { enabled: true },
      // Shows an "Add promotion code" field on Stripe's page (e.g. NETEDU20).
      // Codes are created in the Stripe Dashboard, never here.
      allow_promotion_codes: true,
    }
    if (existing?.provider_customer_ref) params.customer = existing.provider_customer_ref
    else if (email) params.customer_email = email

    let session
    try {
      session = await getStripe().checkout.sessions.create(params as any)
    } catch (e: any) {
      // Managed Payments doesn't document promotion codes. If Stripe ever
      // rejects the field, sell without it rather than break checkout.
      if (!/promotion/i.test(e?.message || '')) throw e
      console.error('Stripe rejected allow_promotion_codes; retrying without it', e?.message)
      delete params.allow_promotion_codes
      session = await getStripe().checkout.sessions.create(params as any)
    }

    return NextResponse.json({ url: session.url })
  } catch (e: any) {
    console.error('Stripe checkout failed', e?.message)
    return NextResponse.json({ error: e?.message || 'Could not start checkout' }, { status: 500 })
  }
}
