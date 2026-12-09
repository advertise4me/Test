import { describe, expect, it } from "vitest";
import { trimChatHistory, type ChatTurn } from "../chatHistory";

function turn(role: ChatTurn["role"], content: string): ChatTurn {
  return { role, content };
}

function buildTurns(pairs: number): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (let i = 0; i < pairs; i++) {
    turns.push(turn("user", `question ${i} about campaign ${i}`));
    turns.push(turn("assistant", `answer ${i}`));
  }
  return turns;
}

describe("trimChatHistory", () => {
  it("returns history unchanged when it's already within the window", () => {
    const turns = buildTurns(5); // 10 entries, default window is 16
    expect(trimChatHistory(turns)).toEqual(turns);
  });

  it("returns history unchanged right at the boundary", () => {
    const turns = buildTurns(8); // exactly 16 entries
    expect(trimChatHistory(turns)).toEqual(turns);
  });

  it("trims older turns and prepends a one-line summary once over the window", () => {
    const turns = buildTurns(12); // 24 entries, 8 over the 16-entry window
    const trimmed = trimChatHistory(turns);

    // 1 summary turn + the last 16 entries kept verbatim.
    expect(trimmed).toHaveLength(17);
    expect(trimmed[0].role).toBe("user");
    expect(trimmed[0].content).toContain("Earlier in this conversation:");
    expect(trimmed.slice(1)).toEqual(turns.slice(turns.length - 16));
  });

  it("mentions specific older topics in the summary, not a generic placeholder", () => {
    const turns = [
      turn("user", "how did my spend look last week"),
      turn("assistant", "you spent $500"),
      turn("user", "pause the underperforming ad set"),
      turn("assistant", "done, paused it"),
      ...buildTurns(8),
    ];
    const trimmed = trimChatHistory(turns, 16);
    expect(trimmed[0].content).toContain("spend look last week");
    expect(trimmed[0].content).toContain("underperforming ad set");
  });

  it("de-duplicates repeated topics and caps how many it lists", () => {
    const repeated: ChatTurn[] = [];
    for (let i = 0; i < 10; i++) {
      repeated.push(turn("user", "same question every time"));
      repeated.push(turn("assistant", `answer ${i}`));
    }
    const trimmed = trimChatHistory(repeated, 4);
    const summaryLine = trimmed[0].content;
    // Only one distinct topic, so it shouldn't repeat it 8 times.
    expect(summaryLine.split("same question every time").length - 1).toBe(1);
  });

  it("respects a custom maxRecentTurns", () => {
    const turns = buildTurns(5); // 10 entries
    const trimmed = trimChatHistory(turns, 4);
    expect(trimmed).toHaveLength(5); // 1 summary + 4 recent
    expect(trimmed.slice(1)).toEqual(turns.slice(-4));
  });

  it("drops cleanly with no summary when every older turn was assistant-only", () => {
    // Degenerate case: shouldn't happen in practice (every turn starts with
    // a user message), but the function should still just drop silently
    // rather than produce an empty summary line.
    const turns = [turn("assistant", "stray assistant turn"), ...buildTurns(8)];
    const trimmed = trimChatHistory(turns, 16);
    expect(trimmed).toHaveLength(16);
    expect(trimmed[0].content).not.toContain("Earlier in this conversation");
  });
});
