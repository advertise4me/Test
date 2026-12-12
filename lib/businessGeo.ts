import "server-only";
import type { BusinessProfile } from "@prisma/client";
import { cacheGeoSuggestion, readCachedGeoSuggestion } from "@/lib/businessProfile";
import { getMetaSystemUserToken } from "@/lib/adAccountAccess";
import { resolveCityGeoSuggestion } from "@/lib/metaGeoSearch";
import type { LocationGeoSuggestion } from "@/lib/locationTargeting";

// Resolves the Where step's one-lookup country/state/city pre-fill (new-
// campaign-widget spec, Phase 8) from BusinessProfile.city, caching it on
// the profile so it's only ever re-fetched when the city itself changes.
// Never throws - a missing token, an unresolvable city, or a Meta API error
// all just mean no suggestion, so the widget falls back to manual entry
// instead of failing to load.

export async function getOrResolveGeoSuggestion(
  userId: string,
  profile: Pick<BusinessProfile, "city" | "geoSuggestionCache"> | null,
): Promise<LocationGeoSuggestion | null> {
  if (!profile?.city) return null;

  const cached = readCachedGeoSuggestion(profile);
  if (cached) return cached;

  let token: string;
  try {
    token = getMetaSystemUserToken();
  } catch {
    return null;
  }

  try {
    const suggestion = await resolveCityGeoSuggestion(token, profile.city);
    if (!suggestion) return null;
    await cacheGeoSuggestion(userId, profile.city, suggestion);
    return suggestion;
  } catch {
    return null;
  }
}
