import { z } from "zod";
import { isCampaignGoal, type CampaignGoal } from "@/lib/campaignPresets";
import { isLocationSelectionComplete } from "@/lib/locationTargeting";

// The validated shape of CampaignWidget.tsx step 5's payload to
// POST /api/campaigns/launch (new-campaign-widget spec, Phase 6). Nothing
// here is trusted beyond "well-formed" - the ad account, Page, and business
// profile the launch actually uses are all resolved server-side from the
// logged-in session, never read from this body (see
// app/api/campaigns/launch/route.ts).

// A resolved Meta geo-search result (lib/locationTargeting.ts's GeoKey) - or
// null, for whichever of country/region/city the chosen granularity doesn't
// need. Nullable rather than optional so every granularity's payload shape
// is the same four keys, just some null.
const geoKeySchema = z.object({ key: z.string().min(1), name: z.string().min(1) }).nullable();

// The Where step's granularity selection (new-campaign-widget spec, Phase
// 8) - exactly lib/locationTargeting.ts's LocationTargetingSelection, kept
// in lockstep by hand (same convention as buildLaunchBundleInput's own
// types) since this is the request-validation boundary, not that module's
// own type.
export const locationSelectionSchema = z
  .object({
    granularity: z.enum(["country", "state", "city", "open"]),
    country: geoKeySchema,
    region: geoKeySchema,
    city: geoKeySchema,
    radiusMiles: z.number().positive(),
  })
  .refine(isLocationSelectionComplete, {
    message: "The selected location isn't fully resolved yet - pick a match from the location search.",
  });

export const campaignLaunchRequestSchema = z
  .object({
    // Generated once by the widget on reaching the Review step and kept
    // stable across retries/double-taps - see lib/campaignLaunch.ts for how
    // this makes the endpoint idempotent.
    launchId: z.string().uuid(),
    goal: z.custom<CampaignGoal>(isCampaignGoal, { message: "A valid campaign goal is required." }),
    // Confirmed/edited by the user on the widget's Goal step (step 1) -
    // every goal's ad sends this as its link (lib/campaignLaunchPayload.ts),
    // so it's required here rather than silently falling back to
    // BusinessProfile.websiteUrl server-side.
    destinationUrl: z.string().trim().min(1, "A destination URL is required."),
    location: locationSelectionSchema,
    // Plain-language place name for the chosen location (e.g. "Miami, FL",
    // "Florida", "United States") - drives campaign/ad-set naming and the
    // Review step summary only; targeting itself comes from `location`
    // above (lib/locationTargeting.ts's buildLocationTargeting).
    locationLabel: z.string().trim().min(1, "A location is required."),
    // Dollars, matching CampaignWidget's own form state (form.dailyBudget) -
    // converted to the ad account's minor currency unit (cents) only at the
    // point this becomes a Meta API call (lib/campaignLaunchPayload.ts).
    dailyBudget: z.number().positive(),
    mediaKind: z.enum(["image", "video"]),
    // The image hash or video id the media upload step already returned.
    mediaRef: z.string().trim().min(1, "An uploaded image or video is required."),
    // Required alongside a video mediaKind - Meta's video_data needs a
    // still-frame thumbnail image hash (see lib/creativeSpec.ts's
    // generateVideoThumbnail).
    videoThumbnailHash: z.string().trim().min(1).optional().nullable(),
    // Up to two extra image uploads for Meta's other basic placement shapes
    // (new-campaign-widget spec, Creative step) alongside the required 1:1
    // mediaRef above - 4:5 (fourFive) and 9:16 (nineSixteen), each optional
    // and independently removable. Image-only; ignored for a video
    // mediaKind. Already uploaded to Meta (see app/api/media/upload/
    // route.ts) by the time they reach here, so these are just hashes.
    // Accepted and stored, but NOT currently wired into ad delivery - see
    // lib/campaignLaunchPayload.ts's buildLaunchBundleInput, which only
    // ever uses mediaRef (the 1:1 image) as the creative's imageHash.
    additionalImageHashes: z
      .object({
        fourFive: z.string().trim().min(1).optional(),
        nineSixteen: z.string().trim().min(1).optional(),
      })
      .optional(),
    headline: z.string().trim().max(40).optional(),
    primaryText: z.string().trim().min(1, "Ad copy is required.").max(300),
    // The two widget step-5 checkboxes/buttons: both must be true for the
    // launch to ever activate anything - see lib/campaignLaunch.ts.
    goLive: z.boolean(),
    confirmedSpend: z.boolean(),
  })
  .refine((data) => data.mediaKind !== "video" || Boolean(data.videoThumbnailHash), {
    message: "A video creative needs its auto-generated thumbnail hash.",
    path: ["videoThumbnailHash"],
  });

export type CampaignLaunchRequest = z.infer<typeof campaignLaunchRequestSchema>;
export type LocationSelectionRequest = z.infer<typeof locationSelectionSchema>;
