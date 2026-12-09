-- 1. The write lease now has an OWNER.
--    Before, anyone who knew the booking id could release or clear the lease. A writer that stalled
--    past its expiry could wake up and release the NEXT writer's lease, letting a third writer in
--    while the second was still active. Now acquiring returns a unique lease id, and release and
--    acknowledgement only clear the lease when they present that same id.
alter table public.bookings add column sync_lease_id uuid;

drop function public.acquire_sync_lease(uuid, integer);
create function public.acquire_sync_lease(p_booking uuid, p_seconds integer default 60)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lease uuid := gen_random_uuid();
  v_rows integer;
begin
  update public.bookings
  set sync_lease_id = v_lease, sync_lease_until = now() + make_interval(secs => p_seconds)
  where id = p_booking and (sync_lease_until is null or sync_lease_until <= now());
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return null;
  end if;
  return v_lease;
end;
$$;

drop function public.release_sync_lease(uuid);
create function public.release_sync_lease(p_booking uuid, p_lease uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.bookings set sync_lease_until = null, sync_lease_id = null
  where id = p_booking and p_lease is not null and sync_lease_id = p_lease;
$$;

revoke execute on function public.acquire_sync_lease(uuid, integer) from public, anon, authenticated;
grant execute on function public.acquire_sync_lease(uuid, integer) to service_role;
revoke execute on function public.release_sync_lease(uuid, uuid) from public, anon, authenticated;
grant execute on function public.release_sync_lease(uuid, uuid) to service_role;

-- 2. Acknowledging takes the caller's lease id. The acknowledgement itself is judged only on whether
--    the booking still has the state that was pushed (a stalled writer that really did push the
--    current state is still right), but it only ENDS the lease if the caller owns it.
drop function public.mark_booking_synced(uuid, timestamptz, timestamptz, text, text);
create function public.mark_booking_synced(
  p_booking uuid, p_start timestamptz, p_end timestamptz, p_status text,
  p_meet_link text default null, p_lease uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.bookings
  set meet_link = coalesce(p_meet_link, meet_link),
      sync_status = 'synced', sync_error = null, sync_next_at = null,
      sync_lease_until = case when p_lease is not null and sync_lease_id = p_lease then null else sync_lease_until end,
      sync_lease_id = case when p_lease is not null and sync_lease_id = p_lease then null else sync_lease_id end
  where id = p_booking
    and status = p_status
    and (
      p_status = 'cancelled'
      or (start_time = p_start and end_time = p_end and coalesce(p_meet_link, meet_link) is not null)
    );
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    -- Google may hold stale state, or the booking still needs work: queue it (due now if it believed
    -- it was in sync) and end this writer's own lease.
    update public.bookings
    set sync_lease_until = case when p_lease is not null and sync_lease_id = p_lease then null else sync_lease_until end,
        sync_lease_id = case when p_lease is not null and sync_lease_id = p_lease then null else sync_lease_id end,
        sync_attempts = case when sync_status = 'synced' then 0 else sync_attempts end,
        sync_next_at = case when sync_status = 'synced' then now() else sync_next_at end,
        sync_status = 'pending'
    where id = p_booking;
  end if;
  return v_rows > 0;
end;
$$;
revoke execute on function public.mark_booking_synced(uuid, timestamptz, timestamptz, text, text, uuid) from public, anon, authenticated;
grant execute on function public.mark_booking_synced(uuid, timestamptz, timestamptz, text, text, uuid) to service_role;

-- 3. Recipients copied from a profile AFTER the fact cannot be trusted as the original invite list.
--    Everything that exists at this point was back-filled from the profile as it is today (the
--    guardian address may have changed since the booking), so it is marked unconfirmed. The worker
--    refuses to recreate an invite from unconfirmed recipients; an operator has to review those.
--    Recipients written by reserve_booking from now on are confirmed.
alter table public.booking_recipients add column confirmed boolean not null default true;
update public.booking_recipients set confirmed = false;
