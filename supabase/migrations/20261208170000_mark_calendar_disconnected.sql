-- Marks a counselor's calendar disconnected only if the refresh token that just failed is still
-- the stored one. Without this, a request that read the old token can undo a reconnect that
-- finished while its Google call was in flight.
create or replace function public.mark_calendar_disconnected(p_counselor_id uuid, p_failed_token text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.counselors c
  set calendar_connected = false
  where c.id = p_counselor_id
    and exists (
      select 1 from public.counselor_tokens t
      where t.counselor_id = p_counselor_id and t.refresh_token = p_failed_token
    );
$$;

revoke execute on function public.mark_calendar_disconnected(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_calendar_disconnected(uuid, text) to service_role;
