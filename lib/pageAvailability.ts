// Pure logic behind the self-service "Choose Facebook Page" picker (see
// app/api/meta/pages/route.ts) - kept dependency-free (no prisma, no fetch)
// so the "which Pages can this user claim" rule is unit-testable without a
// running server, same convention as lib/pageAssignmentGate.ts.

export interface AvailablePageSource {
  id: string;
  name: string;
}

export interface ExistingAssignmentRecord {
  pageId: string | null;
  userId: string | null;
}

export interface AvailablePage {
  id: string;
  name: string;
}

/**
 * Pages the System User token can see that this user may self-service
 * claim: every Page already on another user's AdAccountAssignment row is
 * excluded, whether or not it's also the page this same user already has
 * (re-selecting your own current Page is harmless, but there's nothing to
 * "claim" there - the UI shows it separately as the current Page).
 */
export function filterAvailablePages(
  pages: AvailablePageSource[],
  assignments: ExistingAssignmentRecord[],
  currentUserId: string,
): AvailablePage[] {
  const claimedByOtherUser = new Set(
    assignments
      .filter((a): a is { pageId: string; userId: string } => Boolean(a.pageId) && Boolean(a.userId) && a.userId !== currentUserId)
      .map((a) => a.pageId),
  );
  return pages.filter((page) => !claimedByOtherUser.has(page.id)).map((page) => ({ id: page.id, name: page.name }));
}
