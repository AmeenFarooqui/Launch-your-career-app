-- reserve_booking: the cap of 3 upcoming sessions and the approval check, enforced atomically.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's2@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c2@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c3@example.com'),
  ('00000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c4@example.com'),
  ('00000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c5@example.com');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000000c1', true, true),
  ('00000000-0000-0000-0000-0000000000c2', true, true),
  ('00000000-0000-0000-0000-0000000000c3', true, true),
  ('00000000-0000-0000-0000-0000000000c4', false, true),   -- not approved
  ('00000000-0000-0000-0000-0000000000c5', true, false);   -- calendar not connected

-- returns the error message raised by reserve_booking, or 'ok'
create function pg_temp.try_reserve(p_student uuid, p_counselor uuid, p_start timestamptz) returns text language plpgsql as $$
begin
  perform public.reserve_booking(p_student, p_counselor, p_start, p_start + interval '30 minutes', 'https://meet.example/x', 'evt');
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
  c2 constant uuid := '00000000-0000-0000-0000-0000000000c2';
  c3 constant uuid := '00000000-0000-0000-0000-0000000000c3';
  c4 constant uuid := '00000000-0000-0000-0000-0000000000c4';
  c5 constant uuid := '00000000-0000-0000-0000-0000000000c5';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  b public.bookings;
begin
  -- a normal reservation returns the stored row
  b := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/x', 'evt-1');
  assert b.id is not null and b.status = 'confirmed' and b.student_id = s1 and b.google_event_id = 'evt-1', 'row returned';

  -- cap: second and third are fine, the fourth is refused
  assert pg_temp.try_reserve(s1, c2, base) = 'ok', 'second booking';
  assert pg_temp.try_reserve(s1, c3, base) = 'ok', 'third booking';
  assert pg_temp.try_reserve(s1, c1, base + interval '2 days') = 'student_cap', 'fourth upcoming booking must hit the cap';

  -- the cap is per student
  assert pg_temp.try_reserve(s2, c1, base + interval '2 days') = 'ok', 'another student is not capped';

  -- cancelled and past bookings do not count against the cap
  update public.bookings set status = 'cancelled' where student_id = s1 and counselor_id = c3;
  assert pg_temp.try_reserve(s1, c1, base + interval '3 days') = 'ok', 'cancelling frees a slot under the cap';
  insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id)
    values (s2, c2, now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'old');
  update public.bookings set status = 'cancelled' where student_id = s2;
  insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id)
    values (s2, c2, now() - interval '5 days', now() - interval '5 days' + interval '30 minutes', 'old2');
  assert pg_temp.try_reserve(s2, c3, base) = 'ok', 'past bookings do not count';
  assert pg_temp.try_reserve(s2, c3, base + interval '1 day') = 'ok', 'past bookings do not count (2)';

  -- counselor must be approved AND connected
  assert pg_temp.try_reserve(s2, c4, base + interval '4 days') = 'counselor_unavailable', 'unapproved counselor refused';
  assert pg_temp.try_reserve(s2, c5, base + interval '4 days') = 'counselor_unavailable', 'disconnected counselor refused';
  assert pg_temp.try_reserve(s2, '00000000-0000-0000-0000-00000000ffff', base) = 'counselor_unavailable', 'unknown counselor refused';

  -- overlap / buffer errors still come from the exclusion constraint
  assert pg_temp.try_reserve(s2, c1, base) = 'exclusion', 'overlap with c1 booking at base';

  -- only the service role may call it
  assert not has_function_privilege('anon', 'public.reserve_booking(uuid,uuid,timestamptz,timestamptz,text,text,text)', 'execute'), 'anon blocked';
  assert not has_function_privilege('authenticated', 'public.reserve_booking(uuid,uuid,timestamptz,timestamptz,text,text,text)', 'execute'), 'authenticated blocked';
  assert has_function_privilege('service_role', 'public.reserve_booking(uuid,uuid,timestamptz,timestamptz,text,text,text)', 'execute'), 'service_role allowed';
end $$;

rollback;
