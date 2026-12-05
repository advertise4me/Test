// Pure date/budget math for building a new campaign end-to-end (see
// app/api/chat/route.ts's launch_campaign handling and lib/metaWriteGate.ts).
// Deliberately has no "server-only" import and no I/O so it can be unit
// tested directly (see lib/__tests__/campaignScheduling.test.ts) and safely
// imported from both the Next.js server and the chat system prompt builder.
//
// This is where the real Dec 2026 bug lived: a model was asked to compute an
// end date from a stated test duration ("1 week") itself, got it wrong, and
// separately claimed it couldn't determine today's date at all when the
// account had no recent activity to infer it from. Today's date must never
// depend on account data - it's just the real clock - and an end date for a
// fixed-length test must be computed here, in code, never left to the model.

/**
 * Single hardcoded timezone for all users, rather than a per-user
 * preference - none exists yet (nothing in Settings stores one). This
 * business is California-based per its legal disclaimer's "California law"
 * clause, so America/Los_Angeles is a reasonable default until a real
 * per-user timezone setting is built. Known simplification, not a final
 * design decision.
 */
export const BUSINESS_TIMEZONE = "America/Los_Angeles";

/**
 * "Thursday, December 5, 2026" in BUSINESS_TIMEZONE - for injecting into the
 * chat system prompt so the model always has today's real date, computed
 * from the server clock, independent of anything in the ad account.
 */
export function formatTodayForPrompt(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIMEZONE,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(now);
}

/** Short "Dec 5, 2026" form used on the confirmation card. */
export function formatShortDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}

export interface FixedDurationSchedule {
  /** ISO 8601 instant - when the test starts. Informational only (for display); never sent to Meta, which defaults an ad set's start to its creation time. */
  startTime: string;
  /** ISO 8601 instant - startTime + durationDays. Required by Meta alongside a lifetime budget. */
  endTime: string;
  /** The exact total budget passed in, unchanged - a fixed-length test always uses a lifetime/total budget, never a daily one. */
  lifetimeBudget: number;
}

/**
 * A fixed-length test ("$70 for 7 days") must be built with a lifetime
 * (total) budget and a real end_time equal to start + that exact duration -
 * computed here, in code, rather than left to the model to eyeball.
 */
export function computeFixedDurationSchedule(
  totalBudgetMinorUnits: number,
  durationDays: number,
  startTime: Date = new Date(),
): FixedDurationSchedule {
  if (!Number.isFinite(totalBudgetMinorUnits) || totalBudgetMinorUnits <= 0) {
    throw new Error("totalBudgetMinorUnits must be a positive number.");
  }
  if (!Number.isFinite(durationDays) || durationDays <= 0) {
    throw new Error("durationDays must be a positive number.");
  }
  const endTime = new Date(startTime.getTime() + durationDays * 24 * 60 * 60 * 1000);
  return {
    startTime: startTime.toISOString(),
    endTime: endTime.toISOString(),
    lifetimeBudget: Math.round(totalBudgetMinorUnits),
  };
}
