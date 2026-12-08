import { HttpError } from "./http.ts";

// Turns an error from reserve_booking / reschedule_booking_row into the HTTP error the caller sees.
export function mapBookingDbError(error: { code?: string; message?: string }): HttpError {
  const message = error.message ?? "";
  // 23P01 = exclusion_violation: overlap, or less than 15 minutes from another session
  if (error.code === "23P01") return new HttpError(409, "Slot no longer available");
  if (message.includes("student_cap")) return new HttpError(429, "You can have at most 3 upcoming sessions");
  if (message.includes("counselor_unavailable")) return new HttpError(404, "Counselor is not bookable");
  if (message.includes("booking_not_found")) return new HttpError(404, "Booking not found");
  if (message.includes("booking_not_confirmed")) return new HttpError(400, "Booking is cancelled");
  console.error("Unexpected booking database error:", error);
  return new HttpError(500, "Internal error");
}
