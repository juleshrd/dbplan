-- Brewline: support tickets, the audit log and the functions that write to it.

create type ticket_status as enum ('open', 'in_progress', 'resolved', 'closed');

create table support_tickets (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  order_id uuid references orders(id) on delete set null,
  assigned_to uuid references auth.users(id) on delete set null,
  subject text not null,
  status ticket_status not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid,
  action text not null,
  table_name text not null,
  row_id uuid,
  created_at timestamptz not null default now()
);

create or replace function log_change() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into audit_log (actor_id, action, table_name, row_id)
  values (auth.uid(), TG_OP || '_' || TG_TABLE_NAME, TG_TABLE_NAME, coalesce(new.id, old.id));
  return coalesce(new, old);
end;
$$;

create or replace function handle_new_user() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.customers (auth_user_id, email)
  values (new.id, new.email);
  return new;
end;
$$;

create index support_tickets_customer_idx on support_tickets (customer_id);
create index support_tickets_order_idx on support_tickets (order_id);
create index support_tickets_status_idx on support_tickets (status);
create index support_tickets_assigned_idx on support_tickets (assigned_to);
create index audit_log_created_idx on audit_log (created_at);

alter table support_tickets enable row level security;
alter table audit_log enable row level security;

create policy "support_tickets_read_own" on support_tickets for select
  using (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "support_tickets_insert_own" on support_tickets for insert
  with check (customer_id in (select id from customers where auth_user_id = auth.uid()));
create policy "support_tickets_update_staff" on support_tickets for update
  using (assigned_to = auth.uid());

create trigger support_tickets_touch before update on support_tickets
  for each row execute function touch_updated_at();

create trigger payments_audit after insert or update on payments
  for each row execute function log_change();
