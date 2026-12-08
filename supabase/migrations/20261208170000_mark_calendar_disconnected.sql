-- Marks a counselor's calendar disconnected only if the refresh token that just failed is still
-- the stored one. Without this, a request that read the old token can undo a reconnect that
-- finished while its Google call was in flight.
--
-- The counselor row is locked first (select ... for update). save-calendar-token writes the token
-- and then sets calendar_connected, and that last write needs the same row lock, so a reconnect
-- cannot land between this function's token check and its write. Under Read Committed each
-- statement takes a new snapshot, so the token check below sees whatever committed before the lock.
create or replace function public.mark_calendar_disconnected(p_counselor_id uuid, p_failed_token text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1 from public.counselors where id = p_counselor_id for update;

  update public.counselors c
  set calendar_connected = false
  where c.id = p_counselor_id
    and exists (
      select 1 from public.counselor_tokens t
      where t.counselor_id = p_counselor_id and t.refresh_token = p_failed_token
    );
end;
$$;

revoke execute on function public.mark_calendar_disconnected(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_calendar_disconnected(uuid, text) to service_role;
