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
2. **Where** - a granularity picker (Country / State / City / Open) plus a
   location autocomplete and, for City, the radius slider - see Phase 8
   below. Prior to Phase 8 this step only ever collected a free-text city +
   radius, and that text never actually reached the ad set's targeting spec
   (see Phase 8's "what Phase 6 actually shipped" note).
3. **Budget** - suggested daily-budget chips, see Phase 4 below.
4. **Creative** - an image or video upload (straight to Meta via
   `app/api/media/upload/route.ts`, never stored on our own disk - the
   widget only keeps the returned image hash/video id + a transient local
   preview blob URL), a headline, and ad body copy. Classified Good/Will
   run with limits/Blocked before upload - see Phase 5 below. See Phase 4
   below for how the headline/body are drafted.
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
  Video creatives are still out of scope for this draft call specifically
  (as of Phase 5, the widget's Creative step does accept video - see Phase
  5 below - but `requestDraft` in `CampaignWidget.tsx` only re-fires for an
  image pick, not a video one): extracting a representative frame to send
  here instead is a follow-up, not something Phase 5 builds.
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

## Phase 5 - Creative spec check

The Creative step (section 3, step 4) now classifies whatever file is picked
*before* it ever reaches Meta, using `lib/creativeSpec.ts`'s
`classifyCreativeSpec` - a pure function, unit-tested in
`lib/__tests__/creativeSpec.test.ts`, shared by the client and the server so
the two can't drift. It accepts images (JPG/PNG) and video (MP4/MOV, this
phase's first video support - earlier phases only took an image here) and
sorts every file into one of three `SpecStatus` values:

- **`good`** - runs cleanly everywhere: a 4:5 ratio (within 3%) at a short
  side of at least 1080px (video: also <=60s with audio). 4:5 is the one
  ratio that reads reasonably across Feed, Stories, and Reels at once, so
  it's the only one that reaches `good` on ratio alone.
- **`limited`** ("Will run, with limits" in the widget) - uploads, but with
  a warning for each applicable reason: a 1:1 ratio (Feed is fine, Stories/
  Reels letterbox it) or a 9:16 ratio (Stories/Reels are fine, Feed crops
  it) - each only native to one placement family, so neither reaches `good`
  even at full resolution; a non-standard ratio still inside Meta's
  4:5-1.91:1 supported range; a short side between 600-1079px; a video over
  60s; a video with no detected audio track.
- **`blocked`** - never uploaded, with a plain-language reason: either side
  under 600px; an image over 30MB; HEIC/WEBP (flagged `convertible` - see
  below); any other unsupported type; or a ratio outside the 4:5-1.91:1
  range entirely (not in the original spec note, but Meta doesn't support
  it either, so it's blocked rather than silently cropped into something
  unrecognizable).

**Client** (`lib/creativeSpec.ts`'s browser-only exports, all called from
`CampaignWidget.tsx`'s `handleCreativeFile`, which replaced the old
image-only `handleImageFile`):

- `readImageDimensions` (`Image().naturalWidth/Height`) / `readVideoMetadata`
  (a `<video>`'s `videoWidth`/`videoHeight`/`duration`, plus a best-effort
  `hasAudio` - `mozHasAudio`/`audioTracks` where available, else a brief
  muted autoplay nudge to make `webkitAudioDecodedByteCount` nonzero;
  `undefined` if no browser API for it exists, which never produces a
  warning).
- `convertImageToJpeg` draws a HEIC/WEBP file to canvas and re-exports it as
  JPEG, then the result is re-classified as `jpeg`. This only actually
  succeeds where the browser can decode the source format in an `<img>` in
  the first place - WEBP everywhere, HEIC only in Safari. Elsewhere it
  rejects and the widget tells the user to export the image as JPG
  themselves instead.
- `generateVideoThumbnail` seeks to ~1s (or the midpoint, if shorter),
  draws that frame to a canvas sized to the video's own width/height, and
  exports it as a JPEG blob. The widget uploads this the same way as any
  other image (`POST /api/media/upload`) and keeps the resulting hash as
  `videoThumbnailHash` alongside the video's own `mediaRef` - Meta's
  `video_data` needs a thumbnail image_hash (`createAdCreative` in
  `mcp-server/meta-client.ts` already had the field, just nothing upstream
  ever populated it), so this is what finally fills it in for whenever
  Phase 6 wires a launch call together.

A `blocked` file is never uploaded. A `good`/`limited` file is uploaded as
before, and the widget shows a badge (`Good` / `Will run, with limits`)
plus each warning next to the creative in both the Creative and Review
steps.

**Server** (`app/api/media/upload/route.ts`) never trusts the client's
report alone:

- The image size ceiling moved from 10MB to 30MB (Meta's actual `adimages`
  limit) - `MAX_IMAGE_SPEC_BYTES` in `lib/creativeSpec.ts` is now the one
  place that number lives; the route, `CampaignWidget.tsx`, and
  `CreativeUploadCard.tsx` (the older inline chat-upload card, unrelated to
  this widget but sharing the same backend ceiling) all import it instead
  of each keeping their own copy.
- For images, it re-derives width/height/format itself from the real bytes
  via the `image-size` package (added as a dependency rather than relying
  on `sharp`, which is only present as Next's own optional image-optimizer
  dependency and isn't guaranteed installed) and re-runs
  `classifyCreativeSpec` - a server-confirmed `blocked` image is rejected
  with a 400 before Meta's API is ever called, so a tampered or buggy
  client can't smuggle through what the widget would have refused anyway.
- Video width/height/duration/audio aren't cheaply re-derivable server-side
  (no ffprobe in this route), so for video the route classifies using
  whatever the caller reports in the `width`/`height`/`durationSeconds`/
  `hasAudio` form fields - present whenever `CampaignWidget.tsx` is the
  caller, absent for older image-only callers, which just get
  `specStatus: "unknown"`.
- Response shape (additive - existing callers reading only `kind`/`ref`/
  `filename` are unaffected): `{ kind, ref, filename, width, height, ratio,
  specStatus, warnings[] }`.

## Phase 6 - Launch endpoint

Built - `POST /api/campaigns/launch` calls `mcp-server/meta-client.ts`
directly (no Claude involved - campaign *creation* moved out of the chat
tool-use loop, see `app/api/chat/route.ts`'s own notes) to build the
campaign/ad set/creative/ad from the widget's Review step, then calls
`saveLastCampaignDefaults` so the next campaign prefills from it. Backed by
`CampaignLaunch` (`prisma/schema.prisma`) for idempotency/resume - see
`lib/campaignLaunch.ts`.

## Phase 7 - Token/cost guardrails for the rest of chat

Everything in this section is about the regular conversational chat path
(performance Q&A, follow-ups, etc.) only - never the widget/launch flow
above, which already bypasses Claude almost entirely.

- **History trimming** (`lib/chatHistory.ts`'s `trimChatHistory`) - chat
  history sent to Claude on each turn is capped to the last 16 `ChatTurn`
  entries (~8 user+assistant pairs). Anything older is folded into one
  deterministic summary line ("Earlier in this conversation: ...") built
  from the dropped turns' own text - no extra Claude call, so this can't
  itself add the cost it's meant to save. The *full*, untrimmed history is
  still what's stored in - and returned to the client as - `history`; only
  what's actually sent to Claude is trimmed, per request.
- **Tool-result truncation** (`lib/insightsTrimming.ts`'s
  `trimInsightsResult`) - a `get_insights` result is re-serialized down to
  the fields chat's own system prompt and `lib/kpiConfig.ts` actually read
  (`cost_per_action_type`/`cpp` are dropped; nothing else reads them) and
  capped at 50 rows (same default as `list_campaigns`/`list_ad_sets`/
  `list_ads`'s own `limit`), with an `omitted_rows` count and a note when
  rows are cut so Claude is never left assuming it saw the complete result.
  Other read tools already cap their own row count via `limit`, so nothing
  further is done for those.
- **Tool filtering by intent** (`lib/chatToolFilter.ts`'s
  `selectChatTools`) - a cheap keyword heuristic (same spirit as
  `lib/campaignIntent.ts`), not an LLM call, picks the read-only tool
  subset (`get_ad_account`/`list_campaigns`/`list_ad_sets`/`list_ads`/
  `get_insights`) for a message that's unambiguously a performance/insights
  question, and the full set - including the write tools chat still has
  (`update_campaign`, `update_ad_set`, `update_ad_status`,
  `migrate_campaign_budget_to_ad_sets`, `delete_or_archive_object` -
  `create_*`/`launch_campaign` were already excluded from chat entirely in
  Phase 1) - for anything else, including a short confirmation reply
  ("yes", "go ahead") to a change Claude just proposed. Decided once per
  message, not per tool-loop iteration.
- **Usage logging** (`lib/usageLog.ts`'s `logUsage`, the `UsageLog` model
  in `prisma/schema.prisma`) - every Claude API call in the app logs
  `response.usage` (userId, route tag, model, input/output tokens):
  the main chat loop (`app/api/chat/route.ts`, route `"chat"`) and the
  Phase 4 draft call (`lib/draftCopy.ts`, route `"campaign_draft"`).
  Fire-and-forget - never awaited, errors are swallowed (logged to the
  server console only) so a logging failure can't affect the response the
  user actually gets.

## Phase 8 - Flexible location targeting + verifying the Phase 4 copy pre-fill

**What Phase 6 actually shipped, corrected here:** `buildLaunchBundleInput`
(`lib/campaignLaunchPayload.ts`) hardcoded `targeting: { countries: ["US"] }`
on every single launch, regardless of what the Where step's city/radius
fields said - there was no geocoding step, so the city/radius the user typed
only ever drove campaign naming and the Review-step summary, never the real
Meta targeting spec. `lib/__tests__/campaignLaunchPayload.test.ts` even had a
test asserting this was the known behavior. This phase replaces that.

**Granularity.** The Where step now picks one of four
(`lib/locationTargeting.ts`'s `LocationGranularity`): **Country**, **State**,
**City** (+ the existing radius slider), or **Open** (no manual restriction -
defaults to the business's resolved home country, the broadest reasonable
default for someone who doesn't want to think about targeting). A pure
function, `buildLocationTargeting`, maps whichever granularity was selected
to the exact `geo_locations` shape `mcp-server/meta-client.ts`'s
`buildTargetingSpec` needs - `{countries}` / `{regions}` / `{cities}` (never
`customLocations`, which stays reserved for a plain lat/lng pin, not used
here) - unit-tested for all four cases plus the "required key missing"
failure mode in `lib/__tests__/locationTargeting.test.ts`.
`SimpleTargeting`/`buildTargetingSpec` gained `regions`/`cities` fields
alongside the pre-existing `countries`/`customLocations` to carry this.

**One lookup, four pre-fills.** `lib/metaGeoSearch.ts` wraps Meta's
`GET /search?type=adgeolocation` location-search endpoint. A city-type
result already carries its own `country_code`/`country_name` and
`region`/`region_id` alongside the city's own `key`/`name`, so
`resolveCityGeoSuggestion` resolves `BusinessProfile.city` into all three
(`lib/locationTargeting.ts`'s `LocationGeoSuggestion`) from a single Graph
API call rather than four separate guesses. `GET /api/business-profile`
resolves this once per profile and caches it on
`BusinessProfile.geoSuggestionCache` (`lib/businessProfile.ts`'s
`readCachedGeoSuggestion`/`cacheGeoSuggestion`, keyed on the exact `city`
string it was resolved from, so an edited city re-resolves instead of
serving a stale cache) - never re-fetched on every widget open. A missing
Meta token, an unresolvable city, or a Graph API error all just mean no
suggestion (`lib/businessGeo.ts`'s `getOrResolveGeoSuggestion`), never a
failed profile load - the Where step falls back to manual entry the same way
every other prefill in this widget already does.

**Manual override.** `GET /api/geo/search?type=country|region|city&q=...`
reuses the same Meta endpoint for an autocomplete dropdown on the Where
step's text box (debounced client-side, 300ms) - chose this over a plain
"we'll match this" text field since the targeting payload needs a real
resolved Meta key, not a free string, and the autocomplete turned out to be
reasonably simple given `lib/metaGeoSearch.ts` already existed for the
automatic pre-fill. Typing invalidates whichever key was previously resolved
for that granularity; only picking a suggestion from the dropdown produces a
new one, and a city pick also refreshes the country/region fields from that
same result (same one-lookup idea as the automatic suggestion). The Next
button is disabled until the current granularity has a real resolved key
(`lib/locationTargeting.ts`'s `isLocationSelectionComplete`, also reused
server-side as the launch request schema's refinement).

**Wire shape.** `CampaignLaunchPayload`/`campaignLaunchRequestSchema` traded
the old flat `city`/`radiusMiles` fields for `location` (the full
`LocationTargetingSelection` - granularity + resolved country/region/city
keys + radius) and `locationLabel` (a plain display string, naming/Review-
summary only, never fed into targeting). `BusinessProfile.lastCampaignDefaults`
now stores `location`/`locationLabel` instead of `city`/`radiusMiles` too;
the widget's own BusinessProfile-prefill no longer reads a last-campaign
location back out of it (the per-open `geoSuggestionCache` lookup is a
better source of truth than a stale last-campaign snapshot), only `goal`/
`dailyBudget` still round-trip through it as before.

**Ad-copy pre-fill (investigated, not a bug).** The task behind this phase
asked to verify `POST /api/campaigns/draft` actually fires eagerly with just
profile+goal once the Creative step is reached, rather than waiting on an
image upload. Tracing `CampaignWidget.tsx`: `requestDraft(goal)` already
fires from a `useEffect` keyed on reaching the **Budget** step (step index
2, one full step before Creative), goal-only, no image - exactly the
"eager, profile+goal only" call the task described wanting. A second call
re-fires with the chosen image once one's picked on the Creative step, to
refine the copy - that part was already correctly additive, not a
replacement for the eager call. Confirmed live (dev server + a scripted
click-through): `/api/campaigns/draft` fires exactly once on reaching the
Budget step, and `headline`/`primaryText` are already non-empty by the time
the Creative step renders, before any file is chosen. No code change was
needed for this part - Phase 4's eager-draft design already works as
intended.
