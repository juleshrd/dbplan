-- Brewline: subscription pauses (planned breaks without cancelling).

create table pauses (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references subscriptions(id) on delete cascade,
  starts_on date not null,
  ends_on date not null,
  reason text,
  created_at timestamptz not null default now(),
  constraint pauses_dates_check check (ends_on > starts_on)
);

create index pauses_subscription_idx on pauses (subscription_id);

alter table pauses enable row level security;

create policy "pauses_read_own" on pauses for select
  using (subscription_id in (select id from subscriptions where customer_id in (select id from customers where auth_user_id = auth.uid())));
create policy "pauses_write_own" on pauses for all
  using (subscription_id in (select id from subscriptions where customer_id in (select id from customers where auth_user_id = auth.uid())));
