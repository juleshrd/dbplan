# Brewline

A sample project for dbplan: a Supabase coffee-subscription shop. Customers pick
a plan, the roastery roasts to order, and every bag is tracked from roast to
doorstep.

This is a **sample with deliberate mistakes**. It exists to show what dbplan
finds. Do not copy it as a starting point for a real app.

## What is inside

- `supabase/migrations/`: eight dated SQL migrations. They create 18 tables,
  one view, nine enums, three functions, row level security policies and
  triggers. Two migrations change existing structures: one renames
  `grind_options` to `grinds`, one adds `refunded_at` to `payments`.
- `src/`: TypeScript files that use the tables through supabase-js (checkout,
  account pages, subscribing, the roastery, support).
- `supabase/functions/`: three edge functions (subscription renewal, the Stripe
  webhook, refund processing).

## The deliberate mistakes

dbplan should find all of these:

1. **`refunds` has no row level security.** Anyone holding the public key can
   read and change every refund.
2. **`addresses` has an open delete policy** (`addresses_delete_all` with
   `using (true)`). Any visitor could delete saved addresses.
3. **`customers` has a public read policy** (`customers_public_read` with
   `using (true)`) on a table that holds email and phone.
4. **`coffees.sample_price` is a `real`** (floating point). Money stored as a
   float rounds badly.
5. **`deliveries.address_id` has a foreign key but no index.** Joins and
   deletes on `addresses` scan the whole table.
6. **`audit_log` has row level security but no policy.** Nobody can read it
   through the API (which may be intended).
7. **`pauses` is not used by any code.** It may be new or leftover.
8. **`deliveries.customer_id` looks like a link to `customers` but has no
   foreign key.** The database cannot keep it consistent.

## No secrets

There are no real credentials anywhere in this project. The code reads
`process.env.SUPABASE_URL` and `process.env.SUPABASE_ANON_KEY`, which are not
set to anything real.
