-- Revoking approval cancels upcoming bookings in the same change, and a reapproved counselor's new
-- bookings are never touched by an old revocation. reserve_booking records the creating account.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000010a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's10@example.com'),
  ('00000000-0000-0000-0000-0000000010c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c10@example.com');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000010c1', true, true);
insert into public.counselor_tokens (counselor_id, refresh_token, calendar_id) values
  ('00000000-0000-0000-0000-0000000010c1', 'tok', 'stored-account');

do $$
declare
  s1 constant uuid := '00000000-0000-0000-0000-0000000010a1';
  c1 constant uuid := '00000000-0000-0000-0000-0000000010c1';
  base timestamptz := date_trunc('day', now() + interval '10 days') + interval '10 hours';
  before_b public.bookings;
  after_b public.bookings;
  n integer;
begin
  -- the creating account is recorded at reservation; without one, the stored token's account
  before_b := public.reserve_booking(s1, c1, base, base + interval '30 minutes', null, 'e-before', 'creating-account');
  assert before_b.calendar_id = 'creating-account', 'the account about to create the invite is recorded';
  assert (public.reserve_booking(s1, c1, base + interval '1 day', base + interval '1 day 30 minutes', null, 'e-fallback')).calendar_id = 'stored-account', 'fallback: stored account';

  -- revoking approval directly (dashboard / SQL) cancels upcoming bookings in the same statement
  update public.counselors set approved = false where id = c1;
  assert (select status from public.bookings where id = before_b.id) = 'cancelled', 'cancelled by the revocation itself';
  assert (select cancel_reason from public.bookings where id = before_b.id) = 'counselor_deactivated', 'with the reason';
  assert (select sync_status from public.bookings where id = before_b.id) = 'pending', 'queued for Google';

  -- reapproved, and a new booking made since
  update public.counselors set approved = true where id = c1;
  after_b := public.reserve_booking(s1, c1, base + interval '2 days', base + interval '2 days 30 minutes', null, 'e-after', 'creating-account');

  -- other updates (a stale webhook used to cause one; a profile edit; a disconnect) cancel nothing
  update public.counselors set approved = true, bio = 'x' where id = c1;
  update public.counselors set calendar_connected = false where id = c1;
  update public.counselors set calendar_connected = true where id = c1;
  assert (select status from public.bookings where id = after_b.id) = 'confirmed', 'a reapproved counselor''s new booking survives';
  assert (select approved from public.counselors where id = c1), 'still approved';

  -- an already revoked counselor revoked again changes nothing new
  update public.counselors set approved = false where id = c1;
  assert (select status from public.bookings where id = after_b.id) = 'cancelled', 'a real revocation does cancel it';
  select count(*) into n from public.deactivate_counselor_row(c1);
  assert n = 3, format('returns the three deactivation-cancelled bookings still waiting for Google, got %s', n);

  assert not has_function_privilege('authenticated', 'public.reserve_booking(uuid,uuid,timestamptz,timestamptz,text,text,text)', 'execute'), 'reserve: authenticated blocked';
  assert has_function_privilege('service_role', 'public.reserve_booking(uuid,uuid,timestamptz,timestamptz,text,text,text)', 'execute'), 'reserve: service_role allowed';
end $$;

rollback;
