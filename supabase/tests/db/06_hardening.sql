-- Hardening: link-aware acknowledgement, atomic deactivation, and requeueing exhausted syncs.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c2@example.com');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000000c1', true, true),
  ('00000000-0000-0000-0000-0000000000c2', true, true);

-- Acknowledges as whoever holds (or just took) the lease; for tests that are not about lease ownership.
create function pg_temp.ack(p_booking uuid, p_start timestamptz, p_end timestamptz, p_status text, p_link text default null)
returns boolean language plpgsql as $$
declare l uuid;
begin
  l := public.acquire_sync_lease(p_booking, 60);
  if l is null then select sync_lease_id into l from public.bookings where id = p_booking; end if;
  return public.mark_booking_synced(p_booking, p_start, p_end, p_status, p_link, l);
end $$;
do $$
declare
  s1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  c2 constant uuid := '00000000-0000-0000-0000-0000000000c2';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  nolink public.bookings;
  n integer;
  r boolean;
begin
  -- ---- a confirmed booking is only "synced" once it has a Meet link ----
  nolink := public.reserve_booking(s1, c1, base, base + interval '30 minutes', null, 'evt-nolink');
  r := pg_temp.ack(nolink.id, nolink.start_time, nolink.end_time, 'confirmed');
  assert r = false, 'cannot be marked synced while the Meet link is missing';
  assert (select sync_status from public.bookings where id = nolink.id) = 'pending', 'still pending without a link';

  r := pg_temp.ack(nolink.id, nolink.start_time, nolink.end_time, 'confirmed', 'https://meet.example/abc');
  assert r = true, 'synced once the link is supplied';
  assert (select meet_link from public.bookings where id = nolink.id) = 'https://meet.example/abc', 'link stored in the same step';
  assert (select sync_status from public.bookings where id = nolink.id) = 'synced', 'synced';

  -- not supplying a link keeps the stored one
  perform pg_temp.ack(nolink.id, nolink.start_time, nolink.end_time, 'confirmed');
  assert (select meet_link from public.bookings where id = nolink.id) = 'https://meet.example/abc', 'existing link kept when none is supplied';

  -- ---- deactivate_counselor_row: one transaction for approval + every upcoming booking ----
  perform public.reserve_booking(s1, c1, base + interval '1 day', base + interval '1 day 30 minutes', 'm', 'c1-b');
  perform public.reserve_booking(s1, c2, base + interval '2 days', base + interval '2 days 30 minutes', 'm', 'c2-a');
  insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id, status)
    values (s1, c1, now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'c1-past', 'confirmed');
  insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id, status)
    values (s1, c1, base + interval '3 days', base + interval '3 days 30 minutes', 'c1-already', 'cancelled');

  select count(*) into n from public.deactivate_counselor_row(c1);
  assert n = 2, format('two upcoming confirmed bookings should be cancelled, got %s', n);
  assert (select approved from public.counselors where id = c1) = false, 'approval revoked';
  assert (select count(*) from public.bookings where counselor_id = c1 and status = 'confirmed' and start_time > now()) = 0, 'nothing upcoming left confirmed';
  assert (select bool_and(sync_status = 'pending' and sync_next_at <= now()) from public.bookings where counselor_id = c1 and google_event_id in ('evt-nolink', 'c1-b')), 'cancelled bookings are queued for Google';
  assert (select status from public.bookings where google_event_id = 'c1-past') = 'confirmed', 'past booking untouched';
  assert (select approved from public.counselors where id = c2) = true, 'other counselor untouched';
  assert (select status from public.bookings where google_event_id = 'c2-a') = 'confirmed', 'other counselor booking untouched';

  select count(*) into n from public.deactivate_counselor_row(c1);
  assert n = 2, 'a repeat call cancels nothing new and returns the same bookings, still waiting for Google';
  assert (select count(*) from public.bookings where counselor_id = c1 and status = 'cancelled') = 3, 'no other booking was touched';

  begin
    perform public.deactivate_counselor_row('00000000-0000-0000-0000-00000000ffff');
    raise exception 'unknown counselor should have failed';
  exception when others then
    assert sqlerrm = 'counselor_not_found', 'unknown counselor raises counselor_not_found';
  end;

  -- ---- requeue_failed_syncs ----
  update public.bookings set sync_status = 'pending', sync_attempts = 10, sync_next_at = now() + interval '1 hour', sync_error = 'boom'
    where google_event_id = 'c2-a';
  n := public.requeue_failed_syncs();
  assert n = 1, format('one exhausted booking requeued, got %s', n);
  assert (select sync_attempts from public.bookings where google_event_id = 'c2-a') = 0, 'attempts reset';
  assert (select sync_next_at from public.bookings where google_event_id = 'c2-a') <= now(), 'due now';

  -- ---- permissions ----
  assert not has_function_privilege('authenticated', 'public.deactivate_counselor_row(uuid)', 'execute'), 'deactivate: authenticated blocked';
  assert not has_function_privilege('anon', 'public.requeue_failed_syncs()', 'execute'), 'requeue: anon blocked';
  assert has_function_privilege('service_role', 'public.deactivate_counselor_row(uuid)', 'execute'), 'deactivate: service_role allowed';
  assert has_function_privilege('service_role', 'public.requeue_failed_syncs()', 'execute'), 'requeue: service_role allowed';
end $$;

rollback;
