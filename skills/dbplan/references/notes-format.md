# notes.json and recent.json

These two files are written by the AI, not by the scripts. `describe.mjs`
creates a starting `notes.json`; you fill in the text. `build.mjs` reads both
and reports problems (✗ errors, ! warnings) without stopping the build.

## notes.json

```json
{
  "project": {
    "name": "Brewline",
    "summary": "A coffee subscription shop. Customers pick a plan, the roastery roasts to order, and every bag is tracked from roast to doorstep."
  },
  "audience": "everyone",
  "areas": [
    {
      "id": "people",
      "name": "People and accounts",
      "summary": "Who buys the coffee and where it goes.",
      "tables": ["customers", "addresses"]
    },
    {
      "id": "sales",
      "name": "Orders and payments",
      "summary": "One-off orders, what was in them, and the money.",
      "tables": ["orders", "order_items", "payments"]
    }
  ],
  "tables": {
    "customers": {
      "name": "Customers",
      "summary": "One row per person with an account. Contact details and the link to their sign-in.",
      "columns": {
        "id": "The customer id",
        "email": "Email for receipts and signing in",
        "full_name": "Name on the account"
      }
    },
    "addresses": {
      "name": "Addresses",
      "summary": "Delivery addresses saved by customers. An order can ship to any of them.",
      "columns": {
        "id": "The address id",
        "customer_id": "Who this address belongs to",
        "line1": "Street and number",
        "city": "City",
        "postal_code": "Postal code"
      }
    },
    "orders": {
      "name": "Orders",
      "summary": "One row for each checkout, one-off or renewed from a subscription.",
      "columns": {
        "id": "The order id",
        "customer_id": "Who placed the order",
        "status": "Where the order is: pending, paid, packing, shipped, delivered, cancelled",
        "total_cents": "Total in cents"
      }
    },
    "order_items": {
      "name": "Order items",
      "summary": "The lines inside an order: which coffee, which grind, how many bags.",
      "columns": {
        "id": "The line id",
        "order_id": "The order this line belongs to",
        "quantity": "Number of bags",
        "unit_price_cents": "Price per bag when the order was placed"
      }
    },
    "payments": {
      "name": "Payments",
      "summary": "The money side of an order: what was charged and when. One payment per order.",
      "columns": {
        "id": "The payment id",
        "order_id": "The order this pays for",
        "amount_cents": "Amount charged in cents",
        "status": "pending, succeeded, failed or refunded"
      }
    }
  },
  "relations": {
    "addresses.customer_id": "belongs to",
    "orders.customer_id": "placed by",
    "order_items.order_id": "line of",
    "payments.order_id": "pays for"
  },
  "journeys": [
    {
      "id": "checkout",
      "name": "Someone buys coffee",
      "summary": "From clicking buy to the bag on the doorstep.",
      "steps": [
        { "table": "orders", "title": "The order is created", "note": "Checkout writes one order with the total and the shipping address.", "action": "write" },
        { "table": "order_items", "title": "Each bag becomes a line", "note": "Every coffee and grind in the basket is stored as an order item.", "action": "write" },
        { "table": "payments", "title": "The card is charged", "note": "The payment provider confirms and the webhook marks it as paid.", "action": "write" }
      ]
    }
  ],
  "tour": [
    { "table": "customers", "title": "Start with the people", "note": "Every customer has one row here." },
    { "table": "orders", "title": "Orders are the heart", "note": "One row per checkout. The status word tells you where the order is." },
    { "table": "payments", "title": "Follow the money", "note": "Every order has one payment." }
  ]
}
```

### Field rules

- `project.name`, `project.summary`: the name and a one-line description of the
  app, in plain language.
- `audience`: `"everyone"` (default, plain language) or `"developers"` (when
  the user asked for the technical version).
- `areas`: 3 to 9 groups. Each area is a part of the business (sales,
  subscriptions, support), not a technical layer. Every table appears in
  exactly one area. `id` is a short slug, `name` is what people see.
- `tables`: keyed by table id. `name` is the plain label, `summary` says what
  one row is, `columns` maps column names to what they hold. Columns like
  `id`, `created_at`, `updated_at` and plain foreign keys already get default
  text at build time, so they can be left out.
- `relations`: keyed by `table.column` (or `table.col1+col2` for composite
  keys). The value is a short verb phrase shown on the line between tables,
  like `"placed by"` or "belongs to".
- `journeys`: the paths through the data that matter, like "someone buys
  coffee". Each step names a table, a title, a note and an action (`read`,
  `write` or `delete`).
- `tour`: a short guided path through 3 to 7 tables for someone seeing the map
  for the first time.

## recent.json

```json
{
  "tasks": [
    {
      "title": "Refunds, start to finish",
      "request": "Customers should be able to ask for a refund from their account page.",
      "summary": "Added a Refunds table linked to Payments, and a refunded_at marker on Payments.",
      "items": [
        {
          "table": "refunds",
          "change": "new",
          "note": "New table for refund requests, linked to the original payment.",
          "columns": ["id", "payment_id", "amount_cents", "reason", "status"]
        },
        {
          "table": "payments",
          "change": "changed",
          "note": "Added refunded_at so a refunded payment shows on the order.",
          "columns": ["refunded_at"]
        }
      ]
    }
  ]
}
```

### Field rules

- `tasks`: one entry per piece of recent work. `title` is short, `request` is
  what was asked, `summary` is what changed.
- `items`: the tables touched. `change` is `"new"` or `"changed"`. `note`
  says what happened in plain language. `columns` lists the columns added or
  changed (only columns that exist in the schema).
- Run `recent.mjs` first: it lists schema changes, uncommitted files and
  recent commits with the tables they touch. Turn those facts into `recent.json`.
