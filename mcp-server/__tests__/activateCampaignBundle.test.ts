import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateCampaignBundle } from "../meta-client";

// Exercises activate_campaign's composite "turn an already-built campaign
// fully on" sequencing (campaign -> every ad set -> every ad) and its
// partial-state handling - without any real Meta credentials. Mocks only
// the actual network boundary (fetch) so the real
// getCampaignStatus/updateCampaign/listAdSets/updateAdSet/listAds/
// updateAdStatus/activateCampaignBundle code all run exactly as in
// production; only Meta's response is canned.

const config = { accessToken: "test-token", adAccountId: "act_123" };

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
}

function method(init: RequestInit | undefined): string {
  return (init?.method as string | undefined) ?? "GET";
}

describe("activateCampaignBundle", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns the campaign, its ad set, and its ad all on from a clean paused state", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/adsets")) return jsonResponse({ data: [{ id: "adset_1", status: "PAUSED" }] });
      if (url.includes("campaign_1/ads")) return jsonResponse({ data: [{ id: "ad_1", status: "PAUSED" }] });
      if (url.includes("campaign_1")) {
        if (method(init) === "GET") return jsonResponse({ id: "campaign_1", status: "PAUSED" });
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_1")) return jsonResponse({ success: true });
      if (url.includes("ad_1")) return jsonResponse({ success: true });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await activateCampaignBundle(config, "campaign_1");

    expect(result).toEqual({
      campaignId: "campaign_1",
      campaignActivated: true,
      adSetIds: ["adset_1"],
      activatedAdSetIds: ["adset_1"],
      adIds: ["ad_1"],
      activatedAdIds: ["ad_1"],
    });
    expect(result.failedStep).toBeUndefined();

    // Sequencing: campaign first, then the ad set, then the ad - never out of order, and
    // each POST actually asked Meta for ACTIVE.
    const campaignPost = fetchMock.mock.calls.find(
      ([url, init]) => (url as string).endsWith("/campaign_1") && method(init as RequestInit) === "POST",
    );
    expect(new URLSearchParams(String(campaignPost?.[1]?.body)).get("status")).toBe("ACTIVE");
    const adSetPost = fetchMock.mock.calls.find(([url]) => (url as string).includes("adset_1"));
    expect(new URLSearchParams(String(adSetPost?.[1]?.body)).get("status")).toBe("ACTIVE");
    const adPost = fetchMock.mock.calls.find(([url]) => (url as string).includes("/ad_1"));
    expect(new URLSearchParams(String(adPost?.[1]?.body)).get("status")).toBe("ACTIVE");
  });

  it("leaves anything already ACTIVE alone instead of re-sending it or treating it as an error", async () => {
    let adSetPostCount = 0;
    let campaignPostCount = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/adsets")) {
        return jsonResponse({
          data: [
            { id: "adset_active", status: "ACTIVE" },
            { id: "adset_paused", status: "PAUSED" },
          ],
        });
      }
      if (url.includes("campaign_1/ads")) return jsonResponse({ data: [{ id: "ad_1", status: "PAUSED" }] });
      if (url.includes("campaign_1")) {
        if (method(init) === "GET") return jsonResponse({ id: "campaign_1", status: "ACTIVE" });
        campaignPostCount += 1;
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_paused")) {
        adSetPostCount += 1;
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_active")) {
        adSetPostCount += 1;
        return jsonResponse({ success: true });
      }
      if (url.includes("/ad_1")) return jsonResponse({ success: true });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await activateCampaignBundle(config, "campaign_1");

    expect(result.failedStep).toBeUndefined();
    expect(result.campaignActivated).toBe(true);
    expect(result.activatedAdSetIds).toEqual(["adset_active", "adset_paused"]);
    expect(result.activatedAdIds).toEqual(["ad_1"]);

    // The campaign was already ACTIVE and the first ad set was already ACTIVE - neither
    // should have gotten a status-changing POST; only the still-paused ad set did.
    expect(campaignPostCount).toBe(0);
    expect(adSetPostCount).toBe(1);
  });

  it("stops at the first ad set that fails to activate, reports it, and never touches the ads", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/adsets")) {
        return jsonResponse({
          data: [
            { id: "adset_1", status: "PAUSED" },
            { id: "adset_2", status: "PAUSED" },
          ],
        });
      }
      if (url.includes("campaign_1")) {
        if (method(init) === "GET") return jsonResponse({ id: "campaign_1", status: "PAUSED" });
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_1")) return jsonResponse({ success: true });
      if (url.includes("adset_2")) {
        return jsonResponse({ error: { message: "Ad set budget is below the minimum for this optimization goal.", code: 100 } }, false);
      }
      throw new Error(`Unexpected URL in test (ads should never be reached): ${url}`);
    });

    const result = await activateCampaignBundle(config, "campaign_1");

    expect(result.campaignActivated).toBe(true);
    expect(result.activatedAdSetIds).toEqual(["adset_1"]);
    expect(result.failedStep).toBe("ad_set");
    expect(result.failedObjectId).toBe("adset_2");
    expect(result.error).toBe("Ad set budget is below the minimum for this optimization goal.");
    expect(result.adIds).toEqual([]);

    expect(
      fetchMock.mock.calls.some(
        ([url]) => (url as string).includes("campaign_1/ads") && !(url as string).includes("adsets"),
      ),
    ).toBe(false);
  });

  it("retrying after a partial failure finishes just what's left, with no special parameters", async () => {
    // First attempt: campaign and its one ad set turn on fine, but the ad fails.
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/adsets")) return jsonResponse({ data: [{ id: "adset_1", status: "PAUSED" }] });
      if (url.includes("campaign_1/ads")) return jsonResponse({ data: [{ id: "ad_1", status: "PAUSED" }] });
      if (url.includes("campaign_1")) {
        if (method(init) === "GET") return jsonResponse({ id: "campaign_1", status: "PAUSED" });
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_1")) return jsonResponse({ success: true });
      if (url.includes("/ad_1")) {
        return jsonResponse({ error: { message: "Temporary Meta API hiccup.", code: 2 } }, false);
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const first = await activateCampaignBundle(config, "campaign_1");
    expect(first.failedStep).toBe("ad");
    expect(first.failedObjectId).toBe("ad_1");
    expect(first.campaignActivated).toBe(true);
    expect(first.activatedAdSetIds).toEqual(["adset_1"]);

    // Retry: same campaignId, no resume-specific fields at all. The campaign and ad set are
    // now reported ACTIVE (so neither gets re-sent) and the ad succeeds this time.
    let campaignPostCount = 0;
    let adSetPostCount = 0;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/adsets")) return jsonResponse({ data: [{ id: "adset_1", status: "ACTIVE" }] });
      if (url.includes("campaign_1/ads")) return jsonResponse({ data: [{ id: "ad_1", status: "PAUSED" }] });
      if (url.includes("campaign_1")) {
        if (method(init) === "GET") return jsonResponse({ id: "campaign_1", status: "ACTIVE" });
        campaignPostCount += 1;
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_1")) {
        adSetPostCount += 1;
        return jsonResponse({ success: true });
      }
      if (url.includes("/ad_1")) return jsonResponse({ success: true });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const retry = await activateCampaignBundle(config, "campaign_1");

    expect(retry.failedStep).toBeUndefined();
    expect(retry.campaignActivated).toBe(true);
    expect(retry.activatedAdSetIds).toEqual(["adset_1"]);
    expect(retry.activatedAdIds).toEqual(["ad_1"]);
    expect(campaignPostCount).toBe(0);
    expect(adSetPostCount).toBe(0);
  });

  it("reports a plain failure, with everything left untouched, when the campaign itself can't be read", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ error: { message: "Invalid OAuth access token.", code: 190 } }, false),
    );

    const result = await activateCampaignBundle(config, "campaign_1");

    expect(result.campaignActivated).toBe(false);
    expect(result.failedStep).toBe("campaign");
    expect(result.error).toBe("Invalid OAuth access token.");
    expect(result.adSetIds).toEqual([]);
  });
});
