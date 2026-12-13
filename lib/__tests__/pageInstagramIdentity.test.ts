import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getPageInstagramAccount } = vi.hoisted(() => ({ getPageInstagramAccount: vi.fn() }));

// adAccountAccess.ts also imports the real prisma client at module scope
// (for its other exports) - stubbed here since this test never needs a
// real DB connection, same convention as lib/__tests__/businessProfile.test.ts.
vi.mock("@/lib/db", () => ({ prisma: {} }));

vi.mock("@/mcp-server/meta-client", () => ({
  getPageInstagramAccount,
  normalizeAdAccountId: (id: string) => (id.startsWith("act_") ? id : `act_${id}`),
  MetaApiError: class MetaApiError extends Error {},
}));

import { resolvePageInstagramIdentity } from "../adAccountAccess";

// Point 3 of the Dec 2026 fix (Instagram identity): whenever a Page is
// assigned (admin or self-service), its linked Instagram Business Account
// is looked up and stored alongside it - see
// app/api/admin/ad-accounts/assignment/route.ts and
// app/api/meta/pages/assign/route.ts, both of which call this same
// resolver so the two paths can't drift.
describe("resolvePageInstagramIdentity", () => {
  beforeEach(() => {
    process.env.META_SYSTEM_USER_TOKEN = "test-system-user-token";
    getPageInstagramAccount.mockReset();
  });

  afterEach(() => {
    delete process.env.META_SYSTEM_USER_TOKEN;
  });

  it("stores the linked Instagram Business Account's id and username", async () => {
    getPageInstagramAccount.mockResolvedValue({ id: "ig_123", username: "god_and_the_executive" });

    const result = await resolvePageInstagramIdentity("1528867886969758");

    expect(result).toEqual({ instagramUserId: "ig_123", instagramUsername: "god_and_the_executive" });
    expect(getPageInstagramAccount).toHaveBeenCalledWith("1528867886969758", "test-system-user-token");
  });

  it("returns nulls (not an error) when the Page has no linked Instagram Business Account", async () => {
    getPageInstagramAccount.mockResolvedValue(null);

    const result = await resolvePageInstagramIdentity("page_with_no_ig");

    expect(result).toEqual({ instagramUserId: null, instagramUsername: null });
  });

  it("is best-effort: a failed Meta API call never throws, it just leaves the fields unset", async () => {
    getPageInstagramAccount.mockRejectedValue(new Error("rate limited"));

    const result = await resolvePageInstagramIdentity("page_err");

    expect(result).toEqual({ instagramUserId: null, instagramUsername: null });
  });
});
