import "server-only";
import { prisma } from "@/lib/db";

// Fire-and-forget token-usage logging (docs/CAMPAIGN_WIDGET_SPEC.md, Phase 7
// - "log token usage"), called from every Claude API call in the app: the
// main chat loop (app/api/chat/route.ts) and the new-campaign widget's draft
// call (lib/draftCopy.ts). Exists so real savings from this phase's other
// guardrails (history trimming, tool-result truncation, tool filtering) can
// be measured over time via the UsageLog table, not just assumed.

export type UsageRoute = "chat" | "campaign_draft";

export interface LogUsageInput {
  userId: string;
  route: UsageRoute;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Never awaited by callers - a logging failure must never affect the
 * response the user actually gets, so errors are swallowed here (and only
 * surfaced to the server console) rather than propagated.
 */
export function logUsage(input: LogUsageInput): void {
  prisma.usageLog
    .create({
      data: {
        userId: input.userId,
        route: input.route,
        model: input.model,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
      },
    })
    .catch((error) => {
      console.error("usage log failed", error);
    });
}
