import "server-only";

// Pure gate checked by app/api/meta/confirm-action/route.ts before it ever
// starts the Meta ads MCP session for a confirmed write action. Every ad
// actually posted to Meta needs a Facebook Page (object_story_spec.page_id)
// - same per-user resolution as the ad account itself (see
// lib/adAccountAccess.ts), never trusted from the client/request. Kept as
// its own pure function (no I/O) so the fail-fast behavior is unit-testable
// without a running server - see vitest.config.ts's scoping note.

/** Write tools that build or post an ad creative - every one of them needs a Page. */
export const PAGE_REQUIRED_TOOLS = new Set(["launch_campaign", "create_ad_creative"]);

export const NO_PAGE_ASSIGNED_MESSAGE =
  "Your Facebook Page hasn't been connected yet - contact support to finish setting this up.";

export type PageAssignmentCheck = { ok: true } | { ok: false; error: string };

/**
 * Called right after resolving the user's ad account, before
 * startMetaAdsMcpSession - so a user with no Page connected yet gets this
 * one clear message instead of a half-built campaign (the campaign and ad
 * set would already be created by the time launchCampaignBundle's own
 * pageId check in meta-client.ts is reached).
 */
export function checkPageAssignment(tool: string, pageId: string | null): PageAssignmentCheck {
  if (PAGE_REQUIRED_TOOLS.has(tool) && !pageId) {
    return { ok: false, error: NO_PAGE_ASSIGNED_MESSAGE };
  }
  return { ok: true };
}
