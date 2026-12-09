// Chat turn type + the history-trimming guardrail for app/api/chat/route.ts
// (docs/CAMPAIGN_WIDGET_SPEC.md, Phase 7 - "Token/cost guardrails for the
// rest of chat"). A long-running conversation re-sends its entire stored
// history to Claude on every single turn; trimming it to a recent window
// keeps that from growing unbounded, without just silently dropping the
// older context the user may still be referring to.

// "system" is a client-originated turn that isn't something the user typed
// (e.g. the upload_confirmed follow-up CreativeUploadCard sends) - shown
// distinctly in the UI, but still sent to Claude as a "user" message since
// the Messages API only accepts user/assistant roles mid-conversation.
export type ChatRole = "user" | "assistant" | "system";

export interface ChatTurn {
  role: ChatRole;
  content: string;
}

export function isChatTurn(value: unknown): value is ChatTurn {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (t.role === "user" || t.role === "assistant" || t.role === "system") && typeof t.content === "string";
}

// "~8 turns (user+assistant pairs)" - 8 pairs, so 16 individual ChatTurn
// entries kept verbatim; everything older gets folded into one summary line.
export const DEFAULT_MAX_RECENT_TURNS = 16;

const MAX_TOPIC_WORDS = 8;
const MAX_TOPIC_CHARS = 60;
const MAX_TOPICS_IN_SUMMARY = 6;

function truncateTopic(content: string): string {
  const words = content.trim().split(/\s+/).slice(0, MAX_TOPIC_WORDS).join(" ");
  return words.length > MAX_TOPIC_CHARS ? `${words.slice(0, MAX_TOPIC_CHARS - 1)}…` : words;
}

/**
 * Cheap, deterministic (no Claude call - see the spec note on not adding
 * cost to save cost) stand-in for a real summary: just the user-originated
 * turns' own text from the part of the history that's being dropped,
 * shortened and de-duplicated. Good enough to orient Claude on what was
 * already discussed without paying for another model call to produce it.
 */
function summarizeOlderTurns(turns: ChatTurn[]): string | null {
  const topics: string[] = [];
  const seen = new Set<string>();
  for (const turn of turns) {
    if (turn.role === "assistant") continue;
    const topic = truncateTopic(turn.content);
    if (!topic || seen.has(topic)) continue;
    seen.add(topic);
    topics.push(topic);
  }
  if (topics.length === 0) return null;
  const kept = topics.slice(0, MAX_TOPICS_IN_SUMMARY);
  const more = topics.length - kept.length;
  return `Earlier in this conversation: ${kept.join("; ")}${more > 0 ? `; and ${more} more topic(s)` : ""}.`;
}

/**
 * Trims the chat history sent to Claude on each turn to the last
 * maxRecentTurns entries, prepending a one-line deterministic summary of
 * anything older rather than silently dropping it. Pure function - the
 * caller decides separately whether the *full*, untrimmed history is still
 * what gets stored/returned to the client (it is - see app/api/chat/route.ts;
 * only what's sent to Claude is trimmed).
 */
export function trimChatHistory(turns: ChatTurn[], maxRecentTurns: number = DEFAULT_MAX_RECENT_TURNS): ChatTurn[] {
  if (turns.length <= maxRecentTurns) return turns;
  const older = turns.slice(0, turns.length - maxRecentTurns);
  const recent = turns.slice(turns.length - maxRecentTurns);
  const summary = summarizeOlderTurns(older);
  return summary ? [{ role: "user", content: summary }, ...recent] : recent;
}
