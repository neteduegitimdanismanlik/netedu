import Stripe from 'stripe'

/**
 * One shared Stripe client.
 *
 * Sandbox vs live is decided ONLY by which secret key is in STRIPE_SECRET_KEY
 * (sk_test_... or sk_live_...). The price ids and webhook secret must come
 * from the same mode — swap all four STRIPE_* env vars together.
 *
 * Built lazily (same reason as lib/paddle.ts): constructing at import time
 * would crash Next's build step on any deploy where the key isn't set yet.
 */
let client: Stripe | null = null

export function getStripe(): Stripe {
  if (!client) {
    const key = process.env.STRIPE_SECRET_KEY
    if (!key) {
      throw new Error(
        'STRIPE_SECRET_KEY is not set. Add it to .env.local for local dev, and to the Vercel project env vars for deploys.'
      )
    }
    client = new Stripe(key)
  }
  return client
}

export type StripeInterval = 'monthly' | 'annual'

/** Price ids live in env vars so sandbox -> live is a config change, not a code change. */
export function stripePriceFor(interval: StripeInterval): string | undefined {
  return interval === 'monthly' ? process.env.STRIPE_PRICE_MONTHLY : process.env.STRIPE_PRICE_ANNUAL
}
