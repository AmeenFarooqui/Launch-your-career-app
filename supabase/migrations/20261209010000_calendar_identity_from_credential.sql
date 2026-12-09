-- The calendar identity now comes from the Google credential itself (the id_token Google returns with
-- each access token), and every decision compares the booking against the account of the credential
-- that made THAT Google request.
--
-- calendar_is_bound compared the booking with the CURRENT token row, which can change between the
-- Google request and the check (a reconnect in between made a 404 from one calendar look like evidence
-- about another). The functions now do the comparison themselves, so it is dropped.
drop function public.calendar_is_bound(uuid);

-- confirm_invite_created also records the account that created the invite: that is where it lives.
-- The first confirmation wins, like invite_created_at; an unknown account keeps the reservation's value.
drop function public.confirm_invite_created(uuid, uuid);
create function public.confirm_invite_created(p_booking uuid, p_lease uuid, p_calendar_id text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings
  set calendar_id = case when invite_created_at is null then coalesce(p_calendar_id, calendar_id) else calendar_id end,
      invite_created_at = coalesce(invite_created_at, now())
  where id = p_booking and p_lease is not null and sync_lease_id = p_lease;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;
revoke execute on function public.confirm_invite_created(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.confirm_invite_created(uuid, uuid, text) to service_role;
