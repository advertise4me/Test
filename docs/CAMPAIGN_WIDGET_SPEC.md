# New-campaign widget spec

> This file didn't exist in the repo before Phase 4 (confirmed missing by
> this phase and the one before it), even though the code across several
> phases already cites it by section number (`// new-campaign-widget spec,
> section N`). Reconstructed from those references plus each phase's own
> commit, so future phases have one place to read instead of archaeology
> through git log. If something here ever disagrees with the actual code,
> the code wins - update this file to match it, not the other way around.

## Section 1 - Handoff from chat

A user asking Ads Chat to build a brand-new campaign ("build me an ad for
my spring sale", "set up a campaign to get more calls") is matched by
`lib/campaignIntent.ts`'s `matchesNewCampaignIntent` (a deliberately simple
substring/keyword match, not an LLM call). `app/api/chat/route.ts`'s system
prompt tells Claude not to build campaigns itself via tools any more;
instead it ends its reply with a fenced ` ```campaign_form ` block (parsed
by `lib/parseAssistantContent.ts` into a `CampaignFormSpec`) containing
whatever of `goal` / `dailyBudget` / `city` / `radiusMiles` it already has
from the conversation. The chat UI opens `CampaignWidget` seeded with that
`initialData`, which always wins over any BusinessProfile/
`lastCampaignDefaults` prefill for the same field.

## Section 2 - BusinessProfile

One `BusinessProfile` row per user (`prisma/schema.prisma`), seeded by
`lib/businessProfile.ts`'s `seedBusinessProfileIfMissing` the moment an
admin assigns that user an ad account (connect time), defaulted from the
assigned Facebook Page name, then the ad account name. The user confirms
or edits it exactly once via the one-time `/complete-profile` screen
(`app/(dashboard)/layout.tsx`'s gate: redirects there if a profile exists
but `profileConfirmedAt` is still null), backed by `GET`/`POST
/api/business-profile`.

Fields: `businessName`, `category`, `websiteUrl`, `phone`, `city`,
`radiusMiles`, `language` ("en" | "es" - the language campaign copy should
be drafted in, independent of the dashboard's own display-language
setting), `defaultDailyBudgetCents`, `lastCampaignDefaults` (JSON snapshot
of the widget's last successful campaign, shape owned by the launch
endpoint - see Phase 6 below).

## Section 3 - The widget

`components/CampaignWidget.tsx`, a 5-step guided flow:

1. **Goal** - one of the four chips in `lib/campaignPresets.ts`'s
   `CAMPAIGN_GOALS` (`calls` / `leads` / `website` / `messages`), each a
   `CampaignGoalPreset` mapping to the actual Meta objective/optimization
   goal/billing event/CTA/destination type the launch endpoint will need.
2. **Where** - city (free text) + radius (chip or custom miles).
3. **Budget** - suggested daily-budget chips, see Phase 4 below.
4. **Creative** - an image upload (straight to Meta via
   `app/api/media/upload/route.ts`, never stored on our own disk - the
   widget only keeps the returned image hash + a transient local preview
   blob URL), a headline, and ad body copy. See Phase 4 below for how
   these are drafted.
5. **Review** - plain-language summary + "Create (paused)" / "Create and
   go live now". Wired to a real launch endpoint in Phase 6 (not built as
   of this writing - `handleCreate` just shows a stub message).

Prefill priority for every field: `initialData` (section 1's handoff) >
`lastCampaignDefaults` > `BusinessProfile` columns > hardcoded default.

## Phase 4 - One cheap Claude call for recommendations

`POST /api/campaigns/draft` (`app/api/campaigns/draft/route.ts`,
`lib/draftCopy.ts`) drafts the Budget step's suggested daily budgets and
the Creative step's headline/body/CTA/audience note.

- **Input**: the logged-in user's `BusinessProfile` (looked up
  server-side from the session - never trusted from the client), the
  chosen goal, and, once the user has picked a creative, that image
  downscaled to max 512px JPEG server-side (`lib/downscaleImage.ts`).
  Video creatives are out of scope for now - the widget only accepts
  image uploads in the first place, so this never comes up; if that
  changes, extracting a representative frame is a follow-up, not
  something this phase builds.
- **Isolated call**: no tools attached, no chat history - one
  `messages.create` per request, nothing shared with the main Ads Chat
  conversation.
- **Model**: `CLAUDE_DRAFT_MODEL` env var, defaults to `claude-haiku-4-5`
  (a small/cheap model, deliberately separate from `CLAUDE_MODEL` used by
  chat/AI Summary). `max_tokens: 400`.
- **Output contract**: strict JSON,
  `{ budgets: [{label, dailyUsd, why}], primaryText, headline, cta, audienceNote }`,
  validated with zod (`CampaignDraftSchema`). On any validation failure,
  parse error, API error, or missing `ANTHROPIC_API_KEY`, falls back to
  the deterministic template in `lib/campaignPresets.ts`'s
  `getFallbackDraft` (rule-based budget chips by category + per-goal
  template copy, in the right language) - the widget never errors out to
  the user over this.
- **No performance predictions**: the system prompt explicitly forbids
  predicted results/CPA/reach/impression estimates - there is no real
  Meta delivery-estimate call in this phase, so nothing performance-shaped
  is ever shown.
- **Caching**: the system prompt is static per language and sent with
  `cache_control: { type: "ephemeral" }` - every draft call in the same
  language reuses the cached prefix.
- **Bilingual**: Spanish system prompt + Spanish fallback template when
  `BusinessProfile.language === "es"`, English otherwise.
- **Call count**: the widget calls this once on reaching the Budget step
  (goal only, no image yet), and again once a creative image is uploaded
  on the Creative step (so the copy matches the actual visual) - two
  calls per session at most, one if no image is ever picked. Either call
  can fail/fall back independently without blocking the other.

## Phase 6 - Launch endpoint (not yet built)

Referenced by `CampaignWidget.tsx`'s stubbed `handleCreate` and
`lib/businessProfile.ts`'s `saveLastCampaignDefaults` TODO: a real launch
endpoint that calls `mcp-server/meta-client.ts` directly (no Claude
involved - campaign *creation* moved out of the chat tool-use loop, see
`app/api/chat/route.ts`'s own notes) to build the campaign/ad
set/creative/ad from the widget's Review step, then calls
`saveLastCampaignDefaults` so the next campaign prefills from it.
