-- Where a signup came from. Until now ugig stored nothing about it, so a jump
-- in signups could not be traced (agents register by script and send no
-- referrer). One row per account, written once at signup by the server:
--
--   method         'web' (POST /api/auth/signup) or 'agent_register'
--   utm_*, ref     first-touch campaign tags (cookie ugig_src, or the query
--                  string of the signup call itself)
--   referrer_host  first external referrer host, never the full URL
--   landing_path   first page path, without the query string
--   heard_from     the account's own answer to "where did you hear about
--                  ugig", optional, free text
--   ua_family      browser, chatgpt, curl, python, node, powershell, agent, other
--   user_agent     the signup call's User-Agent, truncated
--
-- No IP is stored. RLS is on with no policies and the API roles hold no
-- grants: only the service role (the signup routes, the daily stats) reads or
-- writes it.

CREATE TABLE IF NOT EXISTS public.signup_sources (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  method text NOT NULL,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  ref text,
  referrer_host text,
  landing_path text,
  heard_from text,
  ua_family text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signup_sources_created_at ON public.signup_sources (created_at DESC);

ALTER TABLE public.signup_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.signup_sources FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.signup_sources TO service_role;

NOTIFY pgrst, 'reload schema';
