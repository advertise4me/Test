import { describe, expect, it } from "vitest";
import { filterAvailablePages } from "../pageAvailability";

// Self-service "Choose Facebook Page" picker (app/api/meta/pages/route.ts) -
// pure-logic assertions for which Pages a user may claim, no prisma/fetch
// involved (same convention as lib/pageAssignmentGate.ts's tests).
describe("filterAvailablePages", () => {
  const pages = [
    { id: "page_1", name: "God and the executive" },
    { id: "page_2", name: "Joe's Pizza" },
    { id: "page_3", name: "Unclaimed Page" },
  ];

  it("excludes a Page already claimed by a different user", () => {
    const result = filterAvailablePages(
      pages,
      [{ pageId: "page_1", userId: "other_user" }],
      "current_user",
    );
    expect(result.map((p) => p.id)).toEqual(["page_2", "page_3"]);
  });

  it("keeps a Page that's unassigned (no row, or a row with no userId yet)", () => {
    const result = filterAvailablePages(
      pages,
      [{ pageId: "page_1", userId: null }],
      "current_user",
    );
    expect(result.map((p) => p.id)).toEqual(["page_1", "page_2", "page_3"]);
  });

  it("keeps the current user's own already-claimed Page available (re-picking it is harmless)", () => {
    const result = filterAvailablePages(
      pages,
      [{ pageId: "page_1", userId: "current_user" }],
      "current_user",
    );
    expect(result.map((p) => p.id)).toEqual(["page_1", "page_2", "page_3"]);
  });

  it("ignores assignment rows that have no Page yet", () => {
    const result = filterAvailablePages(
      pages,
      [{ pageId: null, userId: "other_user" }],
      "current_user",
    );
    expect(result.map((p) => p.id)).toEqual(["page_1", "page_2", "page_3"]);
  });

  it("returns an empty list when every Page is claimed by someone else", () => {
    const result = filterAvailablePages(
      pages,
      [
        { pageId: "page_1", userId: "other_user" },
        { pageId: "page_2", userId: "other_user" },
        { pageId: "page_3", userId: "yet_another_user" },
      ],
      "current_user",
    );
    expect(result).toEqual([]);
  });
});
