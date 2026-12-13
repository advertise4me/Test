import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUserId } from "@/lib/session";
import { getMetaSystemUserToken, getUserAdAccountAssignment } from "@/lib/adAccountAccess";
import { MetaApiError, listPages } from "@/mcp-server/meta-client";
import { filterAvailablePages } from "@/lib/pageAvailability";

// Backs the self-service "Choose Facebook Page" picker - reachable from the
// review card's "no Page connected" error and from Settings > Connected
// accounts (see components/dashboard/ChoosePageModal.tsx). Additive to the
// admin-only assignment page (app/api/admin/ad-accounts/route.ts): this
// just lets the CURRENT user claim one of the Pages the shared System User
// token can already see, without needing an admin to do it for them.
export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  const assignment = await getUserAdAccountAssignment(userId);
  if (!assignment) {
    return NextResponse.json(
      { error: "No ad account has been assigned to you yet. Ask the agency to assign one to your login." },
      { status: 403 },
    );
  }

  let token: string;
  try {
    token = getMetaSystemUserToken();
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }

  let pages: Array<{ id: string; name: string }>;
  try {
    const result = await listPages({ accessToken: token });
    pages = result.data;
  } catch (error) {
    const message = error instanceof MetaApiError ? `Meta API error: ${error.message}` : (error as Error).message;
    return NextResponse.json({ error: message }, { status: 502 });
  }

  // Every row's pageId + userId, not just this user's, so a Page already
  // claimed by someone else never shows up as available (race-safe re-check
  // happens again in POST /api/meta/pages/assign before writing).
  const assignments = await prisma.adAccountAssignment.findMany({ select: { pageId: true, userId: true } });

  return NextResponse.json({
    currentPageId: assignment.pageId,
    currentPageName: assignment.pageName,
    currentInstagramUsername: assignment.instagramUsername,
    availablePages: filterAvailablePages(pages, assignments, userId),
  });
}
