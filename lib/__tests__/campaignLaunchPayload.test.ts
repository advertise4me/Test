import { describe, expect, it } from "vitest";
import { buildLaunchBundleInput } from "../campaignLaunchPayload";

// Pure data-shaping - no mocks needed. Exercises the one place that turns
// the widget's Review-step payload into exactly what will be sent to Meta
// (new-campaign-widget spec, Phase 6).

function baseImagePayload() {
  return {
    goal: "calls" as const,
    city: "Miami, FL",
    radiusMiles: 10,
    dailyBudget: 25,
    mediaKind: "image" as const,
    mediaRef: "image_hash_abc",
    primaryText: "Call us today for a free quote.",
    headline: "Fast, friendly service",
  };
}

const business = { businessName: "Joe's Pizza", websiteUrl: "https://joespizza.example" };

describe("buildLaunchBundleInput", () => {
  it("converts the dollar daily budget to minor units (cents) on the ad set", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.adSet.dailyBudget).toBe(2500);
  });

  it("never sets a budget on the campaign itself (CBO never used by this flow - ad-set level only)", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.campaign).not.toHaveProperty("dailyBudget");
    expect(bundle.campaign).not.toHaveProperty("lifetimeBudget");
  });

  it("maps the goal preset's objective/optimizationGoal/billingEvent/ctaType through", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.campaign.objective).toBe("OUTCOME_LEADS");
    expect(bundle.adSet.optimizationGoal).toBe("LEAD_GENERATION");
    expect(bundle.adSet.billingEvent).toBe("IMPRESSIONS");
    expect(bundle.ad.callToAction).toBe("CALL_NOW");
  });

  it("uses an image hash for an image creative and no video fields", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.ad.imageHash).toBe("image_hash_abc");
    expect(bundle.ad.videoId).toBeUndefined();
    expect(bundle.ad.videoThumbnailImageHash).toBeUndefined();
  });

  it("uses a video id + thumbnail hash for a video creative and no imageHash", () => {
    const bundle = buildLaunchBundleInput(
      { ...baseImagePayload(), mediaKind: "video", mediaRef: "video_123", videoThumbnailHash: "thumb_hash_1" },
      business,
    );
    expect(bundle.ad.videoId).toBe("video_123");
    expect(bundle.ad.videoThumbnailImageHash).toBe("thumb_hash_1");
    expect(bundle.ad.imageHash).toBeUndefined();
  });

  it("uses the business profile's website as the ad's link", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.ad.link).toBe("https://joespizza.example");
  });

  it("falls back to a generic campaign name when no business name is set", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), { businessName: null, websiteUrl: business.websiteUrl });
    expect(bundle.campaign.name).toContain("New campaign");
  });

  it("drops a blank/whitespace-only headline instead of sending an empty string", () => {
    const bundle = buildLaunchBundleInput({ ...baseImagePayload(), headline: "   " }, business);
    expect(bundle.ad.headline).toBeUndefined();
  });

  it("defaults geo targeting to country-level (US) - no geocoding step exists for city/radius yet", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.adSet.targeting).toEqual({ countries: ["US"] });
  });
});
