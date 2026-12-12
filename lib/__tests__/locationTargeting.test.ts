import { describe, expect, it } from "vitest";
import {
  buildLocationTargeting,
  isLocationSelectionComplete,
  LocationTargetingError,
  type GeoKey,
  type LocationTargetingSelection,
} from "../locationTargeting";

// Pure mapping from the Where step's granularity selection to the
// geo_locations shape mcp-server/meta-client.ts's buildTargetingSpec sends
// to Meta (new-campaign-widget spec, Phase 8). All four granularity cases.

const US: GeoKey = { key: "US", name: "United States" };
const FLORIDA: GeoKey = { key: "3847", name: "Florida" };
const MIAMI: GeoKey = { key: "2418779", name: "Miami" };

function selection(overrides: Partial<LocationTargetingSelection>): LocationTargetingSelection {
  return {
    granularity: "country",
    country: US,
    region: FLORIDA,
    city: MIAMI,
    radiusMiles: 10,
    ...overrides,
  };
}

describe("buildLocationTargeting", () => {
  it("targets by country code for country-level granularity", () => {
    const result = buildLocationTargeting(selection({ granularity: "country" }));
    expect(result).toEqual({ countries: ["US"] });
  });

  it("targets by region key for state-level granularity", () => {
    const result = buildLocationTargeting(selection({ granularity: "state" }));
    expect(result).toEqual({ regions: [{ key: "3847" }] });
  });

  it("targets by city key + the widget's radius for city-level granularity", () => {
    const result = buildLocationTargeting(selection({ granularity: "city", radiusMiles: 25 }));
    expect(result).toEqual({ cities: [{ key: "2418779", radius: 25, distanceUnit: "mile" }] });
  });

  it("defaults open (no manual restriction) to the resolved home country", () => {
    const result = buildLocationTargeting(selection({ granularity: "open" }));
    expect(result).toEqual({ countries: ["US"] });
  });

  it("throws for country-level targeting with no country resolved", () => {
    expect(() => buildLocationTargeting(selection({ granularity: "country", country: null }))).toThrow(LocationTargetingError);
  });

  it("throws for state-level targeting with no region resolved", () => {
    expect(() => buildLocationTargeting(selection({ granularity: "state", region: null }))).toThrow(LocationTargetingError);
  });

  it("throws for city-level targeting with no city resolved", () => {
    expect(() => buildLocationTargeting(selection({ granularity: "city", city: null }))).toThrow(LocationTargetingError);
  });

  it("throws for city-level targeting with a non-positive radius", () => {
    expect(() => buildLocationTargeting(selection({ granularity: "city", radiusMiles: 0 }))).toThrow(LocationTargetingError);
  });

  it("throws for open targeting with no home country known yet", () => {
    expect(() => buildLocationTargeting(selection({ granularity: "open", country: null }))).toThrow(LocationTargetingError);
  });

  it("never includes customLocations (lat/lng) - only key-based geo targeting", () => {
    const result = buildLocationTargeting(selection({ granularity: "city" }));
    expect(result).not.toHaveProperty("customLocations");
  });
});

describe("isLocationSelectionComplete", () => {
  it("is true for a complete selection in every granularity", () => {
    expect(isLocationSelectionComplete(selection({ granularity: "country" }))).toBe(true);
    expect(isLocationSelectionComplete(selection({ granularity: "state" }))).toBe(true);
    expect(isLocationSelectionComplete(selection({ granularity: "city" }))).toBe(true);
    expect(isLocationSelectionComplete(selection({ granularity: "open" }))).toBe(true);
  });

  it("is false when the granularity's required key is missing", () => {
    expect(isLocationSelectionComplete(selection({ granularity: "state", region: null }))).toBe(false);
  });
});
