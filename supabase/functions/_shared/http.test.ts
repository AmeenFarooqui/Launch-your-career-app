import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError, readJson, requireInt, requireIso, requireString, safe } from "./http.ts";

Deno.test("input helpers - reject bad values with a 400", async () => {
  const status = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as HttpError).status;
    }
  };
  assertEquals(status(() => requireString({}, "a")), 400);
  assertEquals(status(() => requireString({ a: 5 }, "a")), 400);
  assertEquals(status(() => requireIso({ a: "not a date" }, "a")), 400);
  assertEquals(status(() => requireInt({ a: "30" }, "a")), 400);
  assertEquals(status(() => requireInt({ a: 30.5 }, "a")), 400);
  assertEquals(status(() => requireInt({ a: -30 }, "a")), 400);
  assertEquals(requireInt({ a: 30 }, "a"), 30);
  assertEquals(requireIso({ a: "2026-09-02T14:30:00Z" }, "a"), "2026-09-02T14:30:00.000Z");
  const bad = await readJson(new Request("http://x", { method: "POST", body: "[1]" })).catch((e) => e);
  assertEquals(bad.status, 400);
});

const post = (body = "{}") => new Request("http://x", { method: "POST", body });

Deno.test("safe - turns a thrown error into JSON 500 with CORS headers", async () => {
  const res = await safe(() => Promise.reject(new Error("boom")))(post());
  assertEquals(res.status, 500);
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals((await res.json()).error, "Internal error");
});

Deno.test("safe - HttpError keeps its status", async () => {
  const res = await safe(() => Promise.reject(new HttpError(400, "bad")))(post());
  assertEquals(res.status, 400);
});

Deno.test("safe - answers OPTIONS and rejects non-POST", async () => {
  const h = safe(() => Promise.resolve(new Response("ok")));
  assertEquals((await h(new Request("http://x", { method: "OPTIONS" }))).status, 200);
  assertEquals((await h(new Request("http://x", { method: "GET" }))).status, 405);
});
