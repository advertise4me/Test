import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listAdSets, listAds, listCampaigns } from "../meta-client";

// Dec 2026 bug fix: Meta's list edges (campaigns/adsets/ads) return DELETED objects
// right alongside live ones unless effective_status is explicitly filtered. Handing a
// DELETED id on to a later insights/sub-edge call then fails with error_subcode 1815001
// ("Requesting for deleted objects is not supported in this endpoint") - e.g. a user
// deletes a campaign via delete_or_archive_object, and a later get_insights/list_ad_sets/
// list_ads call still references it. The fix is to never hand out a DELETED id in the
// first place. ARCHIVED stays visible by default - archiving is meant to keep an
// object's reporting history queryable, unlike deleting.

const config = { accessToken: "test-token", adAccountId: "act_123" };

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
}

describe("list functions exclude DELETED objects by default", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("listCampaigns drops DELETED campaigns but keeps ARCHIVED ones when no statusFilter is given", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          { id: "c_1", name: "Live", effective_status: "ACTIVE" },
          { id: "c_2", name: "Gone", effective_status: "DELETED" },
          { id: "c_3", name: "Kept for reporting", effective_status: "ARCHIVED" },
        ],
      }),
    );

    const result = await listCampaigns(config);

    expect(result.data.map((c) => (c as { id: string }).id)).toEqual(["c_1", "c_3"]);
  });

  it("listCampaigns respects an explicit statusFilter instead of applying the default exclusion", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: [{ id: "c_2", name: "Gone", effective_status: "DELETED" }] }),
    );

    const result = await listCampaigns(config, { statusFilter: ["DELETED"] });

    expect(result.data).toHaveLength(1);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(JSON.parse(url.searchParams.get("effective_status")!)).toEqual(["DELETED"]);
  });

  it("listAdSets drops DELETED ad sets", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          { id: "as_1", name: "Live", effective_status: "ACTIVE" },
          { id: "as_2", name: "Gone", effective_status: "DELETED" },
        ],
      }),
    );

    const result = await listAdSets(config);

    expect(result.data.map((a) => (a as { id: string }).id)).toEqual(["as_1"]);
  });

  it("listAds drops DELETED ads", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          { id: "ad_1", name: "Live", effective_status: "ACTIVE" },
          { id: "ad_2", name: "Gone", effective_status: "DELETED" },
        ],
      }),
    );

    const result = await listAds(config);

    expect(result.data.map((a) => (a as unknown as { id: string }).id)).toEqual(["ad_1"]);
  });
});
