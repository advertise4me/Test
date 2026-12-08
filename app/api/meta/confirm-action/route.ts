import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/session";
import { prisma } from "@/lib/db";
import { resolveUserAdAccount } from "@/lib/adAccountAccess";
import { startMetaAdsMcpSession } from "@/lib/mcp-client";
import {
  createPendingAction,
  consumePendingAction,
  discardPendingAction,
  getPendingAction,
  supersedePendingActionsForUser,
} from "@/lib/pendingActions";
import { WRITE_TOOL_NAMES, enforceExecutionInvariants, type SpendDetails } from "@/lib/metaWriteGate";
import { checkPageAssignment } from "@/lib/pageAssignmentGate";
import { getCurrentTermsVersion } from "@/lib/legal";
import type { LaunchCampaignBundleResult, LaunchStep } from "@/mcp-server/meta-client";

// The only place in this app that is allowed to actually call a Meta write
// tool. app/api/chat/route.ts never calls one directly - it only ever
// stores a pending action and hands the id back to the UI. This route:
//   1. trusts nothing from the client except the pending action's id,
//   2. re-checks the action belongs to the logged-in user's own session,
//   3. re-applies the PAUSED / no-activate invariants itself, in code,
//      instead of trusting whatever was sanitized when the action was
//      proposed, and
//   4. only then talks to Meta, through the same MCP session the chat
//      route uses - so a confirmed action goes through the exact same
//      code path (and any future rate limiting on that path) as a normal
//      chat turn, not a shortcut around it.

function extractResultId(resultText: string): string | undefined {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    // Not JSON.
  }
  return parsed && typeof parsed === "object" && typeof (parsed as Record<string, unknown>).id === "string"
    ? ((parsed as Record<string, unknown>).id as string)
    : undefined;
}

function buildSuccessDetail(tool: string, input: Record<string, unknown>, resultText: string): string {
  const id = extractResultId(resultText);
  const idSuffix = id ? ` (id: ${id})` : "";

  switch (tool) {
    case "create_campaign":
      return `Created campaign "${String(input.name)}"${idSuffix}, status: PAUSED.`;
    case "create_ad_set":
      return `Created ad set "${String(input.name)}"${idSuffix}, status: PAUSED.`;
    case "create_ad_creative":
      return `Created ad creative${idSuffix}.`;
    case "create_ad":
      return `Created ad "${String(input.name)}"${idSuffix}, status: PAUSED.`;
    case "update_campaign":
      return `Updated campaign ${String(input.campaign_id)}.`;
    case "update_ad_set":
      return `Updated ad set ${String(input.ad_set_id)}.`;
    case "update_ad_status":
      return `Updated ad ${String(input.ad_id)}.`;
    case "migrate_campaign_budget_to_ad_sets":
      return `Moved campaign ${String(input.campaign_id)}'s budget down to its ad set(s).`;
    case "delete_or_archive_object":
      return input.meta_status === "DELETED"
        ? `Permanently deleted "${String(input.object_name)}".`
        : `Archived "${String(input.object_name)}".`;
    default:
      return "Done.";
  }
}

/**
 * Plain-language status for a launch_campaign attempt that failed before
 * anything at all was created (the "campaign" step itself) - this is an
 * ordinary failure, same shape as any other write tool's error, no retry
 * scaffolding needed since nothing exists yet to resume from.
 */
function buildFullFailureMessage(error?: string): string {
  const reason = error || "something went wrong on Meta's side";
  return `The campaign couldn't be created - ${reason}. Nothing was created or changed; try again, or tell me what to change.`;
}

/**
 * Plain-language status for a launch_campaign attempt that got partway
 * through before failing (point 3/4 of the Dec 2026 bug fix): says exactly
 * which levels exist and which don't, in outcomes a non-technical user can
 * act on - never a raw Meta API error, a tool name, or "nothing happened"
 * when something in fact did.
 */
function buildPartialFailureMessage(failedStep: LaunchStep, error?: string): string {
  const reason = error || "something went wrong on Meta's side";
  switch (failedStep) {
    case "ad_set":
      return (
        `The campaign was created, but the ad set (budget and targeting) couldn't be - ${reason}. ` +
        "Nothing is live or spending yet. You can retry that step below, or tell me what to change."
      );
    case "creative":
      return (
        `The campaign and ad set were created, but the ad image and copy couldn't be turned into an ad yet - ${reason}. ` +
        "Nothing is live or spending yet. You can retry that step below, or tell me what to change."
      );
    case "ad":
      return (
        `The campaign, ad set, and ad creative were all created, but the ad itself couldn't be - ${reason}. ` +
        "Nothing is live or spending yet. You can retry that step below, or tell me what to change."
      );
    case "campaign":
      return buildFullFailureMessage(error);
  }
}

const LAUNCH_SUCCESS_DETAIL =
  "Your campaign, ad set, and ad are all created and ready. Everything is paused for now, so nothing is " +
  "spending yet - let me know in the chat when you'd like it to go live.";

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const { id, decision } = (body ?? {}) as { id?: unknown; decision?: unknown };
  if (typeof id !== "string" || id.length === 0 || (decision !== "confirm" && decision !== "cancel")) {
    return NextResponse.json({ error: 'id and decision ("confirm" or "cancel") are required.' }, { status: 400 });
  }

  if (decision === "cancel") {
    // A launch_campaign retry (created by handleLaunchCampaignResult below,
    // after a partial failure) already has real objects behind it on Meta -
    // "nothing was changed" would be false for one of these, so check
    // before discarding (read-only; still discarded unconditionally right
    // after, including if it belongs to someone else or is already gone -
    // a cancel never calls Meta either way).
    const cancelled = getPendingAction(id);
    const hadPartialProgress =
      cancelled?.tool === "launch_campaign" &&
      Boolean(
        cancelled.input.existing_campaign_id || cancelled.input.existing_ad_set_id || cancelled.input.existing_creative_id,
      );
    discardPendingAction(id);
    return NextResponse.json({
      status: "cancelled",
      ...(hadPartialProgress
        ? {
            detail:
              "Stopped here - whatever was already created stays as it is (paused, not spending). Nothing further was created.",
          }
        : {}),
    });
  }

  // Check ownership before consuming - a mismatched request must not be able
  // to destroy the real owner's still-pending action.
  const peeked = getPendingAction(id);
  if (!peeked) {
    return NextResponse.json(
      { error: "This action has expired or was already handled - please ask again in the chat." },
      { status: 410 },
    );
  }
  if (peeked.userId !== userId) {
    return NextResponse.json({ error: "This action does not belong to your session." }, { status: 403 });
  }

  const action = consumePendingAction(id);
  if (!action) {
    // Expired in the gap between the peek above and this consume.
    return NextResponse.json(
      { error: "This action has expired or was already handled - please ask again in the chat." },
      { status: 410 },
    );
  }
  if (!WRITE_TOOL_NAMES.has(action.tool)) {
    return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
  }

  let enforcedInput: Record<string, unknown>;
  try {
    enforcedInput = enforceExecutionInvariants(action.tool, action.input);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }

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

  // Fail fast, before ever reaching Meta - see lib/pageAssignmentGate.ts.
  const pageCheck = checkPageAssignment(action.tool, account.pageId);
  if (!pageCheck.ok) {
    return NextResponse.json({ error: pageCheck.error }, { status: 403 });
  }

  let mcpSession: Awaited<ReturnType<typeof startMetaAdsMcpSession>>;
  try {
    mcpSession = await startMetaAdsMcpSession({
      accessToken: account.accessToken,
      adAccountId: account.adAccountId,
      // Per-user, resolved server-side from AdAccountAssignment - never
      // trusted from the client (same pattern as adAccountId above).
      pageId: account.pageId ?? undefined,
    });
  } catch (error) {
    return NextResponse.json(
      { error: `Could not start the Meta ads MCP server: ${(error as Error).message}` },
      { status: 500 },
    );
  }

  try {
    const text = await mcpSession.callTool(action.tool, enforcedInput);

    if (action.tool === "launch_campaign") {
      return await handleLaunchCampaignResult(userId, action, enforcedInput, text);
    }

    if (text.startsWith("Error:")) {
      const errorMessage = text.replace(/^Error:\s*/, "");
      console.error(`confirm-action: ${action.tool} failed`, { userId, input: enforcedInput, errorMessage });
      await logWriteAction(userId, action.tool, action.summary, enforcedInput, "error", errorMessage);
      return NextResponse.json({ error: errorMessage }, { status: 502 });
    }

    const detail = buildSuccessDetail(action.tool, enforcedInput, text);
    await logWriteAction(userId, action.tool, action.summary, enforcedInput, "success", text);
    if (action.spendAffecting) {
      await logSpendApproval(userId, action.tool, enforcedInput, text, action.spendDetails);
    }
    return NextResponse.json({ status: "confirmed", detail });
  } catch (error) {
    const message = (error as Error).message || "Something went wrong talking to Meta.";
    console.error(`confirm-action: ${action.tool} threw`, error);
    await logWriteAction(userId, action.tool, action.summary, enforcedInput, "error", message);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    await mcpSession.close();
  }
}

/**
 * Interprets launch_campaign's structured result (see
 * mcp-server/meta-client.ts's launchCampaignBundle) and turns it into one of
 * three outcomes: full success, a plain failure (nothing was created), or a
 * partial failure - which creates a fresh pending action carrying whatever
 * was already created, so the UI can offer a retry that completes only the
 * missing step(s) instead of ever abandoning a half-built campaign silently
 * (point 3 of the Dec 2026 bug fix).
 */
async function handleLaunchCampaignResult(
  userId: string,
  action: { tool: string; summary: string; spendAffecting: boolean; spendDetails?: SpendDetails },
  enforcedInput: Record<string, unknown>,
  resultText: string,
): Promise<NextResponse> {
  let result: LaunchCampaignBundleResult | null = null;
  try {
    result = JSON.parse(resultText) as LaunchCampaignBundleResult;
  } catch {
    // Not JSON - fall through to the generic failure below.
  }

  if (!result || typeof result !== "object") {
    console.error("confirm-action: launch_campaign returned non-JSON result", { userId, resultText });
    await logWriteAction(userId, action.tool, action.summary, enforcedInput, "error", resultText);
    return NextResponse.json(
      { error: "Something went wrong building the campaign. Nothing was created; try again." },
      { status: 502 },
    );
  }

  if (!result.failedStep) {
    await logWriteAction(userId, action.tool, action.summary, enforcedInput, "success", resultText);
    if (action.spendAffecting) {
      // extractResultId (used inside logSpendApproval) only recognizes a
      // flat {id} shape - give it the campaign's id under that key so the
      // audit row's objectId is the real campaign, not undefined.
      await logSpendApproval(userId, action.tool, enforcedInput, JSON.stringify({ id: result.campaignId }), action.spendDetails);
    }
    return NextResponse.json({ status: "confirmed", detail: LAUNCH_SUCCESS_DETAIL });
  }

  console.error("confirm-action: launch_campaign failed", { userId, failedStep: result.failedStep, error: result.error });
  await logWriteAction(userId, action.tool, action.summary, enforcedInput, "error", JSON.stringify(result));

  const somethingCreated = Boolean(result.campaignId);
  if (!somethingCreated) {
    return NextResponse.json({ error: buildFullFailureMessage(result.error) }, { status: 502 });
  }

  // Partial: build a retry pending action that resumes from whatever level
  // already succeeded, rather than ever leaving the user with an
  // unexplained half-built campaign.
  const retryInput: Record<string, unknown> = {
    ...enforcedInput,
    existing_campaign_id: result.campaignId,
    existing_ad_set_id: result.adSetId,
    existing_creative_id: result.creativeId,
  };
  const retry = createPendingAction(
    userId,
    "launch_campaign",
    retryInput,
    "Retry the remaining step(s) of this campaign launch.",
    action.spendAffecting,
    action.spendDetails,
    undefined,
    undefined,
  );
  // The action that just partially failed is already gone (consumePendingAction,
  // above, in the caller) - but if anything else was separately awaiting
  // confirmation for this user, this retry is now the only current one.
  supersedePendingActionsForUser(userId, [retry.id]);

  return NextResponse.json({
    status: "partial_failure",
    detail: buildPartialFailureMessage(result.failedStep, result.error),
    retryActionId: retry.id,
  });
}

/**
 * Records one row in ad_action_approvals for a spendAffecting action that
 * just succeeded against the real Meta API - additive to logWriteAction
 * below, not a replacement for it. termsVersion is the real current Terms
 * of Service version (Phase 5b), not the old "v0-draft" placeholder.
 * Best-effort: never let a logging failure affect the response the user sees.
 */
async function logSpendApproval(
  userId: string,
  tool: string,
  input: Record<string, unknown>,
  resultText: string,
  spendDetails: SpendDetails | undefined,
): Promise<void> {
  try {
    const objectId =
      extractResultId(resultText) ??
      (typeof input.campaign_id === "string" ? input.campaign_id : undefined) ??
      (typeof input.ad_set_id === "string" ? input.ad_set_id : undefined);
    await prisma.adActionApproval.create({
      data: {
        userId,
        tool,
        objectId,
        budget: spendDetails?.budget,
        termsVersion: getCurrentTermsVersion(),
      },
    });
  } catch (error) {
    console.error("failed to write ad_action_approvals row", error);
  }
}

/** Best-effort audit trail - never let a logging failure affect the response the user sees. */
async function logWriteAction(
  userId: string,
  tool: string,
  summary: string,
  input: Record<string, unknown>,
  status: "success" | "error",
  result: string,
): Promise<void> {
  try {
    await prisma.writeActionLog.create({
      data: { userId, tool, summary, input: JSON.stringify(input), status, result },
    });
  } catch (error) {
    console.error("failed to write audit log entry", error);
  }
}
