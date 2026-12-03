import { NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { getStripe } from '@/lib/stripe'
import { admin } from '@/lib/plan'

/**
 * Stripe calls this for checkout and subscription lifecycle events.
 *
 * constructEvent() verifies the Stripe-Signature header against the RAW body
 * (hence req.text(), never req.json()). Anything that fails verification is
 * rejected before we read it.
 *
 * Which of our users an event is about: the checkout route puts { userId }
 * on the Checkout Session (client_reference_id + metadata) and on the
 * subscription (subscription_data.metadata), so every later renewal /
 * cancellation event still carries it.
 */
export async function POST(req: Request) {
  const rawBody = await req.text()
  const signature = req.headers.get('stripe-signature') || ''
  const secret = process.env.STRIPE_WEBHOOK_SECRET || ''

  let event: Stripe.Event
  try {
    event = getStripe().webhooks.constructEvent(rawBody, signature, secret)
  } catch {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session
        if (session.mode === 'subscription' && session.subscription) {
          const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription.id
          const sub = await getStripe().subscriptions.retrieve(subId)
          await syncSubscription(sub, session.client_reference_id || session.metadata?.userId)
        }
        break
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        await syncSubscription(event.data.object as Stripe.Subscription)
        break
      }
    }
  } catch (e: any) {
    // A 500 makes Stripe retry the event later, which is what we want if
    // Supabase hiccuped.
    console.error('Stripe webhook handling failed', event.type, e?.message)
    return NextResponse.json({ error: 'Webhook handling failed' }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}

async function syncSubscription(sub: Stripe.Subscription, fallbackUserId?: string | null) {
  const userId = (sub.metadata?.userId as string | undefined) || fallbackUserId || undefined
  if (!userId) {
    console.error('Stripe subscription with no userId in metadata', sub.id)
    return
  }

  const item: any = sub.items?.data?.[0]
  const status = mapStripeStatus(sub.status)
  // current_period_end moved from the subscription onto its items in newer
  // API versions — read whichever is there.
  const periodEnd: number | undefined = item?.current_period_end ?? (sub as any).current_period_end

  const { error } = await admin.from('subscriptions').upsert(
    {
      user_id: userId,
      provider: 'stripe',
      provider_subscription_ref: sub.id,
      provider_customer_ref: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
      pricing_plan_ref: item?.price?.id || null,
      interval: item?.price?.recurring?.interval === 'year' ? 'annual' : 'monthly',
      status,
      current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'provider_subscription_ref' }
  )
  if (error) throw new Error(`subscriptions upsert: ${error.message}`)

  // Never touch staff/test 'unlimited' accounts.
  const { data: profile } = await admin.from('profiles').select('plan').eq('id', userId).maybeSingle()
  if (profile?.plan === 'unlimited') return

  const { error: planError } = await admin
    .from('profiles')
    .update({ plan: status === 'active' ? 'pro' : 'free' })
    .eq('id', userId)
  if (planError) throw new Error(`profiles update: ${planError.message}`)
}

/** Stripe's subscription status, mapped down to what subscriptions.status accepts. */
function mapStripeStatus(raw: Stripe.Subscription.Status): 'active' | 'pending' | 'unpaid' | 'canceled' {
  if (raw === 'active' || raw === 'trialing') return 'active'
  if (raw === 'incomplete') return 'pending'
  if (raw === 'past_due' || raw === 'unpaid') return 'unpaid'
  return 'canceled' // canceled | incomplete_expired | paused
}
