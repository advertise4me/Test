import { describe, expect, it } from "vitest";
import { deriveActivateCampaignCardFields } from "@/lib/activateCampaignCardFields";

describe("deriveActivateCampaignCardFields", () => {
  it("formats a daily budget as per-day", () => {
    const fields = deriveActivateCampaignCardFields({
      campaignName: "Weekday Bookings",
      budgetType: "daily",
      budgetAmount: 2000,
    });
    expect(fields.campaignName).toBe("Weekday Bookings");
    expect(fields.budgetLabel).toBe("$20.00/day");
  });

  it("formats a lifetime budget as a total", () => {
    const fields = deriveActivateCampaignCardFields({
      campaignName: "Fall Promo Test",
      budgetType: "lifetime",
      budgetAmount: 50000,
    });
    expect(fields.budgetLabel).toBe("$500.00 total");
  });

  it("includes the currency when given one", () => {
    const fields = deriveActivateCampaignCardFields(
      { campaignName: "Weekday Bookings", budgetType: "daily", budgetAmount: 2000 },
      "USD",
    );
    expect(fields.budgetLabel).toBe("$20.00 USD/day");
  });
});
