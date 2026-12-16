// Gets a Google refresh token for a TEST counselor account, with the same scopes the portal asks for
// plus openid, and writes it into .env.staging under the given name. The token is never printed.
//
//   node --env-file=.env.staging supabase/tests/get-google-refresh-token.mjs GOOGLE_REFRESH_TOKEN
//   node --env-file=.env.staging supabase/tests/get-google-refresh-token.mjs GOOGLE_REFRESH_TOKEN_B
//
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (the SAME client the Edge Functions use: a refresh
// token only works with the client that issued it). That client must list this redirect URI:
//   http://127.0.0.1:53682
// Open the printed link, sign in with the account you want, and allow access.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const name = process.argv[2];
if (!/^GOOGLE_REFRESH_TOKEN(_B)?$/.test(name ?? "")) {
  console.error("Usage: ... get-google-refresh-token.mjs GOOGLE_REFRESH_TOKEN | GOOGLE_REFRESH_TOKEN_B");
  process.exit(2);
}
const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) {
  console.error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set (in .env.staging)");
  process.exit(2);
}
const REDIRECT = "http://127.0.0.1:53682";
const FILE = ".env.staging";

const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
auth.search = new URLSearchParams({
  client_id: id,
  redirect_uri: REDIRECT,
  response_type: "code",
  scope: "openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy",
  access_type: "offline",
  prompt: "consent select_account", // always a fresh refresh token, and a choice of account
}).toString();

const server = createServer(async (req, res) => {
  const code = new URL(req.url, REDIRECT).searchParams.get("code");
  if (!code) return res.end("No code in this request.");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: REDIRECT, grant_type: "authorization_code" }),
  });
  const data = await r.json();
  if (!r.ok || !data.refresh_token || !data.id_token) {
    res.end("Failed, see the terminal.");
    console.error(`Google did not return a refresh token and id_token: ${data.error ?? ""} ${data.error_description ?? ""}`);
    process.exit(1);
  }
  const sub = JSON.parse(Buffer.from(data.id_token.split(".")[1], "base64url").toString()).sub;
  // Replace or append NAME=value, keeping every other line of the file.
  const lines = existsSync(FILE) ? readFileSync(FILE, "utf8").split(/\r?\n/).filter((l) => !l.startsWith(`${name}=`) && !l.startsWith(`${name}_ACCOUNT=`)) : [];
  while (lines.length && lines.at(-1) === "") lines.pop();
  lines.push(`${name}=${data.refresh_token}`, `${name}_ACCOUNT=${sub}`, "");
  writeFileSync(FILE, lines.join("\n"));
  res.end("Done. You can close this tab.");
  console.log(`Saved ${name} to ${FILE} (Google account id ${sub}).`);
  server.close();
});
server.listen(53682, "127.0.0.1", () => console.log(`Open this link and sign in with the test account:\n${auth}`));
