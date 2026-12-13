import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { getCampaignGoalPreset, getFallbackDraft, type CampaignGoal } from "@/lib/campaignPresets";
import { logUsage } from "@/lib/usageLog";

// The new-campaign widget's "one cheap Claude call for recommendations"
// (new-campaign-widget spec, Phase 4): a single, isolated, no-tools,
// no-history call that drafts budget suggestions + ad copy for the widget's
// Budget and Creative steps. See app/api/campaigns/draft/route.ts for the
// route that calls this, and lib/campaignPresets.ts's getFallbackDraft for
// the deterministic fallback used whenever this can't produce a valid
// result.
//
// Deliberately a *separate* small/cheap model from app/api/chat/route.ts and
// lib/aiCopy.ts's CLAUDE_MODEL - this call is cheap and high-volume (every
// widget session, potentially twice), so it gets its own override.
const MODEL = process.env.CLAUDE_DRAFT_MODEL || "claude-haiku-4-5";

const BudgetSuggestionSchema = z.object({
  label: z.string().min(1).max(40),
  dailyUsd: z.number().positive().max(10000),
  why: z.string().min(1).max(200),
});

export const CampaignDraftSchema = z.object({
  budgets: z.array(BudgetSuggestionSchema).min(1).max(6),
  primaryText: z.string().min(1).max(600),
  headline: z.string().min(1).max(60),
  cta: z.string().min(1).max(40),
  audienceNote: z.string().min(1).max(300),
});

export type CampaignDraft = z.infer<typeof CampaignDraftSchema>;

export interface DraftProfileInput {
  businessName: string | null;
  category: string | null;
  city: string | null;
  websiteUrl: string | null;
  phone: string | null;
}

export interface GenerateCampaignDraftInput {
  profile: DraftProfileInput;
  goal: CampaignGoal;
  /** BusinessProfile.language ("en" | "es") - independent of the dashboard's display language. */
  language: string;
  /** Base64 JPEG, already downscaled (see lib/downscaleImage.ts) - omit for no creative yet, or for video. */
  imageBase64?: string;
  /** For UsageLog (Phase 7) - whose draft call this was. */
  userId: string;
}

// Static per language, so it's a good prompt-caching candidate (cache_control
// below) - every draft call for the same language reuses the cached prefix
// instead of re-billing for it. Never put per-request data (business name,
// goal, etc.) in here; that goes in the user message instead.
const JSON_SHAPE = `{"budgets":[{"label":"short chip label, e.g. \\"$20/day\\"","dailyUsd":number,"why":"one short plain-language sentence"}],"primaryText":"the main ad body text, 1-3 short sentences","headline":"under 40 characters","cta":"a short call-to-action phrase, e.g. \\"Call Now\\" or \\"Learn More\\"","audienceNote":"one short plain-language sentence about who this will be shown to"}`;

const SYSTEM_PROMPT_EN = `You draft budget suggestions and ad copy for a small business's Meta (Facebook/Instagram) ad campaign, inside a guided campaign-builder widget. A person reviews and can edit everything you write before anything is published - nothing goes live automatically.

Respond with STRICT JSON only - no prose, no markdown code fences, no commentary before or after - matching exactly this shape:
${JSON_SHAPE}

Rules:
- "budgets" must have exactly 3 entries, realistic daily USD amounts for a small local business (typically $5-$100/day), ordered low to high.
- Never include predicted results, performance numbers, cost-per-result, reach, or impression estimates anywhere - no real estimate exists yet. Budgets describe spend only, never predicted outcomes.
- Write in plain, encouraging, everyday language - no marketing jargon or acronyms (no CTR, CPC, CPA, ROAS, etc).
- If an image is attached, base the ad copy on what's actually shown in it.
- The business name is often the most informative thing you're given, especially when category/city/website are missing or generic - read it closely (e.g. "God and the Executive" reads as a faith/leadership book, not a generic business) and let it drive specific, concrete copy. Never default to generic filler like "see what we offer" or "find out why customers keep coming back" when the name itself suggests something concrete to say instead.
- Output valid JSON and nothing else.`;

const SYSTEM_PROMPT_ES = `Redactas sugerencias de presupuesto y el texto de un anuncio para la campaña de Meta (Facebook/Instagram) de un pequeño negocio, dentro de un asistente guiado para crear campañas. Una persona revisa y puede editar todo lo que escribas antes de publicar nada - nada se publica automáticamente.

Responde ÚNICAMENTE con JSON estricto - sin texto adicional, sin bloques de código markdown, sin comentarios antes o después - con exactamente esta forma:
${JSON_SHAPE}

Reglas:
- "budgets" debe tener exactamente 3 elementos, montos diarios en USD realistas para un negocio local pequeño (normalmente entre $5 y $100/día), ordenados de menor a mayor.
- Nunca incluyas resultados previstos, números de rendimiento, costo por resultado, ni estimaciones de alcance o impresiones - no existe ninguna estimación real todavía. Los presupuestos describen solo el gasto, nunca resultados previstos.
- Escribe en un lenguaje claro, alentador y cotidiano - sin jerga de marketing ni siglas (sin CTR, CPC, CPA, ROAS, etc).
- Si se adjunta una imagen, basa el texto del anuncio en lo que realmente se muestra en ella.
- El nombre del negocio suele ser el dato más informativo que tienes, sobre todo cuando la categoría/ciudad/sitio web faltan o son genéricos - léelo con atención (por ejemplo, "God and the Executive" suena a un libro de fe/liderazgo, no a un negocio genérico) y deja que guíe un texto concreto y específico. Nunca recurras a frases genéricas como "conoce lo que ofrecemos" cuando el nombre ya sugiere algo concreto que decir.
- Responde solo con JSON válido y nada más.`;

/** True once category/city/website are all missing - the business name is then the only real signal available. */
function hasSparseProfile(profile: DraftProfileInput): boolean {
  return !profile.category && !profile.city && !profile.websiteUrl;
}

function buildUserText(profile: DraftProfileInput, goal: CampaignGoal, language: string): string {
  const preset = getCampaignGoalPreset(goal);
  const sparse = hasSparseProfile(profile);
  if (language === "es") {
    const sparseNote = sparse
      ? "No hay casi ningún dato aparte del nombre del negocio - básate en lo que el nombre sugiere sobre lo que hace, en lugar de escribir algo genérico.\n\n"
      : "";
    return [
      `Nombre del negocio: ${profile.businessName ?? "(no especificado)"}`,
      `Categoría: ${profile.category ?? "(no especificada)"}`,
      `Ciudad: ${profile.city ?? "(no especificada)"}`,
      `Sitio web: ${profile.websiteUrl ?? "(ninguno)"}`,
      `Teléfono: ${profile.phone ?? "(ninguno)"}`,
      `Objetivo de la campaña: ${preset.label}`,
      "",
      `${sparseNote}Escribe el texto del anuncio y sugiere presupuestos diarios (USD) para la campaña de este negocio.`,
    ].join("\n");
  }
  const sparseNote = sparse
    ? "There's almost no data here besides the business name - base the copy on what the name itself suggests the business does, rather than writing something generic.\n\n"
    : "";
  return [
    `Business name: ${profile.businessName ?? "(not provided)"}`,
    `Category: ${profile.category ?? "(not provided)"}`,
    `City: ${profile.city ?? "(not provided)"}`,
    `Website: ${profile.websiteUrl ?? "(none)"}`,
    `Phone: ${profile.phone ?? "(none)"}`,
    `Campaign goal: ${preset.label}`,
    "",
    `${sparseNote}Write the ad copy and suggest daily budgets (USD) for this business's campaign.`,
  ].join("\n");
}

function stripCodeFence(text: string): string {
  return text.startsWith("```") ? text.replace(/^```(?:json)?\n?/, "").replace(/```$/, "") : text;
}

/** Keeps a logged raw response readable/bounded without truncating so hard a real bug becomes invisible. */
const RAW_TEXT_LOG_LIMIT = 500;

interface DraftLogContext {
  userId: string;
  goal: CampaignGoal;
  language: string;
  hasImage: boolean;
  profileSparse: boolean;
}

/**
 * The plain-language rule (never say *why* a fallback was used to the end
 * user - see CampaignWidget.tsx) only applies to what the widget shows.
 * Every outcome of a draft call - attempted or not, succeeded or not,
 * validated or not - is logged here, in full, exactly once, right where
 * it's decided, so a report of "I got generic fallback copy" is always
 * diagnosable from server logs instead of another guessing round (same
 * discipline as mcp-server/meta-client.ts's logRawMetaError).
 */
function logDraftOutcome(
  context: DraftLogContext,
  outcome:
    | { attempted: false }
    | { attempted: true; ok: false; stage: "api_call"; error: unknown }
    | { attempted: true; ok: false; stage: "parse_or_validate"; rawText: string; issues?: unknown }
    | { attempted: true; ok: true; draft: CampaignDraft },
): void {
  const base = {
    userId: context.userId,
    goal: context.goal,
    language: context.language,
    hasImage: context.hasImage,
    profileSparse: context.profileSparse,
    model: MODEL,
  };
  if (!outcome.attempted) {
    console.error("campaign_draft: no ANTHROPIC_API_KEY set - using deterministic fallback, Claude was never called", base);
    return;
  }
  if (!outcome.ok && outcome.stage === "api_call") {
    console.error("campaign_draft: Claude API call failed - using deterministic fallback", {
      ...base,
      error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
    });
    return;
  }
  if (!outcome.ok && outcome.stage === "parse_or_validate") {
    console.error("campaign_draft: Claude responded but its output failed JSON parsing or zod validation - using deterministic fallback", {
      ...base,
      rawTextPreview: outcome.rawText.slice(0, RAW_TEXT_LOG_LIMIT),
      issues: outcome.issues,
    });
    return;
  }
  console.log("campaign_draft: Claude call succeeded and passed validation", {
    ...base,
    headline: outcome.draft.headline,
    primaryText: outcome.draft.primaryText,
  });
}

/**
 * Drafts budget suggestions + ad copy via one isolated Claude call (no
 * tools, no history). Falls back to a deterministic template - same shape
 * either way - whenever there's no API key, the request fails, or the
 * response doesn't pass zod validation; never throws. See logDraftOutcome
 * above for the server-side logging that makes every one of those cases
 * diagnosable without having to guess which one happened.
 */
export async function generateCampaignDraft(input: GenerateCampaignDraftInput): Promise<CampaignDraft> {
  const fallback = getFallbackDraft(input.goal, input.profile.category, input.language);
  const logContext: DraftLogContext = {
    userId: input.userId,
    goal: input.goal,
    language: input.language,
    hasImage: Boolean(input.imageBase64),
    profileSparse: hasSparseProfile(input.profile),
  };

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    logDraftOutcome(logContext, { attempted: false });
    return fallback;
  }

  const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID;
  const anthropic = new Anthropic({
    apiKey,
    defaultHeaders: workspaceId ? { "anthropic-workspace-id": workspaceId } : undefined,
  });

  const systemPrompt = input.language === "es" ? SYSTEM_PROMPT_ES : SYSTEM_PROMPT_EN;
  const content: Anthropic.ContentBlockParam[] = [{ type: "text", text: buildUserText(input.profile, input.goal, input.language) }];
  if (input.imageBase64) {
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: input.imageBase64 } });
  }

  let response: Anthropic.Message;
  try {
    response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 400,
      system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content }],
    });
  } catch (error) {
    logDraftOutcome(logContext, { attempted: true, ok: false, stage: "api_call", error });
    return fallback;
  }

  logUsage({
    userId: input.userId,
    route: "campaign_draft",
    model: MODEL,
    inputTokens: response.usage?.input_tokens ?? 0,
    outputTokens: response.usage?.output_tokens ?? 0,
  });

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();

  let json: unknown;
  try {
    json = JSON.parse(stripCodeFence(text));
  } catch {
    logDraftOutcome(logContext, { attempted: true, ok: false, stage: "parse_or_validate", rawText: text });
    return fallback;
  }

  const parsed = CampaignDraftSchema.safeParse(json);
  if (!parsed.success) {
    logDraftOutcome(logContext, {
      attempted: true,
      ok: false,
      stage: "parse_or_validate",
      rawText: text,
      issues: parsed.error.issues,
    });
    return fallback;
  }

  logDraftOutcome(logContext, { attempted: true, ok: true, draft: parsed.data });
  return parsed.data;
}
