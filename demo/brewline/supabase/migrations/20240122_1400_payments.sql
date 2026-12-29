-- Brewline: payments and shipments.

create type payment_status as enum ('pending', 'succeeded', 'failed', 'refunded');
create type shipment_status as enum ('label_created', 'in_transit', 'delivered', 'returned');

create table payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references orders(id) on delete restrict,
  customer_id uuid not null references customers(id) on delete cascade,
  provider text not null default 'stripe',
  status payment_status not null default 'pending',
  amount_cents integer not null default 0,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

create table shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  address_id uuid not null references addresses(id) on delete restrict,
  carrier text,
  tracking_code text unique,
  status shipment_status not null default 'label_created',
  shipped_at timestamptz,
  delivered_at timestamptz
);

create index payments_customer_idx on payments (customer_id);
create index payments_status_idx on payments (status);
create index shipments_order_idx on shipments (order_id);
create index shipments_address_idx on shipments (address_id);

alter table payments enable row level security;
alter table shipments enable row level security;

create policy "payments_read_own" on payments for select
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));

create policy "shipments_read_own" on shipments for select
  using (order_id in (select id from orders where customer_id in (select id from customers where auth_user_id = auth.uid())));
