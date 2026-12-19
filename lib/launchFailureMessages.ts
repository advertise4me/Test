import type { ActivateStep, LaunchStep } from "@/mcp-server/meta-client";

// Plain-language translations of a launch_campaign-shaped partial/full
// failure - the single place both the chat-based confirmation flow
// (app/api/meta/confirm-action/route.ts) and the standalone widget launch
// endpoint (lib/campaignLaunch.ts) get this wording from, so a user never
// sees two different explanations for the same kind of failure depending
// on which flow built the campaign. Never shows a raw Meta API error
// mechanic - error is Meta's own message text, folded into one plain
// sentence.

/**
 * A launch attempt that failed before anything at all was created (the
 * "campaign" step itself) - an ordinary failure, no retry scaffolding
 * needed since nothing exists yet to resume from.
 */
export function buildFullFailureMessage(error?: string): string {
  const reason = error || "something went wrong on Meta's side";
  return `The campaign couldn't be created - ${reason}. Nothing was created or changed; try again, or change something and try again.`;
}

/**
 * A launch attempt that got partway through creation before failing (point
 * 3/4 of the Dec 2026 bug fix): says exactly which objects exist and which
 * don't, in outcomes a non-technical user can act on - never raw Meta API
 * mechanics, never "nothing happened" when something in fact did.
 *
 * retryHint is the one phrase that differs between the two callers - the
 * chat flow points at the retry button on the card below the message, the
 * standalone widget flow has no chat to "tell" so it just says to retry.
 */
export function buildPartialFailureMessage(
  failedStep: LaunchStep,
  error?: string,
  retryHint: string = "You can retry that step, or change something and try again.",
): string {
  const reason = error || "something went wrong on Meta's side";
  switch (failedStep) {
    case "ad_set":
      return (
        `The campaign was created, but the ad set (budget and targeting) couldn't be - ${reason}. ` +
        `Nothing is live or spending yet. ${retryHint}`
      );
    case "creative":
      return (
        `The campaign and ad set were created, but the ad image and copy couldn't be turned into an ad yet - ${reason}. ` +
        `Nothing is live or spending yet. ${retryHint}`
      );
    case "ad":
      return (
        `The campaign, ad set, and ad creative were all created, but the ad itself couldn't be - ${reason}. ` +
        `Nothing is live or spending yet. ${retryHint}`
      );
    case "campaign":
      return buildFullFailureMessage(error);
  }
}

export type ActivationStep = "activate_campaign" | "activate_ad_set" | "activate_ad";

/**
 * Everything (campaign/ad set/creative/ad) was already created PAUSED
 * before this failure - this is only reached from the separate, later
 * "flip to ACTIVE" step (lib/campaignLaunch.ts), so at least one of the
 * three objects below is always still paused and nothing can be spending
 * yet, no matter which one failed to flip.
 */
export function buildActivationFailureMessage(failedStep: ActivationStep, error?: string): string {
  const reason = error || "something went wrong on Meta's side";
  switch (failedStep) {
    case "activate_campaign":
      return (
        `Everything was created, but turning the campaign on failed - ${reason}. ` +
        "Nothing is live or spending yet (it's all still paused). You can retry turning it on, or leave it paused."
      );
    case "activate_ad_set":
      return (
        `The campaign was turned on, but turning on its ad set failed - ${reason}. ` +
        "Nothing is spending yet - the ad set and ad are still paused, so no delivery happens even with the " +
        "campaign on. You can retry turning it on, or leave it paused."
      );
    case "activate_ad":
      return (
        `The campaign and ad set were turned on, but turning on the ad itself failed - ${reason}. ` +
        "Nothing is spending yet - the ad is still paused, so no delivery happens. You can retry turning it on, " +
        "or leave it paused."
      );
  }
}

/**
 * The later, separate "turn an already-built campaign on" tool
 * (activate_campaign - mcp-server/meta-client.ts's activateCampaignBundle),
 * used any time after creation, not just right after it. Unlike the
 * single-ad-set/single-ad activation above, a real campaign can have
 * several ad sets and ads under it, so a failure here names the level
 * (campaign/ad set/ad) rather than one specific object - the card itself
 * points at the retry button for the specific failed object.
 */
export function buildCampaignActivationFailureMessage(
  failedStep: ActivateStep,
  error?: string,
  retryHint: string = "You can retry turning it on, or leave it paused.",
): string {
  const reason = error || "something went wrong on Meta's side";
  switch (failedStep) {
    case "campaign":
      return `Turning the campaign on failed - ${reason}. Nothing is spending yet (it's still paused). ${retryHint}`;
    case "ad_set":
      return (
        `The campaign was turned on, but one of its ad sets couldn't be - ${reason}. Nothing is spending yet, ` +
        `since every part needs to be on for ads to actually run. ${retryHint}`
      );
    case "ad":
      return (
        `The campaign and its ad set(s) were turned on, but one of its ads couldn't be - ${reason}. Nothing is ` +
        `spending yet. ${retryHint}`
      );
  }
}
