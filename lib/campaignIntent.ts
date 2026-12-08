// Cheap, tool-free, Claude-free check for "the user wants to build a brand-new
// campaign" so app/api/chat/route.ts can short-circuit before spawning the
// Meta ads MCP server or calling Claude at all - see AGENTS.md task notes /
// the new-campaign-widget spec, section 1. Deliberately simple substring
// matching on a normalized (lowercased, accent-stripped) copy of the
// message, not an exhaustive NLU classifier: false negatives just fall
// through to the normal chat flow (Claude can still reply with a
// ```campaign_form block itself), so this only needs to catch the common
// phrasings, not every possible one.

const INTENT_PHRASES = [
  // English
  "new campaign",
  "create a campaign",
  "create campaign",
  "build a campaign",
  "build me a campaign",
  "build me an ad",
  "build a new ad",
  "set up a campaign",
  "launch a campaign",
  "launch an ad",
  "start a campaign",
  "run a new ad",
  "run a new campaign",
  // Spanish (matched against an accent-stripped copy, so "campaña" and
  // "campana" both normalize to "campana" below)
  "nueva campana",
  "crear una campana",
  "crear campana",
  "lanzar una campana",
  "lanzar un anuncio",
  "nuevo anuncio",
  "crear un anuncio",
  "crear un nuevo anuncio",
];

function normalize(message: string): string {
  return message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, ""); // strip diacritics (á->a, ñ->n, etc.)
}

/**
 * True if the message plausibly expresses "I want to build a new campaign",
 * in English or Spanish. Case- and accent-insensitive (so "Campaña",
 * "campana", and "CAMPANA" all match the same phrase list).
 */
export function matchesNewCampaignIntent(message: string): boolean {
  const normalized = normalize(message);
  return INTENT_PHRASES.some((phrase) => normalized.includes(phrase));
}
