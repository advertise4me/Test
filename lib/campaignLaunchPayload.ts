import { getCampaignGoalPreset, type CampaignGoal } from "@/lib/campaignPresets";
import type { LaunchCampaignBundleInput } from "@/mcp-server/meta-client";

// Builds the exact bundle mcp-server/meta-client.ts's launchCampaignBundle
// will send to Meta from the widget's Review-step payload (new-campaign-
// widget spec, Phase 6) - the one and only place that does this, so the
// launch endpoint's own bookkeeping and what's actually sent to Meta can
// never drift apart, same discipline as lib/launchCardFields.ts's
// equivalent for the chat-based flow. No I/O, no "server-only" import - a
// pure function, unit-testable on its own.

export interface CampaignLaunchPayload {
  goal: CampaignGoal;
  city: string;
  radiusMiles: number;
  /** Dollars, matching CampaignWidget's own form state - converted to minor units (cents) here. */
  dailyBudget: number;
  mediaKind: "image" | "video";
  /** The image hash or video id the media upload step already returned. */
  mediaRef: string;
  videoThumbnailHash?: string | null;
  headline?: string;
  primaryText: string;
}

export interface LaunchBusinessContext {
  businessName: string | null;
  /** Required - the route rejects the request earlier if this is missing. */
  websiteUrl: string;
}

export type LaunchBundleBase = Omit<
  LaunchCampaignBundleInput,
  "pageId" | "existingCampaignId" | "existingAdSetId" | "existingCreativeId"
>;

/**
 * this app has no user-facing concept of regulated ad verticals in the
 * widget flow (no special-ad-category picker exists here) - same
 * "un-regulated vertical" default the chat flow uses when the model omits
 * special_ad_categories. createCampaign still always sends an explicit
 * empty array to Meta, never an omitted field.
 */
export function buildLaunchBundleInput(
  payload: CampaignLaunchPayload,
  business: LaunchBusinessContext,
): LaunchBundleBase {
  const preset = getCampaignGoalPreset(payload.goal);
  const baseName = `${business.businessName?.trim() || "New campaign"} - ${preset.label} - ${payload.city}`;
  const dailyBudgetMinorUnits = Math.round(payload.dailyBudget * 100);
  const headline = payload.headline?.trim() || undefined;

  return {
    campaign: {
      name: baseName,
      objective: preset.objective,
    },
    adSet: {
      name: `${baseName} - Ad set`,
      optimizationGoal: preset.optimizationGoal,
      billingEvent: preset.billingEvent,
      // Known simplification: the widget only collects a city name + a
      // radius in miles, and this app has no geocoding step to turn that
      // into the lat/lng custom_locations Meta's radius targeting needs
      // (same category of known gap as meta-client.ts's own "interest and
      // behavior targeting... aren't supported yet" note). Country-level
      // targeting is the honest default until geocoding exists - it never
      // claims a radius restriction it doesn't actually enforce. The city/
      // radius the user entered still drives the Review step's plain-
      // language summary and the campaign/ad-set naming above.
      targeting: { countries: ["US"] },
      dailyBudget: dailyBudgetMinorUnits,
    },
    ad: {
      name: `${baseName} - Ad 1`,
      link: business.websiteUrl,
      message: payload.primaryText,
      headline,
      callToAction: preset.ctaType,
      ...(payload.mediaKind === "video"
        ? { videoId: payload.mediaRef, videoThumbnailImageHash: payload.videoThumbnailHash ?? undefined }
        : { imageHash: payload.mediaRef }),
    },
  };
}
