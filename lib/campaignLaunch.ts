import "server-only";
import { Prisma, type CampaignLaunch } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  launchCampaignBundle,
  updateAdSet,
  updateAdStatus,
  updateCampaign,
  MetaApiError,
  type LaunchStep,
  type MetaClientConfig,
} from "@/mcp-server/meta-client";
import { buildActivationFailureMessage, buildPartialFailureMessage, type ActivationStep } from "@/lib/launchFailureMessages";
import type { LaunchBundleBase } from "@/lib/campaignLaunchPayload";

// The standalone widget launch endpoint's idempotency + paused-then-activate
// orchestration (new-campaign-widget spec, Phase 6). Deliberately calls
// mcp-server/meta-client.ts's already-fixed functions directly - never the
// MCP protocol layer, never Claude - this is a plain server-side function
// call sequence, same invariants (PAUSED creation, budget only on the
// campaign/CBO, explicit ad-set budget sharing disabled, no-cap bid
// strategy, Advantage Audience disabled, resolved Page id) as the chat
// flow's launch_campaign tool, just driven by a database row instead of an
// in-memory pending-action map (lib/pendingActions.ts), because this flow
// has no chat turn to hold state in between an HTTP request and its retry.

export interface LaunchActivationState {
  campaign?: boolean;
  adSet?: boolean;
  ad?: boolean;
}

export interface LaunchCreatedIds {
  campaignId?: string;
  adSetId?: string;
  creativeId?: string;
  adId?: string;
  activated?: LaunchActivationState;
  /** True when a stored Instagram actor id was dropped because Meta rejected it as unusable for ads (see mcp-server/meta-client.ts's createAdCreative) - the ad still posted, Facebook-only. */
  instagramActorIdRejected?: boolean;
}

export type LaunchOrchestrationStep = LaunchStep | ActivationStep;

export interface LaunchCampaignParams {
  userId: string;
  launchId: string;
  config: MetaClientConfig;
  bundle: LaunchBundleBase;
  pageId: string;
  /** The Page's linked Instagram Business Account id, if any - see lib/adAccountAccess.ts's resolvePageInstagramIdentity. */
  instagramActorId?: string;
  /** Only ever proceeds to activation if true - the caller is responsible for requiring both goLive AND confirmedSpend before setting this. */
  activate: boolean;
}

export interface LaunchCampaignOutcome {
  /** True when this call did nothing on Meta at all - launchId was already complete, so the stored result was returned as-is. */
  repeat: boolean;
  status: "complete" | "partial" | "failed";
  createdIds: LaunchCreatedIds;
  failedStep?: LaunchOrchestrationStep;
  /** Always plain-language (see lib/launchFailureMessages.ts) - never a raw Meta API error. */
  errorMessage?: string;
}

function asCreatedIds(value: Prisma.JsonValue | null | undefined): LaunchCreatedIds {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as LaunchCreatedIds) : {};
}

/**
 * "pending" means exactly one thing, at all times: some request is right
 * now between claiming this launchId and recording an outcome for it -
 * never a resting state (see the model's own doc comment in
 * prisma/schema.prisma). That makes it usable as the mutex for a genuine
 * concurrent double-tap (two requests landing close enough together that
 * the first hasn't recorded an outcome before the second starts), not just
 * a sequential retry:
 *
 *  - Brand new launchId: two requests racing to `create` the same row have
 *    exactly one succeed (the unique constraint); the loser's P2002 is
 *    caught and turned into a re-read of whatever the winner just
 *    inserted, rather than ever letting two rows exist for one launchId.
 *  - Existing row still "pending": another request is actively working on
 *    it right now - never joined, never redone; this one backs off and
 *    reports "still processing" without ever calling Meta.
 *  - Existing row at rest ("partial"/"failed"): a legitimate retry - but
 *    claimed with the same conditional-update trick (flip to "pending"
 *    only if it's still exactly the status just read), so two retries
 *    landing on the same failed launchId at once still only let one
 *    through.
 */
type ClaimResult =
  | { outcome: "claimed"; row: CampaignLaunch }
  | { outcome: "already-processing" }
  | { outcome: "already-resolved"; row: CampaignLaunch };

async function claimLaunchRow(launchId: string, userId: string): Promise<ClaimResult> {
  const existing = await prisma.campaignLaunch.findUnique({ where: { launchId } });

  if (!existing) {
    try {
      const row = await prisma.campaignLaunch.create({
        data: { launchId, userId, status: "pending", createdIds: {} },
      });
      return { outcome: "claimed", row };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
      const row = await prisma.campaignLaunch.findUnique({ where: { launchId } });
      if (!row) throw error; // Vanishingly unlikely (would mean a row was deleted mid-race) - surface the original error.
      return resolveExistingRow(row);
    }
  }

  return resolveExistingRow(existing);
}

async function resolveExistingRow(row: CampaignLaunch): Promise<ClaimResult> {
  if (row.status === "complete") return { outcome: "already-resolved", row };
  if (row.status === "pending") return { outcome: "already-processing" };

  // "partial" or "failed" at rest - claim it for this retry, but only if it
  // hasn't changed since we read it (guards a second concurrent retry
  // racing for the same launchId).
  const claim = await prisma.campaignLaunch.updateMany({
    where: { id: row.id, status: row.status },
    data: { status: "pending" },
  });
  if (claim.count !== 1) {
    // Lost the race - re-read and report whatever the winner has done/is doing, rather than ever also calling Meta.
    const fresh = await prisma.campaignLaunch.findUnique({ where: { launchId: row.launchId } });
    if (!fresh) throw new Error("Launch row disappeared mid-claim - please try again.");
    return fresh.status === "pending"
      ? { outcome: "already-processing" }
      : { outcome: "already-resolved", row: fresh };
  }
  return { outcome: "claimed", row: { ...row, status: "pending" } };
}

function metaErrorMessage(error: unknown): string {
  return error instanceof MetaApiError ? error.message : String((error as Error)?.message ?? error);
}

/**
 * Creation (skipped entirely if a previous attempt already got all the way
 * to a real ad - resume.adId set) then, only if `activate`, the separate
 * paused-then-ACTIVE flip, in order campaign -> ad set -> ad, each
 * individually resumable (skips whichever of the three a previous attempt
 * already flipped). A mid-sequence failure at any point - creation or
 * activation - always leaves at least one of the three objects PAUSED, so
 * nothing can ever be live and spending as a result of a failed attempt.
 */
async function runCreationAndActivation(
  config: MetaClientConfig,
  bundle: LaunchBundleBase,
  pageId: string,
  instagramActorId: string | undefined,
  activate: boolean,
  resume: LaunchCreatedIds,
): Promise<Omit<LaunchCampaignOutcome, "repeat">> {
  let createdIds: LaunchCreatedIds = { ...resume };

  if (!createdIds.adId) {
    const result = await launchCampaignBundle(config, {
      ...bundle,
      pageId,
      instagramActorId,
      existingCampaignId: createdIds.campaignId,
      existingAdSetId: createdIds.adSetId,
      existingCreativeId: createdIds.creativeId,
    });
    createdIds = {
      ...createdIds,
      campaignId: result.campaignId,
      adSetId: result.adSetId,
      creativeId: result.creativeId,
      adId: result.adId,
      instagramActorIdRejected: result.instagramActorIdRejected,
    };
    if (result.failedStep) {
      return {
        status: result.campaignId ? "partial" : "failed",
        createdIds,
        failedStep: result.failedStep,
        errorMessage: buildPartialFailureMessage(result.failedStep, result.error),
      };
    }
  }

  if (!activate) {
    return { status: "complete", createdIds };
  }

  const activated: LaunchActivationState = { campaign: false, adSet: false, ad: false, ...createdIds.activated };
  try {
    if (!activated.campaign) {
      await updateCampaign(config, createdIds.campaignId as string, { status: "ACTIVE" });
      activated.campaign = true;
    }
    if (!activated.adSet) {
      await updateAdSet(config, createdIds.adSetId as string, { status: "ACTIVE" });
      activated.adSet = true;
    }
    if (!activated.ad) {
      await updateAdStatus(config, createdIds.adId as string, "ACTIVE");
      activated.ad = true;
    }
  } catch (error) {
    const failedStep: ActivationStep = !activated.campaign
      ? "activate_campaign"
      : !activated.adSet
        ? "activate_ad_set"
        : "activate_ad";
    return {
      status: "partial",
      createdIds: { ...createdIds, activated },
      failedStep,
      errorMessage: buildActivationFailureMessage(failedStep, metaErrorMessage(error)),
    };
  }

  return { status: "complete", createdIds: { ...createdIds, activated } };
}

/**
 * The launch endpoint's single entry point. Claims/looks up the launchId's
 * row, returns its cached result immediately if already complete (the
 * double-tap guard - no Meta calls at all on a repeat), otherwise resumes
 * from whatever createdIds/failedStep that row already recorded and runs
 * (or re-runs) creation/activation, persisting the new outcome before
 * returning.
 */
export async function launchCampaign(params: LaunchCampaignParams): Promise<LaunchCampaignOutcome> {
  const claim = await claimLaunchRow(params.launchId, params.userId);

  if (claim.outcome === "already-processing") {
    return {
      repeat: false,
      status: "partial",
      createdIds: {},
      errorMessage: "This launch is already being processed - please wait a few seconds and try again.",
    };
  }

  const row = claim.row;
  if (row.userId !== params.userId) {
    throw new Error("This launch does not belong to your session.");
  }

  if (claim.outcome === "already-resolved") {
    // Either a normal double-tap on a completed launch, or this request
    // lost a claim race and the winner already recorded an outcome
    // (complete OR partial/failed) by the time this one looked again -
    // either way, report that recorded outcome verbatim rather than ever
    // making a Meta call of its own.
    return {
      repeat: row.status === "complete",
      status: row.status as "complete" | "partial" | "failed",
      createdIds: asCreatedIds(row.createdIds),
      failedStep: (row.failedStep as LaunchOrchestrationStep | null) ?? undefined,
      errorMessage: row.errorMessage ?? undefined,
    };
  }

  const resume = asCreatedIds(row.createdIds);
  const outcome = await runCreationAndActivation(
    params.config,
    params.bundle,
    params.pageId,
    params.instagramActorId,
    params.activate,
    resume,
  );

  await prisma.campaignLaunch.update({
    where: { id: row.id },
    data: {
      status: outcome.status,
      createdIds: outcome.createdIds as Prisma.InputJsonValue,
      failedStep: outcome.failedStep ?? null,
      errorMessage: outcome.errorMessage ?? null,
    },
  });

  return { repeat: false, ...outcome };
}

/**
 * The commonly-observed Ads Manager deep link for jumping straight to one
 * campaign (act=<numeric account id>&selected_campaign_ids=<campaign id>).
 * Not part of Meta's documented Marketing API - Meta doesn't publish a
 * spec for its own Ads Manager web app's URLs - so treat this as best-
 * effort: it matches what Ads Manager's own UI produces today, but could
 * change without notice. adAccountId is normalized to the "act_..." form
 * elsewhere in this app (see normalizeAdAccountId); the "act" query
 * parameter itself takes the bare numeric id, not the "act_" prefix.
 */
export function buildAdsManagerUrl(adAccountId: string, campaignId: string): string {
  const numericAccountId = adAccountId.replace(/^act_/, "");
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${numericAccountId}&selected_campaign_ids=${campaignId}`;
}
