import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique, create, upsert, update } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    businessProfile: { findUnique, create, upsert, update },
  },
}));

import {
  backfillBusinessNameFromPage,
  cacheGeoSuggestion,
  confirmBusinessProfile,
  defaultBusinessName,
  readCachedGeoSuggestion,
  saveLastCampaignDefaults,
  seedBusinessProfileIfMissing,
} from "../businessProfile";

// Data-layer functions behind the campaign widget's BusinessProfile
// (new-campaign-widget spec, section 2). The Prisma client itself is
// mocked (see vitest.config.ts's scoping note - this project's test suite
// doesn't run against a real database), so these assert the right Prisma
// calls are made, not actual persistence.
describe("defaultBusinessName", () => {
  it("prefers the Facebook Page name", () => {
    expect(defaultBusinessName("Joe's Pizza", "Joe's Pizza LLC Ad Account")).toBe("Joe's Pizza");
  });

  it("falls back to the ad account name when there's no Page yet", () => {
    expect(defaultBusinessName(null, "Joe's Pizza LLC Ad Account")).toBe("Joe's Pizza LLC Ad Account");
  });

  it("trims whitespace-only values and falls back", () => {
    expect(defaultBusinessName("   ", "Joe's Pizza LLC Ad Account")).toBe("Joe's Pizza LLC Ad Account");
  });

  it("is null when neither is available", () => {
    expect(defaultBusinessName(null, null)).toBeNull();
  });
});

describe("seedBusinessProfileIfMissing", () => {
  beforeEach(() => {
    findUnique.mockReset();
    create.mockReset();
  });

  it("creates a profile seeded with the default business name when the user has none yet", async () => {
    findUnique.mockResolvedValue(null);
    await seedBusinessProfileIfMissing("user_1", { businessName: "Joe's Pizza" });

    expect(findUnique).toHaveBeenCalledWith({ where: { userId: "user_1" } });
    expect(create).toHaveBeenCalledWith({ data: { userId: "user_1", businessName: "Joe's Pizza" } });
  });

  it("is a no-op if the user already has a profile, so edited details are never clobbered", async () => {
    findUnique.mockResolvedValue({ id: "bp_1", userId: "user_1" });
    await seedBusinessProfileIfMissing("user_1", { businessName: "Some other name" });

    expect(create).not.toHaveBeenCalled();
  });
});

// Real production bug (Dec 2026): the Page (and a real business name) is
// often discovered *after* the BusinessProfile row already exists -
// seedBusinessProfileIfMissing above is a deliberate no-op once the row
// exists, so that later Page name never reaches businessName, and the
// draft-copy prompt (lib/draftCopy.ts) has nothing specific to write from
// forever. backfillBusinessNameFromPage closes that gap.
describe("backfillBusinessNameFromPage", () => {
  beforeEach(() => {
    findUnique.mockReset();
    create.mockReset();
    update.mockReset();
  });

  it("creates a profile with the Page name when the user has no profile at all yet", async () => {
    findUnique.mockResolvedValue(null);
    await backfillBusinessNameFromPage("user_1", "God and the executive");

    expect(create).toHaveBeenCalledWith({ data: { userId: "user_1", businessName: "God and the executive" } });
    expect(update).not.toHaveBeenCalled();
  });

  it("fills in businessName when the existing profile has none yet", async () => {
    findUnique.mockResolvedValue({ id: "bp_1", userId: "user_1", businessName: null });
    await backfillBusinessNameFromPage("user_1", "God and the executive");

    expect(update).toHaveBeenCalledWith({ where: { userId: "user_1" }, data: { businessName: "God and the executive" } });
    expect(create).not.toHaveBeenCalled();
  });

  it("fills in businessName when the existing profile's name is blank/whitespace", async () => {
    findUnique.mockResolvedValue({ id: "bp_1", userId: "user_1", businessName: "   " });
    await backfillBusinessNameFromPage("user_1", "God and the executive");

    expect(update).toHaveBeenCalledWith({ where: { userId: "user_1" }, data: { businessName: "God and the executive" } });
  });

  it("never overwrites a name the user already has", async () => {
    findUnique.mockResolvedValue({ id: "bp_1", userId: "user_1", businessName: "God and the Executive LLC" });
    await backfillBusinessNameFromPage("user_1", "A completely different Page name");

    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("is a no-op when there's no Page name to backfill from", async () => {
    await backfillBusinessNameFromPage("user_1", null);
    await backfillBusinessNameFromPage("user_1", "   ");

    expect(findUnique).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("confirmBusinessProfile", () => {
  beforeEach(() => {
    upsert.mockReset();
  });

  it("upserts the confirmed fields and sets profileConfirmedAt", async () => {
    upsert.mockResolvedValue({ id: "bp_1" });
    await confirmBusinessProfile("user_1", {
      businessName: "Joe's Pizza",
      websiteUrl: "https://joespizza.example",
      phone: "555-555-5555",
      city: "Springfield",
    });

    expect(upsert).toHaveBeenCalledTimes(1);
    const call = upsert.mock.calls[0][0];
    expect(call.where).toEqual({ userId: "user_1" });
    expect(call.create.businessName).toBe("Joe's Pizza");
    expect(call.update.businessName).toBe("Joe's Pizza");
    expect(call.create.profileConfirmedAt).toBeInstanceOf(Date);
    expect(call.update.profileConfirmedAt).toBeInstanceOf(Date);
  });
});

describe("readCachedGeoSuggestion", () => {
  const SUGGESTION = {
    country: { key: "US", name: "United States" },
    region: { key: "3847", name: "Florida" },
    city: { key: "2418779", name: "Miami" },
  };

  it("returns the cached suggestion when it matches the profile's current city", () => {
    const profile = { city: "Miami, FL", geoSuggestionCache: { forCity: "Miami, FL", ...SUGGESTION } };
    expect(readCachedGeoSuggestion(profile)).toEqual(SUGGESTION);
  });

  it("returns null when the cache was resolved for a different city (stale)", () => {
    const profile = { city: "Orlando, FL", geoSuggestionCache: { forCity: "Miami, FL", ...SUGGESTION } };
    expect(readCachedGeoSuggestion(profile)).toBeNull();
  });

  it("returns null when there's no cache yet", () => {
    expect(readCachedGeoSuggestion({ city: "Miami, FL", geoSuggestionCache: null })).toBeNull();
  });
});

describe("cacheGeoSuggestion", () => {
  beforeEach(() => {
    update.mockReset();
  });

  it("stores the suggestion tagged with the city it was resolved from", async () => {
    update.mockResolvedValue({ id: "bp_1" });
    const suggestion = {
      country: { key: "US", name: "United States" },
      region: { key: "3847", name: "Florida" },
      city: { key: "2418779", name: "Miami" },
    };

    await cacheGeoSuggestion("user_1", "Miami, FL", suggestion);

    expect(update).toHaveBeenCalledWith({
      where: { userId: "user_1" },
      data: { geoSuggestionCache: { forCity: "Miami, FL", ...suggestion } },
    });
  });
});

describe("saveLastCampaignDefaults", () => {
  beforeEach(() => {
    upsert.mockReset();
  });

  // TODO: call this from the launch endpoint once it exists (Phase 6) -
  // this just proves the data-layer helper itself persists correctly.
  it("upserts lastCampaignDefaults for the user", async () => {
    upsert.mockResolvedValue({ id: "bp_1" });
    const defaults = { goal: "leads", budgetCents: 2000, radiusMiles: 10 };

    await saveLastCampaignDefaults("user_1", defaults);

    expect(upsert).toHaveBeenCalledWith({
      where: { userId: "user_1" },
      create: { userId: "user_1", lastCampaignDefaults: defaults },
      update: { lastCampaignDefaults: defaults },
    });
  });
});
