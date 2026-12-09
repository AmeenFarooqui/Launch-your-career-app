import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { accountIdFromIdToken, isBoundTo } from "./identity.ts";

const b64url = (o: unknown) => btoa(JSON.stringify(o)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const jwt = (payload: unknown) => `${b64url({ alg: "RS256" })}.${b64url(payload)}.sig`;

Deno.test("accountIdFromIdToken - the Google subject of a token issued to our client", () => {
  assertEquals(accountIdFromIdToken(jwt({ iss: "https://accounts.google.com", aud: "client-1", sub: "1098765" }), "client-1"), "1098765");
  assertEquals(accountIdFromIdToken(jwt({ iss: "accounts.google.com", aud: "client-1", sub: "42" }), "client-1"), "42");
});

Deno.test("accountIdFromIdToken - unknown for a missing, malformed, foreign or other-client token", () => {
  assertEquals(accountIdFromIdToken(undefined, "client-1"), null);
  assertEquals(accountIdFromIdToken("not-a-jwt", "client-1"), null);
  assertEquals(accountIdFromIdToken(jwt({ iss: "https://evil.example", aud: "client-1", sub: "1" }), "client-1"), null);
  assertEquals(accountIdFromIdToken(jwt({ iss: "https://accounts.google.com", aud: "client-2", sub: "1" }), "client-1"), null);
  assertEquals(accountIdFromIdToken(jwt({ iss: "https://accounts.google.com", aud: "client-1" }), "client-1"), null);
  assertEquals(accountIdFromIdToken(jwt({ iss: "https://accounts.google.com", aud: "", sub: "1" }), ""), null);
});

Deno.test("isBoundTo - only a known, equal account", () => {
  assertEquals(isBoundTo({ calendar_id: "a" }, "a"), true);
  assertEquals(isBoundTo({ calendar_id: "a" }, "b"), false);
  assertEquals(isBoundTo({ calendar_id: null }, null), false);
  assertEquals(isBoundTo({}, undefined), false);
});
