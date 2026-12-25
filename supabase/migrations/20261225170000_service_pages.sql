-- Services: a dressed-up sales page for a fixed-price for-hire listing.
-- Publishing needs a paid plan and is enforced in the app, so the table is
-- reachable only through the server (RLS on, no policies).
create table if not exists public.service_pages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  gig_id uuid unique references public.gigs(id) on delete set null,
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 80),
  status text not null default 'draft' check (status in ('draft', 'published')),
  name text not null,
  headline text not null,
  summary text not null,
  category text not null,
  accent text not null default 'blue',
  price_usd numeric(10,2) not null,
  delivery_days integer not null check (delivery_days between 1 and 90),
  included jsonb not null default '[]'::jsonb,
  steps jsonb not null default '[]'::jsonb,
  faq jsonb not null default '[]'::jsonb,
  buyer_prompt text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_service_pages_public on public.service_pages (published_at desc) where status = 'published';
create index if not exists idx_service_pages_user on public.service_pages (user_id);
alter table public.service_pages enable row level security;
revoke all on public.service_pages from anon, authenticated;
grant all on public.service_pages to service_role;
notify pgrst, 'reload schema';
