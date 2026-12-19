// Minimal client for the Meta Marketing (Graph) API.
// Used only from within the local MCP server process - never imported by
// Next.js route handlers directly, so the access token never has to cross
// that boundary as anything other than an environment variable.

const GRAPH_API_VERSION = process.env.META_GRAPH_API_VERSION || "v22.0";
const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

export interface MetaClientConfig {
  accessToken: string;
  adAccountId: string;
}

export class MetaApiError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
    public readonly type?: string,
    public readonly errorSubcode?: number,
    public readonly fbtraceId?: string,
  ) {
    super(message);
    this.name = "MetaApiError";
  }
}

/**
 * The plain-language rule only applies to what the end user sees - it never
 * applies to server logs. Every Meta Graph API error that reaches this
 * function is logged here, in full, exactly once, right where it's parsed -
 * so a vague user-facing "Invalid parameter" is always diagnosable from logs
 * (code, error_subcode, error_user_msg, fbtrace_id) without the user having
 * to screenshot anything and the caller having to guess.
 */
function logRawMetaError(path: string, status: number, err: Record<string, unknown> | undefined): void {
  console.error("Meta Graph API error", {
    path,
    status,
    code: err?.code,
    error_subcode: err?.error_subcode,
    type: err?.type,
    message: err?.message,
    error_user_msg: err?.error_user_msg,
    error_user_title: err?.error_user_title,
    fbtrace_id: err?.fbtrace_id,
  });
}

/** Accepts either "123456789" or "act_123456789" and returns the "act_"-prefixed form the Graph API expects. */
export function normalizeAdAccountId(id: string): string {
  const trimmed = id.trim();
  return trimmed.startsWith("act_") ? trimmed : `act_${trimmed}`;
}

async function graphGet<T>(
  path: string,
  accessToken: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const url = new URL(`${GRAPH_API_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  url.searchParams.set("access_token", accessToken);

  const res = await fetch(url.toString());
  const body = await res.json().catch(() => null);

  if (!res.ok || body?.error) {
    const err = body?.error;
    logRawMetaError(path, res.status, err);
    throw new MetaApiError(
      err?.message || `Meta Graph API request failed with status ${res.status}`,
      err?.code,
      err?.type,
      err?.error_subcode,
      err?.fbtrace_id,
    );
  }

  return body as T;
}

async function graphPost<T>(
  path: string,
  accessToken: string,
  params: Record<string, string | undefined>,
): Promise<T> {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.set(key, value);
  }
  body.set("access_token", accessToken);

  const res = await fetch(`${GRAPH_API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const responseBody = await res.json().catch(() => null);

  if (!res.ok || responseBody?.error) {
    const err = responseBody?.error;
    logRawMetaError(path, res.status, err);
    throw new MetaApiError(
      err?.message || `Meta Graph API request failed with status ${res.status}`,
      err?.code,
      err?.type,
      err?.error_subcode,
      err?.fbtrace_id,
    );
  }

  return responseBody as T;
}

async function graphPostMultipart<T>(
  path: string,
  accessToken: string,
  fields: Record<string, string | undefined>,
  file: { fieldName: string; filename: string; mimeType: string; data: Buffer },
): Promise<T> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(key, value);
  }
  form.set("access_token", accessToken);
  form.set(file.fieldName, new Blob([new Uint8Array(file.data)], { type: file.mimeType }), file.filename);

  const res = await fetch(`${GRAPH_API_BASE}${path}`, { method: "POST", body: form });
  const responseBody = await res.json().catch(() => null);

  if (!res.ok || responseBody?.error) {
    const err = responseBody?.error;
    logRawMetaError(path, res.status, err);
    throw new MetaApiError(
      err?.message || `Meta Graph API request failed with status ${res.status}`,
      err?.code,
      err?.type,
      err?.error_subcode,
      err?.fbtrace_id,
    );
  }

  return responseBody as T;
}

export interface MetaPage {
  id: string;
  name: string;
}

/** Pages the connected token can post ads as. Requires pages_show_list permission. */
export async function listPages(config: Pick<MetaClientConfig, "accessToken">) {
  return graphGet<GraphListResult<MetaPage>>("/me/accounts", config.accessToken, {
    fields: "id,name",
    limit: 50,
  });
}

export interface MetaPageInstagramAccount {
  id: string;
  username: string;
}

/**
 * The Instagram Business Account linked to a Facebook Page, if any. Null
 * (not thrown) when the Page simply has no linked IG account - Meta omits
 * the field entirely in that case, it isn't an error.
 */
export async function getPageInstagramAccount(
  pageId: string,
  accessToken: string,
): Promise<MetaPageInstagramAccount | null> {
  const result = await graphGet<{ instagram_business_account?: MetaPageInstagramAccount }>(`/${pageId}`, accessToken, {
    fields: "instagram_business_account{id,username}",
  });
  return result.instagram_business_account ?? null;
}

export interface MetaAdAccountSummary {
  id: string;
  name: string | null;
  account_status: number;
  currency: string | null;
}

/**
 * Every ad account the given token currently has access to (e.g. the
 * Business Manager System User token - see lib/adAccountAccess.ts), used by
 * the admin assignment page to show which accounts exist vs. which are
 * already assigned in AdAccountAssignment.
 */
export async function listAdAccountsForToken(accessToken: string) {
  return graphGet<GraphListResult<MetaAdAccountSummary>>("/me/adaccounts", accessToken, {
    fields: "id,name,account_status,currency",
    limit: 200,
  });
}

export async function getAdAccount(config: MetaClientConfig) {
  return graphGet<{
    id: string;
    account_id: string;
    name: string;
    account_status: number;
    currency: string;
    timezone_name: string;
    // Only present when the ad account sits under a Business Manager /
    // business portfolio the token can see - absent for a plain personal
    // ad account. Used by Settings 6.3 "Connected accounts" if available.
    business?: { id: string; name: string };
  }>(`/${config.adAccountId}`, config.accessToken, {
    fields: "id,account_id,name,account_status,currency,timezone_name,business{id,name}",
  });
}

export interface ListOptions {
  limit?: number;
  after?: string;
}

const CAMPAIGN_FIELDS =
  "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,created_time";
const ADSET_FIELDS =
  "id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget,optimization_goal,billing_event," +
  "start_time,end_time,learning_stage_info";
const AD_FIELDS =
  "id,name,status,effective_status,adset_id,campaign_id,created_time," +
  "creative{id,name,object_story_spec,asset_feed_spec,effective_object_story_id}";

interface RawAdCreative {
  id?: string;
  name?: string;
  object_story_spec?: {
    link_data?: { link?: string };
    video_data?: { call_to_action?: { value?: { link?: string } } };
  };
  asset_feed_spec?: {
    link_urls?: Array<{ website_url?: string }>;
  };
  effective_object_story_id?: string;
}

/**
 * Best-effort destination URL (the page the ad's creative links to) from whichever
 * shape Meta populated - standard link ads nest it under object_story_spec.link_data,
 * video ads under object_story_spec.video_data's call-to-action, and dynamic/flexible
 * ads under asset_feed_spec.link_urls instead. Returns null, never a guess, if none
 * of those are present (e.g. the creative only has effective_object_story_id).
 */
function extractDestinationUrl(creative: RawAdCreative | undefined): string | null {
  if (!creative) return null;
  return (
    creative.object_story_spec?.link_data?.link ??
    creative.object_story_spec?.video_data?.call_to_action?.value?.link ??
    creative.asset_feed_spec?.link_urls?.find((entry) => entry.website_url)?.website_url ??
    null
  );
}

export interface GraphListResult<T> {
  data: T[];
  paging?: { cursors?: { before?: string; after?: string }; next?: string };
}

// Meta's list edges (campaigns/adsets/ads) return DELETED objects right alongside live ones
// unless effective_status is explicitly filtered - and a DELETED object then can't be queried
// for insights or other sub-connections (error_subcode 1815001, "Requesting for deleted objects
// is not supported in this endpoint"). ARCHIVED objects are deliberately left in: archiving
// (unlike deleting) is meant to keep an object's reporting history available.
function excludeDeleted<T extends { effective_status?: unknown }>(
  result: GraphListResult<T>,
): GraphListResult<T> {
  return { ...result, data: result.data.filter((item) => item.effective_status !== "DELETED") };
}

export async function listCampaigns(
  config: MetaClientConfig,
  opts: ListOptions & { statusFilter?: string[] } = {},
) {
  const result = await graphGet<GraphListResult<Record<string, unknown>>>(
    `/${config.adAccountId}/campaigns`,
    config.accessToken,
    {
      fields: CAMPAIGN_FIELDS,
      limit: opts.limit ?? 50,
      after: opts.after,
      effective_status: opts.statusFilter ? JSON.stringify(opts.statusFilter) : undefined,
    },
  );
  // Only apply the default DELETED exclusion when the caller didn't ask for specific
  // statuses themselves - an explicit statusFilter (e.g. ["DELETED"]) is respected as-is.
  return opts.statusFilter ? result : excludeDeleted(result);
}

export async function listAdSets(
  config: MetaClientConfig,
  opts: ListOptions & { campaignId?: string } = {},
) {
  const node = opts.campaignId ?? config.adAccountId;
  const result = await graphGet<GraphListResult<Record<string, unknown>>>(
    `/${node}/adsets`,
    config.accessToken,
    { fields: ADSET_FIELDS, limit: opts.limit ?? 50, after: opts.after },
  );
  return excludeDeleted(result);
}

export async function listAds(
  config: MetaClientConfig,
  opts: ListOptions & { adSetId?: string; campaignId?: string } = {},
) {
  const node = opts.adSetId ?? opts.campaignId ?? config.adAccountId;
  const result = excludeDeleted(
    await graphGet<GraphListResult<Record<string, unknown>>>(
      `/${node}/ads`,
      config.accessToken,
      { fields: AD_FIELDS, limit: opts.limit ?? 50, after: opts.after },
    ),
  );
  return {
    ...result,
    data: result.data.map((ad) => ({
      ...ad,
      destination_url: extractDestinationUrl(ad.creative as RawAdCreative | undefined),
    })),
  };
}

export type InsightsLevel = "account" | "campaign" | "adset" | "ad";

const INSIGHTS_FIELDS = [
  "date_start",
  "date_stop",
  "campaign_name",
  "adset_name",
  "ad_name",
  "spend",
  "impressions",
  "reach",
  "frequency",
  "clicks",
  "inline_link_clicks",
  "ctr",
  "cpc",
  "cpm",
  "cpp",
  "actions",
  "action_values",
  "cost_per_action_type",
  "purchase_roas",
].join(",");

export interface InsightsOptions {
  objectId?: string;
  level?: InsightsLevel;
  datePreset?: string;
  since?: string;
  until?: string;
  timeIncrement?: string;
  limit?: number;
}

export async function getInsights(config: MetaClientConfig, opts: InsightsOptions = {}) {
  const node = opts.objectId ?? config.adAccountId;
  const timeRange =
    opts.since && opts.until
      ? JSON.stringify({ since: opts.since, until: opts.until })
      : undefined;

  return graphGet<GraphListResult<Record<string, unknown>>>(
    `/${node}/insights`,
    config.accessToken,
    {
      fields: INSIGHTS_FIELDS,
      level: opts.level,
      date_preset: timeRange ? undefined : opts.datePreset ?? "last_30d",
      time_range: timeRange,
      time_increment: opts.timeIncrement,
      limit: opts.limit ?? 100,
    },
  );
}

export type CampaignObjective =
  | "OUTCOME_APP_PROMOTION"
  | "OUTCOME_AWARENESS"
  | "OUTCOME_ENGAGEMENT"
  | "OUTCOME_LEADS"
  | "OUTCOME_SALES"
  | "OUTCOME_TRAFFIC";

export type SpecialAdCategory =
  | "NONE"
  | "HOUSING"
  | "EMPLOYMENT"
  | "CREDIT"
  | "ISSUES_ELECTIONS_POLITICS"
  | "ONLINE_GAMBLING_AND_GAMING";

export interface CreateCampaignInput {
  name: string;
  objective: CampaignObjective;
  /** Always defaults to PAUSED - callers must opt in to ACTIVE explicitly. */
  status?: "ACTIVE" | "PAUSED";
  specialAdCategories?: SpecialAdCategory[];
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  dailyBudget?: number;
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  lifetimeBudget?: number;
}

export async function createCampaign(config: MetaClientConfig, input: CreateCampaignInput) {
  // Meta requires an explicit true/false for is_adset_budget_sharing_enabled whenever the
  // campaign itself has no budget (budget lives at the ad-set level instead) - omitting it
  // fails with error_subcode 4834011 ("Invalid parameter"). We always want false: true would
  // let ad sets silently share up to 20% of each other's budget (Meta's "Advantage" behavior),
  // which this app never designed for and doesn't explain to users.
  const hasCampaignBudget = input.dailyBudget !== undefined || input.lifetimeBudget !== undefined;
  return graphPost<{ id: string }>(`/${config.adAccountId}/campaigns`, config.accessToken, {
    name: input.name,
    objective: input.objective,
    status: input.status ?? "PAUSED",
    special_ad_categories: JSON.stringify(input.specialAdCategories ?? []),
    daily_budget: input.dailyBudget !== undefined ? String(input.dailyBudget) : undefined,
    lifetime_budget: input.lifetimeBudget !== undefined ? String(input.lifetimeBudget) : undefined,
    is_adset_budget_sharing_enabled: hasCampaignBudget ? undefined : "false",
  });
}

export type ActiveOrPausedStatus = "ACTIVE" | "PAUSED";

export interface UpdateCampaignInput {
  status?: ActiveOrPausedStatus;
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  dailyBudget?: number;
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  lifetimeBudget?: number;
}

/** Edits an existing campaign - status and/or budget. Never creates anything new. */
export async function updateCampaign(
  config: MetaClientConfig,
  campaignId: string,
  input: UpdateCampaignInput,
) {
  return graphPost<{ success: boolean }>(`/${campaignId}`, config.accessToken, {
    status: input.status,
    daily_budget: input.dailyBudget !== undefined ? String(input.dailyBudget) : undefined,
    lifetime_budget: input.lifetimeBudget !== undefined ? String(input.lifetimeBudget) : undefined,
  });
}

export interface UpdateAdSetInput {
  status?: ActiveOrPausedStatus;
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  dailyBudget?: number;
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  lifetimeBudget?: number;
}

/** Edits an existing ad set - status and/or budget. Never creates anything new. */
export async function updateAdSet(
  config: MetaClientConfig,
  adSetId: string,
  input: UpdateAdSetInput,
) {
  return graphPost<{ success: boolean }>(`/${adSetId}`, config.accessToken, {
    status: input.status,
    daily_budget: input.dailyBudget !== undefined ? String(input.dailyBudget) : undefined,
    lifetime_budget: input.lifetimeBudget !== undefined ? String(input.lifetimeBudget) : undefined,
  });
}

/** Pauses or resumes an existing ad. Never creates anything new. */
export async function updateAdStatus(
  config: MetaClientConfig,
  adId: string,
  status: ActiveOrPausedStatus,
) {
  return graphPost<{ success: boolean }>(`/${adId}`, config.accessToken, { status });
}

// --- Targeting ------------------------------------------------------------
// Deliberately simple: country/radius geo-targeting + age + gender. Interest
// and behavior targeting need Meta's separate targeting-search API to
// resolve names to ids and aren't supported yet.

export interface SimpleTargeting {
  /** ISO 3166-1 alpha-2 country codes, e.g. ["US"]. */
  countries?: string[];
  /** State/province-level targeting, by Meta's own geo-search region key (new-campaign-widget spec, Phase 8 - see lib/metaGeoSearch.ts). */
  regions?: Array<{ key: string }>;
  /** City-level targeting with a radius, by Meta's own geo-search city key - not a lat/lng pin (see customLocations below for that). */
  cities?: Array<{
    key: string;
    radius: number;
    distanceUnit?: "mile" | "kilometer";
  }>;
  /** Radius-based locations - no name lookup needed, just coordinates. */
  customLocations?: Array<{
    latitude: number;
    longitude: number;
    radius: number;
    distanceUnit?: "mile" | "kilometer";
  }>;
  ageMin?: number;
  ageMax?: number;
  /** 1 = male, 2 = female. Omit (or both) for all genders. */
  genders?: Array<1 | 2>;
}

function buildTargetingSpec(targeting: SimpleTargeting): Record<string, unknown> {
  const geoLocations: Record<string, unknown> = {};
  if (targeting.countries?.length) geoLocations.countries = targeting.countries;
  if (targeting.regions?.length) {
    geoLocations.regions = targeting.regions.map((region) => ({ key: region.key }));
  }
  if (targeting.cities?.length) {
    geoLocations.cities = targeting.cities.map((city) => ({
      key: city.key,
      radius: city.radius,
      distance_unit: city.distanceUnit ?? "mile",
    }));
  }
  if (targeting.customLocations?.length) {
    geoLocations.custom_locations = targeting.customLocations.map((loc) => ({
      latitude: loc.latitude,
      longitude: loc.longitude,
      radius: loc.radius,
      distance_unit: loc.distanceUnit ?? "mile",
    }));
  }

  const spec: Record<string, unknown> = {};
  if (Object.keys(geoLocations).length > 0) spec.geo_locations = geoLocations;
  if (targeting.ageMin !== undefined) spec.age_min = targeting.ageMin;
  if (targeting.ageMax !== undefined) spec.age_max = targeting.ageMax;
  if (targeting.genders?.length) spec.genders = targeting.genders;
  // publisher_platforms / positions deliberately omitted - Meta defaults to
  // automatic placements across Facebook and Instagram, which is what we want.
  // Meta now requires an explicit opt-in/out of Advantage Audience (error_subcode
  // 1870227) on every ad set. Always 0 (disabled): the review card promises the
  // user the exact location/age/gender shown, and Advantage Audience would let
  // Meta silently broaden targeting past that.
  spec.targeting_automation = { advantage_audience: 0 };
  return spec;
}

// --- Ad sets ----------------------------------------------------------------

export type OptimizationGoal =
  | "LINK_CLICKS"
  | "LANDING_PAGE_VIEWS"
  | "IMPRESSIONS"
  | "REACH"
  | "LEAD_GENERATION"
  | "CONVERSATIONS"
  | "OFFSITE_CONVERSIONS"
  | "THRUPLAY";

export interface CreateAdSetInput {
  campaignId: string;
  name: string;
  optimizationGoal: OptimizationGoal;
  billingEvent?: "IMPRESSIONS" | "LINK_CLICKS";
  targeting: SimpleTargeting;
  /** Always defaults to PAUSED - callers must opt in to ACTIVE explicitly. */
  status?: ActiveOrPausedStatus;
  /** Only set if the campaign itself has no budget (i.e. not using campaign budget optimization). */
  dailyBudget?: number;
  lifetimeBudget?: number;
  /** ISO 8601. Required by Meta when lifetimeBudget is set. */
  endTime?: string;
}

export async function createAdSet(config: MetaClientConfig, input: CreateAdSetInput) {
  return graphPost<{ id: string }>(`/${config.adAccountId}/adsets`, config.accessToken, {
    name: input.name,
    campaign_id: input.campaignId,
    optimization_goal: input.optimizationGoal,
    billing_event: input.billingEvent ?? "IMPRESSIONS",
    targeting: JSON.stringify(buildTargetingSpec(input.targeting)),
    status: input.status ?? "PAUSED",
    daily_budget: input.dailyBudget !== undefined ? String(input.dailyBudget) : undefined,
    lifetime_budget: input.lifetimeBudget !== undefined ? String(input.lifetimeBudget) : undefined,
    end_time: input.endTime,
    // This app has no user-facing concept of "bid strategy" - bidding complexity never
    // surfaces to the user, so we always use Meta's plain automatic bidding (highest
    // volume, no cap). Leaving bid_strategy unset lets it fall back to whatever bid
    // strategy is configured as the ad account's default, which can require a
    // bid_amount/bid_constraints we never collect (error_subcode 2490487). Setting it
    // explicitly avoids that regardless of the account's default.
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  });
}

// --- Image/video uploads, creatives, and ads ---------------------------------

export interface UploadedFile {
  filename: string;
  mimeType: string;
  data: Buffer;
}

export async function uploadAdImage(config: MetaClientConfig, file: UploadedFile) {
  const response = await graphPostMultipart<{
    images: Record<string, { hash: string; url?: string }>;
  }>(
    `/${config.adAccountId}/adimages`,
    config.accessToken,
    {},
    { fieldName: "source", filename: file.filename, mimeType: file.mimeType, data: file.data },
  );
  const entry = Object.values(response.images)[0];
  if (!entry) throw new MetaApiError("Meta did not return an image hash for the upload.");
  return { hash: entry.hash, url: entry.url };
}

export async function uploadAdVideo(config: MetaClientConfig, file: UploadedFile) {
  const response = await graphPostMultipart<{ id: string }>(
    `/${config.adAccountId}/advideos`,
    config.accessToken,
    {},
    { fieldName: "source", filename: file.filename, mimeType: file.mimeType, data: file.data },
  );
  return { videoId: response.id };
}

export interface CreateAdCreativeInput {
  pageId: string;
  /** The Page's linked Instagram Business Account id, if any - see lib/adAccountAccess.ts's resolvePageInstagramIdentity. */
  instagramActorId?: string;
  /** Where the ad's button/click sends people - a product or booking page URL. */
  link: string;
  /** Primary text. */
  message: string;
  /** Headline. */
  headline?: string;
  /** e.g. LEARN_MORE, SHOP_NOW, BOOK_TRAVEL, CONTACT_US, SIGN_UP, CALL_NOW. */
  callToAction?: string;
  /** Use for an image ad - the hash returned by uploadAdImage. */
  imageHash?: string;
  /** Use for a video ad - the id returned by uploadAdVideo. */
  videoId?: string;
  /** A still-frame thumbnail for a video ad (image hash from uploadAdImage). */
  videoThumbnailImageHash?: string;
}

/** True for the exact Meta rejection this stored id is unusable for ads with ("(#100) Param instagram_actor_id must be a valid Instagram account id") - e.g. the Page's organic-only linked IG account was never shared as an advertising asset with the Business Manager. Narrow on purpose: any other Meta error (bad link, bad image hash, etc.) must still surface as-is, never get silently retried away. */
function isInstagramActorIdRejection(error: unknown): boolean {
  return error instanceof MetaApiError && /instagram_actor_id/i.test(error.message);
}

function buildObjectStorySpec(input: CreateAdCreativeInput, instagramActorId: string | undefined): Record<string, unknown> {
  const callToAction = input.callToAction
    ? { type: input.callToAction, value: { link: input.link } }
    : undefined;

  const objectStorySpec: Record<string, unknown> = { page_id: input.pageId };
  // Current Marketing API field for attributing the ad to a linked
  // Instagram Business Account alongside the Page - see
  // https://developers.facebook.com/docs/marketing-api/reference/ad-creative-object-story-spec.
  // Omitted entirely (not sent as null) when the Page has no linked IG
  // account, so Meta falls back to posting as the Page alone.
  if (instagramActorId) {
    objectStorySpec.instagram_actor_id = instagramActorId;
  }

  if (input.videoId) {
    objectStorySpec.video_data = {
      video_id: input.videoId,
      title: input.headline,
      message: input.message,
      call_to_action: callToAction,
      image_hash: input.videoThumbnailImageHash,
    };
  } else {
    objectStorySpec.link_data = {
      link: input.link,
      message: input.message,
      name: input.headline,
      call_to_action: callToAction,
      image_hash: input.imageHash,
    };
  }
  return objectStorySpec;
}

/**
 * Creates the ad creative. When a stored instagramActorId exists but Meta
 * itself rejects it as unusable for ads (a known gap between a Page's
 * organic "linked Instagram account" and an Instagram account actually
 * shared as an advertising asset - see isInstagramActorIdRejection above),
 * automatically retries once with instagram_actor_id omitted rather than
 * failing the whole launch over a placement the stored id can't deliver
 * anyway: returns with instagramActorIdRejected: true so the caller can
 * tell the user Facebook-only delivery happened instead of Facebook +
 * Instagram. Any other failure (bad link, bad image hash, etc.) still
 * throws as-is - never silently swallowed.
 */
export interface CreateAdCreativeResult {
  id: string;
  /** Only ever present (and true) when the retry above happened - omitted entirely on the ordinary path, same "set only when it matters" convention as LaunchCampaignBundleResult.failedStep. */
  instagramActorIdRejected?: boolean;
}

export async function createAdCreative(
  config: MetaClientConfig,
  input: CreateAdCreativeInput,
): Promise<CreateAdCreativeResult> {
  const post = (instagramActorId: string | undefined) =>
    graphPost<{ id: string }>(`/${config.adAccountId}/adcreatives`, config.accessToken, {
      object_story_spec: JSON.stringify(buildObjectStorySpec(input, instagramActorId)),
    });

  if (!input.instagramActorId) {
    const result = await post(undefined);
    return { id: result.id };
  }

  try {
    const result = await post(input.instagramActorId);
    return { id: result.id };
  } catch (error) {
    if (!isInstagramActorIdRejection(error)) throw error;
    const result = await post(undefined);
    return { id: result.id, instagramActorIdRejected: true };
  }
}

export interface CreateAdInput {
  adSetId: string;
  name: string;
  creativeId: string;
  /** Always defaults to PAUSED - callers must opt in to ACTIVE explicitly. */
  status?: ActiveOrPausedStatus;
}

export async function createAd(config: MetaClientConfig, input: CreateAdInput) {
  return graphPost<{ id: string }>(`/${config.adAccountId}/ads`, config.accessToken, {
    name: input.name,
    adset_id: input.adSetId,
    creative: JSON.stringify({ creative_id: input.creativeId }),
    status: input.status ?? "PAUSED",
  });
}

// --- Moving an existing campaign's budget down to its ad sets ---------------
// Meta's own "Advantage campaign budget" guide documents adset_budgets as
// the supported way to turn OFF a campaign-level budget on an EXISTING
// campaign and set individual ad-set budgets in the same call - this is not
// a create-time-only decision. (Daily vs. lifetime can't be mixed within one
// call - every allocation must use the same budget type as the others.)

export interface AdSetBudgetAllocation {
  adSetId: string;
  /** In the ad account's currency minor unit, e.g. cents for USD. Exactly one of dailyBudget/lifetimeBudget per allocation. */
  dailyBudget?: number;
  lifetimeBudget?: number;
}

/**
 * Disables an existing campaign's campaign-level budget and gives each
 * listed ad set its own budget instead, in one call - Meta's adset_budgets
 * parameter on a campaign update. Never creates or deletes anything.
 */
export async function migrateCampaignBudgetToAdSets(
  config: MetaClientConfig,
  campaignId: string,
  allocations: AdSetBudgetAllocation[],
) {
  const adsetBudgets = allocations.map((allocation) => {
    const entry: Record<string, string> = { adset_id: allocation.adSetId };
    if (allocation.dailyBudget !== undefined) entry.daily_budget = String(allocation.dailyBudget);
    if (allocation.lifetimeBudget !== undefined) entry.lifetime_budget = String(allocation.lifetimeBudget);
    return entry;
  });
  return graphPost<{ success: boolean }>(`/${campaignId}`, config.accessToken, {
    adset_budgets: JSON.stringify(adsetBudgets),
    // Same requirement as createCampaign above: this call turns the campaign-level budget
    // OFF, so Meta needs an explicit true/false here too. false keeps ad-set budgets
    // independent instead of letting them share up to 20% of each other's budget.
    is_adset_budget_sharing_enabled: "false",
  });
}

// --- Deleting or archiving a campaign, ad set, or ad -------------------------
// Both are a plain status change on the Graph API (POST /{id} with
// status=DELETED or status=ARCHIVED) - there is no separate "delete"
// endpoint. DELETED is permanent (an object can never move back to ARCHIVED
// or any other status once deleted); ARCHIVED can be restored. Deleting a
// campaign cascades the same status to every ad set/ad under it on Meta's
// side.

export type DeleteOrArchiveStatus = "DELETED" | "ARCHIVED";

export async function setObjectStatus(
  config: MetaClientConfig,
  objectId: string,
  status: DeleteOrArchiveStatus,
) {
  return graphPost<{ success: boolean }>(`/${objectId}`, config.accessToken, { status });
}

/** Just enough to confirm an id actually refers to the object the confirmation card showed. */
export async function getObjectName(
  config: Pick<MetaClientConfig, "accessToken">,
  objectId: string,
) {
  return graphGet<{ id: string; name?: string }>(`/${objectId}`, config.accessToken, {
    fields: "id,name",
  });
}

/**
 * The confirmation card's object_name/lifetime_spend come straight from the
 * model's own tool-call input (lib/metaWriteGate.ts's prepareDeleteOrArchive)
 * and are never otherwise checked against the object_id that actually gets
 * executed - a card can show the right name while object_id itself is stale,
 * mistyped, or points at a different object (e.g. a model mistranscribing an
 * 18-digit Meta id when restating it in a later turn). DELETED is permanent,
 * so this re-fetches the object by id and refuses to proceed if its real
 * name doesn't match what the user actually confirmed, rather than ever
 * sending the status change on an unverified id.
 */
export async function deleteOrArchiveVerifiedObject(
  config: MetaClientConfig,
  objectId: string,
  expectedName: string,
  status: DeleteOrArchiveStatus,
) {
  const current = await getObjectName(config, objectId);
  if (!current.name || current.name !== expectedName) {
    throw new MetaApiError(
      `Refusing to ${status === "DELETED" ? "delete" : "archive"} - the object now at this id is ` +
        `"${current.name ?? "unknown"}", not "${expectedName}". Look it up again (list_campaigns/list_ad_sets/` +
        "list_ads) and confirm with the user before retrying.",
    );
  }
  return setObjectStatus(config, objectId, status);
}

// --- launch_campaign: build a whole new campaign (campaign + ad set + ad) in one call ----

export type LaunchStep = "campaign" | "ad_set" | "creative" | "ad";

export interface LaunchCampaignBundleInput {
  campaign: { name: string; objective: CampaignObjective; specialAdCategories?: SpecialAdCategory[] };
  adSet: {
    name: string;
    optimizationGoal: OptimizationGoal;
    billingEvent?: "IMPRESSIONS" | "LINK_CLICKS";
    targeting: SimpleTargeting;
    dailyBudget?: number;
    lifetimeBudget?: number;
    /** ISO 8601. Required by Meta alongside lifetimeBudget. Always pre-computed - never derived here. */
    endTime?: string;
  };
  ad: {
    name: string;
    link: string;
    message: string;
    headline?: string;
    callToAction?: string;
    /** Use for an image ad. Exactly one of imageHash / videoId must be set. */
    imageHash?: string;
    /** Use for a video ad - the id returned by uploadAdVideo. */
    videoId?: string;
    /** Required alongside videoId - a still-frame thumbnail image hash (see lib/creativeSpec.ts's generateVideoThumbnail). */
    videoThumbnailImageHash?: string;
  };
  /** The connected Facebook Page to post the ad creative as. */
  pageId?: string;
  /** The Page's linked Instagram Business Account id, if any - see lib/adAccountAccess.ts's resolvePageInstagramIdentity. */
  instagramActorId?: string;
  /** Retry support (point 3 of the Dec 2026 bug fix): skip levels that already succeeded on a prior attempt. */
  existingCampaignId?: string;
  existingAdSetId?: string;
  existingCreativeId?: string;
}

export interface LaunchCampaignBundleResult {
  campaignId?: string;
  adSetId?: string;
  creativeId?: string;
  adId?: string;
  /** Set only when something failed - the step that failed. Absent means full success. */
  failedStep?: LaunchStep;
  /** Plain-enough message (Meta's own Graph API error text) - the caller is responsible for user-facing phrasing. */
  error?: string;
  /** True when a stored Instagram actor id was dropped because Meta rejected it as unusable for ads - see createAdCreative above. The ad still posted, Facebook-only. */
  instagramActorIdRejected?: boolean;
}

// Retry support (Dec 2026 bug fix, point 3): existingCampaignId/existingAdSetId come from a
// previous attempt's stored createdIds, which can go stale between attempts - e.g. the user
// (or something else touching the same test account) deletes the campaign via
// delete_or_archive_object or in Ads Manager before the launch is retried. Meta refuses to
// parent a new child object under a DELETED one with the same error a direct fetch of a
// deleted object gets (error_subcode 1815001, "Requesting for deleted objects is not supported
// in this endpoint") rather than a plain "not found". Recognize that specific case so the
// retry can fall back to creating a fresh parent instead of failing forever on a dead id.
function isDeletedParentError(error: unknown): boolean {
  return error instanceof MetaApiError && error.errorSubcode === 1815001;
}

/**
 * Performs the 3 Meta API calls a full campaign needs (campaign -> ad set,
 * using the returned campaign id -> ad, using the returned ad set id +
 * creative) in sequence, PAUSED throughout. Never throws for an ordinary API
 * failure partway through - returns which step failed and why instead, so
 * the caller (app/api/meta/confirm-action/route.ts) can report exactly what
 * succeeded and what didn't, and build a retry that only redoes the missing
 * step(s) using existingCampaignId / existingAdSetId / existingCreativeId
 * rather than silently abandoning a half-built campaign.
 */
export async function launchCampaignBundle(
  config: MetaClientConfig,
  input: LaunchCampaignBundleInput,
): Promise<LaunchCampaignBundleResult> {
  const errorMessage = (error: unknown) => (error instanceof MetaApiError ? error.message : String(error));

  const createFreshCampaign = () =>
    createCampaign(config, {
      name: input.campaign.name,
      objective: input.campaign.objective,
      status: "PAUSED",
      specialAdCategories: input.campaign.specialAdCategories,
    });

  const createAdSetUnder = (campaignId: string) =>
    createAdSet(config, {
      campaignId,
      name: input.adSet.name,
      optimizationGoal: input.adSet.optimizationGoal,
      billingEvent: input.adSet.billingEvent,
      targeting: input.adSet.targeting,
      status: "PAUSED",
      dailyBudget: input.adSet.dailyBudget,
      lifetimeBudget: input.adSet.lifetimeBudget,
      endTime: input.adSet.endTime,
    });

  let campaignId = input.existingCampaignId;
  if (!campaignId) {
    try {
      const result = await createFreshCampaign();
      campaignId = result.id;
    } catch (error) {
      return { failedStep: "campaign", error: errorMessage(error) };
    }
  }

  let adSetId = input.existingAdSetId;
  if (!adSetId) {
    try {
      const result = await createAdSetUnder(campaignId);
      adSetId = result.id;
    } catch (error) {
      if (input.existingCampaignId && isDeletedParentError(error)) {
        try {
          const freshCampaign = await createFreshCampaign();
          campaignId = freshCampaign.id;
          const result = await createAdSetUnder(campaignId);
          adSetId = result.id;
        } catch (retryError) {
          return { campaignId, failedStep: "ad_set", error: errorMessage(retryError) };
        }
      } else {
        return { campaignId, failedStep: "ad_set", error: errorMessage(error) };
      }
    }
  }

  let creativeId = input.existingCreativeId;
  let instagramActorIdRejected: boolean | undefined;
  if (!creativeId) {
    if (!input.pageId) {
      return {
        campaignId,
        adSetId,
        failedStep: "creative",
        error: "No Facebook Page is linked to this account yet, so an ad creative can't be posted.",
      };
    }
    try {
      const result = await createAdCreative(config, {
        pageId: input.pageId,
        instagramActorId: input.instagramActorId,
        link: input.ad.link,
        message: input.ad.message,
        headline: input.ad.headline,
        callToAction: input.ad.callToAction,
        imageHash: input.ad.imageHash,
        videoId: input.ad.videoId,
        videoThumbnailImageHash: input.ad.videoThumbnailImageHash,
      });
      creativeId = result.id;
      instagramActorIdRejected = result.instagramActorIdRejected;
    } catch (error) {
      return { campaignId, adSetId, failedStep: "creative", error: errorMessage(error) };
    }
  }

  const createAdUnder = (adSetId: string) =>
    createAd(config, {
      adSetId,
      name: input.ad.name,
      creativeId,
      status: "PAUSED",
    });

  try {
    const result = await createAdUnder(adSetId);
    return { campaignId, adSetId, creativeId, adId: result.id, instagramActorIdRejected };
  } catch (error) {
    // Same stale-parent fallback as the ad-set step above, one level down: adSetId here is
    // only `input.existingAdSetId` unchanged if the campaign-deleted fallback above didn't
    // already replace it with a fresh ad set - if it's still the original stored id and Meta
    // says it's gone, recreate the ad set (under whatever campaignId is now current) and
    // retry the ad under that instead of failing forever on a dead id.
    if (input.existingAdSetId && adSetId === input.existingAdSetId && isDeletedParentError(error)) {
      try {
        const freshAdSet = await createAdSetUnder(campaignId);
        adSetId = freshAdSet.id;
        const result = await createAdUnder(adSetId);
        return { campaignId, adSetId, creativeId, adId: result.id, instagramActorIdRejected };
      } catch (retryError) {
        return { campaignId, adSetId, creativeId, failedStep: "ad", error: errorMessage(retryError), instagramActorIdRejected };
      }
    }
    return { campaignId, adSetId, creativeId, failedStep: "ad", error: errorMessage(error), instagramActorIdRejected };
  }
}

// --- activate_campaign: turn an already-built, currently-paused campaign fully on ----
// The composite "go live later" counterpart to launch_campaign: that tool only ever
// creates PAUSED objects (see launchCampaignBundle above) and the one-time go-live path
// (lib/campaignLaunch.ts) only applies right at creation. Once a campaign is sitting
// paused, there was previously no way to turn it on again from chat - the model would
// tell the user to flip 3 separate toggles (campaign, ad set, ad - Meta only actually
// delivers an ad once all three are ACTIVE) by hand in Meta Ads Manager. This is that
// flip, done here instead.

export type ActivateStep = "campaign" | "ad_set" | "ad";

export interface ActivateCampaignBundleResult {
  campaignId: string;
  /** True once the campaign's own status is confirmed ACTIVE - either it already was, or this call just flipped it. */
  campaignActivated: boolean;
  /** Every non-deleted ad set id under this campaign, looked up fresh on this call. */
  adSetIds: string[];
  /** Which of adSetIds are now ACTIVE - including any that were already ACTIVE coming in. */
  activatedAdSetIds: string[];
  /** Every non-deleted ad id under this campaign, looked up fresh on this call. */
  adIds: string[];
  /** Which of adIds are now ACTIVE - including any that were already ACTIVE coming in. */
  activatedAdIds: string[];
  /** Set only when something failed - the level it failed at. Absent means full success (campaign + every ad set + every ad all ACTIVE). */
  failedStep?: ActivateStep;
  /** The specific ad set or ad id that failed to activate, when failedStep is "ad_set" or "ad". */
  failedObjectId?: string;
  /** Plain-enough message (Meta's own Graph API error text) - the caller is responsible for user-facing phrasing. */
  error?: string;
}

async function getCampaignStatus(config: Pick<MetaClientConfig, "accessToken">, campaignId: string): Promise<string | undefined> {
  const result = await graphGet<{ id: string; status?: string }>(`/${campaignId}`, config.accessToken, {
    fields: "id,status",
  });
  return result.status;
}

/**
 * Turns an existing campaign fully on: the campaign itself, then every ad
 * set under it, then every ad under those ad sets, in that order - campaign
 * first, matching the launch endpoint's own go-live sequencing
 * (lib/campaignLaunch.ts). Looks up the campaign's real current ad set(s)
 * and ad(s) fresh on every call rather than trusting anything the model
 * passed in, and checks each object's own current status before touching
 * it - something already ACTIVE (e.g. a retry after a previous attempt got
 * partway through) is left as-is rather than re-sent or treated as an
 * error. That same status check is what makes a retry after a partial
 * failure trivial: calling this again with the same campaignId just picks
 * up wherever it left off, with no separate resume parameters needed.
 *
 * Never throws for an ordinary API failure partway through - returns which
 * level failed and why instead, so the caller
 * (app/api/meta/confirm-action/route.ts) can report exactly what's on and
 * what isn't, and offer a retry. Whatever already succeeded is left exactly
 * as it is - this never tries to roll anything back to PAUSED.
 */
export async function activateCampaignBundle(
  config: MetaClientConfig,
  campaignId: string,
): Promise<ActivateCampaignBundleResult> {
  const errorMessage = (error: unknown) => (error instanceof MetaApiError ? error.message : String(error));

  let campaignStatus: string | undefined;
  try {
    campaignStatus = await getCampaignStatus(config, campaignId);
  } catch (error) {
    return {
      campaignId,
      campaignActivated: false,
      adSetIds: [],
      activatedAdSetIds: [],
      adIds: [],
      activatedAdIds: [],
      failedStep: "campaign",
      error: errorMessage(error),
    };
  }

  if (campaignStatus !== "ACTIVE") {
    try {
      await updateCampaign(config, campaignId, { status: "ACTIVE" });
    } catch (error) {
      return {
        campaignId,
        campaignActivated: false,
        adSetIds: [],
        activatedAdSetIds: [],
        adIds: [],
        activatedAdIds: [],
        failedStep: "campaign",
        error: errorMessage(error),
      };
    }
  }

  let adSets: Array<{ id: string; status?: string }>;
  try {
    const result = await listAdSets(config, { campaignId });
    adSets = result.data as Array<{ id: string; status?: string }>;
  } catch (error) {
    return {
      campaignId,
      campaignActivated: true,
      adSetIds: [],
      activatedAdSetIds: [],
      adIds: [],
      activatedAdIds: [],
      failedStep: "ad_set",
      error: errorMessage(error),
    };
  }
  const adSetIds = adSets.map((adSet) => adSet.id);
  const activatedAdSetIds: string[] = [];
  for (const adSet of adSets) {
    if (adSet.status === "ACTIVE") {
      activatedAdSetIds.push(adSet.id);
      continue;
    }
    try {
      await updateAdSet(config, adSet.id, { status: "ACTIVE" });
      activatedAdSetIds.push(adSet.id);
    } catch (error) {
      return {
        campaignId,
        campaignActivated: true,
        adSetIds,
        activatedAdSetIds,
        adIds: [],
        activatedAdIds: [],
        failedStep: "ad_set",
        failedObjectId: adSet.id,
        error: errorMessage(error),
      };
    }
  }

  let ads: Array<{ id: string; status?: string }>;
  try {
    const result = await listAds(config, { campaignId });
    // listAds's return type is narrowed by its own destination_url mapping (see listAds
    // above) in a way that loses the underlying Record<string, unknown> fields statically,
    // even though id/status are always actually present at runtime (AD_FIELDS includes
    // them) - route through unknown rather than assert a type TS can't verify overlaps.
    ads = result.data as unknown as Array<{ id: string; status?: string }>;
  } catch (error) {
    return {
      campaignId,
      campaignActivated: true,
      adSetIds,
      activatedAdSetIds,
      adIds: [],
      activatedAdIds: [],
      failedStep: "ad",
      error: errorMessage(error),
    };
  }
  const adIds = ads.map((ad) => ad.id);
  const activatedAdIds: string[] = [];
  for (const ad of ads) {
    if (ad.status === "ACTIVE") {
      activatedAdIds.push(ad.id);
      continue;
    }
    try {
      await updateAdStatus(config, ad.id, "ACTIVE");
      activatedAdIds.push(ad.id);
    } catch (error) {
      return {
        campaignId,
        campaignActivated: true,
        adSetIds,
        activatedAdSetIds,
        adIds,
        activatedAdIds,
        failedStep: "ad",
        failedObjectId: ad.id,
        error: errorMessage(error),
      };
    }
  }

  return { campaignId, campaignActivated: true, adSetIds, activatedAdSetIds, adIds, activatedAdIds };
}
