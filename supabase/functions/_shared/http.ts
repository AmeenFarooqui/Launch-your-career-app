import { corsHeaders } from "./cors.ts";
import { GoogleTokenError } from "./google-calendar.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

// Reads a JSON object body; throws a 400 instead of crashing on bad input.
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch { /* fall through */ }
  throw new HttpError(400, "Request body must be a JSON object");
}

export function requireString(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== "string" || !v) throw new HttpError(400, `${key} is required`);
  return v;
}

// Returns a normalized ISO string; rejects anything Date cannot parse.
export function requireIso(body: Record<string, unknown>, key: string): string {
  const d = new Date(requireString(body, key));
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${key} must be a valid date`);
  return d.toISOString();
}

export function requireInt(body: Record<string, unknown>, key: string): number {
  const v = body[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
    throw new HttpError(400, `${key} must be a positive integer`);
  }
  return v;
}

// Wraps a handler: handles OPTIONS/method check, and turns any throw into JSON with CORS headers.
export function safe(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      return await handler(req);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      if (err instanceof GoogleTokenError) {
        return json({ error: "Counselor's Google connection expired" }, 409);
      }
      console.error("Unhandled error:", err);
      return json({ error: "Internal error" }, 500);
    }
  };
}
