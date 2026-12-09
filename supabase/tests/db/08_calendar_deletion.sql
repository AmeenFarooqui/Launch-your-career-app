-- A counselor deleting an event by hand: finding bookings to check, and cancelling safely.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's2@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c2@example.com');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000000c1', true, true),
  ('00000000-0000-0000-0000-0000000000c2', true, true);

do $$
declare
  s1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  s2 constant uuid := '00000000-0000-0000-0000-0000000000a2'; -- a second student keeps each under the cap of 3
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  c2 constant uuid := '00000000-0000-0000-0000-0000000000c2';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  good public.bookings;
  nolink public.bookings;
  pending public.bookings;
  later public.bookings;
  n integer;
  lease uuid;
  r boolean;
begin
  -- a booking that is confirmed, in sync, has its link, and is upcoming: the only kind worth checking
  good := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/g', 'e-good');
  -- not eligible: still has no link / is pending / is already cancelled / is in the past
  nolink := public.reserve_booking(s2, c2, base, base + interval '30 minutes', null, 'e-nolink');
  pending := public.reserve_booking(s2, c2, base + interval '2 hours', base + interval '2 hours 30 minutes', 'https://meet.example/p', 'e-pending');
  update public.bookings set sync_status = 'pending', sync_next_at = now() where id = pending.id;
  insert into public.bookings (student_id, counselor_id, start_time, end_time, meet_link, google_event_id, status, sync_status)
    values (s1, c1, base + interval '1 day', base + interval '1 day 30 minutes', 'https://meet.example/x', 'e-cancelled', 'cancelled', 'synced');
  insert into public.bookings (student_id, counselor_id, start_time, end_time, meet_link, google_event_id, status, sync_status)
    values (s1, c1, now() - interval '2 days', now() - interval '2 days' + interval '30 minutes', 'https://meet.example/y', 'e-past', 'confirmed', 'synced');
  later := public.reserve_booking(s1, c1, base + interval '3 days', base + interval '3 days 30 minutes', 'https://meet.example/l', 'e-later');

  -- ---- claim_bookings_to_verify ----
  select count(*) into n from public.claim_bookings_to_verify(10);
  assert n = 2, format('only the two eligible bookings are claimed, got %s', n);
  assert (select count(*) from public.bookings where calendar_checked_at is not null) = 2, 'claimed bookings are stamped as checked';
  assert (select calendar_checked_at from public.bookings where id = good.id) is not null, 'the eligible one is stamped';
  assert (select calendar_checked_at from public.bookings where id = nolink.id) is null, 'a booking without a link is not checked';
  assert (select calendar_checked_at from public.bookings where id = pending.id) is null, 'a pending booking is not checked';

  select count(*) into n from public.claim_bookings_to_verify(10);
  assert n = 0, 'a booking checked a moment ago is not claimed again';

  update public.bookings set calendar_checked_at = now() - interval '2 hours' where id = good.id;
  select count(*) into n from public.claim_bookings_to_verify(10);
  assert n = 1, 'it becomes due again after an hour';

  update public.bookings set calendar_checked_at = null where id in (good.id, later.id);
  select count(*) into n from public.claim_bookings_to_verify(1);
  assert n = 1, 'the limit is respected';

  -- a booking whose lease is held (a writer is mid-change) is left alone
  update public.bookings set calendar_checked_at = null where id = good.id;
  lease := public.acquire_sync_lease(good.id, 60);
  assert not exists (select 1 from public.claim_bookings_to_verify(10) where id = good.id), 'a leased booking is not claimed';
  perform public.release_sync_lease(good.id, lease);

  -- ---- mark_booking_cancelled_by_calendar ----
  r := public.mark_booking_cancelled_by_calendar(good.id, null);
  assert r = false, 'no lease id: refused';
  lease := public.acquire_sync_lease(good.id, 60);
  r := public.mark_booking_cancelled_by_calendar(good.id, gen_random_uuid());
  assert r = false, 'someone else''s lease id: refused';
  assert (select status from public.bookings where id = good.id) = 'confirmed', 'a refused call changes nothing';

  r := public.mark_booking_cancelled_by_calendar(good.id, lease);
  assert r = true, 'the lease holder can cancel';
  assert (select status from public.bookings where id = good.id) = 'cancelled', 'booking cancelled';
  assert (select cancel_reason from public.bookings where id = good.id) = 'calendar_event_deleted', 'the reason is recorded';
  assert (select sync_status from public.bookings where id = good.id) = 'synced', 'nothing is left to sync: the event is already gone';
  assert (select sync_lease_id from public.bookings where id = good.id) is null, 'lease released';

  -- already cancelled: nothing more to do
  lease := public.acquire_sync_lease(good.id, 60);
  assert public.mark_booking_cancelled_by_calendar(good.id, lease) = false, 'an already-cancelled booking is not touched again';
  perform public.release_sync_lease(good.id, lease);

  -- works for a pending booking too (its event turned out to be deleted)
  lease := public.acquire_sync_lease(pending.id, 60);
  assert public.mark_booking_cancelled_by_calendar(pending.id, lease) = true, 'a pending booking can be cancelled this way';
  assert (select sync_status from public.bookings where id = pending.id) = 'synced', 'and no retry is left queued';

  -- the slot is free again, and the student's cap is not eaten by a cancelled booking
  perform public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/again', 'e-again');

  -- ---- permissions ----
  assert not has_function_privilege('authenticated', 'public.claim_bookings_to_verify(integer)', 'execute'), 'claim: authenticated blocked';
  assert not has_function_privilege('anon', 'public.mark_booking_cancelled_by_calendar(uuid,uuid)', 'execute'), 'cancel: anon blocked';
  assert has_function_privilege('service_role', 'public.claim_bookings_to_verify(integer)', 'execute'), 'claim: service_role allowed';
  assert has_function_privilege('service_role', 'public.mark_booking_cancelled_by_calendar(uuid,uuid)', 'execute'), 'cancel: service_role allowed';
end $$;

rollback;
