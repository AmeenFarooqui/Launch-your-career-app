-- 1. Recipients are fixed when the booking is reserved.
--    The sync worker may have to create the invite later (the original request died). It must send it
--    to the addresses that were on the profile AT RESERVATION TIME, not whatever the editable profile
--    says now, so a profile edit in between can never redirect an invite to someone else.
--    A separate table, with RLS on and no policies, keeps the addresses away from clients entirely.
create table public.booking_recipients (
  booking_id uuid primary key references public.bookings (id) on delete cascade,
  student_email text,
  guardian_email text
);
alter table public.booking_recipients enable row level security;
revoke all on public.booking_recipients from anon, authenticated;

insert into public.booking_recipients (booking_id, student_email, guardian_email)
select b.id, p.email, p.guardian_email
from public.bookings b join public.profiles p on p.id = b.student_id
on conflict do nothing;

-- 2. A lease so only ONE writer talks to Google for a booking at a time.
--    Without it, an older write can reach Google after a newer one AND its acknowledgement can be
--    mistaken for current, leaving the booking marked synced while the invite shows the old time.
--    Whoever holds the lease is the only one allowed to write to Google for that booking; anyone
--    else leaves the booking pending and the worker reconciles it later. The lease expires on its own
--    (the Edge Functions time Google requests out well before that), so a crashed holder cannot
--    block a booking for long.
alter table public.bookings add column sync_lease_until timestamptz;

create function public.acquire_sync_lease(p_booking uuid, p_seconds integer default 60)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings
  set sync_lease_until = now() + make_interval(secs => p_seconds)
  where id = p_booking and (sync_lease_until is null or sync_lease_until <= now());
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create function public.release_sync_lease(p_booking uuid)
returns void
language sql
security definer
set search_path = public
as $$ update public.bookings set sync_lease_until = null where id = p_booking; $$;

revoke execute on function public.acquire_sync_lease(uuid, integer) from public, anon, authenticated;
grant execute on function public.acquire_sync_lease(uuid, integer) to service_role;
revoke execute on function public.release_sync_lease(uuid) from public, anon, authenticated;
grant execute on function public.release_sync_lease(uuid) to service_role;

-- The worker never claims a booking whose lease is held (an immediate request is mid-write).
create or replace function public.claim_pending_syncs(p_limit integer)
returns setof public.bookings
language sql
security definer
set search_path = public
as $$
  with due as (
    select id from public.bookings
    where sync_status = 'pending' and sync_attempts < 10 and sync_next_at <= now()
      and (sync_lease_until is null or sync_lease_until <= now())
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

-- 3. Acknowledging a sync (same signature as before) now also
--    * ends the writer's lease, whether or not the acknowledgement matched, and
--    * lets a newly learned Meet link REPLACE the stored one: when the worker has to recreate a
--      missing event, the old link belongs to the deleted event. Callers only pass a link they just
--      read from Google, and passing none keeps the stored link.
create or replace function public.mark_booking_synced(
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
  set meet_link = coalesce(p_meet_link, meet_link),
      sync_status = 'synced', sync_error = null, sync_next_at = null, sync_lease_until = null
  where id = p_booking
    and status = p_status
    and (
      p_status = 'cancelled'
      or (start_time = p_start and end_time = p_end and coalesce(p_meet_link, meet_link) is not null)
    );
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    -- Google may hold stale state, or the booking still needs work: make sure it is queued, and
    -- end this writer's lease. A booking that believed it was in sync goes back to pending, due now.
    update public.bookings
    set sync_lease_until = null,
        sync_attempts = case when sync_status = 'synced' then 0 else sync_attempts end,
        sync_next_at = case when sync_status = 'synced' then now() else sync_next_at end,
        sync_status = 'pending'
    where id = p_booking;
  end if;
  return v_rows > 0;
end;
$$;

-- 4. reserve_booking records the recipients in the same transaction as the booking.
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

  insert into public.booking_recipients (booking_id, student_email, guardian_email)
  select v_booking.id, email, guardian_email from public.profiles where id = p_student;

  return v_booking;
end;
$$;
