import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mocks the Anthropic SDK client so these tests never make a real network
// call - they assert the *shape* of the request (model, no tools, no
// history, cached static system prompt) and the fallback behavior, not
// anything about a real model's output.
const { createMock, AnthropicMock, logUsageMock } = vi.hoisted(() => {
  const createMock = vi.fn();
  const logUsageMock = vi.fn();
  class AnthropicMock {
    apiKey: string;
    defaultHeaders?: Record<string, string>;
    messages = { create: createMock };
    constructor(opts: { apiKey: string; defaultHeaders?: Record<string, string> }) {
      this.apiKey = opts.apiKey;
      this.defaultHeaders = opts.defaultHeaders;
    }
  }
  return { createMock, AnthropicMock, logUsageMock };
});

vi.mock("@anthropic-ai/sdk", () => ({ default: AnthropicMock }));
// Keeps this file from ever touching Prisma/the DB - the write path itself
// is covered by lib/__tests__/usageLog.test.ts; this only asserts draftCopy
// calls it with the right arguments.
vi.mock("@/lib/usageLog", () => ({ logUsage: logUsageMock }));

import { CampaignDraftSchema, generateCampaignDraft } from "../draftCopy";
import { getFallbackDraft } from "../campaignPresets";

const PROFILE = {
  businessName: "Joe's Pizza",
  category: "restaurant",
  city: "Springfield",
  websiteUrl: null,
  phone: null,
};

function textResponse(json: unknown, usage?: { input_tokens: number; output_tokens: number }) {
  return { content: [{ type: "text", text: JSON.stringify(json) }], usage };
}

const VALID_DRAFT = {
  budgets: [{ label: "$20/day", dailyUsd: 20, why: "A solid starting budget." }],
  primaryText: "Fresh, hot pizza delivered fast.",
  headline: "Hungry? We deliver",
  cta: "Order Now",
  audienceNote: "Shown to nearby pizza lovers.",
};

describe("CampaignDraftSchema", () => {
  it("accepts a well-formed draft", () => {
    expect(CampaignDraftSchema.safeParse(VALID_DRAFT).success).toBe(true);
  });

  it("rejects an empty budgets array", () => {
    expect(CampaignDraftSchema.safeParse({ ...VALID_DRAFT, budgets: [] }).success).toBe(false);
  });

  it("rejects a non-numeric dailyUsd", () => {
    const malformed = { ...VALID_DRAFT, budgets: [{ label: "$20/day", dailyUsd: "twenty", why: "x" }] };
    expect(CampaignDraftSchema.safeParse(malformed).success).toBe(false);
  });

  it("rejects missing required fields", () => {
    expect(CampaignDraftSchema.safeParse({ primaryText: "x" }).success).toBe(false);
  });

  it("rejects a non-object payload", () => {
    expect(CampaignDraftSchema.safeParse("just a string").success).toBe(false);
    expect(CampaignDraftSchema.safeParse(null).success).toBe(false);
  });
});

describe("generateCampaignDraft", () => {
  beforeEach(() => {
    createMock.mockReset();
    logUsageMock.mockReset();
    process.env.ANTHROPIC_API_KEY = "test-key";
    delete process.env.ANTHROPIC_WORKSPACE_ID;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    vi.restoreAllMocks();
  });

  it("falls back to the deterministic template without calling Claude when there's no API key", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const result = await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "test-user" });
    expect(createMock).not.toHaveBeenCalled();
    expect(result).toEqual(getFallbackDraft("calls", "restaurant", "en"));
  });

  it("calls Claude once with no tools, no history, and a cached static system prompt", async () => {
    createMock.mockResolvedValue(textResponse(VALID_DRAFT));

    const result = await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "test-user" });

    expect(result).toEqual(VALID_DRAFT);
    expect(createMock).toHaveBeenCalledTimes(1);
    const call = createMock.mock.calls[0][0];
    expect(call.tools).toBeUndefined();
    expect(call.max_tokens).toBe(400);
    expect(call.messages).toHaveLength(1);
    expect(call.messages[0].role).toBe("user");
    expect(Array.isArray(call.system)).toBe(true);
    expect(call.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(call.system[0].text).toContain("STRICT JSON");
  });

  it("logs the call's token usage for UsageLog, tagged with the campaign_draft route", async () => {
    createMock.mockResolvedValue(textResponse(VALID_DRAFT, { input_tokens: 123, output_tokens: 45 }));

    await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });

    expect(logUsageMock).toHaveBeenCalledTimes(1);
    expect(logUsageMock).toHaveBeenCalledWith({
      userId: "user-abc",
      route: "campaign_draft",
      model: "claude-haiku-4-5",
      inputTokens: 123,
      outputTokens: 45,
    });
  });

  it("never calls logUsage when there's no API key (no Claude call was made)", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });
    expect(logUsageMock).not.toHaveBeenCalled();
  });

  it("uses the Spanish system prompt when the profile's language is es", async () => {
    createMock.mockResolvedValue(textResponse(VALID_DRAFT));
    await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "es", userId: "test-user" });
    const call = createMock.mock.calls[0][0];
    expect(call.system[0].text).toContain("JSON estricto");
    expect(call.system[0].text).not.toContain("STRICT JSON");
  });

  it("attaches a base64 image content block only when an image is provided", async () => {
    createMock.mockResolvedValue(textResponse(VALID_DRAFT));

    await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", imageBase64: "AAA=", userId: "test-user" });
    const withImage = createMock.mock.calls[0][0];
    expect(withImage.messages[0].content).toHaveLength(2);
    expect(withImage.messages[0].content[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "AAA=" },
    });

    createMock.mockClear();
    await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "test-user" });
    const withoutImage = createMock.mock.calls[0][0];
    expect(withoutImage.messages[0].content).toHaveLength(1);
  });

  it("falls back to the deterministic template when the response isn't valid JSON", async () => {
    createMock.mockResolvedValue({ content: [{ type: "text", text: "not json at all" }] });
    const result = await generateCampaignDraft({ profile: PROFILE, goal: "leads", language: "en", userId: "test-user" });
    expect(result).toEqual(getFallbackDraft("leads", "restaurant", "en"));
  });

  it("falls back to the deterministic template when the response fails zod validation", async () => {
    createMock.mockResolvedValue(
      textResponse({ budgets: [], primaryText: "x", headline: "x", cta: "x", audienceNote: "x" }),
    );
    const result = await generateCampaignDraft({ profile: PROFILE, goal: "website", language: "es", userId: "test-user" });
    expect(result).toEqual(getFallbackDraft("website", "restaurant", "es"));
  });

  it("falls back to the deterministic template when the API call throws", async () => {
    createMock.mockRejectedValue(new Error("network error"));
    const result = await generateCampaignDraft({ profile: PROFILE, goal: "messages", language: "en", userId: "test-user" });
    expect(result).toEqual(getFallbackDraft("messages", "restaurant", "en"));
  });

  it("strips a markdown code fence if the model wraps its JSON in one", async () => {
    createMock.mockResolvedValue({
      content: [{ type: "text", text: "```json\n" + JSON.stringify(VALID_DRAFT) + "\n```" }],
    });
    const result = await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "test-user" });
    expect(result).toEqual(VALID_DRAFT);
  });

  // Phase 9 bug fix: a user got back generic fallback-shaped copy with no
  // way to tell from the logs whether Claude was ever called, succeeded, or
  // failed validation. Every outcome now logs exactly once with enough
  // detail to diagnose which of those happened without another guessing
  // round - these pin that logging down so it can't silently regress again.
  describe("diagnosable logging (no silent fallback)", () => {
    it("logs clearly when there's no API key, so a fallback is never mistaken for a real Claude failure", async () => {
      delete process.env.ANTHROPIC_API_KEY;
      await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("no ANTHROPIC_API_KEY"),
        expect.objectContaining({ userId: "user-abc", goal: "calls" }),
      );
    });

    it("logs the actual API error when the Claude call throws", async () => {
      createMock.mockRejectedValue(new Error("rate limited"));
      await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Claude API call failed"),
        expect.objectContaining({ userId: "user-abc", error: "rate limited" }),
      );
    });

    it("logs the raw response text when it isn't valid JSON", async () => {
      createMock.mockResolvedValue({ content: [{ type: "text", text: "not json at all" }] });
      await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("failed JSON parsing or zod validation"),
        expect.objectContaining({ rawTextPreview: "not json at all" }),
      );
    });

    it("logs the zod issues and raw response when the shape doesn't validate", async () => {
      createMock.mockResolvedValue(textResponse({ budgets: [], primaryText: "x", headline: "x", cta: "x", audienceNote: "x" }));
      await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("failed JSON parsing or zod validation"),
        expect.objectContaining({ issues: expect.any(Array) }),
      );
    });

    it("logs success with the drafted headline/body when everything works", async () => {
      createMock.mockResolvedValue(textResponse(VALID_DRAFT));
      await generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "user-abc" });
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("succeeded and passed validation"),
        expect.objectContaining({ headline: VALID_DRAFT.headline, primaryText: VALID_DRAFT.primaryText }),
      );
    });
  });

  describe("sparse BusinessProfile data", () => {
    it("tells the model to lean on the business name when category/city/website are all missing", async () => {
      createMock.mockResolvedValue(textResponse(VALID_DRAFT));
      const sparseProfile = { businessName: "God and the Executive", category: null, city: null, websiteUrl: null, phone: null };
      await generateCampaignDraft({ profile: sparseProfile, goal: "website", language: "en", userId: "test-user" });
      const promptText = createMock.mock.calls[0][0].messages[0].content[0].text as string;
      expect(promptText).toContain("almost no data here besides the business name");
    });

    it("doesn't add the sparse-profile note when the profile actually has data", async () => {
      createMock.mockResolvedValue(textResponse(VALID_DRAFT));
      await generateCampaignDraft({ profile: PROFILE, goal: "website", language: "en", userId: "test-user" });
      const promptText = createMock.mock.calls[0][0].messages[0].content[0].text as string;
      expect(promptText).not.toContain("almost no data here besides the business name");
    });
  });
});

describe("CLAUDE_DRAFT_MODEL", () => {
  afterEach(() => {
    delete process.env.CLAUDE_DRAFT_MODEL;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("defaults to claude-haiku-4-5 when unset", async () => {
    delete process.env.CLAUDE_DRAFT_MODEL;
    process.env.ANTHROPIC_API_KEY = "test-key";
    vi.resetModules();
    createMock.mockReset();
    createMock.mockResolvedValue(textResponse(VALID_DRAFT));

    const mod = await import("../draftCopy");
    await mod.generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "test-user" });
    expect(createMock.mock.calls[0][0].model).toBe("claude-haiku-4-5");
  });

  it("uses CLAUDE_DRAFT_MODEL to override the default when set", async () => {
    process.env.CLAUDE_DRAFT_MODEL = "claude-haiku-4-5-20251001";
    process.env.ANTHROPIC_API_KEY = "test-key";
    vi.resetModules();
    createMock.mockReset();
    createMock.mockResolvedValue(textResponse(VALID_DRAFT));

    const mod = await import("../draftCopy");
    await mod.generateCampaignDraft({ profile: PROFILE, goal: "calls", language: "en", userId: "test-user" });
    expect(createMock.mock.calls[0][0].model).toBe("claude-haiku-4-5-20251001");
  });
});
