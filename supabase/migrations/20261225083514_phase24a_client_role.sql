-- Phase 24a: a fourth role, `client`, for the client portal (phase 24b).
--
-- On its own migration because a new enum value can't be used in the same
-- transaction that adds it. Everything that uses it is in phase 24b.

alter type public.user_role add value if not exists 'client';
