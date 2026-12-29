-- Brewline: orders, order items and the per-customer order summary view.

create type order_status as enum ('pending', 'paid', 'packing', 'shipped', 'delivered', 'cancelled');

create table orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  subscription_id uuid,
  shipping_address_id uuid references addresses(id) on delete set null,
  status order_status not null default 'pending',
  total_cents integer not null default 0,
  placed_at timestamptz not null default now(),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint orders_total_check check (total_cents >= 0)
);

create table order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  coffee_id uuid not null references coffees(id) on delete restrict,
  grind_id uuid not null references grind_options(id) on delete restrict,
  quantity integer not null default 1,
  unit_price_cents integer not null default 0,
  constraint order_items_quantity_check check (quantity > 0)
);

create index orders_customer_idx on orders (customer_id);
create index orders_status_idx on orders (status);
create index orders_placed_at_idx on orders (placed_at);
create index orders_address_idx on orders (shipping_address_id);
create index order_items_order_idx on order_items (order_id);
create index order_items_coffee_idx on order_items (coffee_id);
create index order_items_grind_idx on order_items (grind_id);

alter table orders enable row level security;
alter table order_items enable row level security;

create policy "orders_read_own" on orders for select
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "orders_insert_own" on orders for insert
  with check (customer_id in (select id from customers where auth_user_id = auth.uid()));

create policy "order_items_read_own" on order_items for select
  using (order_id in (select id from orders where customer_id in (select id from customers where auth_user_id = auth.uid())));

create trigger orders_touch before update on orders
  for each row execute function touch_updated_at();

create view customer_order_summary (customer_id, full_name, order_count, total_spent_cents) as
  select c.id, c.full_name, count(o.id), sum(o.total_cents)
  from customers c
  left join orders o on o.customer_id = c.id
  group by c.id, c.full_name;
