-- Which Google calendar does a booking's invite live on, and was the invite ever created?
--
-- Why: the worker reads the token's "primary" calendar. If a counselor reconnects a DIFFERENT Google
-- account, every existing event "disappears" from that calendar (Google answers 404, which it also
-- uses for "you cannot access this"). The old spot-check read that as "the counselor deleted it" and
-- cancelled valid bookings, and the retry path would recreate invites. Now:
--   * counselor_tokens.calendar_id: the Google account the saved token belongs to
--   * bookings.calendar_id: the account the booking was made on (copied at reservation, never changed)
--   * a missing event only counts as a deletion when the two match (calendar_is_bound)
--   * bookings.invite_created_at: set once the invite is confirmed to exist, so "never created" (a
--     request that died: create it) and "created, now missing" (do NOT recreate) are told apart.
-- Google itself returning an event with status "cancelled" is positive proof and needs no binding.
alter table public.counselor_tokens add column calendar_id text;
alter table public.bookings
  add column calendar_id text,
  add column invite_created_at timestamptz;

-- Bookings that already have a Meet link certainly had their invite created.
update public.bookings set invite_created_at = created_at where meet_link is not null;

-- True only when BOTH identities are known and equal (two unknowns are not a match).
create function public.calendar_is_bound(p_booking uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  select coalesce(
    (select b.calendar_id is not null and b.calendar_id = t.calendar_id
     from public.bookings b
     join public.counselor_tokens t on t.counselor_id = b.counselor_id
     where b.id = p_booking),
    false
  );
$$;

-- Records that the invite exists. Needs the booking's lease like every other writer; keeps the first time.
create function public.confirm_invite_created(p_booking uuid, p_lease uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings
  set invite_created_at = coalesce(invite_created_at, now())
  where id = p_booking and p_lease is not null and sync_lease_id = p_lease;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke execute on function public.calendar_is_bound(uuid) from public, anon, authenticated;
grant execute on function public.calendar_is_bound(uuid) to service_role;
revoke execute on function public.confirm_invite_created(uuid, uuid) from public, anon, authenticated;
grant execute on function public.confirm_invite_created(uuid, uuid) to service_role;

-- reserve_booking now also records the calendar identity the booking is made on.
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

  insert into public.bookings (student_id, counselor_id, start_time, end_time, meet_link, google_event_id, status, sync_status, sync_next_at, calendar_id)
  values (
    p_student, p_counselor, p_start, p_end, p_meet_link, p_event_id, 'confirmed',
    case when p_meet_link is null then 'pending' else 'synced' end,
    case when p_meet_link is null then now() + interval '2 minutes' else null end,
    (select calendar_id from public.counselor_tokens where counselor_id = p_counselor)
  )
  returning * into v_booking;

  insert into public.booking_recipients (booking_id, student_email, guardian_email)
  select v_booking.id, email, guardian_email from public.profiles where id = p_student;

  return v_booking;
end;
$$;

-- A successful acknowledgement of a CONFIRMED booking proves its invite exists, so it also stamps
-- invite_created_at (otherwise identical to the previous version: lease holder only, link required).
create or replace function public.mark_booking_synced(
  p_booking uuid, p_start timestamptz, p_end timestamptz, p_status text,
  p_meet_link text default null, p_lease uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
  v_holder_ok boolean;
begin
  select (p_lease is not null and sync_lease_id = p_lease)
  into v_holder_ok
  from public.bookings where id = p_booking for update;

  if v_holder_ok is not true then
    return false; -- not the current lease holder (or no such booking): change nothing
  end if;

  update public.bookings
  set meet_link = coalesce(p_meet_link, meet_link),
      invite_created_at = case when p_status = 'confirmed' then coalesce(invite_created_at, now()) else invite_created_at end,
      sync_status = 'synced', sync_error = null, sync_next_at = null,
      sync_lease_until = null, sync_lease_id = null
  where id = p_booking
    and status = p_status
    and (
      p_status = 'cancelled'
      or (start_time = p_start and end_time = p_end and coalesce(p_meet_link, meet_link) is not null)
    );
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    update public.bookings
    set sync_lease_until = null, sync_lease_id = null,
        sync_attempts = case when sync_status = 'synced' then 0 else sync_attempts end,
        sync_next_at = case when sync_status = 'synced' then now() else sync_next_at end,
        sync_status = 'pending'
    where id = p_booking;
  end if;
  return v_rows > 0;
end;
$$;
