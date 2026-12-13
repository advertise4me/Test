import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchCampaignBundle, type LaunchCampaignBundleInput } from "../meta-client";

// Meta's current (ODAX) campaign-creation enum - see
// https://developers.facebook.com/docs/marketing-api/campaign-structure.
// Passing anything outside this set (e.g. a legacy pre-ODAX objective name)
// gets rejected by Meta as "Invalid parameter".
const VALID_ODAX_OBJECTIVES = [
  "OUTCOME_APP_PROMOTION",
  "OUTCOME_AWARENESS",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_LEADS",
  "OUTCOME_SALES",
  "OUTCOME_TRAFFIC",
];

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

  it("always sends special_ad_categories and a valid ODAX objective on the campaign-creation call", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    // Deliberately omit specialAdCategories, as the model does for an
    // un-regulated vertical (e.g. a book launch) - this must still reach
    // Meta as an explicit empty array, never be left out of the body.
    await launchCampaignBundle(config, baseInput({ campaign: { name: "God and the Executive", objective: "OUTCOME_TRAFFIC" } }));

    const campaignCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/campaigns"));
    expect(campaignCall).toBeDefined();
    const params = new URLSearchParams(String(campaignCall?.[1]?.body));

    expect(params.has("special_ad_categories")).toBe(true);
    expect(JSON.parse(params.get("special_ad_categories") as string)).toEqual([]);

    const objective = params.get("objective");
    expect(objective).not.toBeNull();
    expect(VALID_ODAX_OBJECTIVES).toContain(objective);

    expect(params.get("status")).toBe("PAUSED");
    expect(params.get("name")).toBe("God and the Executive");
  });

  // Dec 2026 bug fix: launch_campaign always puts the budget on the ad set (never the
  // campaign), so the campaign-creation call must always explicitly disable ad-set budget
  // sharing or Meta rejects it with error_subcode 4834011 ("Invalid parameter").
  it("explicitly disables ad-set budget sharing on the campaign-creation call", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    await launchCampaignBundle(config, baseInput());

    const campaignCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/campaigns"));
    const params = new URLSearchParams(String(campaignCall?.[1]?.body));
    expect(params.get("is_adset_budget_sharing_enabled")).toBe("false");
  });

  // Dec 2026 bug fix: this app has no user-facing concept of "bid strategy", so
  // createAdSet must always send Meta's plain automatic bidding strategy
  // (LOWEST_COST_WITHOUT_CAP), which needs no bid_amount/bid_constraints -
  // never a bid_strategy that requires one without providing it (Meta rejects
  // that with error_subcode 2490487, "Bid Amount Or Bid Constraints Required
  // For Bid Strategy").
  it("sends the no-cap automatic bid strategy on the ad-set-creation call, with no bid_amount/bid_constraints", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    await launchCampaignBundle(config, baseInput());

    const adSetCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adsets"));
    const params = new URLSearchParams(String(adSetCall?.[1]?.body));
    expect(params.get("bid_strategy")).toBe("LOWEST_COST_WITHOUT_CAP");
    expect(params.has("bid_amount")).toBe(false);
    expect(params.has("bid_constraints")).toBe(false);
  });

  // Dec 2026 bug fix: Meta now rejects ad-set creation with error_subcode
  // 1870227 ("Advantage Audience Flag Required") unless targeting explicitly
  // opts in/out of Advantage Audience. Always 0 (disabled) - the review card
  // promises the user the exact location/age/gender shown, and Advantage
  // Audience would let Meta silently broaden targeting past that.
  it("explicitly disables Advantage Audience in the targeting spec on the ad-set-creation call", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    await launchCampaignBundle(config, baseInput());

    const adSetCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adsets"));
    const params = new URLSearchParams(String(adSetCall?.[1]?.body));
    const targeting = JSON.parse(params.get("targeting") as string);
    expect(targeting.targeting_automation.advantage_audience).toBe(0);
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

  // Dec 2026 bug fix, point 3: a retry's stored existingCampaignId can have been deleted
  // since the failed attempt (e.g. via delete_or_archive_object, or manually in Ads Manager -
  // this test account has had many test campaigns created and deleted). Meta refuses to
  // parent a new ad set under it with error_subcode 1815001 ("Requesting for deleted objects
  // is not supported in this endpoint"). The retry must treat that as "this campaign no
  // longer exists" and create a fresh one rather than failing forever on the dead id.
  it("falls back to a fresh campaign when the stored existingCampaignId was deleted since the last attempt", async () => {
    let campaignCalls = 0;
    let adsetCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) {
        campaignCalls += 1;
        return jsonResponse({ id: "campaign_fresh" });
      }
      if (url.includes("/adsets")) {
        adsetCalls += 1;
        if (adsetCalls === 1) {
          return jsonResponse(
            {
              error: {
                message: "Requesting for deleted objects is not supported in this endpoint.",
                code: 100,
                error_subcode: 1815001,
                type: "OAuthException",
              },
            },
            false,
          );
        }
        return jsonResponse({ id: "adset_fresh" });
      }
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput({ existingCampaignId: "campaign_deleted" }));

    expect(result).toEqual({
      campaignId: "campaign_fresh",
      adSetId: "adset_fresh",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    expect(campaignCalls).toBe(1);
    expect(adsetCalls).toBe(2);

    const secondAdSetCall = fetchMock.mock.calls.filter(([url]) => (url as string).includes("/adsets"))[1];
    expect(secondAdSetCall?.[1]?.body).toContain("campaign_id=campaign_fresh");
  });

  it("surfaces the real error, and does not fall back, when ad-set creation under an existing campaign fails for an unrelated reason", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) {
        return jsonResponse(
          { error: { message: "Ad set budget is below the minimum for this optimization goal.", code: 100 } },
          false,
        );
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput({ existingCampaignId: "campaign_1" }));

    expect(result.campaignId).toBe("campaign_1");
    expect(result.failedStep).toBe("ad_set");
    expect(result.error).toBe("Ad set budget is below the minimum for this optimization goal.");
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/campaigns"))).toBe(false);
  });

  // Same fallback, one level down: existingAdSetId deleted since the last attempt. The ad
  // step must recreate the ad set (under the still-valid campaign) and retry, not fail.
  it("falls back to a fresh ad set when the stored existingAdSetId was deleted since the last attempt", async () => {
    let adsetCalls = 0;
    let adCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) {
        adsetCalls += 1;
        return jsonResponse({ id: "adset_fresh" });
      }
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) {
        adCalls += 1;
        if (adCalls === 1) {
          return jsonResponse(
            {
              error: {
                message: "Requesting for deleted objects is not supported in this endpoint.",
                code: 100,
                error_subcode: 1815001,
                type: "OAuthException",
              },
            },
            false,
          );
        }
        return jsonResponse({ id: "ad_1" });
      }
      throw new Error(`Unexpected URL in test (should not recreate the campaign): ${url}`);
    });

    const result = await launchCampaignBundle(
      config,
      baseInput({ existingCampaignId: "campaign_1", existingAdSetId: "adset_deleted" }),
    );

    expect(result).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_fresh",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    expect(adsetCalls).toBe(1);
    expect(adCalls).toBe(2);
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/campaigns"))).toBe(false);

    const adSetCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adsets"));
    expect(adSetCall?.[1]?.body).toContain("campaign_id=campaign_1");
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

  // Per-client Facebook Page assignment: the admin-assigned pageId (resolved
  // server-side from AdAccountAssignment, never trusted from the client -
  // see lib/adAccountAccess.ts) must reach Meta as object_story_spec.page_id
  // on the creative-creation call.
  it("includes the resolved page_id in the creative's object_story_spec when a Page is assigned", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    await launchCampaignBundle(config, baseInput({ pageId: "page_42" }));

    const creativeCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adcreatives"));
    expect(creativeCall).toBeDefined();
    const params = new URLSearchParams(String(creativeCall?.[1]?.body));
    const objectStorySpec = JSON.parse(params.get("object_story_spec") as string);
    expect(objectStorySpec.page_id).toBe("page_42");
  });

  // Phase 6 (new-campaign-widget spec): the widget's Creative step has
  // uploaded a video + auto-generated thumbnail since Phase 5, specifically
  // for whenever a launch call could use them - this is that call actually
  // using them. createAdCreative itself already supported video_data; this
  // is the bundle helper's input/wiring catching up to it.
  it("builds a video_data creative (not link_data/image_hash) when the ad carries a videoId", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(
      config,
      baseInput({ ad: { name: "Ad 1", link: "https://example.com", message: "Watch this", videoId: "video_1", videoThumbnailImageHash: "thumb_1" } }),
    );

    expect(result.failedStep).toBeUndefined();
    const creativeCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adcreatives"));
    const params = new URLSearchParams(String(creativeCall?.[1]?.body));
    const objectStorySpec = JSON.parse(params.get("object_story_spec") as string);
    expect(objectStorySpec.video_data).toEqual({
      video_id: "video_1",
      title: undefined,
      message: "Watch this",
      call_to_action: undefined,
      image_hash: "thumb_1",
    });
    expect(objectStorySpec.link_data).toBeUndefined();
  });

  // Instagram identity (Dec 2026 fix, point 3): the Page's linked Instagram
  // Business Account id, when resolved and stored on AdAccountAssignment,
  // must reach Meta as object_story_spec.instagram_actor_id alongside
  // page_id - see lib/adAccountAccess.ts's resolvePageInstagramIdentity.
  it("includes instagram_actor_id in the creative's object_story_spec when an Instagram account is linked", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    await launchCampaignBundle(config, baseInput({ pageId: "page_42", instagramActorId: "ig_actor_1" }));

    const creativeCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adcreatives"));
    const params = new URLSearchParams(String(creativeCall?.[1]?.body));
    const objectStorySpec = JSON.parse(params.get("object_story_spec") as string);
    expect(objectStorySpec.page_id).toBe("page_42");
    expect(objectStorySpec.instagram_actor_id).toBe("ig_actor_1");
  });

  it("omits instagram_actor_id entirely (not null) when no Instagram account is linked", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    await launchCampaignBundle(config, baseInput({ pageId: "page_42", instagramActorId: undefined }));

    const creativeCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/adcreatives"));
    const params = new URLSearchParams(String(creativeCall?.[1]?.body));
    const objectStorySpec = JSON.parse(params.get("object_story_spec") as string);
    expect(objectStorySpec.page_id).toBe("page_42");
    expect("instagram_actor_id" in objectStorySpec).toBe(false);
  });

  // Real production bug (Dec 2026): a stored instagramUserId can be non-null
  // but still unusable for ads - e.g. the Page's organic-only linked IG
  // account was never shared as an advertising asset with the Business
  // Manager - and Meta rejects it with "(#100) Param instagram_actor_id must
  // be a valid Instagram account id". createAdCreative must retry page-only
  // rather than failing the whole launch over a placement that can't
  // deliver anyway.
  it("retries the creative page-only and succeeds when Meta rejects the stored instagram_actor_id as invalid", async () => {
    let adcreativesCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) {
        adcreativesCalls += 1;
        if (adcreativesCalls === 1) {
          return jsonResponse(
            { error: { message: "(#100) Param instagram_actor_id must be a valid Instagram account id", code: 100, type: "OAuthException" } },
            false,
          );
        }
        return jsonResponse({ id: "creative_1" });
      }
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput({ pageId: "page_42", instagramActorId: "ig_bad" }));

    expect(result).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_1",
      creativeId: "creative_1",
      adId: "ad_1",
      instagramActorIdRejected: true,
    });
    expect(adcreativesCalls).toBe(2);

    const creativeCalls = fetchMock.mock.calls.filter(([url]) => (url as string).includes("/adcreatives"));
    const firstSpec = JSON.parse(new URLSearchParams(String(creativeCalls[0][1]?.body)).get("object_story_spec") as string);
    expect(firstSpec.instagram_actor_id).toBe("ig_bad");
    const secondSpec = JSON.parse(new URLSearchParams(String(creativeCalls[1][1]?.body)).get("object_story_spec") as string);
    expect("instagram_actor_id" in secondSpec).toBe(false);
    expect(secondSpec.page_id).toBe("page_42");
  });

  it("does not retry, and surfaces the real error, when the creative fails for an unrelated reason", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/adcreatives")) {
        return jsonResponse({ error: { message: "Invalid image hash.", code: 100, type: "OAuthException" } }, false);
      }
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const result = await launchCampaignBundle(config, baseInput({ pageId: "page_42", instagramActorId: "ig_actor_1" }));

    expect(result.failedStep).toBe("creative");
    expect(result.error).toBe("Invalid image hash.");
    const adcreativesCalls = fetchMock.mock.calls.filter(([url]) => (url as string).includes("/adcreatives"));
    expect(adcreativesCalls).toHaveLength(1);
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
