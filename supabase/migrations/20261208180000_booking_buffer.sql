-- Enforce 15 minutes between one counselor's confirmed bookings in the database itself.
-- The app-side slot check cannot do this alone: two students can both see 10:00 and 10:30 as free
-- and book them at the same moment, and the old constraint only rejected overlapping sessions.
--
-- Each booking reserves its own time plus 15 extra minutes AFTER it. Two reservations overlap
-- exactly when the gap between the sessions is under 15 minutes (extending both sides would
-- demand 30 minutes). A gap of exactly 15 minutes is allowed.
--
-- Marked immutable because exclusion-constraint expressions must be. It is safe in practice:
-- the interval is a fixed number of minutes, so the result never depends on time zone settings.
create or replace function public.booking_reserved_range(p_start timestamptz, p_end timestamptz)
returns tstzrange
language sql
immutable
parallel safe
as $$ select tstzrange(p_start, p_end + interval '15 minutes', '[)') $$;

-- If this fails on a database that already holds back-to-back bookings, fix or cancel those first.
alter table public.bookings drop constraint no_overlapping_bookings;
alter table public.bookings
  add constraint no_overlapping_bookings
  exclude using gist (
    counselor_id with =,
    public.booking_reserved_range(start_time, end_time) with &&
  ) where (status = 'confirmed');
