-- reschedule_booking_row: moves a booking under the same counselor lock, with ownership and status checks.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's2@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com');
insert into public.counselors (id, approved, calendar_connected) values ('00000000-0000-0000-0000-0000000000c1', true, true);

create function pg_temp.try_move(p_booking uuid, p_student uuid, p_start timestamptz, p_minutes int) returns text language plpgsql as $$
begin
  perform public.reschedule_booking_row(p_booking, p_student, p_start, p_start + make_interval(mins => p_minutes));
  return 'ok';
exception
  when exclusion_violation then return 'exclusion';
  when others then return sqlerrm;
end $$;

do $$
declare
  s1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  s2 constant uuid := '00000000-0000-0000-0000-0000000000a2';
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  mine public.bookings;
  other public.bookings;
  moved public.bookings;
begin
  mine  := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'm', 'e1');
  other := public.reserve_booking(s2, c1, base + interval '2 hours', base + interval '2 hours 30 minutes', 'm', 'e2');

  -- happy path, including a longer duration; the row is returned updated
  moved := public.reschedule_booking_row(mine.id, s1, base + interval '1 day', base + interval '1 day 60 minutes');
  assert moved.start_time = base + interval '1 day' and moved.end_time = base + interval '1 day 60 minutes', 'times updated';

  -- shifting a booking by less than its own length is not blocked by itself
  assert pg_temp.try_move(mine.id, s1, base + interval '1 day 15 minutes', 60) = 'ok', 'a booking does not conflict with itself';

  -- someone else's booking, unknown booking
  assert pg_temp.try_move(other.id, s1, base + interval '3 days', 30) = 'booking_not_found', 'not your booking';
  assert pg_temp.try_move('00000000-0000-0000-0000-00000000ffff', s1, base, 30) = 'booking_not_found', 'unknown booking';

  -- the 15-minute gap and overlaps are enforced on reschedule too
  assert pg_temp.try_move(mine.id, s1, base + interval '2 hours 40 minutes', 30) = 'exclusion', 'inside the gap after the other booking';
  assert pg_temp.try_move(mine.id, s1, base + interval '2 hours', 30) = 'exclusion', 'on top of the other booking';
  assert pg_temp.try_move(mine.id, s1, base + interval '2 hours 45 minutes', 30) = 'ok', 'exactly 15 minutes after is fine';

  -- cancelled bookings cannot be moved
  update public.bookings set status = 'cancelled' where id = mine.id;
  assert pg_temp.try_move(mine.id, s1, base + interval '5 days', 30) = 'booking_not_confirmed', 'cancelled booking';

  -- a deactivated counselor cannot take a reschedule
  update public.counselors set approved = false where id = c1;
  assert pg_temp.try_move(other.id, s2, base + interval '6 days', 30) = 'counselor_unavailable', 'unapproved counselor';

  assert not has_function_privilege('anon', 'public.reschedule_booking_row(uuid,uuid,timestamptz,timestamptz)', 'execute'), 'anon blocked';
  assert not has_function_privilege('authenticated', 'public.reschedule_booking_row(uuid,uuid,timestamptz,timestamptz)', 'execute'), 'authenticated blocked';
  assert has_function_privilege('service_role', 'public.reschedule_booking_row(uuid,uuid,timestamptz,timestamptz)', 'execute'), 'service_role allowed';
end $$;

rollback;
