import { describe, expect, it } from "vitest";
import { prepareWriteAction, WRITE_TOOL_NAMES } from "@/lib/metaWriteGate";

// activate_campaign's slice of the confirmation gate - prepareWriteAction
// is what app/api/chat/route.ts calls to turn the model's proposed tool
// call into a pending action + card fields, before anything ever reaches
// Meta. See mcp-server/__tests__/activateCampaignBundle.test.ts for the
// actual Meta-facing activation logic this gate hands off to once
// confirmed.

describe("activate_campaign write gate", () => {
  it("is registered as a write tool, so it's never executed directly from chat", () => {
    expect(WRITE_TOOL_NAMES.has("activate_campaign")).toBe(true);
  });

  it("builds a spend-affecting card from a well-formed proposal, never inventing the name or budget", () => {
    const result = prepareWriteAction("activate_campaign", {
      campaign_id: "campaign_1",
      campaign_name: "Weekday Bookings",
      budget_type: "daily",
      budget_amount: 2000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.spendAffecting).toBe(true);
    if (!result.spendAffecting) throw new Error("expected spendAffecting");
    expect(result.activateBundle).toEqual({ campaignName: "Weekday Bookings", budgetLabel: "$20.00/day" });
    expect(result.spendDetails.objectName).toBe("Weekday Bookings");
    expect(result.spendDetails.budget).toBe("$20.00/day");
    expect(result.summary).toContain("Weekday Bookings");
    expect(result.summary).toContain("$20.00/day");
    expect(result.sanitizedInput).toEqual({
      campaign_id: "campaign_1",
      campaign_name: "Weekday Bookings",
      budget_type: "daily",
      budget_amount: 2000,
    });
  });

  it("refuses to build a card when the campaign name or budget is missing, rather than ever inventing one", () => {
    const result = prepareWriteAction("activate_campaign", { campaign_id: "campaign_1" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected not ok");
    expect(result.reason).toContain("list_campaigns");
  });

  it("refuses when budget_type isn't daily or lifetime", () => {
    const result = prepareWriteAction("activate_campaign", {
      campaign_id: "campaign_1",
      campaign_name: "Weekday Bookings",
      budget_type: "weekly",
      budget_amount: 2000,
    });
    expect(result.ok).toBe(false);
  });
});
