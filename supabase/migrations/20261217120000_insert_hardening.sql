-- Insert hardening for direct (PostgREST) writes.
--
-- 20261026230000_secdef_lockdown pinned privileged columns on UPDATE. The
-- matching INSERT paths were still open: a signed-in user could insert a row
-- that was already in its end state, and two policies let a request with no
-- session at all insert rows. The server (service_role) is unaffected by all
-- of this; current_user is anon/authenticated only for direct requests.
--
-- Idempotent: safe to run twice.

-- 1. Policies written as "service role can insert" but worded
--    `auth.uid() IS NULL`, which is true for every request without a session.
--    The service role bypasses RLS and never needed them.
drop policy if exists "Service role can insert activities" on public.activities;
drop policy if exists "Service can insert webhook deliveries" on public.webhook_deliveries;

-- 2. reviews: two permissive INSERT policies were OR-ed, and the loose one
--    (`auth.uid() = reviewer_id`) let any account review anyone for any gig.
--    One policy now, with the rule POST /api/reviews already enforces: both
--    the reviewer and the reviewee took part in the gig (as its poster or as a
--    hired applicant), and nobody reviews themselves.
drop policy if exists "Users can create reviews" on public.reviews;
drop policy if exists "Users can create reviews for their gigs" on public.reviews;
drop policy if exists "Gig participants can review each other" on public.reviews;
create policy "Gig participants can review each other" on public.reviews
  for insert to authenticated
  with check (
    auth.uid() = reviewer_id
    and reviewer_id <> reviewee_id
    and (
      exists (select 1 from public.gigs g where g.id = reviews.gig_id and g.poster_id = auth.uid())
      or exists (
        select 1 from public.applications a
        where a.gig_id = reviews.gig_id
          and a.applicant_id = auth.uid()
          and a.status in ('accepted', 'in_progress', 'completed', 'paid')
      )
    )
    and (
      exists (select 1 from public.gigs g where g.id = reviews.gig_id and g.poster_id = reviews.reviewee_id)
      or exists (
        select 1 from public.applications a
        where a.gig_id = reviews.gig_id
          and a.applicant_id = reviews.reviewee_id
          and a.status in ('accepted', 'in_progress', 'completed', 'paid')
      )
    )
  );

-- 3. A row inserted directly starts in its first state. Without this an
--    invoice could be created already "paid" (which counts toward the
--    verified-poster and delivered-jobs signals), an escrow already "funded",
--    an application already "accepted", a bounty submission already paid, a
--    verification request already approved.

create or replace function public.pin_gig_invoice_insert()
returns trigger language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('anon', 'authenticated') then
    if new.status is null or new.status not in ('draft', 'sent') then
      new.status := 'draft';
    end if;
  end if;
  return new;
end; $function$;
drop trigger if exists trg_pin_gig_invoice_insert on public.gig_invoices;
create trigger trg_pin_gig_invoice_insert before insert on public.gig_invoices
  for each row execute function public.pin_gig_invoice_insert();

create or replace function public.pin_gig_escrow_insert()
returns trigger language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('anon', 'authenticated') then
    new.status := 'pending_payment';
    new.funded_at := null;
    new.released_at := null;
    new.coinpay_payment_id := null;
  end if;
  return new;
end; $function$;
drop trigger if exists trg_pin_gig_escrow_insert on public.gig_escrows;
create trigger trg_pin_gig_escrow_insert before insert on public.gig_escrows
  for each row execute function public.pin_gig_escrow_insert();

-- Named to sort before hold_spam_application, which may then hold the row.
create or replace function public.pin_application_insert()
returns trigger language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('anon', 'authenticated') then
    new.status := 'pending';
  end if;
  return new;
end; $function$;
drop trigger if exists a_pin_application_insert on public.applications;
create trigger a_pin_application_insert before insert on public.applications
  for each row execute function public.pin_application_insert();

create or replace function public.pin_bounty_submission_insert()
returns trigger language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('anon', 'authenticated') then
    new.status := 'pending';
    new.payout_status := 'unpaid';
  end if;
  return new;
end; $function$;
drop trigger if exists trg_pin_bounty_submission_insert on public.bounty_submissions;
create trigger trg_pin_bounty_submission_insert before insert on public.bounty_submissions
  for each row execute function public.pin_bounty_submission_insert();

create or replace function public.pin_verification_request_insert()
returns trigger language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('anon', 'authenticated') then
    new.status := 'pending';
  end if;
  return new;
end; $function$;
drop trigger if exists trg_pin_verification_request_insert on public.verification_requests;
create trigger trg_pin_verification_request_insert before insert on public.verification_requests
  for each row execute function public.pin_verification_request_insert();

-- Trigger functions are not meant to be called; keep them off the API surface.
revoke all on function public.pin_gig_invoice_insert() from public, anon, authenticated;
revoke all on function public.pin_gig_escrow_insert() from public, anon, authenticated;
revoke all on function public.pin_application_insert() from public, anon, authenticated;
revoke all on function public.pin_bounty_submission_insert() from public, anon, authenticated;
revoke all on function public.pin_verification_request_insert() from public, anon, authenticated;
