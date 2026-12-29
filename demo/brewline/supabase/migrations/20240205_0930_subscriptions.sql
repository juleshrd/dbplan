-- Brewline: subscriptions, subscription items and deliveries.

create type sub_status as enum ('active', 'paused', 'past_due', 'canceled');
create type delivery_status as enum ('scheduled', 'packed', 'shipped', 'delivered', 'failed');

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  plan_id uuid not null references plans(id) on delete restrict,
  status sub_status not null default 'active',
  started_at timestamptz not null default now(),
  next_charge_at timestamptz,
  canceled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table subscription_items (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references subscriptions(id) on delete cascade,
  coffee_id uuid not null references coffees(id) on delete restrict,
  grind_id uuid not null references grind_options(id) on delete restrict,
  quantity integer not null default 1
);

create table deliveries (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references subscriptions(id) on delete cascade,
  address_id uuid not null references addresses(id) on delete restrict,
  order_id uuid references orders(id) on delete set null,
  customer_id uuid,
  scheduled_for date not null,
  status delivery_status not null default 'scheduled',
  created_at timestamptz not null default now()
);

create index subscriptions_customer_idx on subscriptions (customer_id);
create index subscriptions_plan_idx on subscriptions (plan_id);
create index subscriptions_status_idx on subscriptions (status);
create index subscriptions_next_charge_idx on subscriptions (next_charge_at);
create index subscription_items_subscription_idx on subscription_items (subscription_id);
create index subscription_items_coffee_idx on subscription_items (coffee_id);
create index subscription_items_grind_idx on subscription_items (grind_id);
create index deliveries_subscription_idx on deliveries (subscription_id);
create index deliveries_order_idx on deliveries (order_id);
create index deliveries_scheduled_idx on deliveries (scheduled_for);

-- Link orders to the subscription that renewed them (added now that
-- subscriptions exists).
alter table orders add constraint orders_subscription_fk
  foreign key (subscription_id) references subscriptions(id) on delete set null;
create index orders_subscription_idx on orders (subscription_id);

alter table subscriptions enable row level security;
alter table subscription_items enable row level security;
alter table deliveries enable row level security;

create policy "subscriptions_read_own" on subscriptions for select
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "subscriptions_update_own" on subscriptions for update
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));

create policy "subscription_items_read_own" on subscription_items for select
  using (subscription_id in (select id from subscriptions where customer_id in (select id from customers where auth_user_id = auth.uid())));

create policy "deliveries_read_own" on deliveries for select
  using (subscription_id in (select id from subscriptions where customer_id in (select id from customers where auth_user_id = auth.uid())));

create trigger subscriptions_touch before update on subscriptions
  for each row execute function touch_updated_at();
