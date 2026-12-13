import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/session";
import { resolveUserAdAccount } from "@/lib/adAccountAccess";
import { checkPageAssignment } from "@/lib/pageAssignmentGate";
import { getBusinessProfile, saveLastCampaignDefaults, updateWebsiteUrl } from "@/lib/businessProfile";
import { campaignLaunchRequestSchema } from "@/lib/campaignSchema";
import { buildLaunchBundleInput } from "@/lib/campaignLaunchPayload";
import { buildAdsManagerUrl, launchCampaign, type LaunchCreatedIds } from "@/lib/campaignLaunch";

// Backs CampaignWidget.tsx's Review step "Create (paused)" / "Create and go
// live now" buttons (new-campaign-widget spec, Phase 6). This is the only
// step in the whole widget that actually spends real ad budget, so unlike
// every other route in this app it deliberately never goes through the
// chat/Claude tool-use loop at all - it's a plain server-side function-call
// sequence straight into mcp-server/meta-client.ts's already-fixed
// createCampaign/createAdSet/createAdCreative/createAd/launchCampaignBundle,
// through lib/campaignLaunch.ts's idempotent orchestration.
//
// Every value that actually reaches Meta (ad account, Page, access token) is
// resolved server-side from the logged-in session - the request body only
// ever supplies what the widget itself collected (goal/destination
// URL/city/budget/creative/copy) plus the client-generated launchId, same
// trust boundary app/api/meta/confirm-action/route.ts already enforces for
// the chat flow. The destination URL is the one exception worth calling
// out: it used to be pulled from BusinessProfile.websiteUrl with no way for
// the user to see or correct it before launch - it's now a value the Goal
// step shows and lets the user edit, carried through verbatim (not
// re-resolved from the profile) so what they confirmed is what ships.

// Shown only when a stored Instagram actor id turned out to be unusable for
// ads and got dropped (see mcp-server/meta-client.ts's createAdCreative) -
// the launch still fully succeeded, just Facebook-only, so this is
// informational, never an error.
const INSTAGRAM_DROPPED_NOTE =
  "This ad will only run on Facebook - the linked Instagram account couldn't be used for ads. " +
  "Reconnect it from Settings > Connected accounts to also run on Instagram.";

// Shown only when the user uploaded a 4:5 and/or 9:16 image alongside the
// required 1:1 one (CampaignWidget.tsx's Creative step) - those extra
// images are uploaded and stored on Meta (so never silently dropped), but
// ad delivery still only ever uses the 1:1 image as the creative's single
// imageHash (see lib/campaignLaunchPayload.ts's buildLaunchBundleInput).
// Full per-placement delivery is a later phase.
const ADDITIONAL_IMAGES_NOTE =
  "Only the square (1:1) image is used for this ad right now - the extra format(s) you added are saved but not " +
  "yet shown to people; per-placement delivery is coming in a future update.";

function buildSuccessResponse(
  adAccountId: string,
  createdIds: LaunchCreatedIds,
  activated: boolean,
  hasAdditionalImages: boolean,
) {
  const notes = [
    ...(createdIds.instagramActorIdRejected ? [INSTAGRAM_DROPPED_NOTE] : []),
    ...(hasAdditionalImages ? [ADDITIONAL_IMAGES_NOTE] : []),
  ];
  return NextResponse.json({
    status: "complete" as const,
    campaignId: createdIds.campaignId,
    adSetId: createdIds.adSetId,
    creativeId: createdIds.creativeId,
    adId: createdIds.adId,
    live: activated && Boolean(createdIds.activated?.campaign && createdIds.activated?.adSet && createdIds.activated?.ad),
    adsManagerUrl: buildAdsManagerUrl(adAccountId, createdIds.campaignId as string),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  });
}

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = campaignLaunchRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }
  const payload = parsed.data;

  // Resolved server-side, never trusted from the body - same pattern as
  // app/api/meta/confirm-action/route.ts.
  let account: Awaited<ReturnType<typeof resolveUserAdAccount>>;
  try {
    account = await resolveUserAdAccount(userId);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
  if (!account) {
    return NextResponse.json(
      { error: "No ad account has been assigned to you yet. Ask the agency to assign one to your login." },
      { status: 403 },
    );
  }

  const pageCheck = checkPageAssignment("launch_campaign", account.pageId);
  if (!pageCheck.ok) {
    return NextResponse.json({ error: pageCheck.error, code: pageCheck.code }, { status: 403 });
  }

  const profile = await getBusinessProfile(userId);

  const bundle = buildLaunchBundleInput(
    {
      goal: payload.goal,
      destinationUrl: payload.destinationUrl,
      location: payload.location,
      locationLabel: payload.locationLabel,
      dailyBudget: payload.dailyBudget,
      mediaKind: payload.mediaKind,
      mediaRef: payload.mediaRef,
      videoThumbnailHash: payload.videoThumbnailHash,
      additionalImageHashes: payload.additionalImageHashes,
      headline: payload.headline,
      primaryText: payload.primaryText,
    },
    { businessName: profile?.businessName ?? null },
  );

  const activate = payload.goLive && payload.confirmedSpend;

  let outcome: Awaited<ReturnType<typeof launchCampaign>>;
  try {
    outcome = await launchCampaign({
      userId,
      launchId: payload.launchId,
      config: { accessToken: account.accessToken, adAccountId: account.adAccountId },
      bundle,
      pageId: account.pageId as string,
      instagramActorId: account.instagramUserId ?? undefined,
      activate,
    });
  } catch (error) {
    console.error("campaigns/launch: threw", error);
    return NextResponse.json({ error: (error as Error).message || "Something went wrong talking to Meta." }, { status: 500 });
  }

  if (outcome.status !== "complete") {
    return NextResponse.json(
      {
        status: outcome.status,
        launchId: payload.launchId,
        campaignId: outcome.createdIds.campaignId,
        adSetId: outcome.createdIds.adSetId,
        creativeId: outcome.createdIds.creativeId,
        failedStep: outcome.failedStep,
        error: outcome.errorMessage,
      },
      { status: 502 },
    );
  }

  // Best-effort - a failure here never affects what the user sees for an
  // otherwise-successful launch (same convention as logWriteAction/
  // logSpendApproval in app/api/meta/confirm-action/route.ts).
  if (!outcome.repeat) {
    await saveLastCampaignDefaults(userId, {
      goal: payload.goal,
      location: payload.location,
      locationLabel: payload.locationLabel,
      dailyBudget: payload.dailyBudget,
    }).catch((error) => {
      console.error("campaigns/launch: failed to save last campaign defaults", error);
    });

    // Carries the user's confirmed/corrected destination forward so the
    // next campaign's Goal step pre-fills from it instead of repeating
    // whatever BusinessProfile.websiteUrl was wrong before.
    if (payload.destinationUrl !== profile?.websiteUrl) {
      await updateWebsiteUrl(userId, payload.destinationUrl).catch((error) => {
        console.error("campaigns/launch: failed to update business profile website url", error);
      });
    }
  }

  return buildSuccessResponse(
    account.adAccountId,
    outcome.createdIds,
    activate,
    Boolean(payload.additionalImageHashes?.fourFive || payload.additionalImageHashes?.nineSixteen),
  );
}
