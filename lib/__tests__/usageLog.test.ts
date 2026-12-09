import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createMock } = vi.hoisted(() => ({ createMock: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: { usageLog: { create: createMock } },
}));

import { logUsage } from "../usageLog";

describe("logUsage", () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  afterEach(() => consoleErrorSpy.mockClear());

  it("writes a row with the given fields", () => {
    createMock.mockResolvedValue({});
    logUsage({ userId: "u1", route: "chat", model: "claude-opus-5", inputTokens: 1000, outputTokens: 200 });

    expect(createMock).toHaveBeenCalledWith({
      data: { userId: "u1", route: "chat", model: "claude-opus-5", inputTokens: 1000, outputTokens: 200 },
    });
  });

  it("is fire-and-forget - does not return a promise the caller needs to await", () => {
    createMock.mockResolvedValue({});
    const result = logUsage({ userId: "u1", route: "campaign_draft", model: "claude-haiku-4-5", inputTokens: 1, outputTokens: 1 });
    expect(result).toBeUndefined();
  });

  it("swallows a write failure instead of throwing", async () => {
    createMock.mockRejectedValue(new Error("db down"));
    expect(() =>
      logUsage({ userId: "u1", route: "chat", model: "claude-opus-5", inputTokens: 1, outputTokens: 1 }),
    ).not.toThrow();
    // let the rejected promise's .catch handler run before the test ends
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
