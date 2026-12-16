-- Counselor portal: bucket limits, folder-scoped photo writes, the session list, text length checks,
-- and a counselor still cannot approve themselves.
begin;

insert into auth.users (id, instance_id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's11@example.com'),
  ('00000000-0000-0000-0000-0000000011c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c11@example.com'),
  ('00000000-0000-0000-0000-0000000011c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c11b@example.com');
-- a brand-new row with only an id must be accepted (save-calendar-token makes exactly this)
insert into public.counselors (id) values ('00000000-0000-0000-0000-0000000011c2');
insert into public.counselors (id, approved, calendar_connected) values
  ('00000000-0000-0000-0000-0000000011c1', false, true);
update public.profiles set name = 'Sam', email = 'secret@example.com' where id = '00000000-0000-0000-0000-0000000011a1';

-- bucket limits
do $$
declare b storage.buckets;
begin
  select * into b from storage.buckets where id = 'counselor-photos';
  assert b.public, 'public read';
  assert b.file_size_limit = 2097152, '2 MB';
  assert b.allowed_mime_types @> array['image/jpeg', 'image/png', 'image/webp'] and cardinality(b.allowed_mime_types) = 3, 'three image types';
end $$;

-- length checks
do $$
begin
  begin
    update public.counselors set name = repeat('x', 81) where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'a name over 80 characters must be refused';
  exception when check_violation then null; end;
  begin
    update public.counselors set bio = repeat('x', 501) where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'a bio over 500 characters must be refused';
  exception when check_violation then null; end;
  begin
    update public.counselors set name = '   ' where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'a blank name must be refused';
  exception when check_violation then null; end;
  update public.counselors set name = 'Pat', bio = 'Hello' where id = '00000000-0000-0000-0000-0000000011c1';
end $$;

-- photo path rule: only null or the row's own id plus one plain file name
do $$
begin
  update public.counselors set photo_url = '00000000-0000-0000-0000-0000000011c1/me.png' where id = '00000000-0000-0000-0000-0000000011c1';
  update public.counselors set photo_url = null where id = '00000000-0000-0000-0000-0000000011c1';
  begin
    update public.counselors set photo_url = 'https://evil.example/pixel.png' where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'a full web address must be refused';
  exception when check_violation then null; end;
  begin
    update public.counselors set photo_url = '00000000-0000-0000-0000-0000000011c2/me.png' where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'another counselor''s folder must be refused';
  exception when check_violation then null; end;
  begin
    update public.counselors set photo_url = '00000000-0000-0000-0000-0000000011c1/..' where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'a file name that is just dots must be refused';
  exception when check_violation then null; end;
  begin
    update public.counselors set photo_url = '00000000-0000-0000-0000-0000000011c1/../x.png' where id = '00000000-0000-0000-0000-0000000011c1';
    assert false, 'a path with a nested segment must be refused';
  exception when check_violation then null; end;
end $$;

-- bookings: one upcoming confirmed (with a meeting link), one with no link yet, one cancelled, one past, one for another counselor
insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id, status) values
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() + interval '3 days', now() + interval '3 days 30 minutes', 'e1', 'confirmed'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() + interval '6 days', now() + interval '6 days 30 minutes', 'e5', 'confirmed'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() + interval '4 days', now() + interval '4 days 30 minutes', 'e2', 'cancelled'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'e3', 'confirmed'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c2', now() + interval '5 days', now() + interval '5 days 30 minutes', 'e4', 'confirmed'),
  -- under way (started 10 minutes ago, ends in 20): must still be listed so Join stays available
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() - interval '10 minutes', now() + interval '20 minutes', 'e6', 'confirmed'),
  -- already ended (an hour ago; far enough back to clear the buffer around e6): must be gone
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() - interval '90 minutes', now() - interval '60 minutes', 'e7', 'confirmed');

update public.bookings set meet_link = 'https://meet.google.com/abc-defg-hij' where google_event_id in ('e1', 'e6');

-- a photo in counselor c2's folder, put there before we switch to c1
insert into storage.objects (bucket_id, name) values ('counselor-photos', '00000000-0000-0000-0000-0000000011c2/theirs.png');

-- act as counselor c1
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000011c1","role":"authenticated"}', true);

do $$
declare r record; n integer;
begin
  select count(*) into n from public.counselor_upcoming_sessions();
  assert n = 3, 'the caller''s two upcoming sessions plus the one under way; the one that just ended and the other counselor''s are not listed';
  assert (select s.id from public.counselor_upcoming_sessions() s limit 1) = (select id from public.bookings where google_event_id = 'e6'), 'the session under way comes first';
  select * into r from public.counselor_upcoming_sessions();
  assert r.student_name = 'Sam', 'student name shown';
  assert r.meet_link = 'https://meet.google.com/abc-defg-hij', 'the meeting link is returned';
  assert (select s.meet_link from public.counselor_upcoming_sessions() s offset 2 limit 1) is null, 'a session with no link yet returns null, not an error';
  assert to_jsonb(r) ?& array['id', 'start_time', 'end_time', 'student_name', 'meet_link'] and (select count(*) from jsonb_object_keys(to_jsonb(r))) = 5,
    'exactly the five columns, no student email';

  -- folder-scoped photo writes
  insert into storage.objects (bucket_id, name, owner) values ('counselor-photos', '00000000-0000-0000-0000-0000000011c1/me.png', auth.uid());
  begin
    insert into storage.objects (bucket_id, name, owner) values ('counselor-photos', '00000000-0000-0000-0000-0000000011c2/me.png', auth.uid());
    assert false, 'writing into someone else''s folder must be refused';
  exception when insufficient_privilege then null; end;

  -- reading photo rows: own folder only (Storage needs this to delete a replaced photo; the delete itself is checked in the browser checks, since SQL deletes on storage are blocked)
  assert (select count(*) from storage.objects where bucket_id = 'counselor-photos' and name like '00000000-0000-0000-0000-0000000011c1/%') >= 1, 'a counselor can see their own photo rows';
  assert (select count(*) from storage.objects where bucket_id = 'counselor-photos' and name like '00000000-0000-0000-0000-0000000011c2/%') = 0, 'and cannot see another counselor''s';

  -- cannot approve self (RLS check turns it into a refusal or a zero-row update)
  begin
    update public.counselors set approved = true where id = auth.uid();
    get diagnostics n = row_count;
    assert n = 0, 'self-approval must change nothing';
  exception when insufficient_privilege then null; end;
  begin
    update public.counselors set calendar_connected = false where id = auth.uid();
    get diagnostics n = row_count;
    assert n = 0, 'self-disconnect must change nothing';
  exception when insufficient_privilege then null; end;
end $$;

-- a student (no counselor row) cannot upload even into their own folder
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000011a1","role":"authenticated"}', true);
do $$
begin
  insert into storage.objects (bucket_id, name, owner) values ('counselor-photos', '00000000-0000-0000-0000-0000000011a1/me.png', auth.uid());
  assert false, 'a student must not be able to upload photos';
exception when insufficient_privilege then null; end $$;

-- an anonymous caller cannot run the session list
reset role;
set local role anon;
do $$
begin
  perform public.counselor_upcoming_sessions();
  assert false, 'anon must not be able to call it';
exception when insufficient_privilege then null; end $$;

rollback;
