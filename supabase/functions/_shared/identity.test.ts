import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { googleAccountId } from "./identity.ts";

Deno.test("googleAccountId - uses the stable Google subject id of the signed-in Google account", () => {
  assertEquals(
    googleAccountId({ identities: [{ provider: "email", id: "e1" }, { provider: "google", id: "u1", identity_data: { sub: "1098765", email: "c@example.com" } }] }),
    "1098765",
  );
});

Deno.test("googleAccountId - falls back to the identity id, and is null when there is no Google identity", () => {
  assertEquals(googleAccountId({ identities: [{ provider: "google", id: "g-77" }] }), "g-77");
  assertEquals(googleAccountId({ identities: [{ provider: "email", id: "e1" }] }), null);
  assertEquals(googleAccountId({ identities: [] }), null);
  assertEquals(googleAccountId({}), null);
});