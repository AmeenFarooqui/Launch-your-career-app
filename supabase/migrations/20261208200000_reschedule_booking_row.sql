-- Atomic reschedule. Takes the same counselor lock as reserve_booking (`for share`), so a
-- deactivation cannot sweep a counselor's bookings while a reschedule is moving one.
-- Raises 'booking_not_found', 'booking_not_confirmed', 'counselor_unavailable'. Overlaps and the
-- 15-minute gap surface as exclusion_violation from the bookings constraint.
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

  -- re-read under a row lock: the booking may have been cancelled since the first read
  select * into v_booking from public.bookings where id = p_booking and student_id = p_student for update;
  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_confirmed';
  end if;

  update public.bookings set start_time = p_start, end_time = p_end
  where id = p_booking
  returning * into v_booking;

  return v_booking;
end;
$$;

revoke execute on function public.reschedule_booking_row(uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.reschedule_booking_row(uuid, uuid, timestamptz, timestamptz) to service_role;
