jest.mock("@supabase/supabase-js", () => ({
  createClient: jest.fn(),
}));
jest.mock("@react-native-async-storage/async-storage", () => ({}));

describe("ensureAnonymousSession", () => {
  let getSession;
  let signInAnonymously;
  let createClient;

  beforeEach(() => {
    jest.resetModules();
    getSession = jest.fn();
    signInAnonymously = jest.fn();
    createClient = require("@supabase/supabase-js").createClient;
    createClient.mockReturnValue({
      auth: { getSession, signInAnonymously },
    });
  });

  test("returns the existing session without signing in again", async () => {
    getSession.mockResolvedValue({
      data: { session: { user: { id: "abc" } } },
    });
    const { ensureAnonymousSession } = require("./supabase");

    const session = await ensureAnonymousSession();

    expect(session.user.id).toBe("abc");
    expect(signInAnonymously).not.toHaveBeenCalled();
  });

  test("signs in anonymously when there is no session yet", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    signInAnonymously.mockResolvedValue({
      data: { session: { user: { id: "new-anon" } } },
      error: null,
    });
    const { ensureAnonymousSession } = require("./supabase");

    const session = await ensureAnonymousSession();

    expect(signInAnonymously).toHaveBeenCalledTimes(1);
    expect(session.user.id).toBe("new-anon");
  });

  test("throws when anonymous sign-in fails", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    signInAnonymously.mockResolvedValue({
      data: { session: null },
      error: new Error("Anonymous sign-ins are disabled"),
    });
    const { ensureAnonymousSession } = require("./supabase");

    await expect(ensureAnonymousSession()).rejects.toThrow(
      "Anonymous sign-ins are disabled"
    );
  });

  test("concurrent calls share one in-flight sign-in", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    signInAnonymously.mockResolvedValue({
      data: { session: { user: { id: "new-anon" } } },
      error: null,
    });
    const { ensureAnonymousSession } = require("./supabase");

    const [first, second] = await Promise.all([
      ensureAnonymousSession(),
      ensureAnonymousSession(),
    ]);

    expect(first).toBe(second);
    expect(signInAnonymously).toHaveBeenCalledTimes(1);
  });
});

describe("signOutAndStartFresh", () => {
  let getSession;
  let signInAnonymously;
  let signOut;
  let createClient;

  beforeEach(() => {
    jest.resetModules();
    getSession = jest.fn();
    signInAnonymously = jest.fn();
    signOut = jest.fn().mockResolvedValue({ error: null });
    createClient = require("@supabase/supabase-js").createClient;
    createClient.mockReturnValue({ auth: { getSession, signInAnonymously, signOut } });
  });

  test("signs out locally and returns a NEW session, not the cached old one", async () => {
    // the app booted and cached the old session
    getSession.mockResolvedValueOnce({ data: { session: { user: { id: "old" } } } });
    const { ensureAnonymousSession, signOutAndStartFresh } = require("./supabase");
    expect((await ensureAnonymousSession()).user.id).toBe("old");

    // after the sign-out there is no stored session, so a new anonymous one is created
    getSession.mockResolvedValue({ data: { session: null } });
    signInAnonymously.mockResolvedValue({ data: { session: { user: { id: "fresh" } } }, error: null });

    const session = await signOutAndStartFresh();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(session.user.id).toBe("fresh");
    // and later callers get the new session too, not the stale cache
    expect((await ensureAnonymousSession()).user.id).toBe("fresh");
  });

  test("a sign-out that fails with the session STILL stored is reported and no new identity is created", async () => {
    signOut.mockResolvedValue({ error: new Error("storage unavailable") });
    getSession.mockResolvedValue({ data: { session: { user: { id: "still-here" } } } });
    const { signOutAndStartFresh } = require("./supabase");

    await expect(signOutAndStartFresh()).rejects.toThrow("storage unavailable");
    expect(signInAnonymously).not.toHaveBeenCalled();
  });

  test("an error from the sign-out request does NOT mean still signed in: the SDK removes the local session first", async () => {
    // e.g. offline: the revoke request fails, but supabase-js has already cleared the stored session
    signOut.mockResolvedValue({ error: new Error("Failed to fetch") });
    getSession.mockResolvedValue({ data: { session: null } });
    signInAnonymously.mockResolvedValue({ data: { session: { user: { id: "fresh" } } }, error: null });
    const { signOutAndStartFresh } = require("./supabase");

    const session = await signOutAndStartFresh();

    expect(session.user.id).toBe("fresh");
  });

  test("if the new session cannot be started (offline) the user is still signed out, and it is retried later", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    signInAnonymously.mockResolvedValueOnce({ data: { session: null }, error: new Error("network") });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const { signOutAndStartFresh, ensureAnonymousSession } = require("./supabase");

    await expect(signOutAndStartFresh()).resolves.toBeNull();
    expect(signOut).toHaveBeenCalledTimes(1);

    signInAnonymously.mockResolvedValue({ data: { session: { user: { id: "later" } } }, error: null });
    expect((await ensureAnonymousSession()).user.id).toBe("later");
    warn.mockRestore();
  });

  test("waits for a sign-in that is already in flight, so it cannot land after the sign-out", async () => {
    const order = [];
    let releaseGetSession;
    getSession.mockImplementation(
      () => new Promise((resolve) => (releaseGetSession = () => (order.push("getSession done"), resolve({ data: { session: { user: { id: "booting" } } } })))),
    );
    signOut.mockImplementation(async () => (order.push("signOut"), { error: null }));
    const { ensureAnonymousSession, signOutAndStartFresh } = require("./supabase");

    ensureAnonymousSession(); // still starting up
    const done = signOutAndStartFresh();
    await Promise.resolve();
    expect(order).toEqual([]); // nothing signed out while the boot sign-in is running

    getSession.mockResolvedValue({ data: { session: { user: { id: "after" } } } });
    releaseGetSession();
    await done;
    expect(order).toEqual(["getSession done", "signOut"]);
  });
});
describe("isAnonymousUser", () => {
  let getSession;
  beforeEach(() => {
    jest.resetModules();
    getSession = jest.fn();
    require("@supabase/supabase-js").createClient.mockReturnValue({ auth: { getSession } });
  });

  test("false ONLY when a successful read shows a real account; anything unknown gets the warning", async () => {
    const { isAnonymousUser } = require("./supabase");
    getSession.mockResolvedValueOnce({ data: { session: { user: { id: "b", is_anonymous: false } } }, error: null });
    expect(await isAnonymousUser()).toBe(false);
    getSession.mockResolvedValueOnce({ data: { session: { user: { id: "a", is_anonymous: true } } } });
    expect(await isAnonymousUser()).toBe(true);
    getSession.mockResolvedValueOnce({ data: { session: null } });
    expect(await isAnonymousUser()).toBe(true); // no session
    getSession.mockResolvedValueOnce({ data: { session: null }, error: new Error("storage") });
    expect(await isAnonymousUser()).toBe(true); // error result
    getSession.mockResolvedValueOnce({ data: { session: { user: { id: "c", is_anonymous: false } } }, error: new Error("x") });
    expect(await isAnonymousUser()).toBe(true); // a user alongside an error is not a trusted read
    getSession.mockResolvedValueOnce({ data: { session: { user: { id: "d" } } } });
    expect(await isAnonymousUser()).toBe(true); // no is_anonymous field
  });
});