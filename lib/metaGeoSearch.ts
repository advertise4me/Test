import "server-only";
import type { GeoKey, LocationGeoSuggestion } from "@/lib/locationTargeting";

// Meta's location-search endpoint (new-campaign-widget spec, Phase 8):
// GET /search?type=adgeolocation - resolves a free-text query ("Miami") into
// the real geo `key`s the ad set's targeting spec needs. Called server-side
// only (same access token as mcp-server/meta-client.ts, but this is a plain
// Graph API endpoint with no ad-account scoping, so it's a separate minimal
// client rather than a detour through the local MCP server process).

const GRAPH_API_VERSION = process.env.META_GRAPH_API_VERSION || "v22.0";
const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

export type AdGeoLocationType = "country" | "region" | "city";

export interface RawAdGeoLocation {
  key: string;
  name: string;
  type: AdGeoLocationType | string;
  country_code?: string;
  country_name?: string;
  region?: string;
  region_id?: string;
  supports_region?: boolean;
  supports_city?: boolean;
}

export class MetaGeoSearchError extends Error {}

/**
 * Raw results for one location_types search. Never throws for an ordinary
 * "no matches" - only for a transport/API error - so callers can show an
 * empty autocomplete list without treating it as a failure.
 */
export async function searchAdGeoLocations(
  accessToken: string,
  query: string,
  locationTypes: AdGeoLocationType[],
  limit = 10,
): Promise<RawAdGeoLocation[]> {
  const url = new URL(`${GRAPH_API_BASE}/search`);
  url.searchParams.set("type", "adgeolocation");
  url.searchParams.set("q", query);
  url.searchParams.set("location_types", JSON.stringify(locationTypes));
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("access_token", accessToken);

  const res = await fetch(url.toString());
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.error) {
    throw new MetaGeoSearchError(body?.error?.message || `Meta location search failed with status ${res.status}`);
  }
  return Array.isArray(body?.data) ? (body.data as RawAdGeoLocation[]) : [];
}

function toGeoKey(key: string | undefined, name: string | undefined): GeoKey | null {
  return key && name ? { key, name } : null;
}

/**
 * Resolves a single free-text city query into a full country/state/city
 * suggestion from ONE lookup - a city-type adgeolocation result already
 * carries its own country_code/country_name and region/region_id, so all
 * four of the widget's granularity options can be pre-filled consistently
 * from this one call instead of four separate guesses. Returns null (never
 * throws for "no match") if the query doesn't resolve to any city.
 */
export async function resolveCityGeoSuggestion(accessToken: string, cityQuery: string): Promise<LocationGeoSuggestion | null> {
  const trimmed = cityQuery.trim();
  if (!trimmed) return null;

  const results = await searchAdGeoLocations(accessToken, trimmed, ["city"], 1);
  const best = results[0];
  if (!best) return null;

  return {
    city: toGeoKey(best.key, best.name),
    region: toGeoKey(best.region_id, best.region),
    country: toGeoKey(best.country_code, best.country_name),
  };
}
