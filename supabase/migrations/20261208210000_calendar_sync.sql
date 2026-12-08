-- Durable calendar sync.
-- The database is the source of truth for a booking. Google Calendar has to be told about changes
-- (a new time, a cancellation, a Meet link that was still being created), and that call can fail.
-- Instead of logging the failure and reporting success, a booking carries a sync marker:
--   sync_status 'pending' = Google may still hold the old state; a worker retries it.
-- The worker always reconciles from the booking's CURRENT row (not from a stored payload), so a
-- retry of an older change can never overwrite a newer one.
alter table public.bookings
  add column sync_status text not null default 'synced' check (sync_status in ('synced', 'pending')),
  add column sync_attempts integer not null default 0,
  add column sync_next_at timestamptz,
  add column sync_error text;

create index bookings_sync_pending_idx on public.bookings (sync_next_at) where sync_status = 'pending';

-- Marks a booking synced ONLY if it still has the state that was just pushed to Google.
-- If it changed again in the meantime it stays pending and the next run handles the newer state.
create or replace function public.mark_booking_synced(
  p_booking uuid, p_start timestamptz, p_end timestamptz, p_status text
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
  set sync_status = 'synced', sync_error = null, sync_next_at = null
  where id = p_booking
    and status = p_status
    and (p_status = 'cancelled' or (start_time = p_start and end_time = p_end));
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Hands the worker due rows, once. The claim itself pushes sync_next_at out with an exponential
-- backoff (2, 4, 8 ... minutes, capped at 60), so two workers never take the same row and a
-- failing row is not hammered. skip locked keeps simultaneous workers from blocking each other.
-- Rows stop being claimed after 10 attempts; sync_error then shows what went wrong.
create or replace function public.claim_pending_syncs(p_limit integer)
returns setof public.bookings
language sql
security definer
set search_path = public
as $$
  with due as (
    select id from public.bookings
    where sync_status = 'pending' and sync_attempts < 10 and sync_next_at <= now()
    order by sync_next_at
    limit p_limit
    for update skip locked
  )
  update public.bookings b
  set sync_attempts = b.sync_attempts + 1,
      sync_next_at = now() + make_interval(mins => least(60, (2 ^ b.sync_attempts)::int))
  from due
  where b.id = due.id
  returning b.*;
$$;

revoke execute on function public.mark_booking_synced(uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.mark_booking_synced(uuid, timestamptz, timestamptz, text) to service_role;
revoke execute on function public.claim_pending_syncs(integer) from public, anon, authenticated;
grant execute on function public.claim_pending_syncs(integer) to service_role;

-- A booking created before Google had finished making the Meet link starts pending so the worker
-- can fetch the link later.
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
    case when p_meet_link is null then now() else null end
  )
  returning * into v_booking;

  return v_booking;
end;
$$;

-- A reschedule marks the booking pending in the same statement that moves it.
create or replace function public.reschedule_booking_row(
  p_booking uuid,
  p_student uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns public.bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_counselor uuid;
  v_approved boolean;
  v_connected boolean;
  v_booking public.bookings;
begin
  select counselor_id into v_counselor
  from public.bookings where id = p_booking and student_id = p_student;
  if not found then
    raise exception 'booking_not_found';
  end if;

  select approved, calendar_connected into v_approved, v_connected
  from public.counselors where id = v_counselor for share;
  if not found or not v_approved or not v_connected then
    raise exception 'counselor_unavailable';
  end if;

  select * into v_booking from public.bookings where id = p_booking and student_id = p_student for update;
  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_confirmed';
  end if;

  update public.bookings
  set start_time = p_start, end_time = p_end,
      sync_status = 'pending', sync_attempts = 0, sync_next_at = now(), sync_error = null
  where id = p_booking
  returning * into v_booking;

  return v_booking;
end;
$$;
