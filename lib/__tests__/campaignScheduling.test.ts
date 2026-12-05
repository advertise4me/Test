import { describe, expect, it } from "vitest";
import { computeFixedDurationSchedule, formatTodayForPrompt } from "@/lib/campaignScheduling";

// This is where the real Dec 2026 bug lived: a model was asked to compute an
// end date from a stated test duration itself and got it wrong, and
// separately claimed it couldn't tell today's date when the account had no
// activity. These two pure functions are the fix - no model, no account
// data, just the real clock and arithmetic.

describe("computeFixedDurationSchedule", () => {
  it("computes an end_time exactly N days after the start, and keeps the budget as the lifetime budget", () => {
    const start = new Date("2026-12-05T18:00:00.000Z");
    const schedule = computeFixedDurationSchedule(7000, 7, start);

    expect(schedule.lifetimeBudget).toBe(7000);
    expect(schedule.startTime).toBe("2026-12-05T18:00:00.000Z");
    expect(schedule.endTime).toBe("2026-12-12T18:00:00.000Z");
  });

  it("handles a 1-day duration", () => {
    const start = new Date("2026-01-01T00:00:00.000Z");
    const schedule = computeFixedDurationSchedule(1000, 1, start);
    expect(schedule.endTime).toBe("2026-01-02T00:00:00.000Z");
  });

  it("defaults the start time to now when not given", () => {
    const before = Date.now();
    const schedule = computeFixedDurationSchedule(5000, 3);
    const after = Date.now();
    const startMs = new Date(schedule.startTime).getTime();
    expect(startMs).toBeGreaterThanOrEqual(before);
    expect(startMs).toBeLessThanOrEqual(after);
  });

  it("rounds a fractional budget to the nearest whole minor unit", () => {
    const schedule = computeFixedDurationSchedule(1234.6, 2, new Date("2026-01-01T00:00:00.000Z"));
    expect(schedule.lifetimeBudget).toBe(1235);
  });

  it("rejects a non-positive total budget", () => {
    expect(() => computeFixedDurationSchedule(0, 7)).toThrow();
    expect(() => computeFixedDurationSchedule(-100, 7)).toThrow();
  });

  it("rejects a non-positive duration", () => {
    expect(() => computeFixedDurationSchedule(7000, 0)).toThrow();
    expect(() => computeFixedDurationSchedule(7000, -3)).toThrow();
  });
});

describe("formatTodayForPrompt", () => {
  it("is always present - a fixed instant produces a fixed, non-empty string", () => {
    const text = formatTodayForPrompt(new Date("2026-12-05T12:00:00.000Z"));
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain("2026");
    expect(text).toContain("December");
  });

  it("never depends on anything but the clock it's given - same instant, same string", () => {
    const now = new Date("2026-07-04T08:00:00.000Z");
    expect(formatTodayForPrompt(now)).toBe(formatTodayForPrompt(now));
  });
});
