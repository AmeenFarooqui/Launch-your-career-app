-- An acknowledgement must present a lease id, and it must be the one currently on the booking.
-- The previous rule also accepted "no lease id" once the stored lease had expired, even though the row
-- still named an owner, so the guarantee was weaker than intended. Now:
--   * a missing id is always rejected, and
--   * a stale id (another writer took over) is rejected, but
--   * the owner of an expired lease that nobody took over still matches and may acknowledge.
create or replace function public.mark_booking_synced(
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
  v_holder_ok boolean;
begin
  select (p_lease is not null and sync_lease_id = p_lease)
  into v_holder_ok
  from public.bookings where id = p_booking for update;

  if v_holder_ok is not true then
    return false; -- not the current lease holder (or no such booking): change nothing
  end if;

  update public.bookings
  set meet_link = coalesce(p_meet_link, meet_link),
      sync_status = 'synced', sync_error = null, sync_next_at = null,
      sync_lease_until = null, sync_lease_id = null
  where id = p_booking
    and status = p_status
    and (
      p_status = 'cancelled'
      or (start_time = p_start and end_time = p_end and coalesce(p_meet_link, meet_link) is not null)
    );
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    -- Not in the state that was pushed (or still lacks a Meet link): queue it, due now if it believed
    -- it was in sync, and end this holder's lease.
    update public.bookings
    set sync_lease_until = null, sync_lease_id = null,
        sync_attempts = case when sync_status = 'synced' then 0 else sync_attempts end,
        sync_next_at = case when sync_status = 'synced' then now() else sync_next_at end,
        sync_status = 'pending'
    where id = p_booking;
  end if;
  return v_rows > 0;
end;
$$;