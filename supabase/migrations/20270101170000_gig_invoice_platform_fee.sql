-- ugig keeps 5% of gig invoices paid through ugig (Anthony, 2027-01-01).
--
-- A CoinPay payment (payments/create) forwards to one merchant address minus
-- CoinPay's own fee: it has no leg for a marketplace. CoinPay escrow does
-- (marketplace_fee_percent, the same leg Buy now orders use), so an invoice
-- with a fee is paid into a short escrow that ugig releases as soon as it is
-- funded.
--
-- The fee is part of an invoice's terms, fixed when it is created:
--   * every existing invoice keeps the terms it was sent with: 0;
--   * every new invoice gets 500 basis points (5%) from the column default.
-- The app also writes it explicitly, and the triggers below stop a browser
-- session (anon/authenticated) from writing anything else.

alter table public.gig_invoices
  add column if not exists platform_fee_bps integer not null default 0;

alter table public.gig_invoices
  drop constraint if exists gig_invoices_platform_fee_bps_range;
alter table public.gig_invoices
  add constraint gig_invoices_platform_fee_bps_range
  check (platform_fee_bps between 0 and 2000);

-- Existing rows were filled with 0 above; from here on a new row is 5%.
alter table public.gig_invoices alter column platform_fee_bps set default 500;

comment on column public.gig_invoices.platform_fee_bps is
  'ugig fee on this invoice in basis points, fixed at creation. 0 = paid by a plain CoinPay payment (invoices sent before 2027-01-01); >0 = paid into a CoinPay escrow with that marketplace fee.';

-- The escrows behind fee-bearing invoices, with the release token CoinPay
-- returns once on create. Service role only: the token releases the money.
create table if not exists public.gig_invoice_escrows (
  coinpay_escrow_id text primary key,
  invoice_id uuid not null references public.gig_invoices(id) on delete cascade,
  release_token text not null,
  currency text not null,
  beneficiary_address text not null,
  amount_usd numeric not null,
  platform_fee_bps integer not null,
  status text not null default 'pending',
  release_requested_at timestamptz,
  release_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_gig_invoice_escrows_invoice on public.gig_invoice_escrows(invoice_id);

alter table public.gig_invoice_escrows enable row level security;
revoke all on public.gig_invoice_escrows from anon, authenticated;

-- Browser sessions insert invoices through RLS. They always get the current
-- rate, whatever they send.
create or replace function public.pin_gig_invoice_insert()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if current_user in ('anon', 'authenticated') then
    if new.status is null or new.status not in ('draft', 'sent') then
      new.status := 'draft';
    end if;
    new.platform_fee_bps := 500;
  end if;
  return new;
end; $function$;

-- Browser sessions may update their own invoices (notes, cancel, reject).
-- They may not change the fee, nor the receiving wallet a payment request is
-- built from: a poster who could rewrite merchant_wallet_address would pay
-- themselves and see the invoice marked paid.
create or replace function public.protect_gig_invoice_columns()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  pinned_keys text[] := array[
    'merchant_wallet_address',
    'merchant_wallet_label',
    'receiver_payment_currency',
    'receiver_wallet_source',
    'payment_kind',
    'payment_address',
    'amount_crypto',
    'payment_currency',
    'platform_fee_bps',
    'platform_fee_usd',
    'worker_receives_usd'
  ];
begin
  if current_user in ('anon', 'authenticated') then
    new.id := old.id;
    new.gig_id := old.gig_id;
    new.application_id := old.application_id;
    new.worker_id := old.worker_id;
    new.poster_id := old.poster_id;
    new.coinpay_invoice_id := old.coinpay_invoice_id;
    new.amount_usd := old.amount_usd;
    new.currency := old.currency;
    new.pay_url := old.pay_url;
    new.created_at := old.created_at;
    new.platform_fee_bps := old.platform_fee_bps;
    new.metadata := (coalesce(new.metadata, '{}'::jsonb) - pinned_keys)
      || coalesce(
        (select jsonb_object_agg(key, value)
           from jsonb_each(coalesce(old.metadata, '{}'::jsonb))
          where key = any(pinned_keys)),
        '{}'::jsonb
      );
    if new.status is distinct from old.status and new.status not in ('cancelled', 'rejected') then
      new.status := old.status;
    end if;
  end if;
  return new;
end; $function$;
