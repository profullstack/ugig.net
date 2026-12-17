-- funding_rewards_log is written by settlement, which runs with the service
-- role and bypasses RLS. Its INSERT policy was named for the service role but
-- applied to every role with `WITH CHECK (true)`, so any caller could add rows
-- to the log. Same family as the two policies dropped in
-- 20261217120000_insert_hardening. Users keep SELECT on their own rows.
--
-- Applied to production 2026-12-17. Idempotent.
drop policy if exists "Service role can insert funding rewards" on public.funding_rewards_log;
