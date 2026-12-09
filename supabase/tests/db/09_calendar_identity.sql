-- A booking remembers WHICH Google calendar its invite lives on, and whether the invite was ever created.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's1@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c2@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c3@example.com');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000000c1', true, true),
  ('00000000-0000-0000-0000-0000000000c2', true, true),
  ('00000000-0000-0000-0000-0000000000c3', true, true);
insert into public.counselor_tokens (counselor_id, refresh_token, calendar_id) values
  ('00000000-0000-0000-0000-0000000000c1', 'tok1', 'google-account-1'),
  ('00000000-0000-0000-0000-0000000000c2', 'tok2', null);
-- c3 has no token row at all

do $$
declare
  s1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  c2 constant uuid := '00000000-0000-0000-0000-0000000000c2';
  c3 constant uuid := '00000000-0000-0000-0000-0000000000c3';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  b1 public.bookings;
  b2 public.bookings;
  b3 public.bookings;
  lease uuid;
  first_stamp timestamptz;
begin
  b1 := public.reserve_booking(s1, c1, base, base + interval '30 minutes', 'https://meet.example/1', 'e1');
  b2 := public.reserve_booking(s1, c2, base, base + interval '30 minutes', 'https://meet.example/2', 'e2');
  b3 := public.reserve_booking(s1, c3, base, base + interval '30 minutes', 'https://meet.example/3', 'e3');

  -- the calendar identity is captured at reservation time
  assert b1.calendar_id = 'google-account-1', 'booking remembers the counselor''s Google account';
  assert (select calendar_id from public.bookings where id = b2.id) is null, 'unknown identity stays unknown';
  assert (select calendar_id from public.bookings where id = b3.id) is null, 'no token row: unknown';

  -- the counselor reconnects a DIFFERENT Google account: existing bookings keep theirs
  update public.counselor_tokens set calendar_id = 'google-account-2' where counselor_id = c1;
  assert (select calendar_id from public.bookings where id = b1.id) = 'google-account-1', 'the booking keeps the ORIGINAL identity';
  assert to_regprocedure('public.calendar_is_bound(uuid)') is null, 'the token-row comparison is gone';

  -- invite_created_at: only set once the invite is actually confirmed
  assert b1.invite_created_at is null, 'a fresh reservation has no confirmed invite yet';
  assert public.confirm_invite_created(b1.id, null) = false, 'no lease id: refused';
  assert public.confirm_invite_created(b1.id, gen_random_uuid()) = false, 'wrong lease id: refused';
  lease := public.acquire_sync_lease(b1.id, 60);
  assert public.confirm_invite_created(b1.id, lease, 'google-account-3') = true, 'the lease holder can confirm';
  first_stamp := (select invite_created_at from public.bookings where id = b1.id);
  assert first_stamp is not null, 'stamped';
  assert (select calendar_id from public.bookings where id = b1.id) = 'google-account-3', 'the account that CREATED the invite is recorded';
  assert public.confirm_invite_created(b1.id, lease, 'google-account-4') = true, 'confirming again is harmless';
  assert (select invite_created_at from public.bookings where id = b1.id) = first_stamp, 'the original time is kept';
  assert (select calendar_id from public.bookings where id = b1.id) = 'google-account-3', 'and the original account';
  perform public.release_sync_lease(b1.id, lease);
  lease := public.acquire_sync_lease(b3.id, 60);
  assert public.confirm_invite_created(b3.id, lease) = true, 'the account argument is optional';
  assert (select calendar_id from public.bookings where id = b3.id) is null, 'an unknown account changes nothing';
  perform public.release_sync_lease(b3.id, lease);

  -- a successful confirmed acknowledgement also proves the invite exists
  lease := public.acquire_sync_lease(b2.id, 60);
  perform public.mark_booking_synced(b2.id, b2.start_time, b2.end_time, 'confirmed', null, lease);
  assert (select invite_created_at from public.bookings where id = b2.id) is not null, 'a synced confirmed booking has a created invite';

  -- permissions
  assert not has_function_privilege('anon', 'public.confirm_invite_created(uuid,uuid,text)', 'execute'), 'confirm: anon blocked';
  assert not has_function_privilege('authenticated', 'public.confirm_invite_created(uuid,uuid,text)', 'execute'), 'confirm: authenticated blocked';
  assert has_function_privilege('service_role', 'public.confirm_invite_created(uuid,uuid,text)', 'execute'), 'confirm: service_role allowed';
end $$;

rollback;