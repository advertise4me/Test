import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

// In-memory stand-in for the campaign_launch table, keyed by launchId -
// close enough to real Prisma behavior (unique constraint on launchId) for
// these tests without a real database (same convention as
// lib/__tests__/businessProfile.test.ts - see vitest.config.ts's scoping
// note: this suite runs against mocks, not a live Postgres instance).
const { findUnique, create, update, updateMany, rows } = vi.hoisted(() => {
  const rows = new Map<string, Record<string, unknown>>();
  let nextId = 1;
  return {
    rows,
    findUnique: vi.fn(async ({ where }: { where: { launchId: string } }) => rows.get(where.launchId) ?? null),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      if (rows.has(data.launchId as string)) {
        const err = new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields: (`launchId`)", {
          code: "P2002",
          clientVersion: "6.19.3",
        });
        throw err;
      }
      const row = { id: `row_${nextId++}`, ...data };
      rows.set(data.launchId as string, row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const existing = [...rows.values()].find((r) => r.id === where.id);
      if (!existing) throw new Error(`no row with id ${where.id}`);
      const updated = { ...existing, ...data };
      rows.set(existing.launchId as string, updated);
      return updated;
    }),
    // Mirrors Prisma's real updateMany semantics closely enough for the
    // claim-mutex test below: only matches (and updates) a row whose
    // current status still equals what the caller expects, same
    // conditional-update trick a real Postgres UPDATE ... WHERE status = $1
    // gives for free via row-level locking.
    updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) => {
      const existing = [...rows.values()].find((r) => r.id === where.id && r.status === where.status);
      if (!existing) return { count: 0 };
      rows.set(existing.launchId as string, { ...existing, ...data });
      return { count: 1 };
    }),
  };
});

vi.mock("@/lib/db", () => ({
  prisma: { campaignLaunch: { findUnique, create, update, updateMany } },
}));

import { launchCampaign, buildAdsManagerUrl } from "../campaignLaunch";
import type { LaunchBundleBase } from "../campaignLaunchPayload";

const config = { accessToken: "test-token", adAccountId: "act_123" };

function bundle(): LaunchBundleBase {
  return {
    campaign: { name: "Joe's Pizza - Get calls - Miami", objective: "OUTCOME_LEADS" },
    adSet: {
      name: "Joe's Pizza - Get calls - Miami - Ad set",
      optimizationGoal: "LEAD_GENERATION",
      billingEvent: "IMPRESSIONS",
      targeting: { countries: ["US"] },
      dailyBudget: 2500,
    },
    ad: {
      name: "Joe's Pizza - Get calls - Miami - Ad 1",
      link: "https://joespizza.example",
      message: "Call us today.",
      headline: "Fast service",
      callToAction: "CALL_NOW",
      imageHash: "image_hash_abc",
    },
  };
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
}

describe("launchCampaign", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    rows.clear();
    findUnique.mockClear();
    create.mockClear();
    update.mockClear();
    updateMany.mockClear();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockHappyPath() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });
  }

  it("creates the full paused bundle on a clean run and records it complete", async () => {
    mockHappyPath();

    const outcome = await launchCampaign({
      userId: "user_1",
      launchId: "11111111-1111-1111-1111-111111111111",
      config,
      bundle: bundle(),
      pageId: "page_1",
      activate: false,
    });

    expect(outcome.repeat).toBe(false);
    expect(outcome.status).toBe("complete");
    expect(outcome.createdIds).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_1",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    // Never activated when activate is false.
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/campaigns") && !(url as string).includes("/adcreatives"))).toHaveLength(1);

    const savedRow = [...rows.values()][0];
    expect(savedRow.status).toBe("complete");
  });

  it("is idempotent on a repeat call with the same launchId (double-tap): makes no further Meta calls and returns the cached result", async () => {
    mockHappyPath();
    const launchId = "22222222-2222-2222-2222-222222222222";

    const first = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });
    expect(first.status).toBe("complete");
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });

    expect(second.repeat).toBe(true);
    expect(second.status).toBe("complete");
    expect(second.createdIds).toEqual(first.createdIds);
    // Not one single additional Meta call on the repeat.
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("handles a genuine concurrent double-tap (two requests racing on the same brand-new launchId) with exactly one campaign's worth of Meta calls", async () => {
    mockHappyPath();
    const launchId = "33333333-3333-3333-3333-333333333333";

    // True concurrency, not a sequential retry: both requests start before
    // either has recorded an outcome. Exactly one should win the claim and
    // actually call Meta; the other must back off without calling Meta at
    // all (never redo the work, never silently return a different answer).
    const [a, b] = await Promise.all([
      launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false }),
      launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false }),
    ]);

    // Exactly one row for this launchId - the loser's create() failed with
    // P2002 and fell back to reading the winner's row instead of inserting
    // a second one.
    expect(rows.size).toBe(1);

    const winner = a.createdIds.campaignId ? a : b;
    const loser = a.createdIds.campaignId ? b : a;
    expect(winner.status).toBe("complete");
    expect(winner.createdIds).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_1",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    // The loser made no Meta calls of its own and never fabricated a result -
    // it reports "still being processed" instead.
    expect(loser.createdIds).toEqual({});
    expect(loser.errorMessage).toMatch(/already being processed/i);

    // Only one campaign's worth of Meta calls total - never two.
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/campaigns") && !(url as string).includes("/adcreatives"))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/adsets"))).toHaveLength(1);
  });

  it("serializes two concurrent retries of the same failed launchId via the claim mutex, so only one re-attempts Meta", async () => {
    // First attempt fails at the ad set step.
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) return jsonResponse({ error: { message: "boom", code: 1 } }, false);
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      throw new Error(`Unexpected URL: ${url}`);
    });
    const launchId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const failed = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });
    expect(failed.status).toBe("partial");

    // Two concurrent retries race for the same now-"failed"/"partial" row.
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL on retry (should not recreate the campaign): ${url}`);
    });

    const [a, b] = await Promise.all([
      launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false }),
      launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false }),
    ]);

    const winner = a.createdIds.adId ? a : b;
    const loser = a.createdIds.adId ? b : a;
    expect(winner.status).toBe("complete");
    expect(loser.errorMessage).toMatch(/already being processed/i);
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/adsets"))).toHaveLength(1);
  });

  it("deliberately fails at the ad-set step, keeps the campaign recorded, and leaves it PAUSED", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) {
        return jsonResponse({ error: { message: "Ad set budget is below the minimum for this optimization goal.", code: 100 } }, false);
      }
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });
    const launchId = "44444444-4444-4444-4444-444444444444";

    const outcome = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });

    expect(outcome.status).toBe("partial");
    expect(outcome.failedStep).toBe("ad_set");
    expect(outcome.createdIds.campaignId).toBe("campaign_1");
    expect(outcome.createdIds.adSetId).toBeUndefined();
    expect(outcome.errorMessage).toContain("ad set");
    expect(outcome.errorMessage).toContain("Nothing is live or spending yet");

    // Campaign-creation call must have explicitly forced PAUSED, same as the
    // chat flow's launch_campaign tool (never trust a default).
    const campaignCall = fetchMock.mock.calls.find(([url]) => (url as string).includes("/campaigns"));
    const params = new URLSearchParams(String(campaignCall?.[1]?.body));
    expect(params.get("status")).toBe("PAUSED");
  });

  it("resumes a retry from the recorded campaign id instead of recreating it, and completes", async () => {
    // First attempt: campaign succeeds, ad set fails.
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) return jsonResponse({ error: { message: "Temporary Meta outage.", code: 2 } }, false);
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      throw new Error(`Unexpected URL in first attempt: ${url}`);
    });
    const launchId = "55555555-5555-5555-5555-555555555555";
    const failed = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });
    expect(failed.status).toBe("partial");
    expect(failed.createdIds.campaignId).toBe("campaign_1");

    // Retry: ad set now succeeds. The campaign must NOT be recreated.
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
      if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
      if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
      throw new Error(`Unexpected URL on retry (should not recreate the campaign): ${url}`);
    });

    const retried = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });

    expect(retried.status).toBe("complete");
    expect(retried.createdIds).toEqual({
      campaignId: "campaign_1",
      adSetId: "adset_1",
      creativeId: "creative_1",
      adId: "ad_1",
    });
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/campaigns") && !(url as string).includes("/adcreatives"))).toBe(false);
  });

  it("flips campaign -> ad set -> ad to ACTIVE in order only after full paused creation succeeds, when activate is true", async () => {
    const activateCalls: string[] = [];
    // Creation calls are always account-scoped (/act_123/<resource>);
    // activation/update calls POST to a bare /{objectId} with no account
    // prefix at all - check that first, since e.g. "/adset_1" is otherwise
    // also a substring match for a naive "/ads" check.
    fetchMock.mockImplementation(async (url: string, init?: { body?: string }) => {
      if (url.includes("act_123")) {
        if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
        if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
        if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
        if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
        throw new Error(`Unexpected account-scoped URL in test: ${url}`);
      }
      // Activation calls hit POST /{id} with status=ACTIVE in the body.
      const body = String(init?.body ?? "");
      if (body.includes("status=ACTIVE")) {
        activateCalls.push(url);
        return jsonResponse({ success: true });
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    });
    const launchId = "66666666-6666-6666-6666-666666666666";

    const outcome = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: true });

    expect(outcome.status).toBe("complete");
    expect(outcome.createdIds.activated).toEqual({ campaign: true, adSet: true, ad: true });
    // Order: campaign, then ad set, then ad.
    expect(activateCalls).toEqual([
      "https://graph.facebook.com/v22.0/campaign_1",
      "https://graph.facebook.com/v22.0/adset_1",
      "https://graph.facebook.com/v22.0/ad_1",
    ]);
  });

  it("never activates anything if creation fails partway, even when activate is true", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/adsets")) return jsonResponse({ error: { message: "boom", code: 1 } }, false);
      if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
      throw new Error(`Unexpected URL in test: ${url}`);
    });
    const launchId = "77777777-7777-7777-7777-777777777777";

    const outcome = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: true });

    expect(outcome.status).toBe("partial");
    expect(outcome.failedStep).toBe("ad_set");
    // No activation attempt should ever have been made - creation never
    // finished (no ad id yet).
    expect(fetchMock.mock.calls.some(([, init]) => String((init as { body?: string } | undefined)?.body ?? "").includes("status=ACTIVE"))).toBe(
      false,
    );
  });

  it("stops activation at the failed step, leaves the rest paused, and resumes only the remaining activation step(s) on retry", async () => {
    // Full creation succeeds; campaign activates; ad set activation fails.
    // Same account-scoped-vs-bare-id distinction as the test above.
    fetchMock.mockImplementation(async (url: string, init?: { body?: string }) => {
      if (url.includes("act_123")) {
        if (url.includes("/adcreatives")) return jsonResponse({ id: "creative_1" });
        if (url.includes("/adsets")) return jsonResponse({ id: "adset_1" });
        if (url.includes("/campaigns")) return jsonResponse({ id: "campaign_1" });
        if (url.includes("/ads")) return jsonResponse({ id: "ad_1" });
        throw new Error(`Unexpected account-scoped URL in test: ${url}`);
      }
      const body = String(init?.body ?? "");
      if (url.endsWith("/campaign_1") && body.includes("status=ACTIVE")) return jsonResponse({ success: true });
      if (url.endsWith("/adset_1") && body.includes("status=ACTIVE")) {
        return jsonResponse({ error: { message: "Ad set is missing a required field.", code: 100 } }, false);
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    });
    const launchId = "88888888-8888-8888-8888-888888888888";

    const firstTry = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: true });
    expect(firstTry.status).toBe("partial");
    expect(firstTry.failedStep).toBe("activate_ad_set");
    expect(firstTry.createdIds.activated).toEqual({ campaign: true, adSet: false, ad: false });
    expect(firstTry.errorMessage).toContain("Nothing is spending yet");

    // Retry: ad set activation now succeeds. The campaign must not be
    // re-activated (its update call would 500 in this mock if attempted),
    // and creation must not be redone at all.
    fetchMock.mockReset();
    const secondTryCalls: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: { body?: string }) => {
      secondTryCalls.push(url);
      const body = String(init?.body ?? "");
      if (url.endsWith("/campaign_1")) throw new Error("must not re-activate the campaign on retry");
      if (url.endsWith("/adset_1") && body.includes("status=ACTIVE")) return jsonResponse({ success: true });
      if (url.endsWith("/ad_1") && body.includes("status=ACTIVE")) return jsonResponse({ success: true });
      throw new Error(`Unexpected URL on activation retry: ${url}`);
    });

    const secondTry = await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: true });

    expect(secondTry.status).toBe("complete");
    expect(secondTry.createdIds.activated).toEqual({ campaign: true, adSet: true, ad: true });
    expect(secondTryCalls).toEqual([
      "https://graph.facebook.com/v22.0/adset_1",
      "https://graph.facebook.com/v22.0/ad_1",
    ]);
  });

  it("rejects a launchId that belongs to a different user", async () => {
    mockHappyPath();
    const launchId = "99999999-9999-9999-9999-999999999999";
    await launchCampaign({ userId: "user_1", launchId, config, bundle: bundle(), pageId: "page_1", activate: false });

    await expect(
      launchCampaign({ userId: "user_2", launchId, config, bundle: bundle(), pageId: "page_1", activate: false }),
    ).rejects.toThrow(/does not belong/);
  });
});

describe("buildAdsManagerUrl", () => {
  it("strips the act_ prefix for the act query parameter and includes the campaign id", () => {
    expect(buildAdsManagerUrl("act_123456789", "campaign_1")).toBe(
      "https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=123456789&selected_campaign_ids=campaign_1",
    );
  });
});
