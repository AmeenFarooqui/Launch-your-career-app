-- Portal follow-up: (1) show the Join (Meet) link on each session, (2) store a photo as a path, not a web address.

-- 1. The session list gains meet_link. `create or replace` cannot change a function's returned
--    columns, so drop and recreate it, and repeat the grants (a new function starts with defaults).
--    meet_link is null while calendar sync is pending; the page hides Join then.
--    A session stays listed until it ENDS (not until it starts), so the counselor can still Join one that is under way.
drop function if exists public.counselor_upcoming_sessions();

create function public.counselor_upcoming_sessions()
returns table (id uuid, start_time timestamptz, end_time timestamptz, student_name text, meet_link text)
language sql
stable
security definer
set search_path = public
as $$
  select b.id, b.start_time, b.end_time, p.name, b.meet_link
  from public.bookings b
  left join public.profiles p on p.id = b.student_id
  where b.counselor_id = auth.uid()
    and b.status = 'confirmed'
    and b.end_time > now()
  order by b.start_time;
$$;

revoke all on function public.counselor_upcoming_sessions() from public, anon;
grant execute on function public.counselor_upcoming_sessions() to authenticated;

-- 2. Photos: keep only the object path "<counselor id>/<file>". A free-form address would let a
--    counselor point the student app at any outside site, which students would then load.
--    First convert existing full addresses to their path; anything that does not end up inside the
--    counselor's own folder (their id, a slash, one plain file name) is cleared (the counselor can upload again).
update public.counselors
set photo_url = substring(photo_url from '/counselor-photos/(.+)$')
where photo_url is not null and photo_url ~ '^https?://';

update public.counselors
set photo_url = null
where photo_url is not null and photo_url !~ ('^' || id::text || '/[A-Za-z0-9_-][A-Za-z0-9._-]*$');

alter table public.counselors
  add constraint counselor_photo_is_own_path
  check (photo_url is null or photo_url ~ ('^' || id::text || '/[A-Za-z0-9_-][A-Za-z0-9._-]*$'));

-- 3. Deleting a replaced photo. Storage must be able to SEE a file before it will delete it, so a counselor
--    needs to read their own folder (and only that). The bucket is public, so this exposes nothing new.
--    This is safe now that uploads use a fresh name each time (the earlier upsert problem is gone).
create policy "Counselors see photos in their own folder"
  on storage.objects for select to authenticated
  using (bucket_id = 'counselor-photos' and (storage.foldername(name))[1] = auth.uid()::text);
