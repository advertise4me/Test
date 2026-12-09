import { z } from "zod";
import { isCampaignGoal, type CampaignGoal } from "@/lib/campaignPresets";

// The validated shape of CampaignWidget.tsx step 5's payload to
// POST /api/campaigns/launch (new-campaign-widget spec, Phase 6). Nothing
// here is trusted beyond "well-formed" - the ad account, Page, and business
// profile the launch actually uses are all resolved server-side from the
// logged-in session, never read from this body (see
// app/api/campaigns/launch/route.ts).

export const campaignLaunchRequestSchema = z
  .object({
    // Generated once by the widget on reaching the Review step and kept
    // stable across retries/double-taps - see lib/campaignLaunch.ts for how
    // this makes the endpoint idempotent.
    launchId: z.string().uuid(),
    goal: z.custom<CampaignGoal>(isCampaignGoal, { message: "A valid campaign goal is required." }),
    city: z.string().trim().min(1, "A city is required."),
    radiusMiles: z.number().positive(),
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
