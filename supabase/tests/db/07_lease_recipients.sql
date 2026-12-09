-- Per-booking Google write lease, reservation-bound recipients, and link replacement.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com');
insert into public.counselors (id, approved, calendar_connected) values ('00000000-0000-0000-0000-0000000000c1', true, true);
update public.profiles set email = 'student@example.com', guardian_email = 'guardian@example.com'
  where id = '00000000-0000-0000-0000-0000000000a1';

do $$
declare
  s1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  b public.bookings;
  r boolean;
  n integer;
begin
  b := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/x', 'e1');

  -- ---- recipients are frozen at reservation time ----
  assert (select student_email from public.booking_recipients where booking_id = b.id) = 'student@example.com', 'student address stored';
  assert (select guardian_email from public.booking_recipients where booking_id = b.id) = 'guardian@example.com', 'guardian address stored';
  update public.profiles set email = 'changed@example.com', guardian_email = 'stranger@example.com' where id = s1;
  assert (select student_email from public.booking_recipients where booking_id = b.id) = 'student@example.com', 'a later profile edit does not change the recipients';
  assert (select guardian_email from public.booking_recipients where booking_id = b.id) = 'guardian@example.com', 'nor the guardian';

  -- clients cannot read them (no policy; ordinary roles have no privileges)
  assert not has_table_privilege('authenticated', 'public.booking_recipients', 'select'), 'authenticated cannot read recipients';
  assert not has_table_privilege('anon', 'public.booking_recipients', 'select'), 'anon cannot read recipients';

  -- ---- lease: one writer at a time ----
  assert public.acquire_sync_lease(b.id, 60) = true, 'first writer gets the lease';
  assert public.acquire_sync_lease(b.id, 60) = false, 'second writer is refused while it is held';
  perform public.release_sync_lease(b.id);
  assert public.acquire_sync_lease(b.id, 60) = true, 'free again after release';
  update public.bookings set sync_lease_until = now() - interval '1 second' where id = b.id;
  assert public.acquire_sync_lease(b.id, 60) = true, 'an expired lease can be taken over';

  -- the worker does not claim a leased row
  update public.bookings set sync_status = 'pending', sync_attempts = 0, sync_next_at = now() where id = b.id;
  select count(*) into n from public.claim_pending_syncs(10);
  assert n = 0, 'leased booking is not claimed';
  perform public.release_sync_lease(b.id);
  select count(*) into n from public.claim_pending_syncs(10);
  assert n = 1, 'unleased due booking is claimed';

  -- ---- acknowledging clears the lease, on success and on a stale mismatch ----
  update public.bookings set sync_next_at = now() where id = b.id;
  perform public.acquire_sync_lease(b.id, 60);
  r := public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed');
  assert r = true and (select sync_lease_until from public.bookings where id = b.id) is null, 'success clears the lease';

  perform public.acquire_sync_lease(b.id, 60);
  r := public.mark_booking_synced(b.id, b.start_time + interval '1 day', b.end_time + interval '1 day', 'confirmed');
  assert r = false, 'stale acknowledgement rejected';
  assert (select sync_lease_until from public.bookings where id = b.id) is null, 'mismatch also clears the lease';
  assert (select sync_status from public.bookings where id = b.id) = 'pending', 'and re-queues the booking';

  -- ---- a newly learned Meet link replaces an old one (the event was recreated) ----
  perform public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed', 'https://meet.example/new');
  assert (select meet_link from public.bookings where id = b.id) = 'https://meet.example/new', 'new link replaces the old one';
  perform public.mark_booking_synced(b.id, b.start_time, b.end_time, 'confirmed');
  assert (select meet_link from public.bookings where id = b.id) = 'https://meet.example/new', 'no link supplied keeps the stored one';

  -- ---- permissions ----
  assert not has_function_privilege('authenticated', 'public.acquire_sync_lease(uuid,integer)', 'execute'), 'lease: authenticated blocked';
  assert not has_function_privilege('anon', 'public.release_sync_lease(uuid)', 'execute'), 'release: anon blocked';
  assert has_function_privilege('service_role', 'public.acquire_sync_lease(uuid,integer)', 'execute'), 'lease: service_role allowed';
  assert has_function_privilege('service_role', 'public.release_sync_lease(uuid)', 'execute'), 'release: service_role allowed';
end $$;

rollback;
