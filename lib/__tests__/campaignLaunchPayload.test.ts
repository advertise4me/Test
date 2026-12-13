import { describe, expect, it } from "vitest";
import { buildLaunchBundleInput } from "../campaignLaunchPayload";
import type { LocationTargetingSelection } from "../locationTargeting";

// Pure data-shaping - no mocks needed. Exercises the one place that turns
// the widget's Review-step payload into exactly what will be sent to Meta
// (new-campaign-widget spec, Phase 6; location targeting rebuilt in Phase 8
// - see lib/__tests__/locationTargeting.test.ts for the four granularity
// cases in isolation).

const US = { key: "US", name: "United States" };
const FLORIDA = { key: "3847", name: "Florida" };
const MIAMI = { key: "2418779", name: "Miami" };

function cityLocation(radiusMiles = 10): LocationTargetingSelection {
  return { granularity: "city", country: US, region: FLORIDA, city: MIAMI, radiusMiles };
}

function baseImagePayload() {
  return {
    goal: "calls" as const,
    destinationUrl: "https://joespizza.example",
    location: cityLocation(),
    locationLabel: "Miami, FL",
    dailyBudget: 25,
    mediaKind: "image" as const,
    mediaRef: "image_hash_abc",
    primaryText: "Call us today for a free quote.",
    headline: "Fast, friendly service",
  };
}

const business = { businessName: "Joe's Pizza" };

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

  // Multi-format creative upload (new-campaign-widget spec, Creative step):
  // up to two extra image uploads (4:5, 9:16) alongside the required 1:1
  // mediaRef. At this pass, only mediaRef ever becomes the creative's
  // imageHash - additionalImageHashes is accepted/passed through (already
  // uploaded to Meta - see app/api/media/upload/route.ts) but deliberately
  // not folded into the Meta-bound bundle (app/api/campaigns/launch/
  // route.ts reads it directly to tell the user only the primary image is
  // live for now, rather than silently dropping it).
  describe("additionalImageHashes (multi-format creative upload)", () => {
    it("still uses only the 1:1 mediaRef as imageHash with no additional formats uploaded (1 image)", () => {
      const bundle = buildLaunchBundleInput(baseImagePayload(), business);
      expect(bundle.ad.imageHash).toBe("image_hash_abc");
    });

    it("doesn't fold a single additional format (2 images total) into the Meta-bound bundle", () => {
      const bundle = buildLaunchBundleInput(
        { ...baseImagePayload(), additionalImageHashes: { fourFive: "hash_4x5" } },
        business,
      );
      expect(bundle.ad.imageHash).toBe("image_hash_abc");
      expect(bundle.ad).not.toHaveProperty("additionalImageHashes");
    });

    it("doesn't fold both additional formats (3 images total) into the Meta-bound bundle either", () => {
      const bundle = buildLaunchBundleInput(
        { ...baseImagePayload(), additionalImageHashes: { fourFive: "hash_4x5", nineSixteen: "hash_9x16" } },
        business,
      );
      expect(bundle.ad.imageHash).toBe("image_hash_abc");
      expect(bundle.ad).not.toHaveProperty("additionalImageHashes");
      expect(bundle).not.toHaveProperty("additionalImageHashes");
    });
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

  it("uses the payload's confirmed destination URL as the ad's link, not a business-profile value", () => {
    const bundle = buildLaunchBundleInput({ ...baseImagePayload(), destinationUrl: "https://corrected.example" }, business);
    expect(bundle.ad.link).toBe("https://corrected.example");
  });

  it("falls back to a generic campaign name when no business name is set", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), { businessName: null });
    expect(bundle.campaign.name).toContain("New campaign");
  });

  it("drops a blank/whitespace-only headline instead of sending an empty string", () => {
    const bundle = buildLaunchBundleInput({ ...baseImagePayload(), headline: "   " }, business);
    expect(bundle.ad.headline).toBeUndefined();
  });

  it("uses the business name's location label for naming, not the targeting keys", () => {
    const bundle = buildLaunchBundleInput(baseImagePayload(), business);
    expect(bundle.campaign.name).toContain("Miami, FL");
  });

  describe("location targeting (all four granularities)", () => {
    it("targets by city key + radius for city-level granularity", () => {
      const bundle = buildLaunchBundleInput({ ...baseImagePayload(), location: cityLocation(25) }, business);
      expect(bundle.adSet.targeting).toEqual({ cities: [{ key: "2418779", radius: 25, distanceUnit: "mile" }] });
    });

    it("targets by region key for state-level granularity", () => {
      const location: LocationTargetingSelection = { granularity: "state", country: US, region: FLORIDA, city: null, radiusMiles: 10 };
      const bundle = buildLaunchBundleInput({ ...baseImagePayload(), location, locationLabel: "Florida" }, business);
      expect(bundle.adSet.targeting).toEqual({ regions: [{ key: "3847" }] });
    });

    it("targets by country code for country-level granularity", () => {
      const location: LocationTargetingSelection = { granularity: "country", country: US, region: null, city: null, radiusMiles: 10 };
      const bundle = buildLaunchBundleInput({ ...baseImagePayload(), location, locationLabel: "United States" }, business);
      expect(bundle.adSet.targeting).toEqual({ countries: ["US"] });
    });

    it("defaults open (no manual restriction) to the resolved home country", () => {
      const location: LocationTargetingSelection = { granularity: "open", country: US, region: null, city: null, radiusMiles: 10 };
      const bundle = buildLaunchBundleInput({ ...baseImagePayload(), location, locationLabel: "United States" }, business);
      expect(bundle.adSet.targeting).toEqual({ countries: ["US"] });
    });
  });
});
