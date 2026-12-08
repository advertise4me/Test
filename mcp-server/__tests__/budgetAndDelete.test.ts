import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCampaign,
  deleteOrArchiveVerifiedObject,
  getObjectName,
  migrateCampaignBudgetToAdSets,
  setObjectStatus,
  updateCampaign,
} from "../meta-client";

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

  // Dec 2026 bug fix: Meta rejects this call with error_subcode 4834011 ("Invalid
  // parameter") unless is_adset_budget_sharing_enabled is explicitly true/false - this
  // call always turns the campaign-level budget off, so it must always send false.
  it("explicitly disables ad-set budget sharing, since this always turns off the campaign budget", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));

    await migrateCampaignBudgetToAdSets(config, "campaign_1", [{ adSetId: "as_1", dailyBudget: 2500 }]);

    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
    expect(body.get("is_adset_budget_sharing_enabled")).toBe("false");
  });

  it("propagates a Meta API error (e.g. a bad campaign id) rather than swallowing it", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: "Invalid parameter", code: 100 } }, false));
    await expect(migrateCampaignBudgetToAdSets(config, "bad_id", [{ adSetId: "as_1", dailyBudget: 100 }])).rejects.toThrow(
      "Invalid parameter",
    );
  });
});

describe("createCampaign - is_adset_budget_sharing_enabled", () => {
  // Dec 2026 bug fix: Meta's Graph API rejects POST /act_<id>/campaigns with
  // error_subcode 4834011 ("Invalid parameter") unless is_adset_budget_sharing_enabled is
  // explicitly true/false whenever the campaign itself has no budget (budget lives on its
  // ad sets instead). We always want false - true would let ad sets silently share up to
  // 20% of each other's budget, which this app never designed for or explained to users.
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends is_adset_budget_sharing_enabled=false when no campaign-level budget is set", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "campaign_1" }));

    await createCampaign(config, { name: "Fixed-length test", objective: "OUTCOME_TRAFFIC" });

    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
    expect(body.get("is_adset_budget_sharing_enabled")).toBe("false");
  });

  it("omits is_adset_budget_sharing_enabled when a campaign-level daily budget is set", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "campaign_1" }));

    await createCampaign(config, { name: "CBO campaign", objective: "OUTCOME_TRAFFIC", dailyBudget: 2000 });

    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
    expect(body.has("is_adset_budget_sharing_enabled")).toBe(false);
  });

  it("omits is_adset_budget_sharing_enabled when a campaign-level lifetime budget is set", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "campaign_1" }));

    await createCampaign(config, { name: "CBO campaign", objective: "OUTCOME_TRAFFIC", lifetimeBudget: 7000 });

    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
    expect(body.has("is_adset_budget_sharing_enabled")).toBe(false);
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

  // Regression guard for the Dec 2026 "delete fails with Meta's generic
  // object-not-found error" investigation: the request setObjectStatus
  // builds must stay byte-for-byte consistent with every other known-working
  // write call's shape (same base URL/version, same method, same headers,
  // same access_token attachment via the shared graphPost helper) rather
  // than ever drifting into a one-off construction (e.g. a raw HTTP DELETE,
  // or a call that forgets access_token) that would produce exactly this
  // kind of "looks like no permission" error even for a real object.
  it("builds a request structurally identical to another known-working status-changing call (updateCampaign)", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));
    await setObjectStatus(config, "campaign_1", "DELETED");
    const [deleteUrl, deleteInit] = fetchMock.mock.calls[0];

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));
    await updateCampaign(config, "campaign_1", { status: "PAUSED" });
    const [updateUrl, updateInit] = fetchMock.mock.calls[0];

    // Both calls target the same object id ("campaign_1"), so the full URL
    // (origin + API version + object id, no query string) must match
    // exactly - any divergence here would mean one of them is hitting a
    // different base URL or API version.
    expect(String(deleteUrl).split("?")[0]).toBe(String(updateUrl).split("?")[0]);
    expect(deleteInit.method).toBe(updateInit.method);
    expect(deleteInit.method).toBe("POST");
    expect(deleteInit.headers).toEqual(updateInit.headers);
    const deleteBody = new URLSearchParams(String(deleteInit.body));
    const updateBody = new URLSearchParams(String(updateInit.body));
    expect(deleteBody.get("access_token")).toBe(config.accessToken);
    expect(updateBody.get("access_token")).toBe(config.accessToken);
  });
});

describe("getObjectName", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GETs id,name for the object with access_token attached, same as any other read call", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "campaign_1", name: "7 Day Test" }));
    await getObjectName(config, "campaign_1");
    const [url] = fetchMock.mock.calls[0];
    const parsed = new URL(String(url));
    expect(parsed.pathname).toContain("/campaign_1");
    expect(parsed.searchParams.get("fields")).toBe("id,name");
    expect(parsed.searchParams.get("access_token")).toBe(config.accessToken);
  });
});

describe("deleteOrArchiveVerifiedObject", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches the object's real name, confirms it matches, then sends the status change", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ id: "campaign_1", name: "7 Day Test" }))
      .mockResolvedValueOnce(jsonResponse({ success: true }));

    await deleteOrArchiveVerifiedObject(config, "campaign_1", "7 Day Test", "DELETED");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, postInit] = fetchMock.mock.calls[1];
    expect(new URLSearchParams(String(postInit.body)).get("status")).toBe("DELETED");
  });

  it("refuses to delete/archive, and never sends the status POST, when the real name doesn't match", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "campaign_1", name: "Some Other Campaign" }));

    await expect(
      deleteOrArchiveVerifiedObject(config, "campaign_1", "7 Day Test", "DELETED"),
    ).rejects.toThrow(/Some Other Campaign/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("propagates a genuine Meta API error from the lookup (e.g. a stale/garbled id) without ever POSTing", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            message:
              "Unsupported post request. Object with ID '120237824901234567' does not exist, cannot be loaded " +
              "due to missing permissions, or does not support this operation.",
            code: 100,
          },
        },
        false,
      ),
    );

    await expect(
      deleteOrArchiveVerifiedObject(config, "120237824901234567", "7 Day Test", "DELETED"),
    ).rejects.toThrow("does not exist");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
