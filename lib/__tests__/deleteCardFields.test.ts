import { describe, expect, it } from "vitest";
import { decideDeleteOrArchive, deriveDeleteCardFields } from "@/lib/deleteCardFields";

describe("decideDeleteOrArchive", () => {
  it("deletes an object confirmed to have spent exactly nothing", () => {
    const decision = decideDeleteOrArchive({ objectType: "ad_set", objectName: "Never launched", lifetimeSpend: 0 });
    expect(decision.action).toBe("delete");
    expect(decision.metaStatus).toBe("DELETED");
    expect(decision.hasSpent).toBe(false);
  });

  it("archives an object that has spent real money, however small", () => {
    const decision = decideDeleteOrArchive({ objectType: "campaign", objectName: "Fall Promo", lifetimeSpend: 1 });
    expect(decision.action).toBe("archive");
    expect(decision.metaStatus).toBe("ARCHIVED");
    expect(decision.hasSpent).toBe(true);
  });

  it("archives, never deletes, when spend couldn't be confirmed at all", () => {
    const decision = decideDeleteOrArchive({ objectType: "ad", objectName: "Ad 1" });
    expect(decision.action).toBe("archive");
    expect(decision.hasSpent).toBe(true);
    expect(decision.lifetimeSpend).toBeUndefined();
  });
});

describe("deriveDeleteCardFields", () => {
  it("names the object, states zero spend, and warns delete is permanent", () => {
    const decision = decideDeleteOrArchive({ objectType: "ad_set", objectName: "Never launched", lifetimeSpend: 0 });
    const fields = deriveDeleteCardFields(decision);
    expect(fields.objectLabel).toBe("Ad set");
    expect(fields.objectName).toBe("Never launched");
    expect(fields.spendLabel).toBe("This hasn't spent any money.");
    expect(fields.actionLabel).toContain("permanently delete");
    expect(fields.warningLabel).toMatch(/cannot be undone/i);
    expect(fields.action).toBe("delete");
  });

  it("states the real spend amount and recommends archiving instead of a false permanence warning", () => {
    const decision = decideDeleteOrArchive({ objectType: "campaign", objectName: "Fall Promo", lifetimeSpend: 4210 });
    const fields = deriveDeleteCardFields(decision);
    expect(fields.spendLabel).toBe("This has spent $42.10.");
    expect(fields.actionLabel).toContain("archive");
    expect(fields.warningLabel).not.toMatch(/cannot be undone/i);
    expect(fields.action).toBe("archive");
  });

  it("says spend couldn't be confirmed when it's unknown, and still only archives", () => {
    const decision = decideDeleteOrArchive({ objectType: "ad", objectName: "Ad 1" });
    const fields = deriveDeleteCardFields(decision);
    expect(fields.spendLabel).toMatch(/couldn't confirm/i);
    expect(fields.action).toBe("archive");
  });

  it("applies a currency suffix when given one", () => {
    const decision = decideDeleteOrArchive({ objectType: "campaign", objectName: "X", lifetimeSpend: 500 });
    const fields = deriveDeleteCardFields(decision, "CAD");
    expect(fields.spendLabel).toBe("This has spent $5.00 CAD.");
  });
});
