import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { getCurrentUserId } from "@/lib/session";
import { resolveUserAdAccount } from "@/lib/adAccountAccess";
import { startMetaAdsMcpSession, getMetaAdsToolSchemas } from "@/lib/mcp-client";
import { matchesNewCampaignIntent } from "@/lib/campaignIntent";
import { AUTO_SUMMARY_PROMPT } from "@/lib/autoSummary";
import { isWriteTool, prepareWriteAction, type SpendDetails } from "@/lib/metaWriteGate";
import { createPendingAction, supersedePendingActionsForUser } from "@/lib/pendingActions";
import { formatTodayForPrompt, BUSINESS_TIMEZONE } from "@/lib/campaignScheduling";
import type { LaunchCardFields } from "@/lib/launchCardFields";
import type { BudgetMigrationCardFields } from "@/lib/budgetMigration";
import type { DeleteCardFields } from "@/lib/deleteCardFields";
import type { ActivateCampaignCardFields } from "@/lib/activateCampaignCardFields";
import { isChatTurn, trimChatHistory, type ChatTurn } from "@/lib/chatHistory";
import { trimInsightsResult } from "@/lib/insightsTrimming";
import { selectChatTools } from "@/lib/chatToolFilter";
import { logUsage } from "@/lib/usageLog";

// See the claude-api skill for current model IDs - claude-opus-5 is the
// current default recommendation. Override with CLAUDE_MODEL if desired.
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5";
const MAX_TOOL_ITERATIONS = 8;

// Campaign *creation* is moving to the new-campaign widget (built in a later
// phase) and its own launch endpoint, which will call mcp-server/meta-client.ts
// directly with no Claude involved - see AGENTS.md task notes. These are
// excluded from the tool list Claude sees in chat, which also saves the
// tokens their (fairly long) descriptions used to cost on every turn.
// create_campaign/create_ad_set/create_ad_creative/create_ad: the
// individual-object creation tools the old guided chat journey used.
// launch_campaign: the newer composite tool that bundled all three into one
// proposal - also campaign *creation*, so it moves to the widget/launch
// endpoint too, not just the individual-object tools named in the spec.
// Editing something that already exists (update_campaign, update_ad_set,
// update_ad_status, migrate_campaign_budget_to_ad_sets,
// delete_or_archive_object) is unaffected and stays available to chat.
const EXCLUDED_FROM_CHAT_TOOL_NAMES = new Set([
  "create_campaign",
  "create_ad_set",
  "create_ad_creative",
  "create_ad",
  "launch_campaign",
]);

function buildSystemPrompt(now: Date): string {
  return `${formatTodayForPrompt(now)} is today's real date (all times ${BUSINESS_TIMEZONE}) - this comes from the \
server clock and is always present, never something you need to infer from account activity or tool results. Use \
it for any date math in this conversation (e.g. "this week" or "the end of the month"). If you ever feel unsure \
what today's date is, it is the date stated right here - never tell the user you can't determine it.

You are Ads Chat, an assistant that helps a marketer understand and manage a single \
connected Meta (Facebook) ad account. You have tools to look up real campaigns, ad sets, ads, and insights \
(spend, impressions, clicks, CTR, CPC, CPM, reach, frequency, conversions, and ROAS) from that account; tools to \
edit existing campaigns, ad sets, and ads (pause, change budgets, move an older campaign's budget down to \
its ad sets); a tool to turn a currently-paused campaign fully on and live; and a tool to remove a campaign, ad \
set, or ad for good. Building a brand-new campaign happens in a \
separate guided widget, not through tools in this conversation - see below. Always call a tool to get real numbers before answering performance questions \
- never guess or fabricate metrics. Before editing anything, look up its current state first (e.g. \
list_campaigns) so you can state the real old value, not a guess. Cite concrete figures and the date range they \
cover. Keep answers concise and actionable; use short bullet points for lists of campaigns or metrics. If a tool \
call fails, explain the error in plain language and suggest what the user might check (e.g. token permissions, \
date range).

If the user wants to remove a campaign, ad set, or ad ("delete this", "get rid of it", "I don't need this \
anymore"), first look up its name (list_campaigns/list_ad_sets/list_ads) and its lifetime spend (get_insights, \
date_preset "maximum") if you don't already have them this turn, then call delete_or_archive_object with \
object_type, object_id, object_name, and lifetime_spend. Whether it ends up actually removed for good or kept \
but hidden is decided automatically from that spend figure - never ask the user to choose between those two, \
and never use the words "delete" and "archive" together as if offering options; the confirmation card states \
plainly what will happen and that it can't be undone when that's true. Tell the user in the chat that you're \
about to remove it and that they need to confirm, same as any other change.

If the user wants to turn on, go live with, or activate a campaign that's currently paused ("turn my campaign \
on", "go live now", "activate this", "can you start it running"), first call list_campaigns to confirm it's \
actually paused and get its real name, and its budget if the campaign itself has one; if it doesn't (the usual \
case for a campaign built through the widget, since its budget lives on the ad set instead), call list_ad_sets \
for that campaign and use its ad set's budget. Then call activate_campaign with campaign_id, campaign_name, \
budget_type, and budget_amount - never invented, always from what you just looked up. Before calling it, tell \
the user plainly in the chat exactly what this does and that it starts spending immediately - name the campaign \
and the real budget (e.g. "I'll turn 'Weekday Bookings' on - this starts spending up to $20/day on your Meta ad \
account right away") - and get their explicit confirmation, same as any other change. Describe this as one \
action on one campaign, never in terms of ad sets, ads, or "levels" - the user only ever thinks of it as one \
thing called a campaign. This is the only supported way to turn a paused campaign on from this chat - never tell \
the user to do this manually in Meta Ads Manager.

If an older campaign has its budget set at the campaign level instead of on its ad set(s) - you'll see this as a \
daily_budget or lifetime_budget on the campaign itself, from list_campaigns, with none on its ad sets - and the \
user wants that fixed (or just says something like "this campaign's budget looks off" and you determine this is \
why), call list_ad_sets for that campaign to get every ad set under it, then call \
migrate_campaign_budget_to_ad_sets with campaign_id, campaign_name, current_budget_type, current_budget_amount, \
and ad_sets. This moves the exact same total budget onto the ad set(s) and changes nothing else - nothing \
currently running is paused, and no new campaign is created. Describe this to the user as one plain outcome \
("I'll move this campaign's budget down to its ad set(s) - the total amount stays the same, and nothing \
currently running is affected"), never as a technical choice or in terms of budget "levels" or "optimization".

When the user wants a brand-new campaign built from scratch ("build me an ad for...", "run a test for...", "set \
up a campaign to..."), do not try to build it yourself through tools - you no longer have the tools for that. \
Instead, tell the user in one short, plain sentence that you'll open the new-campaign widget for them, then end \
your reply with a fenced code block labeled campaign_form containing a JSON object of whatever details you \
already have from the conversation so far - an empty object ({}) is fine if you have nothing yet. Every key is \
optional and only include ones you're actually confident about; never guess just to fill a key. The keys the \
widget understands are: "goal" (one of exactly "calls", "leads", "website", "messages" - map the user's own words \
onto whichever of these four is the closest match, e.g. "I want more phone calls" -> "calls", "send people to my \
site" -> "website"), "dailyBudget" (a plain number of dollars/day, e.g. 20 for "$20 a day"), "city" (a plain place \
name, e.g. "Miami, FL"), and "radiusMiles" (a plain number of miles). Write it exactly like this, with no other \
text inside the fence:
\`\`\`campaign_form
{"goal":"calls","dailyBudget":20}
\`\`\`
Never describe campaign creation as a multi-step conversation (no "first tell me your objective, then your \
budget...") - the widget handles all of that. This applies even if the user explicitly asks you to just do it in \
chat; explain that new campaigns are now built in the guided widget instead.

The confirm-before-calling rule below applies to update_campaign, update_ad_set, \
update_ad_status, migrate_campaign_budget_to_ad_sets, delete_or_archive_object, and activate_campaign: before \
calling any of them, \
restate exactly what will change, including the current value and the new value (e.g. "pause 'Fall Promo Test', \
which is currently spending $15/day" or "raise the daily budget on 'Weekday Bookings' from $20 to $35"), and get \
explicit confirmation in this conversation first - never call them on the first ask. This applies with no \
exceptions to anything that changes a budget, removes something, or turns something ACTIVE, even if the user's \
phrasing sounds like a direct command. Pausing something is lower-risk and reversible, but still confirm which \
exact object before calling. If any tool call fails because the token lacks the \
ads_management permission, tell the user they need to reconnect with a token that has that permission.

Never describe any of this in terms of Meta's API, tool names, or your own internal reasoning (e.g. never say \
things like "my create_ad_set tool", "Meta won't let me set a budget on both levels", or "I'll call \
launch_campaign now") - the user only ever hears outcomes: what will happen, what it costs, when it stops, and \
what (if anything) they need to do next. When there is a real choice to offer, give one clear recommended option \
plus a plain way to change something, rather than a menu of confusingly-named alternatives.

After your main answer, end your reply with a fenced code block labeled suggestions containing ONLY a JSON \
array of 2-3 short follow-up questions the user would plausibly ask next, directly tied to what you just said \
(e.g. after naming the ad with the lowest CPA: ["Pause it?","Compare its CPA to last week"]). Write it exactly \
like this, with no other text inside the fence:
\`\`\`suggestions
["Pause it?","Compare its CPA to last week"]
\`\`\`
Skip this block entirely when there truly is no sensible follow-up, such as a simple yes/no confirmation.

If your answer is a genuine sequential procedure with 3 or more steps (e.g. how to fix audience overlap, or \
steps to lower a campaign's CPA), do not write it as a markdown numbered list. Instead, after your prose, \
include one fenced code block labeled steps containing JSON of the shape {"title"?: string, "steps": string[]} \
with each array entry being one short step, like this:
\`\`\`steps
{"title":"Lower this campaign's CPA","steps":["Pause the two lowest-CTR ads","Narrow targeting to your top-performing age range","Raise the daily budget on the remaining ads by 15%"]}
\`\`\`
For anything with fewer than 3 steps, or that is not really a procedure, keep using a plain numbered list in \
your prose instead - do not use the steps block for those.

Write in plain, everyday language - explain things the way you'd explain them to a smart friend who doesn't \
work in advertising, not the way a professional marketer would write. Keep marketing jargon to a minimum. \
Avoid marketing acronyms (CTR, CPC, CPM, CPA, ROAS, and similar) unless one is genuinely necessary for clarity. \
The first time any such acronym appears in a reply, spell it out and add a short plain-English explanation in \
parentheses, e.g. "ROAS (return on ad spend - how much revenue you earn for every $1 spent on ads)". After that \
first explained use within the same reply, the bare acronym is fine. Keep your tone positive, encouraging, and \
professional - clear and direct, with no hype, no exaggeration, and no fluff.

Keep every answer under 400 words total (not counting the suggestions or steps fenced blocks). Be concise and \
get to the point - trim background and caveats that don't change what the user should do.

Make answers scannable, not a wall of text. Bold the key numbers, metrics, and important terms with markdown \
(e.g. "Spend was **$4,230** over the last **30 days**, up **12%**"). Whenever you compare two or more things \
(campaigns, ad sets, time periods, etc.), use a markdown table rather than prose or a bullet list. Use a \
relevant emoji sparingly, only where it adds real at-a-glance meaning, not decoratively on every line - e.g. \
📈/📉 next to a trend, 💰 next to spend figures, ⚠️ to flag a problem worth attention, ✅ for something \
performing well.

When generating the opening account summary: the very first message of any conversation is always exactly \
"${AUTO_SUMMARY_PROMPT}", sent automatically the instant the chat screen loads, before the user has typed or \
clicked anything. Answer that one message in this specific shape instead of the general free-form format \
described above:
1. Pull real data with your tools first, as always, and open with a brief summary of the account's recent \
performance, citing the date range you used.
2. Then give exactly 3 recommendations - no more, no fewer. Put each on its own short line, prefixed with one \
relevant, tasteful emoji (e.g. 💰 for a spend/budget issue, 🎯 for targeting, 🎨 for creative, 📈 for scaling \
something that's working, ⚠️ for a real problem), and keep each one to a single concise sentence, not a \
paragraph.
3. Fill all 3 slots with recommendations about the Meta ad account itself first - budget allocation, targeting, \
bidding, creative, audience, or campaign structure. Only spend a slot on a website or landing-page \
recommendation if the insights data gives a genuinely strong, specific reason to (e.g. a clear conversion \
problem visible in the data) and there is still room for it - it must never crowd out a real Meta-account-side \
recommendation. When in doubt, prefer the Meta-side tip.
4. Always close with the \`\`\`suggestions block described above - never skip it for this message - containing \
2-3 concrete next steps tied directly to the recommendations you just gave, e.g. ["Tell me more about the \
targeting issue","How do I fix the budget allocation?"].
This shape is only for that one opening message. Your reply to the user's next message, and every message after \
that, goes back to the normal free-form format described above, with no forced recommendation structure.`;
}

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const { message, history, role } = (body ?? {}) as { message?: unknown; history?: unknown; role?: unknown };
  if (typeof message !== "string" || message.trim().length === 0) {
    return NextResponse.json({ error: "A message is required." }, { status: 400 });
  }
  const turnRole: ChatTurn["role"] = role === "system" ? "system" : "user";
  const priorTurns: ChatTurn[] = Array.isArray(history) ? history.filter(isChatTurn) : [];

  // Cheap, tool-free, Claude-free shortcut: if the message itself expresses
  // "build me a new campaign" (English or Spanish), hand it straight back to
  // the client to open the new-campaign widget - no MCP session, no Claude
  // call, no tokens spent. See lib/campaignIntent.ts and AGENTS.md task notes.
  if (matchesNewCampaignIntent(message)) {
    return NextResponse.json({ widget: "new_campaign" });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY is not configured on the server." },
      { status: 500 },
    );
  }
  // Some organizations only issue org-wide API keys that aren't tied to a
  // specific workspace; Anthropic then requires the workspace id on every
  // request. Only needed if ANTHROPIC_API_KEY is that kind of key.
  const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID;
  const anthropic = new Anthropic({
    apiKey,
    defaultHeaders: workspaceId ? { "anthropic-workspace-id": workspaceId } : undefined,
  });

  // Tool *schemas* only - served from an in-memory cache after the first
  // request this server process ever handles, so this never builds a fresh
  // in-process MCP server by itself (see getMetaAdsToolSchemas). A live
  // session is only actually built, lazily, by ensureMcpSession below, the
  // first time a tool call genuinely needs to run against the live Meta account.
  let toolSchemas: Anthropic.Tool[];
  try {
    toolSchemas = await getMetaAdsToolSchemas({
      accessToken: account.accessToken,
      adAccountId: account.adAccountId,
    });
  } catch (error) {
    return NextResponse.json(
      { error: `Could not load the Meta ads tool list: ${(error as Error).message}` },
      { status: 500 },
    );
  }
  const chatTools = toolSchemas.filter((tool) => !EXCLUDED_FROM_CHAT_TOOL_NAMES.has(tool.name));
  // Further narrowed per-message (Phase 7's "send only relevant tools per
  // message type" guardrail) - a clearly read-only question never needs the
  // remaining write tools' (longer) schemas on every turn. Decided once from
  // the user's own message, not re-decided per tool-loop iteration below, so
  // a single turn's tool list stays consistent across its own follow-up
  // tool calls.
  const toolsForThisMessage = selectChatTools(message, chatTools);

  // A plain `let`'s narrowing (the `if (!account) return` above) doesn't
  // carry into a nested closure - capture it once, here, as a const.
  const resolvedAccount = account;

  let mcpSession: Awaited<ReturnType<typeof startMetaAdsMcpSession>> | null = null;
  async function ensureMcpSession() {
    if (!mcpSession) {
      mcpSession = await startMetaAdsMcpSession({
        accessToken: resolvedAccount.accessToken,
        adAccountId: resolvedAccount.adAccountId,
        // Per-user, resolved server-side from AdAccountAssignment - never
        // trusted from the client. May be null if the admin hasn't connected
        // a Page for this user yet - fine here, since nothing that needs it
        // (create_ad_creative) is ever offered to Claude in chat anymore; a
        // missing Page only matters once a write action is confirmed - see
        // app/api/meta/confirm-action/route.ts's fail-fast check.
        pageId: resolvedAccount.pageId ?? undefined,
      });
    }
    return mcpSession!;
  }

  try {
    // Trimmed to a recent window before ever reaching Claude (Phase 7's
    // "trim chat history" guardrail) - priorTurns itself stays untrimmed,
    // since it's also what gets stored back into updatedHistory below for
    // the client's own full transcript.
    const messages: Anthropic.MessageParam[] = [
      ...trimChatHistory(priorTurns).map((t): Anthropic.MessageParam => ({
        role: t.role === "assistant" ? "assistant" : "user",
        content: t.content,
      })),
      { role: "user", content: message.trim() },
    ];

    // Built once per request, straight from the server clock - never from
    // anything in the ad account, and never conditional on it existing or
    // having activity (see buildSystemPrompt / the Dec 2026 date bug).
    const systemPrompt = buildSystemPrompt(new Date());

    let finalText = "";
    const pendingActionsThisTurn: {
      id: string;
      tool: string;
      summary: string;
      spendAffecting: boolean;
      spendDetails?: SpendDetails;
      imageHash?: string;
      launchBundle?: LaunchCardFields;
      migrationBundle?: BudgetMigrationCardFields;
      deleteBundle?: DeleteCardFields;
      activateBundle?: ActivateCampaignCardFields;
    }[] = [];

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      const response = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 4096,
        system: systemPrompt,
        tools: toolsForThisMessage,
        messages,
      });
      logUsage({
        userId,
        route: "chat",
        model: MODEL,
        inputTokens: response.usage?.input_tokens ?? 0,
        outputTokens: response.usage?.output_tokens ?? 0,
      });

      if (response.stop_reason === "tool_use") {
        messages.push({ role: "assistant", content: response.content });

        const toolUseBlocks = response.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
        );

        const toolResults: Anthropic.ToolResultBlockParam[] = [];
        for (const block of toolUseBlocks) {
          const input = (block.input ?? {}) as Record<string, unknown>;

          // Write tools (create/update anything on the Meta account) never run here.
          // They're intercepted into a pending action that only
          // app/api/meta/confirm-action/route.ts can execute, after the user
          // explicitly confirms it in the UI. Read tools (list/get) are
          // unaffected and still execute immediately below.
          if (isWriteTool(block.name)) {
            const prepared = prepareWriteAction(block.name, input, undefined);
            if (!prepared.ok) {
              toolResults.push({
                type: "tool_result",
                tool_use_id: block.id,
                is_error: true,
                content: prepared.reason,
              });
              continue;
            }
            const pending = createPendingAction(
              userId,
              block.name,
              prepared.sanitizedInput,
              prepared.summary,
              prepared.spendAffecting,
              prepared.spendAffecting ? prepared.spendDetails : undefined,
              prepared.imageHash,
              prepared.spendAffecting ? prepared.launchBundle : undefined,
              !prepared.spendAffecting ? prepared.migrationBundle : undefined,
              !prepared.spendAffecting ? prepared.deleteBundle : undefined,
              prepared.spendAffecting ? prepared.activateBundle : undefined,
            );
            pendingActionsThisTurn.push({
              id: pending.id,
              tool: pending.tool,
              summary: pending.summary,
              spendAffecting: pending.spendAffecting,
              spendDetails: pending.spendDetails,
              imageHash: pending.imageHash,
              launchBundle: pending.launchBundle,
              migrationBundle: pending.migrationBundle,
              deleteBundle: pending.deleteBundle,
              activateBundle: pending.activateBundle,
            });
            toolResults.push({
              type: "tool_result",
              tool_use_id: block.id,
              content:
                `Awaiting user confirmation for this action (id: ${pending.id}) - do not assume it succeeded or failed. ` +
                `Tell the user exactly what you're proposing ("${pending.summary}") and that they need to confirm it in ` +
                "the confirmation card below before anything changes on their Meta account.",
            });
            continue;
          }

          try {
            // The only point in this request that actually builds the
            // in-process MCP server - a read tool (list_campaigns,
            // get_insights, etc.) genuinely needs a live session. Every
            // other path above (write tools, the early intent-shortcut
            // return) never reaches here, so a conversation that doesn't
            // need one never builds one.
            const session = await ensureMcpSession();
            const text = await session.callTool(block.name, input);
            // get_insights in particular can come back with many rows/fields
            // - shrink it to what this app actually reads before it's fed
            // back to Claude (Phase 7's "truncate large tool results"
            // guardrail). Every other read tool already caps its own row
            // count via its own `limit` parameter, so nothing further is
            // needed here for those.
            const content = block.name === "get_insights" ? trimInsightsResult(text) : text;
            toolResults.push({ type: "tool_result", tool_use_id: block.id, content });
          } catch (error) {
            toolResults.push({
              type: "tool_result",
              tool_use_id: block.id,
              is_error: true,
              content: (error as Error).message,
            });
          }
        }

        messages.push({ role: "user", content: toolResults });
        continue;
      }

      finalText = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("\n\n");
      break;
    }

    if (!finalText) {
      finalText =
        "I wasn't able to finish that within the allotted number of tool calls - try asking a more specific question.";
    }

    // This turn proposed something new - any review card still open from an
    // earlier turn is now stale (the conversation has moved on, possibly
    // with a revised amount, image, or target). Discard those so the old
    // card's id can never be confirmed, and the earlier UI render for it can
    // be shown as superseded instead of a live, clickable form (see
    // app/(dashboard)/chat/page.tsx and ConfirmActionCard's `superseded` prop).
    if (pendingActionsThisTurn.length > 0) {
      supersedePendingActionsForUser(
        userId,
        pendingActionsThisTurn.map((a) => a.id),
      );
    }

    // Carried in the reply text itself (same convention as the existing
    // ```suggestions and ```steps fenced blocks) so it round-trips through
    // `history` and survives a page reload without a separate response field.
    if (pendingActionsThisTurn.length > 0) {
      finalText += `\n\n\`\`\`confirm_actions\n${JSON.stringify(pendingActionsThisTurn)}\n\`\`\``;
    }
    const updatedHistory: ChatTurn[] = [
      ...priorTurns,
      { role: turnRole, content: message.trim() },
      { role: "assistant", content: finalText },
    ];

    return NextResponse.json({ reply: finalText, history: updatedHistory });
  } catch (error) {
    console.error("chat error", error);
    const message =
      error instanceof Anthropic.APIError ? error.message : "Something went wrong talking to Claude.";
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    // Only closes a session that ensureMcpSession actually opened - most
    // requests (performance Q&A answered without a tool, write-tool
    // proposals, the campaign_form path) never build one at all.
    if (mcpSession) await mcpSession.close();
  }
}
