import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchCampaignBundle, type LaunchCampaignBundleInput } from "../meta-client";

// Exercises launch_campaign's sequencing (campaign -> ad set -> creative ->
// ad) and, deliberately, its partial-failure reporting (point 3 of the Dec
// 2026 bug fix) - without any real Meta credentials. Mocks only the actual
// network boundary (fetch) so the real createCampaign/createAdSet/
// createAdCreative/createAd/launchCampaignBundle code all run exactly as in
// production; only Meta's response is canned.

const config = { accessToken: "test-token", adAccountId: "act_123" };

function baseInput(overrides: Partial<LaunchCampaignBundleInput> = {}): LaunchCampaignBundleInput {
  return {
    campaign: { name: "God and the Executive", objective: "OUTCOME_TRAFFIC" },
    adSet: {
      name: "God and the Executive - Amazon Traffic",
      optimizationGoal: "LINK_CLICKS",
      targeting: { countries: ["US"] },
      lifetimeBudget: 7000,
      endTime: "2026-12-12T18:00:00.000Z",
    },
    ad: {
      name: "God and the Executive - Ad 1",
      link: "https://example.com/book",
      message: "Read the book everyone's talking about.",
      imageHash: "abc123",
    },
    pageId: "page_1",
    ...overrides,
  };
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
}

describe("launchCampaignBundle", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates the campaign, ad set, creative, and ad in order on a clean run", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput());

    expect(result).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_1",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    expect(result.failedStep).toBeUndefined();

    // Sequencing: the ad set call must have happened with the campaign id
    // the campaign call returned, and the ad call with the ad set + creative
    // ids - never invented, never out of order.
    const adSetCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adsets"));
    expect(adSetCall?.[1]?.body).toContain("campaign_id=campaign_1");
    const adCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/ads") && !(url as string).includes("adsets"));
    expect(adCall?.[1]?.body).toContain("adset_id=adset_1");
    expect(decodeURIComponent(String(adCall?.[1]?.body))).toContain("creative_1");
  });

  it("deliberately fails ad set creation and reports a partial failure that keeps the created campaign id", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) {
        return jsonResponse(
          { error: { message: "Ad set budget is below the minimum for this optimization goal.", code: 100 } },
          false,
        );
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput());

    expect(result.campaignId).toBe("campaign_1");
    expect(result.adSetId).toBeUndefined();
    expect(result.creativeId).toBeUndefined();
    expect(result.adId).toBeUndefined();
    expect(result.failedStep).toBe("ad_set");
    expect(result.error).toBe("Ad set budget is below the minimum for this optimization goal.");

    // Only the campaign and the failed ad set attempt should have been
    // called - never the creative or ad steps after a failure.
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/adcreatives"))).toHaveLength(0);
  });

  it("retries only the missing step(s), skipping a campaign that already exists", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test (should not recreate the campaign): ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput({ existingCampaignId: "campaign_1" }));

    expect(result).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_1",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/campaigns"))).toBe(false);
  });

  it("reports a plain failure with no campaign id when the very first step fails", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ error: { message: "Invalid OAuth access token.", code: 190 } }, false),
    );

    const result = await launchCampaignBundle(config, baseInput());
    expect(result.campaignId).toBeUndefined();
    expect(result.failedStep).toBe("campaign");
    expect(result.error).toBe("Invalid OAuth access token.");
  });

  it("fails the creative step in plain language when no Facebook Page is linked", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput({ pageId: undefined }));
    expect(result.campaignId).toBe("campaign_1");
    expect(result.adSetId).toBe("adset_1");
    expect(result.failedStep).toBe("creative");
    expect(result.error).toContain("No Facebook Page is linked");
  });
});
