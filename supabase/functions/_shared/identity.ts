// Which Google account a credential belongs to, read from the credential itself.
//
// Google's token endpoint returns an id_token alongside the access token when the grant includes the
// `openid` scope. Its `sub` is the stable id of the account the refresh token was issued for. We get it
// directly from Google over TLS in answer to our own client-authenticated request, so (per OpenID
// Connect Core 3.1.3.7) the TLS server check stands in for a signature check; we still require our
// client id as the audience. Returns null when there is no usable id_token: an unknown account.
export function accountIdFromIdToken(idToken: unknown, clientId: string): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const payload = JSON.parse(atob(idToken.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
    const iss = payload.iss;
    if (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") return null;
    if (!clientId || payload.aud !== clientId) return null;
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

// Is this booking's invite on the calendar of the account we just used? Only then does a 404 from
// Google mean "the event is gone": on any other account it just means "not visible from here".
// Two unknowns are not a match.
export function isBoundTo(booking: { calendar_id?: string | null }, accountId: string | null | undefined): boolean {
  return !!booking.calendar_id && booking.calendar_id === accountId;
}
