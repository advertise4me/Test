import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUserId } from "@/lib/session";
import { getMetaSystemUserToken, resolvePageInstagramIdentity } from "@/lib/adAccountAccess";
import { backfillBusinessNameFromPage } from "@/lib/businessProfile";
import { MetaApiError, listPages } from "@/mcp-server/meta-client";

// Lets the logged-in user claim one of the Pages the shared System User
// token can see for themselves - additive to, not a replacement for, the
// admin-only app/api/admin/ad-accounts/assignment/route.ts. Only ever
// writes the pageId/pageName/instagram* fields on the CURRENT user's own
// AdAccountAssignment row - never adAccountId/userId, so this can't be used
// to touch anyone else's assignment or claim an ad account.
export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const { pageId } = (body ?? {}) as Record<string, unknown>;
  if (typeof pageId !== "string" || pageId.trim().length === 0) {
    return NextResponse.json({ error: "pageId is required." }, { status: 400 });
  }

  const existing = await prisma.adAccountAssignment.findFirst({
    where: { userId },
    orderBy: { assignedAt: "desc" },
  });
  if (!existing) {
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

  let matchedPage: { id: string; name: string } | undefined;
  try {
    const result = await listPages({ accessToken: token });
    matchedPage = result.data.find((page) => page.id === pageId.trim());
  } catch (error) {
    const message = error instanceof MetaApiError ? `Meta API error: ${error.message}` : (error as Error).message;
    return NextResponse.json({ error: message }, { status: 502 });
  }
  if (!matchedPage) {
    return NextResponse.json({ error: "That Page isn't available through the connected Meta account." }, { status: 400 });
  }

  // Re-check for a race against another claim/admin assignment between the
  // picker's GET and this POST - never trust the client's own "available"
  // list by the time the write actually happens.
  const conflictingRow = await prisma.adAccountAssignment.findFirst({
    where: { pageId: matchedPage.id, NOT: { id: existing.id } },
  });
  if (conflictingRow) {
    return NextResponse.json(
      { error: "This Page is already connected to another account. Contact support if this needs to change." },
      { status: 409 },
    );
  }

  const instagram = await resolvePageInstagramIdentity(matchedPage.id);

  const updated = await prisma.adAccountAssignment.update({
    where: { id: existing.id },
    data: {
      pageId: matchedPage.id,
      pageName: matchedPage.name,
      instagramUserId: instagram.instagramUserId,
      instagramUsername: instagram.instagramUsername,
    },
  });

  // Dec 2026 bug fix: this is the self-service connect flow, so the
  // AdAccountAssignment row (and often its BusinessProfile) already existed
  // with no useful business name on it - backfill one now from the Page the
  // user just claimed, same convention as the admin assignment route. Never
  // overwrites a name the user has actually set or confirmed.
  await backfillBusinessNameFromPage(userId, matchedPage.name);

  return NextResponse.json({
    ok: true,
    pageId: updated.pageId,
    pageName: updated.pageName,
    instagramUserId: updated.instagramUserId,
    instagramUsername: updated.instagramUsername,
  });
}
