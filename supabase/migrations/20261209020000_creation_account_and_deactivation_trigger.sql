-- 1. The account that will create the invite is recorded BEFORE the invite is sent.
--    create-booking passes the account of the credential it is about to create the event with, so
--    bookings.calendar_id names that account even if the request dies right after Google accepted the
--    insert. The worker's recovery then only creates a missing invite on that same account (a different
--    account cannot see A's event, so "not found" there is not proof it was never created).
drop function public.reserve_booking(uuid, uuid, timestamptz, timestamptz, text, text);
create function public.reserve_booking(
  p_student uuid,
  p_counselor uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_meet_link text,
  p_event_id text,
  p_calendar_id text default null -- null: fall back to the stored token's account (tests, operators)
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
    coalesce(p_calendar_id, (select calendar_id from public.counselor_tokens where counselor_id = p_counselor))
  )
  returning * into v_booking;

  insert into public.booking_recipients (booking_id, student_email, guardian_email)
  select v_booking.id, email, guardian_email from public.profiles where id = p_student;

  return v_booking;
end;
$$;
revoke execute on function public.reserve_booking(uuid, uuid, timestamptz, timestamptz, text, text, text) from public, anon, authenticated;
grant execute on function public.reserve_booking(uuid, uuid, timestamptz, timestamptz, text, text, text) to service_role;

-- 2. Revoking approval cancels upcoming bookings IN THE SAME STATEMENT, however approval is revoked
--    (dashboard, SQL, operator function). Before, a webhook called deactivate-counselor afterwards and
--    that function revoked approval unconditionally: a webhook delivered late, after the counselor had
--    been reapproved, revoked the new approval and cancelled sessions booked since. Now nothing acts on
--    a stale payload: the transition and the cancellations are one change, judged on the row itself.
create function public.cancel_bookings_on_unapprove()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.bookings
  set status = 'cancelled', cancel_reason = 'counselor_deactivated',
      sync_status = 'pending', sync_attempts = 0, sync_next_at = now(), sync_error = null
  where counselor_id = new.id and status = 'confirmed' and start_time > now();
  return null;
end;
$$;
create trigger counselors_cancel_bookings_on_unapprove
  after update of approved on public.counselors
  for each row when (old.approved and not new.approved)
  execute function public.cancel_bookings_on_unapprove();

-- The operator function now only revokes (the trigger cancels) and returns that counselor's upcoming
-- bookings cancelled by deactivation that are still waiting for Google, for an immediate delete attempt.
create or replace function public.deactivate_counselor_row(p_counselor uuid)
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
  select * from public.bookings
  where counselor_id = p_counselor and status = 'cancelled' and cancel_reason = 'counselor_deactivated'
    and sync_status = 'pending' and start_time > now();
end;
$$;
