import "server-only";
import { prisma } from "@/lib/db";
import type { BusinessProfile } from "@prisma/client";

// Data layer for the campaign widget's per-user BusinessProfile (see
// prisma/schema.prisma). Kept separate from the admin assignment route and
// the /complete-profile API route so both can share it without duplicating
// Prisma calls.

/**
 * What a freshly-assigned client's business name should default to, in
 * priority order: the admin's assigned Facebook Page name, then the ad
 * account name, then null (the confirm/edit form just starts blank). Pure
 * so it's unit-testable without touching the database.
 */
export function defaultBusinessName(pageName: string | null, adAccountName: string | null): string | null {
  if (pageName && pageName.trim().length > 0) return pageName.trim();
  if (adAccountName && adAccountName.trim().length > 0) return adAccountName.trim();
  return null;
}

/**
 * Seeds a BusinessProfile row for a user the first time they're given an ad
 * account assignment ("connect time" in the current admin-assigns-the-
 * account architecture - see AGENTS.md Phase C). A no-op if the user already
 * has a profile, so reassigning/updating an existing client's account never
 * clobbers business details they've already confirmed or edited.
 */
export async function seedBusinessProfileIfMissing(
  userId: string,
  defaults: { businessName: string | null },
): Promise<void> {
  const existing = await prisma.businessProfile.findUnique({ where: { userId } });
  if (existing) return;

  await prisma.businessProfile.create({
    data: { userId, businessName: defaults.businessName },
  });
}

export async function getBusinessProfile(userId: string): Promise<BusinessProfile | null> {
  return prisma.businessProfile.findUnique({ where: { userId } });
}

export interface BusinessProfileConfirmInput {
  businessName: string | null;
  websiteUrl: string | null;
  phone: string | null;
  city: string | null;
}

/**
 * Called by the one-time /complete-profile form (app/(dashboard)/layout.tsx
 * gate) to save the user's confirmed/edited business details and mark the
 * profile confirmed, so the gate doesn't show it again.
 */
export async function confirmBusinessProfile(
  userId: string,
  input: BusinessProfileConfirmInput,
): Promise<BusinessProfile> {
  return prisma.businessProfile.upsert({
    where: { userId },
    create: { userId, ...input, profileConfirmedAt: new Date() },
    update: { ...input, profileConfirmedAt: new Date() },
  });
}

/**
 * Saves the widget's last successful campaign (goal, location, budget,
 * etc.) so the next campaign can be prefilled from it.
 *
 * TODO: call this from the launch endpoint once it exists (Phase 6) -
 * right after a campaign is successfully launched through the widget.
 */
export async function saveLastCampaignDefaults(userId: string, defaults: unknown): Promise<void> {
  await prisma.businessProfile.upsert({
    where: { userId },
    create: { userId, lastCampaignDefaults: defaults as object },
    update: { lastCampaignDefaults: defaults as object },
  });
}
