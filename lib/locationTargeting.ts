// Maps the new-campaign widget's Where-step location selection (new-
// campaign-widget spec, Phase 8) to the geo_locations shape
// mcp-server/meta-client.ts's buildTargetingSpec needs for the ad set's
// targeting spec. Pure - no I/O, no "server-only" import - so the four
// granularity cases are unit-testable on their own (lib/__tests__/
// locationTargeting.test.ts), same discipline as
// lib/campaignLaunchPayload.ts's buildLaunchBundleInput.
//
// Deliberately redefines its own GeoLocationsTargeting shape instead of
// importing mcp-server/meta-client.ts's SimpleTargeting at runtime (same
// convention as lib/campaignPresets.ts) - the two are kept in lockstep by
// hand, and a type-only import below lets the compiler catch any drift.

import type { SimpleTargeting } from "@/mcp-server/meta-client";

export type LocationGranularity = "country" | "state" | "city" | "open";

/** A single resolved Meta geo-search result - enough to target by, and to show a human a label for. */
export interface GeoKey {
  /** The id Meta's geo_locations expects - an ISO alpha-2 code for a country, an opaque numeric-string id for a region/city. */
  key: string;
  name: string;
}

/** What one Meta location-search lookup (by city name) resolves to - see lib/metaGeoSearch.ts. */
export interface LocationGeoSuggestion {
  country: GeoKey | null;
  region: GeoKey | null;
  city: GeoKey | null;
}

export interface LocationTargetingSelection {
  granularity: LocationGranularity;
  country: GeoKey | null;
  region: GeoKey | null;
  city: GeoKey | null;
  /** Only meaningful (and required) for "city" - Meta's per-city radius targeting. */
  radiusMiles: number;
}

export type GeoLocationsTargeting = Pick<SimpleTargeting, "countries" | "regions" | "cities">;

export class LocationTargetingError extends Error {}

/**
 * Builds the exact geo_locations sub-object for the chosen granularity:
 * - "country": the resolved/picked country, by ISO code.
 * - "state": the resolved/picked region (US state or equivalent), by Meta region key.
 * - "city": the resolved/picked city + the widget's radius slider, by Meta city key.
 * - "open": no manual restriction the user asked for - defaults to the
 *   business's home country, the broadest reasonable default for someone
 *   who doesn't want to think about targeting at all. Same shape as
 *   "country" targeting-wise, kept as its own case because it's a fallback
 *   default, not an explicit pick, and because a future change to "open"
 *   (e.g. truly worldwide) shouldn't have to also change "country".
 *
 * Throws if the granularity's required key is missing - callers (the widget's
 * `canNext` gate, the launch request schema) are expected to prevent that
 * rather than this function guessing a silent default.
 */
export function buildLocationTargeting(selection: LocationTargetingSelection): GeoLocationsTargeting {
  switch (selection.granularity) {
    case "country": {
      if (!selection.country) throw new LocationTargetingError("A country is required for country-level targeting.");
      return { countries: [selection.country.key] };
    }
    case "state": {
      if (!selection.region) throw new LocationTargetingError("A state/region is required for state-level targeting.");
      return { regions: [{ key: selection.region.key }] };
    }
    case "city": {
      if (!selection.city) throw new LocationTargetingError("A city is required for city-level targeting.");
      if (!(selection.radiusMiles > 0)) throw new LocationTargetingError("A positive radius is required for city-level targeting.");
      return { cities: [{ key: selection.city.key, radius: selection.radiusMiles, distanceUnit: "mile" }] };
    }
    case "open": {
      if (!selection.country) {
        throw new LocationTargetingError("No home country is known yet, so \"Open\" targeting has nothing to default to.");
      }
      return { countries: [selection.country.key] };
    }
  }
}

/** Every granularity's exact label, in the fixed order the Where step's picker shows them. */
export const LOCATION_GRANULARITIES: Array<{ value: LocationGranularity; label: string }> = [
  { value: "country", label: "Country" },
  { value: "state", label: "State" },
  { value: "city", label: "City" },
  { value: "open", label: "Open (no restriction)" },
];

/** Whether a selection has what it needs for its own granularity - the widget's Where-step Next gate. */
export function isLocationSelectionComplete(selection: LocationTargetingSelection): boolean {
  try {
    buildLocationTargeting(selection);
    return true;
  } catch {
    return false;
  }
}
