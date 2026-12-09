// The stable id of the Google account a signed-in user connected, taken from Supabase's Google
// identity (not from the calendar itself, which would need extra Google permissions).
export function googleAccountId(
  user: { identities?: Array<{ provider: string; id?: string; identity_data?: Record<string, unknown> }> },
): string | null {
  const google = user.identities?.find((i) => i.provider === "google");
  if (!google) return null;
  const sub = google.identity_data?.sub;
  return typeof sub === "string" && sub ? sub : (google.id ?? null);
}