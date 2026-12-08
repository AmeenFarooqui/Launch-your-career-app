import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { mapBookingDbError } from "./booking-errors.ts";

Deno.test("mapBookingDbError - maps each database error to the right HTTP status", () => {
  assertEquals(mapBookingDbError({ code: "23P01", message: "conflicting key value violates exclusion constraint" }).status, 409);
  assertEquals(mapBookingDbError({ code: "P0001", message: "student_cap" }).status, 429);
  assertEquals(mapBookingDbError({ code: "P0001", message: "counselor_unavailable" }).status, 404);
  assertEquals(mapBookingDbError({ code: "P0001", message: "booking_not_found" }).status, 404);
  assertEquals(mapBookingDbError({ code: "P0001", message: "booking_not_confirmed" }).status, 400);
});

Deno.test("mapBookingDbError - anything unexpected becomes a generic 500", () => {
  const err = mapBookingDbError({ code: "XX000", message: "connection refused to 10.0.0.3" });
  assertEquals(err.status, 500);
  assertEquals(err.message, "Internal error"); // the raw database message is not leaked
});
