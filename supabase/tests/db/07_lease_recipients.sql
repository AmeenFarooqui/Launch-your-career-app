-- Per-booking Google write lease (with an owner), reservation-bound recipients, link replacement.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com');
insert into public.counselors (id, approved, calendar_connected) values ('00000000-0000-0000-0000-0000000000c1', true, true);
update public.profiles set email = 'student@example.com', guardian_email = 'guardian@example.com'
  where id = '00000000-0000-0000-0000-0000000000a1';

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
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  b public.bookings;
  r boolean;
  n integer;
  lease_a uuid;
  lease_b uuid;
begin
  b := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/x', 'e1');

  -- ---- recipients are frozen at reservation time, and new ones are confirmed ----
  assert (select student_email from public.booking_recipients where booking_id = b.id) = 'student@example.com', 'student address stored';
  assert (select guardian_email from public.booking_recipients where booking_id = b.id) = 'guardian@example.com', 'guardian address stored';
  assert (select confirmed from public.booking_recipients where booking_id = b.id) = true, 'recipients of a new booking are confirmed';
  update public.profiles set email = 'changed@example.com', guardian_email = 'stranger@example.com' where id = s1;
  assert (select student_email from public.booking_recipients where booking_id = b.id) = 'student@example.com', 'a later profile edit does not change the recipients';
  assert (select guardian_email from public.booking_recipients where booking_id = b.id) = 'guardian@example.com', 'nor the guardian';
  assert not has_table_privilege('authenticated', 'public.booking_recipients', 'select'), 'authenticated cannot read recipients';
  assert not has_table_privilege('anon', 'public.booking_recipients', 'select'), 'anon cannot read recipients';

  -- ---- the lease has an OWNER ----
  lease_a := public.acquire_sync_lease(b.id, 60);
  assert lease_a is not null, 'first writer gets a lease id';
  assert public.acquire_sync_lease(b.id, 60) is null, 'second writer is refused while it is held';

  -- A stalls; its lease expires; B takes over
  update public.bookings set sync_lease_until = now() - interval '1 second' where id = b.id;
  lease_b := public.acquire_sync_lease(b.id, 60);
  assert lease_b is not null and lease_b <> lease_a, 'B gets a different lease id after A expired';

  -- A wakes up and tries to release / acknowledge: that must not disturb B
  perform public.release_sync_lease(b.id, lease_a);
  assert (select sync_lease_until from public.bookings where id = b.id) > now(), 'A releasing with its old id leaves B''s lease in place';
  assert public.acquire_sync_lease(b.id, 60) is null, 'so a third writer is still kept out';
  r := public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed', 'https://meet.example/hijack', lease_a);
  assert r = false, 'A, whose lease was taken over, can no longer acknowledge';
  assert (select meet_link from public.bookings where id = b.id) = 'https://meet.example/x', 'and cannot replace the Meet link';
  assert (select sync_lease_until from public.bookings where id = b.id) > now(), 'B''s lease is untouched';
  assert public.acquire_sync_lease(b.id, 60) is null, 'still held by B';

  -- B releasing with its own id frees it
  perform public.release_sync_lease(b.id, lease_b);
  lease_a := public.acquire_sync_lease(b.id, 60);
  assert lease_a is not null, 'free after the owner releases';
  perform public.release_sync_lease(b.id, lease_a);

  -- a caller with NO lease id is rejected, even when the stored lease has expired but still names an owner
  lease_a := public.acquire_sync_lease(b.id, 60);
  update public.bookings set sync_lease_until = now() - interval '1 second' where id = b.id;
  r := public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed', null, null);
  assert r = false, 'an acknowledgement without a lease id is rejected';
  perform public.release_sync_lease(b.id, lease_a);

  -- an expired lease that NOBODY took over may still be used to acknowledge
  lease_a := public.acquire_sync_lease(b.id, 60);
  update public.bookings set sync_lease_until = now() - interval '1 second' where id = b.id;
  r := public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed', null, lease_a);
  assert r = true, 'the owner of an expired but untaken lease can still acknowledge';

  -- the worker does not claim a leased row
  update public.bookings set sync_status = 'pending', sync_attempts = 0, sync_next_at = now() where id = b.id;
  lease_a := public.acquire_sync_lease(b.id, 60);
  select count(*) into n from public.claim_pending_syncs(10);
  assert n = 0, 'leased booking is not claimed';
  perform public.release_sync_lease(b.id, lease_a);
  select count(*) into n from public.claim_pending_syncs(10);
  assert n = 1, 'unleased due booking is claimed';

  -- ---- acknowledging clears the OWNER's lease, on success and on a stale mismatch ----
  update public.bookings set sync_next_at = now() where id = b.id;
  lease_a := public.acquire_sync_lease(b.id, 60);
  r := public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed', null, lease_a);
  assert r = true and (select sync_lease_until from public.bookings where id = b.id) is null, 'success clears the owner''s lease';

  lease_a := public.acquire_sync_lease(b.id, 60);
  r := public.mark_booking_synced(b.id, b.start_time + interval '1 day', b.end_time + interval '1 day', 'confirmed', null, lease_a);
  assert r = false, 'stale acknowledgement rejected';
  assert (select sync_lease_until from public.bookings where id = b.id) is null, 'mismatch clears the owner''s lease';
  assert (select sync_status from public.bookings where id = b.id) = 'pending', 'and re-queues the booking';

  -- ---- a newly learned Meet link replaces an old one (the event was recreated) ----
  perform pg_temp.ack(b.id, b.start_time, b.end_time, 'confirmed', 'https://meet.example/new');
  assert (select meet_link from public.bookings where id = b.id) = 'https://meet.example/new', 'new link replaces the old one';
  perform pg_temp.ack(b.id, b.start_time, b.end_time, 'confirmed');
  assert (select meet_link from public.bookings where id = b.id) = 'https://meet.example/new', 'no link supplied keeps the stored one';

  -- ---- permissions ----
  assert not has_function_privilege('authenticated', 'public.acquire_sync_lease(uuid,integer)', 'execute'), 'lease: authenticated blocked';
  assert not has_function_privilege('anon', 'public.release_sync_lease(uuid,uuid)', 'execute'), 'release: anon blocked';
  assert has_function_privilege('service_role', 'public.acquire_sync_lease(uuid,integer)', 'execute'), 'lease: service_role allowed';
  assert has_function_privilege('service_role', 'public.release_sync_lease(uuid,uuid)', 'execute'), 'release: service_role allowed';
end $$;

rollback;
