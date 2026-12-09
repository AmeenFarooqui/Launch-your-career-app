-- A counselor can delete a session from their own Google Calendar by hand. Nothing noticed that:
-- the booking stayed "confirmed" and the student turned up to an event that no longer exists.
-- The sync worker now spot-checks upcoming bookings against Google; these are its database pieces.
alter table public.bookings
  add column calendar_checked_at timestamptz,
  add column cancel_reason text;

-- Hands the worker confirmed, in-sync, upcoming bookings that have not been checked for an hour.
-- Only those: a pending booking is being changed right now (its event may legitimately be missing),
-- and a booking with no Meet link yet has not finished being created. Claiming stamps the booking as
-- checked, so two workers never take the same one and a Google outage is not hammered. A booking whose
-- lease is held (a writer is mid-change) is left alone.
create function public.claim_bookings_to_verify(p_limit integer)
returns setof public.bookings
language sql
security definer
set search_path = public
as $$
  with due as (
    select id from public.bookings
    where status = 'confirmed' and sync_status = 'synced' and meet_link is not null
      and start_time > now()
      and (calendar_checked_at is null or calendar_checked_at < now() - interval '1 hour')
      and (sync_lease_until is null or sync_lease_until <= now())
    order by calendar_checked_at nulls first
    limit p_limit
    for update skip locked
  )
  update public.bookings b
  set calendar_checked_at = now()
  from due
  where b.id = due.id
  returning b.*;
$$;

-- Cancels a booking because its calendar event is gone. The caller must hold the booking's lease, like
-- every other writer. Google already has no event, so nothing is left to sync (and it must NOT be
-- retried: a retry could try to recreate what the counselor deliberately deleted).
create function public.mark_booking_cancelled_by_calendar(p_booking uuid, p_lease uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings
  set status = 'cancelled', cancel_reason = 'calendar_event_deleted',
      sync_status = 'synced', sync_error = null, sync_next_at = null,
      sync_lease_until = null, sync_lease_id = null
  where id = p_booking and status = 'confirmed' and p_lease is not null and sync_lease_id = p_lease;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke execute on function public.claim_bookings_to_verify(integer) from public, anon, authenticated;
grant execute on function public.claim_bookings_to_verify(integer) to service_role;
revoke execute on function public.mark_booking_cancelled_by_calendar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_booking_cancelled_by_calendar(uuid, uuid) to service_role;
