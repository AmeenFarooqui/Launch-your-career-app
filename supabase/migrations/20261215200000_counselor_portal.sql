-- Counselor portal: student display name, profile length checks, photo bucket, session list.

-- 1. Optional student display name. The existing owner update policy already lets a student write it.
alter table public.profiles add column if not exists name text;

-- 2. Length checks on a counselor's own text. A new row (made by save-calendar-token) has only an
--    id, so every check allows null. Working hours get NO check here: the backend and existing
--    counselors use all seven days, so Monday to Friday is a form rule only.
alter table public.counselors
  add constraint counselor_name_length
  check (name is null or char_length(btrim(name)) between 1 and 80);
alter table public.counselors
  add constraint counselor_bio_length
  check (bio is null or char_length(bio) between 1 and 500);

-- 3. Photo bucket: public read, 2 MB, three image types.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('counselor-photos', 'counselor-photos', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Write only inside your own folder: the first path segment must be your user id.
create policy "Counselors add photos in their own folder"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'counselor-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Counselors replace photos in their own folder"
  on storage.objects for update to authenticated
  using (bucket_id = 'counselor-photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'counselor-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Counselors delete photos in their own folder"
  on storage.objects for delete to authenticated
  using (bucket_id = 'counselor-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- 4. The caller's upcoming confirmed sessions with the student's name and nothing else.
--    Security definer so the counselor never needs read access to student profiles (emails live there).
create or replace function public.counselor_upcoming_sessions()
returns table (id uuid, start_time timestamptz, end_time timestamptz, student_name text)
language sql
stable
security definer
set search_path = public
as $$
  select b.id, b.start_time, b.end_time, p.name
  from public.bookings b
  left join public.profiles p on p.id = b.student_id
  where b.counselor_id = auth.uid()
    and b.status = 'confirmed'
    and b.start_time > now()
  order by b.start_time;
$$;

revoke all on function public.counselor_upcoming_sessions() from public, anon;
grant execute on function public.counselor_upcoming_sessions() to authenticated;
