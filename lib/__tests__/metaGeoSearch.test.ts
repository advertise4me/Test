import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetaGeoSearchError, resolveCityGeoSuggestion, searchAdGeoLocations } from "../metaGeoSearch";

// lib/metaGeoSearch.ts's parsing of Meta's GET /search?type=adgeolocation
// response (new-campaign-widget spec, Phase 8). global.fetch is mocked
// (same convention as lib/__tests__/draftCopy.test.ts mocking the Anthropic
// SDK) so these assert the request shape and response parsing against a
// realistic fixture, without a real Meta token or network access.

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

const MIAMI_RESULT = {
  key: "2418779",
  name: "Miami",
  type: "city",
  country_code: "US",
  country_name: "United States",
  region: "Florida",
  region_id: "3847",
  supports_region: true,
  supports_city: true,
};

describe("searchAdGeoLocations", () => {
  it("requests type=adgeolocation with the query, location_types, and access token", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [MIAMI_RESULT] }));

    await searchAdGeoLocations("token-abc", "Miami", ["city"]);

    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toContain("/search");
    expect(url.searchParams.get("type")).toBe("adgeolocation");
    expect(url.searchParams.get("q")).toBe("Miami");
    expect(url.searchParams.get("location_types")).toBe(JSON.stringify(["city"]));
    expect(url.searchParams.get("access_token")).toBe("token-abc");
  });

  it("returns the raw results array", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [MIAMI_RESULT] }));
    const results = await searchAdGeoLocations("token-abc", "Miami", ["city"]);
    expect(results).toEqual([MIAMI_RESULT]);
  });

  it("returns an empty array for no matches rather than throwing", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
    const results = await searchAdGeoLocations("token-abc", "zzzzzz", ["city"]);
    expect(results).toEqual([]);
  });

  it("throws MetaGeoSearchError on a Graph API error response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: "Invalid OAuth access token." } }, false, 401));
    await expect(searchAdGeoLocations("bad-token", "Miami", ["city"])).rejects.toThrow(MetaGeoSearchError);
  });
});

describe("resolveCityGeoSuggestion", () => {
  it("derives country, region, and city all from one city-type result", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [MIAMI_RESULT] }));

    const suggestion = await resolveCityGeoSuggestion("token-abc", "Miami");

    expect(suggestion).toEqual({
      city: { key: "2418779", name: "Miami" },
      region: { key: "3847", name: "Florida" },
      country: { key: "US", name: "United States" },
    });
  });

  it("searches with location_types restricted to city only", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [MIAMI_RESULT] }));
    await resolveCityGeoSuggestion("token-abc", "Miami");
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get("location_types")).toBe(JSON.stringify(["city"]));
  });

  it("returns null when the query doesn't resolve to any city", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
    expect(await resolveCityGeoSuggestion("token-abc", "zzzzzz")).toBeNull();
  });

  it("returns null for a blank query without ever calling the API", async () => {
    expect(await resolveCityGeoSuggestion("token-abc", "   ")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves region/country null if a matched city result is missing that data", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: [{ key: "999", name: "Somewhere", type: "city" }] }),
    );
    const suggestion = await resolveCityGeoSuggestion("token-abc", "Somewhere");
    expect(suggestion).toEqual({ city: { key: "999", name: "Somewhere" }, region: null, country: null });
  });

  it("propagates a Graph API error instead of returning null", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: "Invalid OAuth access token." } }, false, 401));
    await expect(resolveCityGeoSuggestion("bad-token", "Miami")).rejects.toThrow(MetaGeoSearchError);
  });
});
