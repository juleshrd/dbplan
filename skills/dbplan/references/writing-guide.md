# Writing guide

How to name tables and columns for somebody who does not read SQL. The map is
for everyone on the team, not only developers. Every word you write here is
shown on the page.

## The one rule

Say what one row is, in plain language, using only what the schema and the
code show. If you cannot tell what a column holds from the schema and the
code, say so or leave it empty. Do not guess.

## Naming tables

The `name` field is the label people see. Use the words the business uses.

Good:
- `orders` -> "Orders"
- `order_items` -> "Order items"
- `subscription_items` -> "Subscription items"
- `audit_log` -> "Audit log"

Bad:
- `orders` -> "Orders table" (the word "table" is already on the page)
- `order_items` -> "OrderItemsEntity" (jargon, camelCase)
- `audit_log` -> "AuditLog" (run-together words are hard to read)
- `customers` -> "Customer data storage" (describes the storage, not the thing)

## Naming columns

The `columns` map says what each column holds. One short phrase, no jargon.

Good:
- `email` -> "Email for receipts and signing in"
- `total_cents` -> "Total in cents"
- `status` -> "Where the order is: pending, paid, packing, shipped, delivered, cancelled"
- `customer_id` -> "Who placed the order"
- `created_at` -> "When the row was created" (this one is filled in for you)

Bad:
- `email` -> "email" (just repeats the column name)
- `total_cents` -> "total_cents" (same)
- `status` -> "status enum" (jargon)
- `customer_id` -> "FK to customers.id" (SQL, not language)
- `created_at` -> "timestamp" (describes the type, not the meaning)

## Summaries

The `summary` says what one row in the table is. Start with "One row ..." when
that helps.

Good:
- "One row per person with an account. Contact details and the link to their sign-in."
- "One row for each checkout, one-off or renewed from a subscription."
- "The lines inside an order: which coffee, which grind, how many bags."

Bad:
- "Table for orders." (says it is a table, does not say what a row is)
- "Stores order data in the database." (describes storage, not meaning)
- "Orders entity with customer foreign key and status enum." (jargon)

## Areas

Use 3 to 9 areas. Each area is a part of the business, not a technical layer.

Good areas:
- "People and accounts" (who buys and where things go)
- "The coffee catalog" (what is sold)
- "Orders and payments" (selling and money)
- "Subscriptions" (recurring deliveries)
- "Roastery and support" (making the coffee, helping customers)

Bad areas:
- "Tables with foreign keys" (technical layer, not a business part)
- "Public schema" (technical layer)
- "Misc" or "Other" (avoid when you can; every table belongs somewhere)
- "Stuff" (not a name)

If a table genuinely does not fit anywhere, it can go in "Everything else",
but try hard to find it a real home first.

## Relations

The label on a line between two tables is a short verb phrase.

Good:
- `orders.customer_id` -> "placed by"
- `order_items.order_id` -> "line of"
- `payments.order_id` -> "pays for"

Bad:
- `orders.customer_id` -> "foreign key" (jargon)
- `orders.customer_id` -> "references" (SQL word)
- `orders.customer_id` -> "customer_id" (repeats the column name)

## Journeys and tour

A journey is a path through the data that matters to the business, like
"someone buys coffee" or "a subscription renews". Each step says what happens
at that table, in plain language, with an action (read, write or delete).

The tour is a short guided path (3 to 7 stops) for someone opening the map for
the first time. Start with the table that explains the most, end with one that
shows something surprising (like a view, which is a saved question, not a
table).

## What not to write

- No secrets, passwords, tokens or connection strings. Ever.
- No SQL fragments, type names or constraint jargon.
- No em dashes. Use commas, colons or full stops.
- No hype. "Orders" is fine. "Revolutionary order management" is not.
- Nothing you cannot back up from the schema or the code. If the code never
  reads a table, say "not used in the code yet" rather than inventing a
  purpose.
