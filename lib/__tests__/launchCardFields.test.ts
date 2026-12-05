import { describe, expect, it } from "vitest";
import { deriveLaunchCardFields, type LaunchCampaignPayload } from "@/lib/launchCardFields";

// Point 7 of the Dec 2026 bug fix: the confirmation card's fields must come
// directly from the actual constructed Meta API payload - this is the
// function that does that derivation, and the real bug (chat said "$70
// total, ending Dec 12" while the card said "Starts today, no end date" and
// "No budget set here") is exactly the class of bug these tests guard against.

function basePayload(overrides: Partial<LaunchCampaignPayload> = {}): LaunchCampaignPayload {
  return {
    name: "God and the Executive",
    objective: "OUTCOME_TRAFFIC",
    ad_set_name: "God and the Executive - Amazon Traffic",
    optimization_goal: "LINK_CLICKS",
    start_time: "2026-12-05T18:00:00.000Z",
    ad_name: "God and the Executive - Ad 1",
    link: "https://example.com/book",
    message: "Read the book everyone's talking about.",
    image_hash: "abc123",
    ...overrides,
  };
}

describe("deriveLaunchCardFields", () => {
  it("shows a fixed-length test's total budget, as ad-set-level, and the real computed date range", () => {
    const fields = deriveLaunchCardFields(
      basePayload({
        lifetime_budget: 7000,
        end_time: "2026-12-12T18:00:00.000Z",
        countries: ["US"],
        custom_locations: [{ latitude: 37.3, longitude: -121.9, radius: 15 }],
        age_min: 30,
        age_max: 65,
      }),
    );

    expect(fields.budgetLabel).toBe("$70.00 total (ad set level)");
    expect(fields.dateRangeLabel).toBe("Starts Dec 5, 2026, ends Dec 12, 2026 (7 days)");
    expect(fields.targetingSummary).toContain("countries: US");
    expect(fields.targetingSummary).toContain("ages 30-65");
  });

  it("shows an ongoing daily budget with no end date when there's no end_time", () => {
    const fields = deriveLaunchCardFields(basePayload({ daily_budget: 2000 }));
    expect(fields.budgetLabel).toBe("$20.00/day (ad set level)");
    expect(fields.dateRangeLabel).toBe("Starts Dec 5, 2026, no end date - runs until paused");
  });

  it("never disagrees with itself: the same payload always derives the same fields", () => {
    const payload = basePayload({ lifetime_budget: 7000, end_time: "2026-12-12T18:00:00.000Z" });
    expect(deriveLaunchCardFields(payload)).toEqual(deriveLaunchCardFields(payload));
  });

  it("falls back to 'everyone' when no targeting restrictions are set", () => {
    const fields = deriveLaunchCardFields(basePayload({ daily_budget: 1000 }));
    expect(fields.targetingSummary).toBe("No targeting restrictions (everyone)");
  });

  it("includes the headline and call-to-action in the creative summary when present", () => {
    const fields = deriveLaunchCardFields(
      basePayload({ daily_budget: 1000, headline: "Out now", call_to_action: "SHOP_NOW" }),
    );
    expect(fields.creativeSummary).toContain("Out now");
    expect(fields.creativeSummary).toContain("Shop Now");
  });

  it("omits headline/CTA phrasing cleanly when neither is set", () => {
    const fields = deriveLaunchCardFields(basePayload({ daily_budget: 1000 }));
    expect(fields.creativeSummary).toBe('"Read the book everyone\'s talking about."');
  });

  it("formats the objective in plain title case without the OUTCOME_ prefix", () => {
    const fields = deriveLaunchCardFields(basePayload({ daily_budget: 1000 }));
    expect(fields.objective).toBe("Traffic");
  });
});
