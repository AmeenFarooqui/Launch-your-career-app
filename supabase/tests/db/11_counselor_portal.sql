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

-- bookings: one upcoming confirmed, one cancelled, one past, one for another counselor
insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id, status) values
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() + interval '3 days', now() + interval '3 days 30 minutes', 'e1', 'confirmed'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() + interval '4 days', now() + interval '4 days 30 minutes', 'e2', 'cancelled'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c1', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'e3', 'confirmed'),
  ('00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011c2', now() + interval '5 days', now() + interval '5 days 30 minutes', 'e4', 'confirmed');

-- act as counselor c1
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000011c1","role":"authenticated"}', true);

do $$
declare r record; n integer;
begin
  select count(*) into n from public.counselor_upcoming_sessions();
  assert n = 1, 'only the caller''s upcoming confirmed session';
  select * into r from public.counselor_upcoming_sessions();
  assert r.student_name = 'Sam', 'student name shown';
  assert to_jsonb(r) ?& array['id', 'start_time', 'end_time', 'student_name'] and (select count(*) from jsonb_object_keys(to_jsonb(r))) = 4,
    'exactly the four columns, no student email';

  -- folder-scoped photo writes
  insert into storage.objects (bucket_id, name, owner) values ('counselor-photos', '00000000-0000-0000-0000-0000000011c1/me.png', auth.uid());
  begin
    insert into storage.objects (bucket_id, name, owner) values ('counselor-photos', '00000000-0000-0000-0000-0000000011c2/me.png', auth.uid());
    assert false, 'writing into someone else''s folder must be refused';
  exception when insufficient_privilege then null; end;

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
