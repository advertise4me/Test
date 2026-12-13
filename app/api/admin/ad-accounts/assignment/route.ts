import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { AdminAccessError, requireAdminUserId } from "@/lib/admin";
import { resolvePageInstagramIdentity } from "@/lib/adAccountAccess";
import { normalizeAdAccountId } from "@/mcp-server/meta-client";
import { backfillBusinessNameFromPage, defaultBusinessName, seedBusinessProfileIfMissing } from "@/lib/businessProfile";

// Creates/updates an AdAccountAssignment row. userEmail present -> assign
// (or reassign, if the row already belongs to someone else); userEmail null
// -> unassign. Either way the row is upserted rather than deleted, so the
// cached adAccountName survives even while the account is unassigned (see
// prisma/schema.prisma's AdAccountAssignment comment).
export async function POST(req: NextRequest) {
  let adminUserId: string;
  try {
    adminUserId = await requireAdminUserId();
  } catch (error) {
    if (error instanceof AdminAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const { adAccountId, adAccountName, userEmail, pageId, pageName } = (body ?? {}) as Record<string, unknown>;

  if (typeof adAccountId !== "string" || adAccountId.trim().length === 0) {
    return NextResponse.json({ error: "adAccountId is required." }, { status: 400 });
  }
  if (userEmail !== null && typeof userEmail !== "string") {
    return NextResponse.json({ error: "userEmail must be a string or null to unassign." }, { status: 400 });
  }
  if (pageId !== undefined && pageId !== null && typeof pageId !== "string") {
    return NextResponse.json({ error: "pageId must be a string or null." }, { status: 400 });
  }

  const normalizedAccountId = normalizeAdAccountId(adAccountId);
  const cachedName = typeof adAccountName === "string" && adAccountName.trim().length > 0 ? adAccountName.trim() : null;
  // Both optional - undefined means "leave the existing Page assignment
  // alone" (e.g. just reassigning the ad account to a different user),
  // while an explicit null clears it. Same cached-value convention as
  // adAccountName above.
  const cachedPageId = typeof pageId === "string" && pageId.trim().length > 0 ? pageId.trim() : pageId === null ? null : undefined;
  const cachedPageName =
    typeof pageName === "string" && pageName.trim().length > 0 ? pageName.trim() : cachedPageId === null ? null : undefined;

  // Same undefined/null/value convention as cachedPageId above: a newly set
  // Page gets a fresh Instagram lookup, an explicitly cleared Page clears
  // Instagram too, and leaving the Page alone leaves Instagram alone.
  let cachedInstagramUserId: string | null | undefined;
  let cachedInstagramUsername: string | null | undefined;
  if (cachedPageId === undefined) {
    cachedInstagramUserId = undefined;
    cachedInstagramUsername = undefined;
  } else if (cachedPageId === null) {
    cachedInstagramUserId = null;
    cachedInstagramUsername = null;
  } else {
    const instagram = await resolvePageInstagramIdentity(cachedPageId);
    cachedInstagramUserId = instagram.instagramUserId;
    cachedInstagramUsername = instagram.instagramUsername;
  }

  if (userEmail === null) {
    const existing = await prisma.adAccountAssignment.findUnique({ where: { adAccountId: normalizedAccountId } });
    if (!existing) {
      return NextResponse.json({ error: "This account is not currently assigned to anyone." }, { status: 404 });
    }
    await prisma.adAccountAssignment.update({
      where: { adAccountId: normalizedAccountId },
      data: { userId: null, assignedBy: adminUserId, assignedAt: new Date() },
    });
    return NextResponse.json({ ok: true, assignedToEmail: null });
  }

  const normalizedEmail = userEmail.trim().toLowerCase();
  const targetUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!targetUser) {
    return NextResponse.json({ error: `No user found with email "${normalizedEmail}".` }, { status: 404 });
  }

  await prisma.adAccountAssignment.upsert({
    where: { adAccountId: normalizedAccountId },
    create: {
      adAccountId: normalizedAccountId,
      adAccountName: cachedName,
      pageId: cachedPageId ?? null,
      pageName: cachedPageName ?? null,
      instagramUserId: cachedInstagramUserId ?? null,
      instagramUsername: cachedInstagramUsername ?? null,
      userId: targetUser.id,
      assignedBy: adminUserId,
    },
    update: {
      adAccountName: cachedName ?? undefined,
      pageId: cachedPageId,
      pageName: cachedPageName,
      instagramUserId: cachedInstagramUserId,
      instagramUsername: cachedInstagramUsername,
      userId: targetUser.id,
      assignedBy: adminUserId,
      assignedAt: new Date(),
    },
  });

  // "Connect time" for the campaign widget's BusinessProfile (new-campaign-
  // widget spec, section 2) - this admin assignment is the closest thing
  // this app has to a connect flow now (Phase C removed the old self-serve
  // OAuth one). A no-op if the user already has a profile, so reassigning
  // an existing client's account never overwrites business details they've
  // already confirmed/edited.
  await seedBusinessProfileIfMissing(targetUser.id, {
    businessName: defaultBusinessName(cachedPageName ?? null, cachedName),
  });

  // Separately backfills businessName whenever a Page name becomes known on
  // an assignment that already has a BusinessProfile row with no name on
  // it yet (Dec 2026 bug fix - see backfillBusinessNameFromPage) - e.g. the
  // ad account was assigned first and the Page attached in a later call.
  // A no-op whenever seedBusinessProfileIfMissing above already set a name,
  // or the user already has a real one.
  if (cachedPageName) {
    await backfillBusinessNameFromPage(targetUser.id, cachedPageName);
  }

  return NextResponse.json({ ok: true, assignedToEmail: targetUser.email });
}
