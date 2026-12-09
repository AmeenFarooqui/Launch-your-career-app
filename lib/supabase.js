import { createClient } from "@supabase/supabase-js";
import AsyncStorage from "@react-native-async-storage/async-storage";

export const supabase = createClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL,
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
  {
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  }
);

let pendingSession;

export function ensureAnonymousSession() {
  if (!pendingSession) {
    pendingSession = establishSession().catch((error) => {
      pendingSession = undefined;
      throw error;
    });
  }
  return pendingSession;
}

async function establishSession() {
  const { data } = await supabase.auth.getSession();
  if (data.session) {
    return data.session;
  }

  const { data: signInData, error } = await supabase.auth.signInAnonymously();
  if (error) {
    throw error;
  }
  return signInData.session;
}

// Log Out: end this device's session and start a NEW anonymous one.
// Note: an anonymous account has no password or email to sign back in with, so the old identity (and
// anything saved under it) becomes unreachable. That is the honest meaning of "log out" until real
// sign-in exists; see the Plan 4 notes.
export async function signOutAndStartFresh() {
  // Let a sign-in that is already running finish first, so it cannot land after the sign-out.
  await pendingSession?.catch(() => {});
  // The cached session is about to become invalid; forget it.
  pendingSession = undefined;

  // scope "local": clears this device's stored session without a network call, so logging out works
  // offline and does not touch any other device.
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) {
    throw error; // still signed in: the caller must not tell the user otherwise
  }

  // Never leave the app without a session. If this fails (for example offline) the user is still
  // logged out, and the next ensureAnonymousSession() call tries again.
  try {
    return await ensureAnonymousSession();
  } catch (error) {
    console.warn("Signed out, but could not start a new session yet", error);
    return null;
  }
}
