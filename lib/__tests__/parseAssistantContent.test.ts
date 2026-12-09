import { describe, expect, it } from "vitest";
import { parseAssistantContent } from "@/lib/parseAssistantContent";

describe("parseAssistantContent - campaign_form block", () => {
  it("parses a fully-populated campaign_form block and strips it from the text", () => {
    const raw =
      "Sure, let's build that.\n\n```campaign_form\n" +
      '{"goal":"calls","dailyBudget":20,"city":"Miami, FL","radiusMiles":15}' +
      "\n```";
    const result = parseAssistantContent(raw);
    expect(result.text).toBe("Sure, let's build that.");
    expect(result.campaignForm).toEqual({
      goal: "calls",
      dailyBudget: 20,
      city: "Miami, FL",
      radiusMiles: 15,
    });
  });

  it("treats an empty object as present but empty - the widget still opens with nothing pre-filled", () => {
    const raw = "I'll open the widget for you.\n\n```campaign_form\n{}\n```";
    const result = parseAssistantContent(raw);
    expect(result.campaignForm).toEqual({});
  });

  it("drops an unknown goal value rather than passing it through", () => {
    const raw = '```campaign_form\n{"goal":"brand awareness","dailyBudget":20}\n```';
    const result = parseAssistantContent(raw);
    expect(result.campaignForm).toBeUndefined();
  });

  it("drops a non-positive dailyBudget", () => {
    const raw = '```campaign_form\n{"goal":"leads","dailyBudget":0}\n```';
    expect(parseAssistantContent(raw).campaignForm).toBeUndefined();
  });

  it("drops malformed JSON silently, leaving the rest of the text intact", () => {
    const raw = "Here you go.\n\n```campaign_form\nnot json\n```";
    const result = parseAssistantContent(raw);
    expect(result.campaignForm).toBeUndefined();
    expect(result.text).toBe("Here you go.");
  });

  it("is absent when the assistant's reply has no campaign_form block", () => {
    const result = parseAssistantContent("Your ROAS last week was 3.2x.");
    expect(result.campaignForm).toBeUndefined();
  });
});
