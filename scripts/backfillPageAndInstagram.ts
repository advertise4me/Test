#!/usr/bin/env -S npx tsx
// One-off backfill for a single real AdAccountAssignment row that predates
// both the self-service Page picker and the Instagram identity lookup (Dec
// 2026 fix - see lib/adAccountAccess.ts, app/api/meta/pages/assign/route.ts).
// Also backfills this account's BusinessProfile.businessName from the Page
// name if it's still empty (same bug fix - see lib/businessProfile.ts's
// backfillBusinessNameFromPage), since this row's age means the account was
// assigned before any Page/business-name info existed for it.
// Standalone, not app logic: run by hand, once, against the specific
// account named below.
//
// Usage:
//   npx tsx scripts/backfillPageAndInstagram.ts            # dry run - prints the intended change, writes nothing
//   npx tsx scripts/backfillPageAndInstagram.ts --confirm  # actually writes the row
//
// Requires DATABASE_URL and META_SYSTEM_USER_TOKEN set in the environment
// (same variables the app itself needs - see .env.example). Never runs the
// write without --confirm, no matter what: this touches a real,
// production-adjacent database row for a real client.

import { PrismaClient } from "@prisma/client";
import { getPageInstagramAccount, normalizeAdAccountId, MetaApiError } from "../mcp-server/meta-client";

// The one account this backfill is for - deliberately hardcoded, not a
// CLI argument: this script is scoped to this single known-good fix, not a
// general-purpose "set any account's Page" tool (that's the self-service
// picker / admin page's job).
const TARGET_AD_ACCOUNT_ID = "act_1094057290329178";
const TARGET_PAGE_ID = "1528867886969758";
const TARGET_PAGE_NAME = "God and the executive";

async function main() {
  const confirm = process.argv.includes("--confirm");

  const databaseUrl = process.env.DATABASE_URL;
  const token = process.env.META_SYSTEM_USER_TOKEN;
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set - see .env.example.");
    process.exit(1);
  }
  if (!token) {
    console.error("META_SYSTEM_USER_TOKEN is not set - see .env.example.");
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const adAccountId = normalizeAdAccountId(TARGET_AD_ACCOUNT_ID);
    const existing = await prisma.adAccountAssignment.findUnique({ where: { adAccountId } });

    if (!existing) {
      console.error(`No AdAccountAssignment row exists yet for ${adAccountId}. This script only updates an existing row.`);
      process.exit(1);
    }

    console.log("Current row:");
    console.log({
      adAccountId: existing.adAccountId,
      adAccountName: existing.adAccountName,
      pageId: existing.pageId,
      pageName: existing.pageName,
      instagramUserId: existing.instagramUserId,
      instagramUsername: existing.instagramUsername,
      userId: existing.userId,
    });

    console.log("\nLooking up the Instagram Business Account linked to Page", TARGET_PAGE_ID, "...");
    let instagramUserId: string | null = null;
    let instagramUsername: string | null = null;
    try {
      const account = await getPageInstagramAccount(TARGET_PAGE_ID, token);
      instagramUserId = account?.id ?? null;
      instagramUsername = account?.username ?? null;
      console.log(account ? `Found linked Instagram account: @${account.username} (${account.id})` : "No linked Instagram Business Account on this Page.");
    } catch (error) {
      console.error(
        "Instagram lookup failed - proceeding with null Instagram fields. Error:",
        error instanceof MetaApiError ? error.message : (error as Error).message,
      );
    }

    console.log("\nIntended change:");
    console.log({
      adAccountId,
      pageId: TARGET_PAGE_ID,
      pageName: TARGET_PAGE_NAME,
      instagramUserId,
      instagramUsername,
    });

    if (!confirm) {
      console.log("\nDry run only - no write made. Re-run with --confirm to apply this change.");
      return;
    }

    const updated = await prisma.adAccountAssignment.update({
      where: { adAccountId },
      data: {
        pageId: TARGET_PAGE_ID,
        pageName: TARGET_PAGE_NAME,
        instagramUserId,
        instagramUsername,
      },
    });

    console.log("\nWrote the update. Row now:");
    console.log({
      adAccountId: updated.adAccountId,
      pageId: updated.pageId,
      pageName: updated.pageName,
      instagramUserId: updated.instagramUserId,
      instagramUsername: updated.instagramUsername,
    });

    // Dec 2026 bug fix: this account's AdAccountAssignment predates the Page
    // feature, so its BusinessProfile (if any) was seeded with no useful
    // business name - and the widget's draft-copy prompt
    // (lib/draftCopy.ts) has had nothing specific to write from ever since,
    // producing generic fallback-shaped ad copy. Same inline logic as
    // lib/businessProfile.ts's backfillBusinessNameFromPage (not imported -
    // that module is marked "server-only" and throws outside a Next.js/
    // webpack server context, which this standalone script isn't): fill in
    // businessName from the Page name just confirmed above, but only if
    // there's nothing better there already.
    if (updated.userId) {
      const profile = await prisma.businessProfile.findUnique({ where: { userId: updated.userId } });
      if (!profile) {
        await prisma.businessProfile.create({ data: { userId: updated.userId, businessName: TARGET_PAGE_NAME } });
        console.log(`\nAlso created a BusinessProfile for this account's user with businessName "${TARGET_PAGE_NAME}".`);
      } else if (!profile.businessName || profile.businessName.trim().length === 0) {
        await prisma.businessProfile.update({ where: { userId: updated.userId }, data: { businessName: TARGET_PAGE_NAME } });
        console.log(`\nAlso backfilled this account's BusinessProfile.businessName to "${TARGET_PAGE_NAME}" (was empty).`);
      } else {
        console.log(`\nBusinessProfile.businessName is already set ("${profile.businessName}") - left as is.`);
      }
    } else {
      console.log("\nThis AdAccountAssignment has no userId (unassigned) - nothing to backfill on a BusinessProfile.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
