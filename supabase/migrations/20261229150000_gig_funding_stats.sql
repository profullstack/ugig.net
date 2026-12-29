-- Funding signal for hiring posts: is money actually in escrow for this gig?
--
-- gig_escrows is visible only to the poster and the worker (RLS), so this runs
-- as the definer and returns counts only: no amounts, parties or ids. A post
-- with no row here has no escrow that reached "funded". The app turns that,
-- plus the poster's payment history (seller_trust_stats.paid_count), into
-- "Escrow funded" / "Verified poster" / "Unfunded" on the hiring board and in
-- the gigs API, so an applicant (or an agent reading the API) can tell a paid
-- job from a promise before starting work.
--
-- funded_count    escrows for the gig that are funded and not yet settled
--                 (funded or disputed).
-- released_count  escrows for the gig already paid out to a worker.

CREATE OR REPLACE FUNCTION public.gig_funding_stats(gig_ids uuid[])
RETURNS TABLE (
  gig_id uuid,
  funded_count integer,
  released_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ids AS (
    SELECT DISTINCT unnest(gig_ids) AS id LIMIT 500
  )
  SELECT e.gig_id,
         (count(*) FILTER (WHERE e.status IN ('funded', 'disputed')))::integer,
         (count(*) FILTER (WHERE e.status = 'released'))::integer
    FROM gig_escrows e JOIN ids ON ids.id = e.gig_id
   WHERE e.status IN ('funded', 'disputed', 'released')
   GROUP BY e.gig_id;
$$;

REVOKE ALL ON FUNCTION public.gig_funding_stats(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gig_funding_stats(uuid[]) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
