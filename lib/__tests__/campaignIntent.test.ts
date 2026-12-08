import { describe, expect, it } from "vitest";
import { matchesNewCampaignIntent } from "@/lib/campaignIntent";

describe("matchesNewCampaignIntent", () => {
  it("matches common English campaign-creation phrasings", () => {
    expect(matchesNewCampaignIntent("I want to build a new campaign for my spring sale")).toBe(true);
    expect(matchesNewCampaignIntent("Can you create a campaign for my bakery?")).toBe(true);
    expect(matchesNewCampaignIntent("launch an ad for the new menu")).toBe(true);
    expect(matchesNewCampaignIntent("Let's set up a campaign targeting Miami")).toBe(true);
  });

  it("matches common Spanish campaign-creation phrasings, accents or not", () => {
    expect(matchesNewCampaignIntent("Necesito crear una campaña nueva")).toBe(true);
    expect(matchesNewCampaignIntent("quiero lanzar un anuncio para mi negocio")).toBe(true);
    expect(matchesNewCampaignIntent("nueva campana para el fin de semana")).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(matchesNewCampaignIntent("NEW CAMPAIGN please")).toBe(true);
  });

  it("does not match ordinary performance questions", () => {
    expect(matchesNewCampaignIntent("How did my campaign perform last week?")).toBe(false);
    expect(matchesNewCampaignIntent("What's my CTR on the Fall Promo campaign?")).toBe(false);
    expect(matchesNewCampaignIntent("Pause the Weekday Bookings ad set")).toBe(false);
    expect(matchesNewCampaignIntent("¿Cómo va mi campaña de verano?")).toBe(false);
  });
});
