import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/session";
import { getMetaSystemUserToken } from "@/lib/adAccountAccess";
import { searchAdGeoLocations, type AdGeoLocationType } from "@/lib/metaGeoSearch";

// Backs the new-campaign widget's Where-step autocomplete override (new-
// campaign-widget spec, Phase 8) - reuses the same Meta location-search
// endpoint lib/businessGeo.ts uses for the automatic BusinessProfile.city
// pre-fill, just keyed on whatever the user types and whichever granularity
// they've picked (country/state/city), instead of always searching cities.
// The Meta access token never reaches the client - this route calls Meta
// server-side and returns only {key, name, context}.

const VALID_TYPES: AdGeoLocationType[] = ["country", "region", "city"];

export async function GET(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const query = (searchParams.get("q") ?? "").trim();
  const typeParam = searchParams.get("type");
  const type = (VALID_TYPES as string[]).includes(typeParam ?? "") ? (typeParam as AdGeoLocationType) : null;
  if (!type) {
    return NextResponse.json({ error: "A valid type (country, region, or city) is required." }, { status: 400 });
  }
  // Matches the widget's own debounce - short queries would mostly return
  // noise and cost a Meta API call for nothing.
  if (query.length < 2) {
    return NextResponse.json({ results: [] });
  }

  let token: string;
  try {
    token = getMetaSystemUserToken();
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }

  try {
    const raw = await searchAdGeoLocations(token, query, [type], 8);
    return NextResponse.json({
      results: raw.map((entry) => ({
        key: entry.key,
        name: entry.name,
        // Plain-language disambiguation context for the dropdown, e.g.
        // "Miami - Florida, United States" - omits whichever parts don't apply.
        context: [entry.region, entry.country_name].filter(Boolean).join(", "),
      })),
    });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || "Location search failed." }, { status: 502 });
  }
}
