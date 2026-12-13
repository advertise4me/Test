import { getCampaignGoalPreset, type CampaignGoal } from "@/lib/campaignPresets";
import { buildLocationTargeting, type LocationTargetingSelection } from "@/lib/locationTargeting";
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
  /** Confirmed/edited by the user on the Goal step - sent as the ad's link, whatever the goal (new-campaign-widget spec, section 3, step 1). */
  destinationUrl: string;
  /** The Where step's granularity selection (new-campaign-widget spec, Phase 8) - feeds buildLocationTargeting below. */
  location: LocationTargetingSelection;
  /** Plain-language place name (e.g. "Miami, FL") - naming/display only, never fed into targeting. */
  locationLabel: string;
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
  const baseName = `${business.businessName?.trim() || "New campaign"} - ${preset.label} - ${payload.locationLabel}`;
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
      // Resolved via Meta's own location-search keys (new-campaign-widget
      // spec, Phase 8 - lib/locationTargeting.ts), not a lat/lng guess -
      // country/region/city-key targeting depending on which granularity
      // the Where step's user picked, "open" defaulting to the business's
      // home country.
      targeting: buildLocationTargeting(payload.location),
      dailyBudget: dailyBudgetMinorUnits,
    },
    ad: {
      name: `${baseName} - Ad 1`,
      link: payload.destinationUrl,
      message: payload.primaryText,
      headline,
      callToAction: preset.ctaType,
      ...(payload.mediaKind === "video"
        ? { videoId: payload.mediaRef, videoThumbnailImageHash: payload.videoThumbnailHash ?? undefined }
        : { imageHash: payload.mediaRef }),
    },
  };
}
