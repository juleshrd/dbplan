-- Brewline: refunds, and the refunded_at marker on payments.

create type refund_status as enum ('requested', 'approved', 'done', 'declined');

create table refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments(id) on delete restrict,
  amount_cents integer not null,
  reason text not null,
  status refund_status not null default 'requested',
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  constraint refunds_amount_check check (amount_cents > 0)
);

create index refunds_payment_idx on refunds (payment_id);

alter table payments add column refunded_at timestamptz;
