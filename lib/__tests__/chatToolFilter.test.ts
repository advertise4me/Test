import { describe, expect, it } from "vitest";
import { classifyMessageIntent, selectChatTools } from "../chatToolFilter";

// Mirrors the actual chat toolset shape (mcp-server/index.ts) closely enough
// for this test: the 5 read-only tools plus the 5 write tools still offered
// to chat (create_*/launch_campaign were already excluded earlier, before
// this filter ever runs - see app/api/chat/route.ts).
const ALL_TOOLS = [
  { name: "get_ad_account" },
  { name: "list_campaigns" },
  { name: "list_ad_sets" },
  { name: "list_ads" },
  { name: "get_insights" },
  { name: "update_campaign" },
  { name: "update_ad_set" },
  { name: "update_ad_status" },
  { name: "migrate_campaign_budget_to_ad_sets" },
  { name: "delete_or_archive_object" },
];

describe("classifyMessageIntent", () => {
  it("classifies plain performance/insights questions as read_only", () => {
    expect(classifyMessageIntent("How did my campaigns perform last week?")).toBe("read_only");
    expect(classifyMessageIntent("What's my CTR on the Fall Promo campaign?")).toBe("read_only");
    expect(classifyMessageIntent("Show me spend for this month")).toBe("read_only");
    expect(classifyMessageIntent("Which campaign has the best ROAS?")).toBe("read_only");
    expect(classifyMessageIntent("¿Cómo va mi campaña de verano?")).toBe("read_only");
  });

  it("classifies explicit edit/pause/delete requests as full", () => {
    expect(classifyMessageIntent("Pause the Weekday Bookings ad set")).toBe("full");
    expect(classifyMessageIntent("Raise the daily budget on my top campaign")).toBe("full");
    expect(classifyMessageIntent("Delete that old campaign, I don't need it anymore")).toBe("full");
    expect(classifyMessageIntent("This campaign's budget looks off, can you fix it?")).toBe("full");
  });

  it("classifies a short confirmation reply as full, not read_only", () => {
    // The turn right after Claude restates a proposed change and asks for
    // confirmation - must still have the write tool available.
    expect(classifyMessageIntent("yes, go ahead")).toBe("full");
    expect(classifyMessageIntent("Confirm it")).toBe("full");
    expect(classifyMessageIntent("sounds good, do it")).toBe("full");
  });

  it("does not false-positive a word that merely contains a write-intent substring", () => {
    // "yesterday" contains "yes" but isn't a confirmation.
    expect(classifyMessageIntent("What happened yesterday?")).toBe("read_only");
  });

  it("defaults ambiguous messages to full rather than guessing read_only", () => {
    expect(classifyMessageIntent("hey there")).toBe("full");
    expect(classifyMessageIntent("")).toBe("full");
  });
});

describe("selectChatTools", () => {
  it("returns only read-only tools for a clearly read-only message", () => {
    const tools = selectChatTools("How much did I spend last week?", ALL_TOOLS);
    expect(tools.map((t) => t.name)).toEqual(["get_ad_account", "list_campaigns", "list_ad_sets", "list_ads", "get_insights"]);
  });

  it("returns the full tool list for a message that plausibly needs a write tool", () => {
    const tools = selectChatTools("Pause my Fall Promo campaign", ALL_TOOLS);
    expect(tools).toEqual(ALL_TOOLS);
  });

  it("returns the full tool list for an ambiguous confirmation message", () => {
    const tools = selectChatTools("yes, go ahead", ALL_TOOLS);
    expect(tools).toEqual(ALL_TOOLS);
  });
});
