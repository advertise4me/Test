import { describe, expect, it } from "vitest";
import {
  buildBudgetMigrationPlan,
  deriveBudgetMigrationCardFields,
  planToApiAllocations,
} from "@/lib/budgetMigration";

describe("buildBudgetMigrationPlan", () => {
  it("splits a daily campaign budget evenly across two ad sets", () => {
    const plan = buildBudgetMigrationPlan(
      { name: "Weekday Bookings", dailyBudget: 5000 },
      [
        { id: "as_1", name: "Men 25-44" },
        { id: "as_2", name: "Women 25-44" },
      ],
    );
    expect(plan.budgetType).toBe("daily");
    expect(plan.totalBudget).toBe(5000);
    expect(plan.allocations).toEqual([
      { adSetId: "as_1", adSetName: "Men 25-44", amount: 2500 },
      { adSetId: "as_2", adSetName: "Women 25-44", amount: 2500 },
    ]);
  });

  it("gives the remainder of an uneven split to the first ad set so the total matches exactly", () => {
    const plan = buildBudgetMigrationPlan(
      { name: "Fall Promo Test", lifetimeBudget: 10000 },
      [
        { id: "as_1", name: "A" },
        { id: "as_2", name: "B" },
        { id: "as_3", name: "C" },
      ],
    );
    expect(plan.allocations.map((a) => a.amount)).toEqual([3334, 3333, 3333]);
    expect(plan.allocations.reduce((sum, a) => sum + a.amount, 0)).toBe(10000);
  });

  it("puts the whole budget on the single ad set when there's only one", () => {
    const plan = buildBudgetMigrationPlan({ name: "Single", dailyBudget: 2000 }, [{ id: "as_1", name: "Only" }]);
    expect(plan.allocations).toEqual([{ adSetId: "as_1", adSetName: "Only", amount: 2000 }]);
  });

  it("throws when there are no ad sets to move the budget to", () => {
    expect(() => buildBudgetMigrationPlan({ name: "Empty", dailyBudget: 1000 }, [])).toThrow(/no ad sets/i);
  });

  it("throws when the campaign has no campaign-level budget at all", () => {
    expect(() => buildBudgetMigrationPlan({ name: "Already migrated" }, [{ id: "as_1", name: "A" }])).toThrow(
      /nothing to migrate/i,
    );
  });

  // A budget of exactly 0 is not "undefined" - make sure it isn't mistaken
  // for a real budget to migrate (this app's own caller, lib/metaWriteGate.ts's
  // prepareMigrateCampaignBudget, separately rejects a non-positive amount
  // before ever reaching this function, but this pure function must not
  // silently build a bogus $0.00 plan either if called directly).
  it("treats a budget of exactly 0 as a real amount to split, not as 'no budget' - callers must reject 0 upstream", () => {
    const plan = buildBudgetMigrationPlan({ name: "Edge case", dailyBudget: 0 }, [{ id: "as_1", name: "A" }]);
    expect(plan.allocations).toEqual([{ adSetId: "as_1", adSetName: "A", amount: 0 }]);
  });

  it("throws when both a daily and a lifetime budget are somehow set", () => {
    expect(() =>
      buildBudgetMigrationPlan({ name: "Bad", dailyBudget: 1000, lifetimeBudget: 2000 }, [{ id: "as_1", name: "A" }]),
    ).toThrow(/both/i);
  });
});

describe("planToApiAllocations", () => {
  it("maps a daily plan to dailyBudget allocations", () => {
    const plan = buildBudgetMigrationPlan({ name: "X", dailyBudget: 4000 }, [
      { id: "as_1", name: "A" },
      { id: "as_2", name: "B" },
    ]);
    expect(planToApiAllocations(plan)).toEqual([
      { adSetId: "as_1", dailyBudget: 2000 },
      { adSetId: "as_2", dailyBudget: 2000 },
    ]);
  });

  it("maps a lifetime plan to lifetimeBudget allocations", () => {
    const plan = buildBudgetMigrationPlan({ name: "X", lifetimeBudget: 7000 }, [{ id: "as_1", name: "A" }]);
    expect(planToApiAllocations(plan)).toEqual([{ adSetId: "as_1", lifetimeBudget: 7000 }]);
  });
});

describe("deriveBudgetMigrationCardFields", () => {
  it("labels a daily plan with /day on every line", () => {
    const plan = buildBudgetMigrationPlan({ name: "Weekday Bookings", dailyBudget: 5000 }, [
      { id: "as_1", name: "Men 25-44" },
      { id: "as_2", name: "Women 25-44" },
    ]);
    const fields = deriveBudgetMigrationCardFields(plan);
    expect(fields.campaignName).toBe("Weekday Bookings");
    expect(fields.totalBudgetLabel).toBe("$50.00/day");
    expect(fields.allocationLabels).toEqual(["Men 25-44: $25.00/day", "Women 25-44: $25.00/day"]);
  });

  it("labels a lifetime plan as a flat total with no /day suffix", () => {
    const plan = buildBudgetMigrationPlan({ name: "Fall Promo Test", lifetimeBudget: 7000 }, [
      { id: "as_1", name: "Only" },
    ]);
    const fields = deriveBudgetMigrationCardFields(plan);
    expect(fields.totalBudgetLabel).toBe("$70.00 total");
    expect(fields.allocationLabels).toEqual(["Only: $70.00 total"]);
  });

  it("never disagrees with itself: the same plan always derives the same fields", () => {
    const plan = buildBudgetMigrationPlan({ name: "X", dailyBudget: 3000 }, [{ id: "as_1", name: "A" }]);
    expect(deriveBudgetMigrationCardFields(plan)).toEqual(deriveBudgetMigrationCardFields(plan));
  });
});
