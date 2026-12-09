import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_GOALS,
  getBudgetSuggestions,
  getCampaignGoalPreset,
  getFallbackDraft,
  isCampaignGoal,
} from "@/lib/campaignPresets";

describe("getCampaignGoalPreset", () => {
  it("maps every goal chip to a distinct, fully-populated Meta preset", () => {
    for (const goal of ["calls", "leads", "website", "messages"] as const) {
      const preset = getCampaignGoalPreset(goal);
      expect(preset.goal).toBe(goal);
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.objective.length).toBeGreaterThan(0);
      expect(preset.optimizationGoal.length).toBeGreaterThan(0);
      expect(preset.billingEvent.length).toBeGreaterThan(0);
      expect(preset.ctaType.length).toBeGreaterThan(0);
      expect(preset.destinationType.length).toBeGreaterThan(0);
    }
  });

  it("gives calls and leads the same Leads objective but different CTAs/destinations", () => {
    const calls = getCampaignGoalPreset("calls");
    const leads = getCampaignGoalPreset("leads");
    expect(calls.objective).toBe("OUTCOME_LEADS");
    expect(leads.objective).toBe("OUTCOME_LEADS");
    expect(calls.ctaType).not.toBe(leads.ctaType);
    expect(calls.destinationType).not.toBe(leads.destinationType);
  });

  it("is a pure deterministic lookup - same input always gives the same preset object shape", () => {
    expect(getCampaignGoalPreset("website")).toEqual(getCampaignGoalPreset("website"));
  });
});

describe("CAMPAIGN_GOALS", () => {
  it("lists exactly the four spec'd goal chips, in the Goal step's order", () => {
    expect(CAMPAIGN_GOALS.map((p) => p.goal)).toEqual(["calls", "leads", "website", "messages"]);
    expect(CAMPAIGN_GOALS.map((p) => p.label)).toEqual([
      "Get calls",
      "Get leads/form",
      "Website visits",
      "Messages",
    ]);
  });
});

describe("isCampaignGoal", () => {
  it("accepts the four known goal keys", () => {
    expect(isCampaignGoal("calls")).toBe(true);
    expect(isCampaignGoal("leads")).toBe(true);
    expect(isCampaignGoal("website")).toBe(true);
    expect(isCampaignGoal("messages")).toBe(true);
  });

  it("rejects anything else, including near-misses and non-strings", () => {
    expect(isCampaignGoal("call")).toBe(false);
    expect(isCampaignGoal("Calls")).toBe(false);
    expect(isCampaignGoal("")).toBe(false);
    expect(isCampaignGoal(undefined)).toBe(false);
    expect(isCampaignGoal(null)).toBe(false);
    expect(isCampaignGoal(123)).toBe(false);
    expect(isCampaignGoal({ goal: "calls" })).toBe(false);
  });
});

describe("getBudgetSuggestions", () => {
  it("returns a known category's hardcoded chip set", () => {
    expect(getBudgetSuggestions("restaurant")).toEqual([15, 25, 40]);
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(getBudgetSuggestions(" Restaurant ")).toEqual([15, 25, 40]);
    expect(getBudgetSuggestions("RETAIL")).toEqual(getBudgetSuggestions("retail"));
  });

  it("falls back to the default chip set for null, blank, or unknown categories", () => {
    const fallback = getBudgetSuggestions(null);
    expect(getBudgetSuggestions(undefined)).toEqual(fallback);
    expect(getBudgetSuggestions("")).toEqual(fallback);
    expect(getBudgetSuggestions("   ")).toEqual(fallback);
    expect(getBudgetSuggestions("some made-up category")).toEqual(fallback);
  });
});

describe("getFallbackDraft", () => {
  it("builds budgets from the category's chip set, in English by default", () => {
    const draft = getFallbackDraft("calls", "restaurant", "en");
    expect(draft.budgets.map((b) => b.dailyUsd)).toEqual([15, 25, 40]);
    expect(draft.budgets.every((b) => b.label.includes("/day"))).toBe(true);
    expect(draft.budgets.every((b) => b.why.length > 0)).toBe(true);
    expect(draft.headline.length).toBeGreaterThan(0);
    expect(draft.primaryText.length).toBeGreaterThan(0);
    expect(draft.cta.length).toBeGreaterThan(0);
    expect(draft.audienceNote.length).toBeGreaterThan(0);
  });

  it("drafts in Spanish when language is es", () => {
    const en = getFallbackDraft("leads", null, "en");
    const es = getFallbackDraft("leads", null, "es");
    expect(es.headline).not.toBe(en.headline);
    expect(es.primaryText).not.toBe(en.primaryText);
  });

  it("gives every goal its own distinct copy in both languages", () => {
    for (const language of ["en", "es"] as const) {
      const headlines = new Set(
        (["calls", "leads", "website", "messages"] as const).map((goal) => getFallbackDraft(goal, null, language).headline),
      );
      expect(headlines.size).toBe(4);
    }
  });

  it("falls back to the default chip set for an unknown/missing category", () => {
    expect(getFallbackDraft("website", null, "en").budgets.map((b) => b.dailyUsd)).toEqual(
      getBudgetSuggestions(null),
    );
  });
});
