-- Deleting a student account used to cascade-delete their bookings, wiping the
-- counselor's session history. Keep the rows and just detach the student.
-- Upcoming sessions still need cancelling (and the calendar event removed)
-- by the delete-account flow before the profile is deleted.
alter table public.bookings alter column student_id drop not null;

alter table public.bookings drop constraint bookings_student_id_fkey;
alter table public.bookings
  add constraint bookings_student_id_fkey
  foreign key (student_id) references public.profiles (id) on delete set null;
