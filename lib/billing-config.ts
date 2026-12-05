/**
 * Pro plan pricing — the one place these numbers live.
 *
 * Payments run only through Stripe (Managed Payments: Stripe is the merchant
 * of record and adds local VAT/sales tax). Prices are set in USD here and as
 * matching Prices in the Stripe Dashboard; Stripe's checkout may show the
 * amount in the buyer's local currency. If you change a number here, change
 * the Stripe Price too (and STRIPE_PRICE_MONTHLY / STRIPE_PRICE_ANNUAL).
 */
export const PRO_MONTHLY_USD = 25
/** Ten months' price for twelve: two months free against paying monthly. */
export const PRO_ANNUAL_USD = 250

export type BillingInterval = 'monthly' | 'annual'
