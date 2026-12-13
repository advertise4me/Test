import { describe, expect, it } from "vitest";
import { NO_PAGE_ASSIGNED_MESSAGE, PAGE_NOT_ASSIGNED_CODE, checkPageAssignment } from "../pageAssignmentGate";

// app/api/meta/confirm-action/route.ts calls this right after resolving the
// user's ad account and before ever starting the Meta ads MCP session, so
// these are pure-logic assertions - no fetch/network involved - proving the
// fail-fast path never gets as far as attempting the Meta call.
describe("checkPageAssignment", () => {
  it("fails fast with a plain-language message and an actionable code for launch_campaign when no Page is assigned", () => {
    const result = checkPageAssignment("launch_campaign", null);
    expect(result).toEqual({ ok: false, error: NO_PAGE_ASSIGNED_MESSAGE, code: PAGE_NOT_ASSIGNED_CODE });
  });

  it("fails fast for create_ad_creative too, the other tool that posts a creative", () => {
    const result = checkPageAssignment("create_ad_creative", null);
    expect(result).toEqual({ ok: false, error: NO_PAGE_ASSIGNED_MESSAGE, code: PAGE_NOT_ASSIGNED_CODE });
  });

  it("passes once the user has a Page assigned", () => {
    expect(checkPageAssignment("launch_campaign", "page_1")).toEqual({ ok: true });
    expect(checkPageAssignment("create_ad_creative", "page_1")).toEqual({ ok: true });
  });

  it("never gates a tool that doesn't post a creative, Page or not", () => {
    expect(checkPageAssignment("update_ad_status", null)).toEqual({ ok: true });
    expect(checkPageAssignment("list_campaigns", null)).toEqual({ ok: true });
    expect(checkPageAssignment("delete_or_archive_object", null)).toEqual({ ok: true });
  });
});
