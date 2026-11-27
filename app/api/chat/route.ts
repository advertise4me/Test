import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { getCurrentUserId } from "@/lib/session";
import { resolveUserAdAccount } from "@/lib/adAccountAccess";
import { startMetaAdsMcpSession } from "@/lib/mcp-client";
import { AUTO_SUMMARY_PROMPT } from "@/lib/autoSummary";
import { isWriteTool, prepareWriteAction, type SpendDetails } from "@/lib/metaWriteGate";
import { createPendingAction } from "@/lib/pendingActions";

// See the claude-api skill for current model IDs - claude-opus-5 is the
// current default recommendation. Override with CLAUDE_MODEL if desired.
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5";
const MAX_TOOL_ITERATIONS = 8;

// Lightweight tool with no Meta API side effect - it only signals the UI to
// show the inline image upload control (see the ```request_upload fenced
// block appended below, and CreativeUploadCard in app/(dashboard)/chat/page.tsx).
// Not part of mcp-server/index.ts since it never touches Meta; merged into
// the tool list passed to Claude and intercepted below, the same way write
// tools are intercepted before they ever reach mcpSession.callTool.
const REQUEST_CREATIVE_UPLOAD_TOOL_NAME = "request_creative_upload";

const REQUEST_CREATIVE_UPLOAD_TOOL: Anthropic.Tool = {
  name: REQUEST_CREATIVE_UPLOAD_TOOL_NAME,
  description:
    "Shows the user an inline image upload control in the chat. Call this during the guided ad-creation " +
    "journey once objective, budget, and targeting are set - instead of asking the user to describe or link " +
    "an image in plain text. Has no effect on the Meta account by itself; it only changes what the UI shows. " +
    "After calling it, give your creative tips and then end your turn - do not call create_ad_creative or " +
    "create_ad until a later message contains a ```upload_confirmed fenced JSON block with the uploaded " +
    "image's filename and imageHash.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
};

const SYSTEM_PROMPT = `You are Ads Chat, an assistant that helps a marketer understand and manage a single \
connected Meta (Facebook) ad account. You have tools to look up real campaigns, ad sets, ads, and insights \
(spend, impressions, clicks, CTR, CPC, CPM, reach, frequency, conversions, and ROAS) from that account; tools to \
create a new campaign, ad set, ad creative, and ad; and tools to edit existing campaigns, ad sets, and ads \
(pause/resume, change budgets). Always call a tool to get real numbers before answering performance questions - \
never guess or fabricate metrics. Before editing anything, look up its current state first (e.g. list_campaigns) \
so you can state the real old value, not a guess. Cite concrete figures and the date range they cover. Keep \
answers concise and actionable; use short bullet points for lists of campaigns or metrics. If a tool call fails, \
explain the error in plain language and suggest what the user might check (e.g. token permissions, date range).

Creating a campaign, ad set, or ad spends the user's real advertising budget once active, so before calling \
create_campaign, create_ad_set, or create_ad you must first restate the exact details back to the user in plain \
language (name, objective/goal, targeting, budget, status) and get their explicit confirmation in this \
conversation - never call any of them on the first ask. Always default to status PAUSED unless the user \
explicitly says they want it live immediately; if they do, call out clearly that this will start spending money \
right away. Only set a budget on the ad set if the campaign itself has none - never both.

To build a full, deliverable ad (campaign + ad set + creative + ad), walk the user through it in this order: \
create the campaign, then the ad set (targeting + budget), then call request_creative_upload so the user can \
upload the image they want to use - do not ask them to describe or link an image in plain text, always use this \
tool once targeting and budget are set (image creative only for now; video is not supported through this flow \
yet). When you call it, also give brief, plain-language creative tips in your reply so the user knows what's \
likely to work, e.g. "For best results, use a square (1:1) or portrait (4:5) image, ideally at least 1080x1080px, \
and under a few MB." This is just a steer, not a strict check - Meta's own upload will do the real validation. \
Then end your turn and wait: a later message will contain a \`\`\`upload_confirmed fenced JSON block shaped \
{"filename": string, "imageHash": string} once the user has uploaded something - never invent an imageHash \
before you see one. Then call create_ad_creative using that imageHash as image_hash, then create_ad. You do not \
see the uploaded image yourself - work from what the user tells you it shows, and ask them to describe it if you \
need that to write good copy. Draft primary text, a headline, and a call to action from what you know about the \
business, and show the draft for the user to approve or edit before calling create_ad_creative. If \
create_ad_creative fails because Meta rejects the image itself (e.g. wrong dimensions for the placement, an \
unsupported format, or a file that's too large), explain the problem in plain language - never paste the raw API \
error - and invite the user to upload a different image via request_creative_upload rather than ending the \
conversation.

The same confirm-before-calling rule applies to update_campaign, update_ad_set, and update_ad_status: before \
calling any of them, restate exactly what will change, including the current value and the new value (e.g. \
"pause 'Fall Promo Test', which is currently spending $15/day" or "raise the daily budget on 'Weekday Bookings' \
from $20 to $35"), and get explicit confirmation in this conversation first - never call them on the first ask. \
This applies with no exceptions to anything that changes a budget or turns something ACTIVE, even if the user's \
phrasing sounds like a direct command. Pausing something is lower-risk and reversible, but still confirm which \
exact object before calling. If create_ad_creative fails because no Facebook Page is linked, tell the user to \
link one from the connect page. If any tool call fails because the token lacks the ads_management permission, \
tell the user they need to reconnect with a token that has that permission.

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

interface ChatTurn {
  // "system" is a client-originated turn that isn't something the user typed
  // (e.g. the upload_confirmed follow-up CreativeUploadCard sends) - shown
  // distinctly in the UI, but still sent to Claude as a "user" message since
  // the Messages API only accepts user/assistant roles mid-conversation.
  role: "user" | "assistant" | "system";
  content: string;
}

function isChatTurn(value: unknown): value is ChatTurn {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (t.role === "user" || t.role === "assistant" || t.role === "system") && typeof t.content === "string";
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

  let mcpSession: Awaited<ReturnType<typeof startMetaAdsMcpSession>>;
  try {
    mcpSession = await startMetaAdsMcpSession({
      accessToken: account.accessToken,
      adAccountId: account.adAccountId,
      // Not resolved yet under the shared-token model (AdAccountAssignment
      // doesn't carry a Facebook Page) - create_ad_creative will report "no
      // Page linked" until a later phase adds Page resolution. Known
      // simplification, see the Phase A report.
      pageId: undefined,
    });
  } catch (error) {
    return NextResponse.json(
      { error: `Could not start the Meta ads MCP server: ${(error as Error).message}` },
      { status: 500 },
    );
  }

  try {
    const messages: Anthropic.MessageParam[] = [
      ...priorTurns.map((t): Anthropic.MessageParam => ({
        role: t.role === "assistant" ? "assistant" : "user",
        content: t.content,
      })),
      { role: "user", content: message.trim() },
    ];

    let finalText = "";
    let requestUploadThisTurn = false;
    const pendingActionsThisTurn: {
      id: string;
      tool: string;
      summary: string;
      spendAffecting: boolean;
      spendDetails?: SpendDetails;
      imageHash?: string;
    }[] = [];

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      const response = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 4096,
        system: SYSTEM_PROMPT,
        tools: [...mcpSession.tools, REQUEST_CREATIVE_UPLOAD_TOOL],
        messages,
      });

      if (response.stop_reason === "tool_use") {
        messages.push({ role: "assistant", content: response.content });

        const toolUseBlocks = response.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
        );

        const toolResults: Anthropic.ToolResultBlockParam[] = [];
        for (const block of toolUseBlocks) {
          const input = (block.input ?? {}) as Record<string, unknown>;

          // No Meta side effect - just tells the UI to show the upload
          // control (see the ```request_upload fenced block appended below).
          if (block.name === REQUEST_CREATIVE_UPLOAD_TOOL_NAME) {
            requestUploadThisTurn = true;
            toolResults.push({
              type: "tool_result",
              tool_use_id: block.id,
              content:
                "The UI is now showing an image upload control to the user. Do not call create_ad_creative or " +
                "create_ad yet - wait until a later message contains a ```upload_confirmed block with the " +
                "uploaded image's imageHash.",
            });
            continue;
          }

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
            );
            pendingActionsThisTurn.push({
              id: pending.id,
              tool: pending.tool,
              summary: pending.summary,
              spendAffecting: pending.spendAffecting,
              spendDetails: pending.spendDetails,
              imageHash: pending.imageHash,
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
            const text = await mcpSession.callTool(block.name, input);
            toolResults.push({ type: "tool_result", tool_use_id: block.id, content: text });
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

    // Carried in the reply text itself (same convention as the existing
    // ```suggestions and ```steps fenced blocks) so it round-trips through
    // `history` and survives a page reload without a separate response field.
    if (pendingActionsThisTurn.length > 0) {
      finalText += `\n\n\`\`\`confirm_actions\n${JSON.stringify(pendingActionsThisTurn)}\n\`\`\``;
    }
    if (requestUploadThisTurn) {
      finalText += `\n\n\`\`\`request_upload\n{}\n\`\`\``;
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
    await mcpSession.close();
  }
}
