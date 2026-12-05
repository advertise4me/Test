import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateCampaignBudgetToAdSets, setObjectStatus } from "../meta-client";

// Exercises the two Dec 2026 follow-up write calls against a mocked fetch -
// never real Meta credentials - so the exact request shape sent to Meta's
// Graph API is pinned down: migrateCampaignBudgetToAdSets's adset_budgets
// JSON body (the documented way to turn off an existing campaign's
// campaign-level budget - see lib/budgetMigration.ts) and setObjectStatus's
// plain status POST (used for both delete and archive - see
// lib/deleteCardFields.ts).

const config = { accessToken: "test-token", adAccountId: "act_123" };

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
}

describe("migrateCampaignBudgetToAdSets", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("POSTs adset_budgets to the campaign id with every allocation", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));

    await migrateCampaignBudgetToAdSets(config, "campaign_1", [
      { adSetId: "as_1", dailyBudget: 2500 },
      { adSetId: "as_2", dailyBudget: 2500 },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/campaign_1");
    const body = new URLSearchParams(String(init.body));
    expect(JSON.parse(body.get("adset_budgets")!)).toEqual([
      { adset_id: "as_1", daily_budget: "2500" },
      { adset_id: "as_2", daily_budget: "2500" },
    ]);
  });

  it("sends lifetime_budget, not daily_budget, for a lifetime allocation", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));

    await migrateCampaignBudgetToAdSets(config, "campaign_1", [{ adSetId: "as_1", lifetimeBudget: 7000 }]);

    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
    expect(JSON.parse(body.get("adset_budgets")!)).toEqual([{ adset_id: "as_1", lifetime_budget: "7000" }]);
  });

  it("propagates a Meta API error (e.g. a bad campaign id) rather than swallowing it", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: "Invalid parameter", code: 100 } }, false));
    await expect(migrateCampaignBudgetToAdSets(config, "bad_id", [{ adSetId: "as_1", dailyBudget: 100 }])).rejects.toThrow(
      "Invalid parameter",
    );
  });
});

describe("setObjectStatus", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("POSTs status=DELETED to the object id", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));
    await setObjectStatus(config, "campaign_1", "DELETED");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/campaign_1");
    expect(new URLSearchParams(String(init.body)).get("status")).toBe("DELETED");
  });

  it("POSTs status=ARCHIVED to the object id", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));
    await setObjectStatus(config, "adset_1", "ARCHIVED");
    const [, init] = fetchMock.mock.calls[0];
    expect(new URLSearchParams(String(init.body)).get("status")).toBe("ARCHIVED");
  });
});
