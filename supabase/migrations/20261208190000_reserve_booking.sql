-- Atomic booking reservation.
-- The Edge Function used to count a student's bookings, check approval, and insert as three
-- separate steps, so two simultaneous requests could both pass the checks. This function does all
-- three inside one transaction behind two locks.
--
-- Lock order is always: student first, then counselor. Deactivation only ever takes the counselor
-- row, so it cannot deadlock with this.
--   * student lock: an advisory transaction lock keyed on the student, so a student's concurrent
--     bookings run one at a time and the cap count is exact.
--   * counselor lock: `for share` on the counselor row. Deactivating a counselor updates that row,
--     which waits for any in-flight reservation to commit (so the deactivation sweep then sees it),
--     and a reservation that starts later waits for the deactivation and is refused.
--
-- Raises 'counselor_unavailable' or 'student_cap'. Overlaps and the 15-minute gap surface as the
-- exclusion_violation from the bookings constraint.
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

  insert into public.bookings (student_id, counselor_id, start_time, end_time, meet_link, google_event_id, status)
  values (p_student, p_counselor, p_start, p_end, p_meet_link, p_event_id, 'confirmed')
  returning * into v_booking;

  return v_booking;
end;
$$;

revoke execute on function public.reserve_booking(uuid, uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.reserve_booking(uuid, uuid, timestamptz, timestamptz, text, text) to service_role;
