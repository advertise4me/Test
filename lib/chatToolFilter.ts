// Picks which of chat's tool schemas to actually send to Claude on a given
// turn (docs/CAMPAIGN_WIDGET_SPEC.md, Phase 7 - "send only relevant tools
// per message type"). A plain performance/insights question never needs a
// write tool, and sending the (longer) write-tool schemas anyway costs
// tokens on every single turn for nothing. Cheap keyword heuristic, in the
// same spirit as lib/campaignIntent.ts's matchesNewCampaignIntent - not an
// LLM call, so it can't itself add cost to save cost.
//
// Deliberately conservative: a message only gets the reduced, read-only
// tool list when it's unambiguously read-only. Anything else - including an
// ambiguous message, a short "yes"/"go ahead" confirming a change Claude
// just proposed in the conversation, or a message that mentions both a
// question and an edit - gets the full set. A missing tool silently breaks
// the turn (isWriteTool's gate already makes calling a write tool safe -
// see app/api/chat/route.ts/lib/metaWriteGate.ts - so there's no downside
// to including one speculatively); a spare tool schema only costs a few
// tokens.

import { isWriteTool } from "@/lib/metaWriteGate";

function normalize(message: string): string {
  return message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, ""); // strip diacritics, same as lib/campaignIntent.ts
}

function matchesAny(normalized: string, phrases: string[]): boolean {
  return phrases.some((phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`).test(normalized);
  });
}

// Anything that plausibly asks to change, confirm, pause/resume, or remove
// something - the remaining write tools chat still has (update_campaign,
// update_ad_set, update_ad_status, migrate_campaign_budget_to_ad_sets,
// delete_or_archive_object - create_*/launch_campaign were already removed
// from chat's toolset entirely in Phase 1).
const WRITE_INTENT_PHRASES = [
  // English
  "pause", "resume", "unpause", "reactivate", "activate",
  "turn on", "turn off", "turn it on", "turn it off", "stop running", "start running",
  "budget", "increase", "decrease", "raise", "lower", "spend more", "spend less",
  "delete", "remove", "archive", "get rid of", "take down",
  "update", "change the", "edit the", "fix the budget", "move the budget", "migrate",
  "yes", "confirm", "go ahead", "do it", "sounds good", "approved", "please do", "go for it",
  // Spanish (matched against the accent-stripped copy)
  "pausa", "pausar", "reanudar", "activar", "reactivar",
  "presupuesto", "aumentar", "bajar", "subir",
  "eliminar", "borrar", "quitar", "archivar",
  "actualizar", "cambiar", "mover el presupuesto",
  "si", "confirmar", "adelante", "hazlo",
];

// Common ways of asking a performance/insights question - only used to
// double-check the message actually looks like one before trusting the
// absence of a write-intent phrase above.
const READ_ONLY_PHRASES = [
  "how did", "how is", "how are", "how much", "how many",
  "performance", "spend", "spent", "ctr", "cpc", "cpm", "roas",
  "impressions", "clicks", "reach", "frequency", "results", "insight", "metric",
  "compare", "report", "trend", "doing well",
  "show me", "what is", "what's", "what are", "tell me about",
  "last week", "last month", "this month", "today", "yesterday",
  "which campaign", "which ad", "best performing", "worst performing", "top campaign",
  // Spanish
  "como va", "como esta", "cuanto", "cuantos", "rendimiento", "gasto",
  "resultados", "comparar", "informe", "tendencia",
];

export type ChatToolIntent = "read_only" | "full";

/** Exported mainly for tests; app/api/chat/route.ts only needs selectChatTools. */
export function classifyMessageIntent(message: string): ChatToolIntent {
  const normalized = normalize(message);
  if (matchesAny(normalized, WRITE_INTENT_PHRASES)) return "full";
  if (matchesAny(normalized, READ_ONLY_PHRASES)) return "read_only";
  return "full"; // ambiguous - never guess away a tool the turn might actually need
}

/**
 * Filters chat's tool list down to the read-only ones (list_campaigns,
 * list_ad_sets, list_ads, get_insights, get_ad_account) for a message that's
 * clearly just a performance/insights question; returns the full list,
 * unchanged, for anything else.
 */
export function selectChatTools<T extends { name: string }>(message: string, chatTools: T[]): T[] {
  if (classifyMessageIntent(message) !== "read_only") return chatTools;
  return chatTools.filter((tool) => !isWriteTool(tool.name));
}
