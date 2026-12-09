-- Calendar sync queue: bookings remember when Google still has to be told about a change.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com');
insert into public.counselors (id, approved, calendar_connected) values ('00000000-0000-0000-0000-0000000000c1', true, true);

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
  moved1 public.bookings;
  moved2 public.bookings;
  claimed int;
  r boolean;
begin
  -- a new booking with a Meet link is already in sync; one without a link still has work to do
  b := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/x', 'e1');
  assert b.sync_status = 'synced' and b.sync_attempts = 0, 'booking with a link starts synced';
  b := public.reserve_booking(s1, c1, base + interval '2 hours', base + interval '2 hours 30 minutes', null, 'e2');
  assert b.sync_status = 'pending', 'booking without a link starts pending';
  -- the request that is creating the calendar event gets a grace period before the worker looks at it
  assert b.sync_next_at > now() + interval '1 minute', 'new pending booking is not claimable immediately';
  select * into b from public.bookings where google_event_id = 'e1';

  -- a reschedule marks the booking pending so a Google failure can be retried
  moved1 := public.reschedule_booking_row(b.id, s1, base + interval '1 day', base + interval '1 day 30 minutes');
  assert moved1.sync_status = 'pending' and moved1.sync_attempts = 0, 'reschedule marks pending';

  -- a second reschedule happens before the first sync finishes
  moved2 := public.reschedule_booking_row(b.id, s1, base + interval '2 days', base + interval '2 days 30 minutes');

  -- the finished sync of the OLDER change must not clear the newer one
  r := pg_temp.ack(b.id, moved1.start_time, moved1.end_time, 'confirmed');
  assert r = false, 'stale sync is ignored';
  assert (select sync_status from public.bookings where id = b.id) = 'pending', 'still pending after stale sync';
  r := pg_temp.ack(b.id, moved2.start_time, moved2.end_time, 'confirmed');
  assert r = true, 'current sync is accepted';
  assert (select sync_status from public.bookings where id = b.id) = 'synced', 'synced after current sync';

  -- a LATE acknowledgement for the older change (its Google write landed after the newer one) means
  -- Google may now hold the old time: the booking must go back to pending so the worker repairs it
  r := pg_temp.ack(b.id, moved1.start_time, moved1.end_time, 'confirmed');
  assert r = false, 'late old acknowledgement is rejected';
  assert (select sync_status from public.bookings where id = b.id) = 'pending', 'and the booking is re-queued';
  assert (select sync_next_at from public.bookings where id = b.id) <= now(), 'and is due immediately';
  perform pg_temp.ack(b.id, moved2.start_time, moved2.end_time, 'confirmed');

  -- cancelling then syncing the deletion
  update public.bookings set status = 'cancelled', sync_status = 'pending', sync_attempts = 0, sync_next_at = now() where id = b.id;
  assert pg_temp.ack(b.id, moved2.start_time, moved2.end_time, 'confirmed') = false, 'a stale "confirmed" sync cannot clear a cancel';
  assert pg_temp.ack(b.id, moved2.start_time, moved2.end_time, 'cancelled') = true, 'cancel sync accepted';

  -- claiming: due rows are returned once, then pushed into the future with a backoff
  update public.bookings set sync_next_at = now() where google_event_id = 'e2';
  select count(*) into claimed from public.claim_pending_syncs(10);
  assert claimed = 1, format('exactly the no-link booking is due, got %s', claimed);
  select count(*) into claimed from public.claim_pending_syncs(10);
  assert claimed = 0, 'a claimed row is not handed out again straight away';
  assert (select sync_attempts from public.bookings where google_event_id = 'e2') = 1, 'attempt counted';
  assert (select sync_next_at from public.bookings where google_event_id = 'e2') > now() + interval '30 seconds', 'backoff applied';

  -- after 10 failed attempts the row is left alone
  update public.bookings set sync_attempts = 10, sync_next_at = now() - interval '1 minute' where google_event_id = 'e2';
  select count(*) into claimed from public.claim_pending_syncs(10);
  assert claimed = 0, 'rows past the attempt limit are not claimed';

  -- only the service role may use these
  assert not has_function_privilege('authenticated', 'public.claim_pending_syncs(integer)', 'execute'), 'claim: authenticated blocked';
  assert not has_function_privilege('anon', 'public.mark_booking_synced(uuid,timestamptz,timestamptz,text,text,uuid)', 'execute'), 'mark: anon blocked';
  assert has_function_privilege('service_role', 'public.claim_pending_syncs(integer)', 'execute'), 'claim: service_role allowed';
  assert has_function_privilege('service_role', 'public.mark_booking_synced(uuid,timestamptz,timestamptz,text,text,uuid)', 'execute'), 'mark: service_role allowed';
end $$;

rollback;
