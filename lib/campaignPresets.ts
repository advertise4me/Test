// Deterministic goal -> Meta-field mapping for the new-campaign widget
// (new-campaign-widget spec, section 3, step 1 "Goal"). Pure lookup table,
// no LLM involved - CampaignWidget uses this to know what to actually send
// once the real launch endpoint exists (Phase 6); for now it only drives the
// plain-language summary on the Review step.
//
// Deliberately redefines its own literal types instead of importing from
// mcp-server/meta-client.ts - that module is never imported by Next.js route
// handlers or client components (see its own file header), only by the
// local MCP server subprocess.

export type CampaignGoal = "calls" | "leads" | "website" | "messages";

export type CampaignObjective =
  | "OUTCOME_LEADS"
  | "OUTCOME_TRAFFIC"
  | "OUTCOME_ENGAGEMENT";

export type OptimizationGoal = "LEAD_GENERATION" | "LANDING_PAGE_VIEWS" | "CONVERSATIONS";

export type BillingEvent = "IMPRESSIONS" | "LINK_CLICKS";

export type DestinationType = "call" | "form" | "website" | "messenger";

export interface CampaignGoalPreset {
  goal: CampaignGoal;
  /** Chip label shown on the widget's Goal step. */
  label: string;
  objective: CampaignObjective;
  optimizationGoal: OptimizationGoal;
  billingEvent: BillingEvent;
  ctaType: string;
  destinationType: DestinationType;
}

const PRESETS: Record<CampaignGoal, CampaignGoalPreset> = {
  calls: {
    goal: "calls",
    label: "Get calls",
    objective: "OUTCOME_LEADS",
    optimizationGoal: "LEAD_GENERATION",
    billingEvent: "IMPRESSIONS",
    ctaType: "CALL_NOW",
    destinationType: "call",
  },
  leads: {
    goal: "leads",
    label: "Get leads/form",
    objective: "OUTCOME_LEADS",
    optimizationGoal: "LEAD_GENERATION",
    billingEvent: "IMPRESSIONS",
    ctaType: "SIGN_UP",
    destinationType: "form",
  },
  website: {
    goal: "website",
    label: "Website visits",
    objective: "OUTCOME_TRAFFIC",
    optimizationGoal: "LANDING_PAGE_VIEWS",
    billingEvent: "IMPRESSIONS",
    ctaType: "LEARN_MORE",
    destinationType: "website",
  },
  messages: {
    goal: "messages",
    label: "Messages",
    objective: "OUTCOME_ENGAGEMENT",
    optimizationGoal: "CONVERSATIONS",
    billingEvent: "IMPRESSIONS",
    ctaType: "MESSAGE_PAGE",
    destinationType: "messenger",
  },
};

/** Every goal preset, in the fixed order the Goal step's chips are shown. */
export const CAMPAIGN_GOALS: CampaignGoalPreset[] = [
  PRESETS.calls,
  PRESETS.leads,
  PRESETS.website,
  PRESETS.messages,
];

export function getCampaignGoalPreset(goal: CampaignGoal): CampaignGoalPreset {
  return PRESETS[goal];
}

export function isCampaignGoal(value: unknown): value is CampaignGoal {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PRESETS, value);
}

// --- Budget step (step 3) ---------------------------------------------------
// Simple rule-based suggested daily-budget chips by business category - a
// stand-in for the real AI draft call (a later phase), not a Meta API
// requirement. Unmatched/unknown categories fall back to DEFAULT_BUDGET_CHIPS.

const DEFAULT_BUDGET_CHIPS: number[] = [10, 20, 35, 50];

const BUDGET_CHIPS_BY_CATEGORY: Record<string, number[]> = {
  restaurant: [15, 25, 40],
  "home services": [20, 35, 60],
  retail: [10, 20, 35],
  "professional services": [20, 30, 50],
};

/**
 * Suggested daily-budget chips (USD) for the Budget step, looked up by the
 * client's BusinessProfile.category (case-insensitive, trimmed). Returns
 * DEFAULT_BUDGET_CHIPS when category is null/blank or not in the table.
 */
export function getBudgetSuggestions(category: string | null | undefined): number[] {
  if (!category) return DEFAULT_BUDGET_CHIPS;
  const key = category.trim().toLowerCase();
  return BUDGET_CHIPS_BY_CATEGORY[key] ?? DEFAULT_BUDGET_CHIPS;
}

// --- AI-drafted copy fallback (Phase 4) -------------------------------------
// lib/draftCopy.ts calls generateCampaignDraft, which hits Claude for budget
// suggestions + ad copy and falls back to this deterministic template -
// same shape either way - whenever there's no API key, the call fails, or
// the response doesn't pass zod validation. Keeps the widget always usable.

export interface BudgetSuggestion {
  label: string;
  dailyUsd: number;
  why: string;
}

export interface CampaignDraftTemplate {
  budgets: BudgetSuggestion[];
  primaryText: string;
  headline: string;
  cta: string;
  audienceNote: string;
}

const FALLBACK_COPY_EN: Record<CampaignGoal, Omit<CampaignDraftTemplate, "budgets">> = {
  calls: {
    headline: "Call us today",
    primaryText: "Ready to get started? Give us a call - we're here to help and happy to answer any questions.",
    cta: "Call Now",
    audienceNote: "Shown to people nearby who are likely looking for a business like yours.",
  },
  leads: {
    headline: "Get a free quote",
    primaryText: "Tell us a bit about what you need and we'll get back to you quickly with a free quote.",
    cta: "Sign Up",
    audienceNote: "Shown to people nearby who are likely to want to get in touch.",
  },
  website: {
    headline: "See what we offer",
    primaryText: "Take a look at what we offer and find out why customers keep coming back.",
    cta: "Learn More",
    audienceNote: "Shown to people nearby who are likely to click through to your site.",
  },
  messages: {
    headline: "Message us anytime",
    primaryText: "Have a question? Send us a message and we'll get back to you as soon as we can.",
    cta: "Send Message",
    audienceNote: "Shown to people nearby who are likely to want to chat before deciding.",
  },
};

const FALLBACK_COPY_ES: Record<CampaignGoal, Omit<CampaignDraftTemplate, "budgets">> = {
  calls: {
    headline: "Llámanos hoy",
    primaryText: "¿Listo para empezar? Llámanos - estamos aquí para ayudarte y responder tus preguntas.",
    cta: "Llamar ahora",
    audienceNote: "Se muestra a personas cercanas que probablemente buscan un negocio como el tuyo.",
  },
  leads: {
    headline: "Obtén una cotización gratis",
    primaryText: "Cuéntanos qué necesitas y te responderemos pronto con una cotización gratuita.",
    cta: "Registrarse",
    audienceNote: "Se muestra a personas cercanas que probablemente quieran contactarte.",
  },
  website: {
    headline: "Conoce lo que ofrecemos",
    primaryText: "Descubre lo que ofrecemos y por qué nuestros clientes siguen regresando.",
    cta: "Más información",
    audienceNote: "Se muestra a personas cercanas que probablemente visiten tu sitio web.",
  },
  messages: {
    headline: "Escríbenos cuando quieras",
    primaryText: "¿Tienes alguna pregunta? Envíanos un mensaje y te responderemos lo antes posible.",
    cta: "Enviar mensaje",
    audienceNote: "Se muestra a personas cercanas que probablemente quieran escribir antes de decidir.",
  },
};

/**
 * Deterministic budgets + ad copy for a goal/category/language, used as the
 * draft endpoint's fallback (and its initial result if there's no
 * ANTHROPIC_API_KEY at all). Pure - no network, no database.
 */
export function getFallbackDraft(
  goal: CampaignGoal,
  category: string | null | undefined,
  language: string,
): CampaignDraftTemplate {
  const copy = language === "es" ? FALLBACK_COPY_ES[goal] : FALLBACK_COPY_EN[goal];
  const why =
    language === "es"
      ? category
        ? `Típico para negocios de ${category}.`
        : "Un punto de partida razonable mientras pruebas la campaña."
      : category
        ? `Typical for ${category} businesses.`
        : "A reasonable starting point while you test the campaign.";
  const budgets = getBudgetSuggestions(category).map((amount) => ({
    label: `$${amount}/day`,
    dailyUsd: amount,
    why,
  }));
  return { budgets, ...copy };
}
