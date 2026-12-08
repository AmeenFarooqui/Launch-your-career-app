-- The database must keep at least 15 minutes between one counselor's confirmed bookings.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c2@example.com'),
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000000c1', true, true),
  ('00000000-0000-0000-0000-0000000000c2', true, true);

create function pg_temp.book(p_counselor uuid, p_start timestamptz, p_minutes int, p_status text default 'confirmed')
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id, status)
  values ('00000000-0000-0000-0000-0000000000a1', p_counselor, p_start, p_start + make_interval(mins => p_minutes), 'evt', p_status)
  returning id into v_id;
  return v_id;
end $$;

-- true when the insert is rejected by the exclusion constraint
create function pg_temp.rejected(p_counselor uuid, p_start timestamptz, p_minutes int) returns boolean language plpgsql as $$
begin
  perform pg_temp.book(p_counselor, p_start, p_minutes);
  return false;
exception when exclusion_violation then
  return true;
end $$;

do $$
declare
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  c2 constant uuid := '00000000-0000-0000-0000-0000000000c2';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  a uuid; b uuid;
begin
  -- A: 10:00-10:30
  a := pg_temp.book(c1, base, 30);

  assert pg_temp.rejected(c1, base, 30), 'same slot must be rejected';
  assert pg_temp.rejected(c1, base + interval '30 minutes', 30), 'back to back (gap 0) must be rejected';
  assert pg_temp.rejected(c1, base + interval '44 minutes', 30), 'gap of 14 minutes after must be rejected';
  assert not pg_temp.rejected(c1, base + interval '45 minutes', 30), 'gap of exactly 15 minutes after must be allowed';
  -- now B holds 10:45-11:15
  assert pg_temp.rejected(c1, base + interval '80 minutes', 30), 'gap of 5 minutes after B must be rejected';

  assert pg_temp.rejected(c1, base - interval '44 minutes', 30), 'ends 14 minutes before A must be rejected';
  assert not pg_temp.rejected(c1, base - interval '45 minutes', 30), 'ends exactly 15 minutes before A must be allowed';

  -- other counselors and cancelled bookings are not in the way
  assert not pg_temp.rejected(c2, base, 30), 'a different counselor can take the same time';
  perform pg_temp.book(c1, base + interval '5 hours', 60, 'cancelled');
  assert not pg_temp.rejected(c1, base + interval '5 hours', 60), 'a cancelled booking must not block the slot';

  -- moving a booking into the buffer is rejected too (UPDATE is re-checked)
  select id into b from public.bookings where counselor_id = c1 and start_time = base + interval '45 minutes';
  begin
    update public.bookings set start_time = base + interval '40 minutes', end_time = base + interval '70 minutes' where id = b;
    raise exception 'update into the buffer should have failed';
  exception when exclusion_violation then null;
  end;
end $$;

rollback;
