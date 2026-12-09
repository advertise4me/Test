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
- Output valid JSON and nothing else.`;

const SYSTEM_PROMPT_ES = `Redactas sugerencias de presupuesto y el texto de un anuncio para la campaña de Meta (Facebook/Instagram) de un pequeño negocio, dentro de un asistente guiado para crear campañas. Una persona revisa y puede editar todo lo que escribas antes de publicar nada - nada se publica automáticamente.

Responde ÚNICAMENTE con JSON estricto - sin texto adicional, sin bloques de código markdown, sin comentarios antes o después - con exactamente esta forma:
${JSON_SHAPE}

Reglas:
- "budgets" debe tener exactamente 3 elementos, montos diarios en USD realistas para un negocio local pequeño (normalmente entre $5 y $100/día), ordenados de menor a mayor.
- Nunca incluyas resultados previstos, números de rendimiento, costo por resultado, ni estimaciones de alcance o impresiones - no existe ninguna estimación real todavía. Los presupuestos describen solo el gasto, nunca resultados previstos.
- Escribe en un lenguaje claro, alentador y cotidiano - sin jerga de marketing ni siglas (sin CTR, CPC, CPA, ROAS, etc).
- Si se adjunta una imagen, basa el texto del anuncio en lo que realmente se muestra en ella.
- Responde solo con JSON válido y nada más.`;

function buildUserText(profile: DraftProfileInput, goal: CampaignGoal, language: string): string {
  const preset = getCampaignGoalPreset(goal);
  if (language === "es") {
    return [
      `Nombre del negocio: ${profile.businessName ?? "(no especificado)"}`,
      `Categoría: ${profile.category ?? "(no especificada)"}`,
      `Ciudad: ${profile.city ?? "(no especificada)"}`,
      `Sitio web: ${profile.websiteUrl ?? "(ninguno)"}`,
      `Teléfono: ${profile.phone ?? "(ninguno)"}`,
      `Objetivo de la campaña: ${preset.label}`,
      "",
      "Escribe el texto del anuncio y sugiere presupuestos diarios (USD) para la campaña de este negocio.",
    ].join("\n");
  }
  return [
    `Business name: ${profile.businessName ?? "(not provided)"}`,
    `Category: ${profile.category ?? "(not provided)"}`,
    `City: ${profile.city ?? "(not provided)"}`,
    `Website: ${profile.websiteUrl ?? "(none)"}`,
    `Phone: ${profile.phone ?? "(none)"}`,
    `Campaign goal: ${preset.label}`,
    "",
    "Write the ad copy and suggest daily budgets (USD) for this business's campaign.",
  ].join("\n");
}

function stripCodeFence(text: string): string {
  return text.startsWith("```") ? text.replace(/^```(?:json)?\n?/, "").replace(/```$/, "") : text;
}

/**
 * Drafts budget suggestions + ad copy via one isolated Claude call (no
 * tools, no history). Falls back to a deterministic template - same shape
 * either way - whenever there's no API key, the request fails, or the
 * response doesn't pass zod validation; never throws.
 */
export async function generateCampaignDraft(input: GenerateCampaignDraftInput): Promise<CampaignDraft> {
  const fallback = getFallbackDraft(input.goal, input.profile.category, input.language);

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fallback;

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

  try {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 400,
      system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content }],
    });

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

    const parsed = CampaignDraftSchema.safeParse(JSON.parse(stripCodeFence(text)));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}
