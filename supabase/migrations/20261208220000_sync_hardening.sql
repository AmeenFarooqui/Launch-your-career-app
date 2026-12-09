-- Hardening of the booking / calendar-sync layer found in review.

-- 1. Acknowledging a sync.
--    * A confirmed booking only counts as synced once it has a Meet link; the link can be supplied
--      in the same step, so storing it and acknowledging can never be split apart.
--    * If the acknowledgement does not match the booking's current row (an older Google write
--      landed after a newer one, or the booking changed again), Google may now hold stale state.
--      A booking that thought it was synced is therefore put back to pending, due now, so the
--      worker repairs it. A booking that is already pending keeps its own schedule.
drop function public.mark_booking_synced(uuid, timestamptz, timestamptz, text);
create function public.mark_booking_synced(
  p_booking uuid, p_start timestamptz, p_end timestamptz, p_status text, p_meet_link text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings
  set meet_link = coalesce(meet_link, p_meet_link),
      sync_status = 'synced', sync_error = null, sync_next_at = null
  where id = p_booking
    and status = p_status
    and (
      p_status = 'cancelled'
      or (start_time = p_start and end_time = p_end and coalesce(meet_link, p_meet_link) is not null)
    );
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    update public.bookings
    set sync_status = 'pending', sync_attempts = 0, sync_next_at = now()
    where id = p_booking and sync_status = 'synced';
  end if;
  return v_rows > 0;
end;
$$;
revoke execute on function public.mark_booking_synced(uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.mark_booking_synced(uuid, timestamptz, timestamptz, text, text) to service_role;

-- 2. Deactivation in ONE transaction: revoke approval and cancel every upcoming booking together,
--    queueing each for Google. If anything stops half way nothing is half done. The worker (and the
--    function that called this) then delete the calendar events.
create function public.deactivate_counselor_row(p_counselor uuid)
returns setof public.bookings
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.counselors set approved = false where id = p_counselor;
  if not found then
    raise exception 'counselor_not_found';
  end if;

  return query
  update public.bookings
  set status = 'cancelled', sync_status = 'pending', sync_attempts = 0, sync_next_at = now(), sync_error = null
  where counselor_id = p_counselor and status = 'confirmed' and start_time > now()
  returning *;
end;
$$;
revoke execute on function public.deactivate_counselor_row(uuid) from public, anon, authenticated;
grant execute on function public.deactivate_counselor_row(uuid) to service_role;

-- 3. Operations: after 10 failed attempts a booking stays pending and is no longer claimed.
--    List them with:  select id, sync_error from bookings where sync_status = 'pending' and sync_attempts >= 10;
--    and put them back in the queue with:  select public.requeue_failed_syncs();
create function public.requeue_failed_syncs()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings set sync_attempts = 0, sync_next_at = now()
  where sync_status = 'pending' and sync_attempts >= 10;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;
revoke execute on function public.requeue_failed_syncs() from public, anon, authenticated;
grant execute on function public.requeue_failed_syncs() to service_role;

-- 4. Bookings that existed before the sync columns, with no Meet link, were marked synced by the
--    column default. Queue the upcoming ones so the worker fetches their link.
update public.bookings
set sync_status = 'pending', sync_next_at = now()
where status = 'confirmed' and meet_link is null and start_time > now() and sync_status = 'synced';

-- 5. The event is now created AFTER the booking is reserved (so a refused booking can never leave an
--    invite behind). A fresh reservation starts pending with a two-minute grace period for the
--    request that is creating the event; after that the worker takes over (and can create the event
--    itself if that request died).
create or replace function public.reserve_booking(
  p_student uuid,
  p_counselor uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_meet_link text,
  p_event_id text
)
returns public.bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_approved boolean;
  v_connected boolean;
  v_upcoming integer;
  v_booking public.bookings;
begin
  perform pg_advisory_xact_lock(hashtextextended('booking-student:' || p_student::text, 0));

  select approved, calendar_connected into v_approved, v_connected
  from public.counselors where id = p_counselor for share;
  if not found or not v_approved or not v_connected then
    raise exception 'counselor_unavailable';
  end if;

  select count(*) into v_upcoming
  from public.bookings
  where student_id = p_student and status = 'confirmed' and start_time > now();
  if v_upcoming >= 3 then
    raise exception 'student_cap';
  end if;

  insert into public.bookings (student_id, counselor_id, start_time, end_time, meet_link, google_event_id, status, sync_status, sync_next_at)
  values (
    p_student, p_counselor, p_start, p_end, p_meet_link, p_event_id, 'confirmed',
    case when p_meet_link is null then 'pending' else 'synced' end,
    case when p_meet_link is null then now() + interval '2 minutes' else null end
  )
  returning * into v_booking;

  return v_booking;
end;
$$;
