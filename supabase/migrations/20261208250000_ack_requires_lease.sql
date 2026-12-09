-- Acknowledging a sync now requires the caller to still be the lease holder.
-- Before, the lease id only decided whether the lease was CLEARED. A writer whose lease had expired and
-- been taken over could still mark the booking synced and replace its Meet link, if the status and
-- times happened to match. Now the acknowledgement is rejected outright (no change at all) unless
--   * the caller presents the lease id that is currently on the booking, or
--   * the caller presents no lease and nobody currently holds one.
-- The owner of an expired lease that nobody took over is still the holder and can acknowledge.
-- The booking row is locked while this is decided so a new writer cannot acquire in between.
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
  select (sync_lease_id is not distinct from p_lease)
         or (p_lease is null and (sync_lease_until is null or sync_lease_until <= now()))
  into v_holder_ok
  from public.bookings where id = p_booking for update;

  if v_holder_ok is not true then
    return false; -- not the lease holder (or no such booking): change nothing
  end if;

  update public.bookings
  set meet_link = coalesce(p_meet_link, meet_link),
      sync_status = 'synced', sync_error = null, sync_next_at = null,
      sync_lease_until = case when p_lease is not null then null else sync_lease_until end,
      sync_lease_id = case when p_lease is not null then null else sync_lease_id end
  where id = p_booking
    and status = p_status
    and (
      p_status = 'cancelled'
      or (start_time = p_start and end_time = p_end and coalesce(p_meet_link, meet_link) is not null)
    );
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    -- The booking is not in the state that was pushed (or still lacks a Meet link): queue it, due now
    -- if it believed it was in sync, and end this holder's lease.
    update public.bookings
    set sync_lease_until = case when p_lease is not null then null else sync_lease_until end,
        sync_lease_id = case when p_lease is not null then null else sync_lease_id end,
        sync_attempts = case when sync_status = 'synced' then 0 else sync_attempts end,
        sync_next_at = case when sync_status = 'synced' then now() else sync_next_at end,
        sync_status = 'pending'
    where id = p_booking;
  end if;
  return v_rows > 0;
end;
$$;
