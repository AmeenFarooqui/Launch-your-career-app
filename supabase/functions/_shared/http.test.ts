import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError, safe } from "./http.ts";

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
