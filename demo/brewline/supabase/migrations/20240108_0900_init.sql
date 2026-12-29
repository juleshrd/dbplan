-- Brewline: people, catalog and roastery basics.
-- Enums, the updated_at helper, customers, addresses, taste profiles,
-- coffees, plans, grind options and roast batches.

create type roast_level as enum ('light', 'medium', 'dark');
create type plan_interval as enum ('weekly', 'biweekly', 'monthly');

create or replace function touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table customers (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table customers is 'People who buy coffee.';

create table addresses (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  line1 text not null,
  line2 text,
  city text not null,
  postal_code text not null,
  country text not null default 'NL',
  created_at timestamptz not null default now()
);

create table coffees (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  origin text,
  roast_level roast_level,
  sample_price real,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table plans (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  bags_per_delivery integer not null default 1,
  interval plan_interval not null default 'monthly',
  price_cents integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint plans_price_check check (price_cents >= 0)
);

create table grind_options (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  sort_order integer not null default 0
);

create table tastes (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null unique references customers(id) on delete cascade,
  favorite_coffee_id uuid references coffees(id) on delete set null,
  roast_level roast_level,
  grind_preference text,
  notes text,
  created_at timestamptz not null default now()
);

create table roast_batches (
  id uuid primary key default gen_random_uuid(),
  coffee_id uuid not null references coffees(id) on delete restrict,
  batch_code text not null unique,
  roasted_on date not null,
  kilograms numeric not null,
  created_at timestamptz not null default now()
);

-- Indexes (unique constraints already index their columns)
create index addresses_customer_idx on addresses (customer_id);
create index tastes_coffee_idx on tastes (favorite_coffee_id);
create index roast_batches_coffee_idx on roast_batches (coffee_id);

-- Row level security
alter table customers enable row level security;
alter table addresses enable row level security;
alter table coffees enable row level security;
alter table plans enable row level security;
alter table grind_options enable row level security;
alter table tastes enable row level security;
alter table roast_batches enable row level security;

-- Policies: customers
create policy "customers_read_own" on customers for select
  using (auth.uid() = auth_user_id);
create policy "customers_insert_own" on customers for insert
  with check (auth.uid() = auth_user_id);
create policy "customers_public_read" on customers for select
  using (true);

-- Policies: addresses
create policy "addresses_read_own" on addresses for select
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "addresses_write_own" on addresses for insert
  with check (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "addresses_delete_all" on addresses for delete
  using (true);

-- Policies: coffees (catalog is public read)
create policy "coffees_read_all" on coffees for select
  using (true);

-- Policies: plans (catalog is public read)
create policy "plans_read_all" on plans for select
  using (true);

-- Policies: grind_options (catalog is public read)
create policy "grind_options_read_all" on grind_options for select
  using (true);

-- Policies: tastes
create policy "tastes_read_own" on tastes for select
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "tastes_write_own" on tastes for all
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));

-- Policies: roast_batches (staff read)
create policy "roast_batches_read_staff" on roast_batches for select
  using (true);

-- Triggers
create trigger customers_touch before update on customers
  for each row execute function touch_updated_at();
