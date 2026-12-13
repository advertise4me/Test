import "server-only";
import { prisma } from "@/lib/db";
import type { BusinessProfile } from "@prisma/client";
import type { LocationGeoSuggestion } from "@/lib/locationTargeting";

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

/**
 * Real production bug (Dec 2026): a Page is often assigned/discovered
 * *after* the BusinessProfile row already exists - the admin assigns the ad
 * account first and attaches a Page later (self-service picker, or a
 * one-off backfill like scripts/backfillPageAndInstagram.ts) - and
 * seedBusinessProfileIfMissing above is a deliberate no-op once the row
 * exists, so that later Page name never reaches BusinessProfile.businessName.
 * The widget's draft-copy prompt (lib/draftCopy.ts) then has nothing
 * specific to write from forever, even once a good name (e.g. the client's
 * actual Page name) is known - and the user never sees /complete-profile
 * again to fix it by hand once profileConfirmedAt is set. This backfills
 * businessName from a newly-known Page name whenever there's nothing better
 * there yet - creates the row if it's missing entirely (same as
 * seedBusinessProfileIfMissing), or fills in businessName only if it's
 * still empty. Never overwrites a name the user has actually set or
 * confirmed.
 */
export async function backfillBusinessNameFromPage(userId: string, pageName: string | null): Promise<void> {
  const name = pageName?.trim();
  if (!name) return;

  const existing = await prisma.businessProfile.findUnique({ where: { userId } });
  if (!existing) {
    await prisma.businessProfile.create({ data: { userId, businessName: name } });
    return;
  }
  if (existing.businessName && existing.businessName.trim().length > 0) return;

  await prisma.businessProfile.update({ where: { userId }, data: { businessName: name } });
}

export async function getBusinessProfile(userId: string): Promise<BusinessProfile | null> {
  return prisma.businessProfile.findUnique({ where: { userId } });
}

interface GeoSuggestionCacheEntry extends LocationGeoSuggestion {
  /** The `city` value this was resolved from - re-resolve if `city` has since changed. */
  forCity: string;
}

function isGeoSuggestionCacheEntry(value: unknown): value is GeoSuggestionCacheEntry {
  return typeof value === "object" && value !== null && typeof (value as { forCity?: unknown }).forCity === "string";
}

/**
 * Reads the cached Meta location-search resolution (new-campaign-widget
 * spec, Phase 8) for a profile's current `city`, if any - null if there's
 * no cache yet, or if `city` has changed since it was cached (the caller is
 * then expected to re-resolve and call cacheGeoSuggestion).
 */
export function readCachedGeoSuggestion(profile: Pick<BusinessProfile, "city" | "geoSuggestionCache">): LocationGeoSuggestion | null {
  const cache = profile.geoSuggestionCache;
  if (!isGeoSuggestionCacheEntry(cache)) return null;
  if (cache.forCity !== (profile.city ?? "")) return null;
  return { country: cache.country, region: cache.region, city: cache.city };
}

/** Caches a freshly-resolved location suggestion against the `city` it was resolved from. */
export async function cacheGeoSuggestion(userId: string, forCity: string, suggestion: LocationGeoSuggestion): Promise<void> {
  const entry: GeoSuggestionCacheEntry = { forCity, ...suggestion };
  await prisma.businessProfile.update({ where: { userId }, data: { geoSuggestionCache: entry as object } });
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
 * Carries a launch's confirmed/corrected destination URL (new-campaign-
 * widget spec, section 3, step 1) forward onto the profile, so the next
 * campaign's Goal step pre-fills from the corrected value instead of
 * repeating whatever was wrong before. Best-effort, same convention as
 * saveLastCampaignDefaults below - called from the launch route only after
 * a successful launch, never blocking it.
 */
export async function updateWebsiteUrl(userId: string, websiteUrl: string): Promise<void> {
  await prisma.businessProfile.update({ where: { userId }, data: { websiteUrl } });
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
