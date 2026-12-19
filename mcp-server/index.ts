// Local MCP server exposing the Meta Marketing API as tools.
//
// Built in-process and connected to the Next.js server via the MCP SDK's
// in-memory transport (see lib/mcp-client.ts) - never spawned as a child
// process. A runtime-constructed child_process path isn't visible to
// Next.js's build-time file tracing, so on Vercel the spawned file simply
// isn't in the deployed function bundle; serverless functions generally
// can't rely on spawning arbitrary child processes either. Running as plain
// JS objects in the same process sidesteps both problems entirely.
//
// The Meta access token and ad account id are passed in as a plain JS
// object (createMetaAdsMcpServer's argument), never as tool arguments, so
// Claude never sees the raw credential.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MetaApiError,
  activateCampaignBundle,
  createAd,
  createAdCreative,
  createAdSet,
  createCampaign,
  deleteOrArchiveVerifiedObject,
  getAdAccount,
  getInsights,
  launchCampaignBundle,
  listAdSets,
  listAds,
  listCampaigns,
  migrateCampaignBudgetToAdSets,
  normalizeAdAccountId,
  updateAdSet,
  updateAdStatus,
  updateCampaign,
  type ActiveOrPausedStatus,
  type CampaignObjective,
  type DeleteOrArchiveStatus,
  type InsightsLevel,
  type OptimizationGoal,
  type SpecialAdCategory,
} from "./meta-client";

export interface CreateMetaAdsMcpServerConfig {
  accessToken: string;
  adAccountId: string;
  /** Only needed by create_ad_creative. Not every connection has a linked Page yet. */
  pageId?: string | null;
  /** The Page's linked Instagram Business Account id, if any - see lib/adAccountAccess.ts's resolvePageInstagramIdentity. Absent is normal. */
  instagramActorId?: string | null;
}

/**
 * Builds the Meta ads MCP server, with the given account's credentials
 * closed over by every tool handler. Call this once per chat request (see
 * lib/mcp-client.ts) and connect the returned server to an in-memory
 * transport - never a real one, since the credentials are per-request.
 */
export function createMetaAdsMcpServer(params: CreateMetaAdsMcpServerConfig): McpServer {
  const { accessToken, adAccountId: rawAdAccountId } = params;
  if (!accessToken || !rawAdAccountId) {
    throw new Error("createMetaAdsMcpServer: accessToken and adAccountId are required");
  }
  const pageId = params.pageId ?? undefined;
  const instagramActorId = params.instagramActorId ?? undefined;

  const config = { accessToken, adAccountId: normalizeAdAccountId(rawAdAccountId) };

  const server = new McpServer({ name: "meta-ads-mcp", version: "0.1.0" });

  function toolResult(data: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
  }

  function toolError(error: unknown) {
    const message = error instanceof MetaApiError ? error.message : String(error);
    return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
  }

  server.registerTool(
    "get_ad_account",
    {
      title: "Get ad account details",
      description:
        "Get the connected Meta ad account's name, currency, timezone, and account status.",
      inputSchema: {},
    },
    async () => {
      try {
        return toolResult(await getAdAccount(config));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_campaigns",
    {
      title: "List campaigns",
      description:
        "List campaigns in the connected ad account, with id, name, status, objective, and budget.",
      inputSchema: {
        status_filter: z
          .array(z.enum(["ACTIVE", "PAUSED", "DELETED", "ARCHIVED"]))
          .optional()
          .describe("Only return campaigns whose effective status is one of these values."),
        limit: z.number().int().min(1).max(200).optional().describe("Max campaigns to return (default 50)."),
      },
    },
    async ({ status_filter, limit }) => {
      try {
        return toolResult(await listCampaigns(config, { statusFilter: status_filter, limit }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_ad_sets",
    {
      title: "List ad sets",
      description:
        "List ad sets, optionally scoped to one campaign. Returns id, name, status, budget, and optimization goal.",
      inputSchema: {
        campaign_id: z.string().optional().describe("If provided, only list ad sets in this campaign."),
        limit: z.number().int().min(1).max(200).optional().describe("Max ad sets to return (default 50)."),
      },
    },
    async ({ campaign_id, limit }) => {
      try {
        return toolResult(await listAdSets(config, { campaignId: campaign_id, limit }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_ads",
    {
      title: "List ads",
      description:
        "List ads, optionally scoped to one ad set or campaign. Returns id, name, status, the raw " +
        "creative data, and destination_url - the page the ad's creative links to (e.g. the homepage " +
        "vs. a specific product page), when Meta's API exposes one for that creative type. destination_url " +
        "is null when none could be determined.",
      inputSchema: {
        ad_set_id: z.string().optional().describe("If provided, only list ads in this ad set."),
        campaign_id: z
          .string()
          .optional()
          .describe("If provided (and ad_set_id is not), only list ads in this campaign."),
        limit: z.number().int().min(1).max(200).optional().describe("Max ads to return (default 50)."),
      },
    },
    async ({ ad_set_id, campaign_id, limit }) => {
      try {
        return toolResult(await listAds(config, { adSetId: ad_set_id, campaignId: campaign_id, limit }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_insights",
    {
      title: "Get performance insights",
      description:
        "Get performance metrics (spend, impressions, clicks, CTR, CPC, CPM, reach, frequency, conversions, and ROAS) " +
        "for the ad account or a specific campaign/ad set/ad, over a date range. " +
        "Use date_preset for common ranges, or since/until (YYYY-MM-DD) for a custom range.",
      inputSchema: {
        object_id: z
          .string()
          .optional()
          .describe("Campaign, ad set, or ad id to scope insights to. Defaults to the whole ad account."),
        level: z
          .enum(["account", "campaign", "adset", "ad"])
          .optional()
          .describe(
            "Aggregation level. Use 'campaign' when object_id is the ad account and you want one row per campaign, etc.",
          ),
        date_preset: z
          .enum([
            "today",
            "yesterday",
            "last_3d",
            "last_7d",
            "last_14d",
            "last_28d",
            "last_30d",
            "last_90d",
            "this_month",
            "last_month",
            "this_quarter",
            "maximum",
          ])
          .optional()
          .describe("Predefined date range. Ignored if since/until are both provided. Default: last_30d."),
        since: z.string().optional().describe("Custom range start date, YYYY-MM-DD."),
        until: z.string().optional().describe("Custom range end date, YYYY-MM-DD."),
        time_increment: z
          .string()
          .optional()
          .describe("Set to '1' to break results down by day, or a number of days per bucket."),
      },
    },
    async ({ object_id, level, date_preset, since, until, time_increment }) => {
      try {
        return toolResult(
          await getInsights(config, {
            objectId: object_id,
            level: level as InsightsLevel | undefined,
            datePreset: date_preset,
            since,
            until,
            timeIncrement: time_increment,
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const CAMPAIGN_OBJECTIVES: [CampaignObjective, ...CampaignObjective[]] = [
    "OUTCOME_APP_PROMOTION",
    "OUTCOME_AWARENESS",
    "OUTCOME_ENGAGEMENT",
    "OUTCOME_LEADS",
    "OUTCOME_SALES",
    "OUTCOME_TRAFFIC",
  ];

  const SPECIAL_AD_CATEGORIES: [SpecialAdCategory, ...SpecialAdCategory[]] = [
    "NONE",
    "HOUSING",
    "EMPLOYMENT",
    "CREDIT",
    "ISSUES_ELECTIONS_POLITICS",
    "ONLINE_GAMBLING_AND_GAMING",
  ];

  server.registerTool(
    "create_campaign",
    {
      title: "Create a campaign",
      description:
        "Create a new campaign in the connected ad account. The campaign is created PAUSED unless status is " +
        "explicitly set to ACTIVE. Setting status to ACTIVE can start spending real money immediately - only do " +
        "that after the user has explicitly confirmed the name, objective, and budget in this conversation. " +
        "Requires the connected access token to have the ads_management permission.",
      inputSchema: {
        name: z.string().min(1).describe("Campaign name."),
        objective: z.enum(CAMPAIGN_OBJECTIVES).describe("Campaign objective."),
        status: z
          .enum(["ACTIVE", "PAUSED"])
          .optional()
          .describe("Defaults to PAUSED. Only set ACTIVE after explicit user confirmation."),
        daily_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Daily budget in the ad account's currency minor unit (e.g. cents for USD). Omit if ad sets will set their own budgets.",
          ),
        lifetime_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Lifetime budget in the ad account's currency minor unit (e.g. cents for USD)."),
        special_ad_categories: z
          .array(z.enum(SPECIAL_AD_CATEGORIES))
          .optional()
          .describe("Meta's regulated ad categories that apply, if any. Defaults to none."),
      },
    },
    async ({ name, objective, status, daily_budget, lifetime_budget, special_ad_categories }) => {
      try {
        return toolResult(
          await createCampaign(config, {
            name,
            objective,
            status,
            dailyBudget: daily_budget,
            lifetimeBudget: lifetime_budget,
            specialAdCategories: special_ad_categories,
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const STATUS_VALUES: [ActiveOrPausedStatus, ...ActiveOrPausedStatus[]] = ["ACTIVE", "PAUSED"];

  server.registerTool(
    "update_campaign",
    {
      title: "Pause, resume, or change the budget of an existing campaign",
      description:
        "Edits an existing campaign's status and/or budget. Never creates a new campaign. Pausing is low-risk " +
        "and reversible; setting status to ACTIVE or changing a budget can change what the account spends, so " +
        "confirm the exact change (old value -> new value) with the user in this conversation before calling this.",
      inputSchema: {
        campaign_id: z.string().min(1).describe("The campaign to edit."),
        status: z.enum(STATUS_VALUES).optional().describe("Pause or resume the campaign."),
        daily_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("New daily budget in the ad account's currency minor unit (e.g. cents for USD)."),
        lifetime_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("New lifetime budget in the ad account's currency minor unit (e.g. cents for USD)."),
      },
    },
    async ({ campaign_id, status, daily_budget, lifetime_budget }) => {
      try {
        return toolResult(
          await updateCampaign(config, campaign_id, {
            status,
            dailyBudget: daily_budget,
            lifetimeBudget: lifetime_budget,
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "update_ad_set",
    {
      title: "Pause, resume, or change the budget of an existing ad set",
      description:
        "Edits an existing ad set's status and/or budget. Never creates a new ad set. Pausing is low-risk and " +
        "reversible; setting status to ACTIVE or changing a budget can change what the account spends, so confirm " +
        "the exact change (old value -> new value) with the user in this conversation before calling this.",
      inputSchema: {
        ad_set_id: z.string().min(1).describe("The ad set to edit."),
        status: z.enum(STATUS_VALUES).optional().describe("Pause or resume the ad set."),
        daily_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("New daily budget in the ad account's currency minor unit (e.g. cents for USD)."),
        lifetime_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("New lifetime budget in the ad account's currency minor unit (e.g. cents for USD)."),
      },
    },
    async ({ ad_set_id, status, daily_budget, lifetime_budget }) => {
      try {
        return toolResult(
          await updateAdSet(config, ad_set_id, {
            status,
            dailyBudget: daily_budget,
            lifetimeBudget: lifetime_budget,
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "update_ad_status",
    {
      title: "Pause or resume an existing ad",
      description:
        "Pauses or resumes a single existing ad. Never creates a new ad. Low-risk and reversible, but still " +
        "confirm which ad and the new status with the user in this conversation before calling this.",
      inputSchema: {
        ad_id: z.string().min(1).describe("The ad to pause or resume."),
        status: z.enum(STATUS_VALUES).describe("New status for the ad."),
      },
    },
    async ({ ad_id, status }) => {
      try {
        return toolResult(await updateAdStatus(config, ad_id, status));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const OPTIMIZATION_GOALS: [OptimizationGoal, ...OptimizationGoal[]] = [
    "LINK_CLICKS",
    "LANDING_PAGE_VIEWS",
    "IMPRESSIONS",
    "REACH",
    "LEAD_GENERATION",
    "CONVERSATIONS",
    "OFFSITE_CONVERSIONS",
    "THRUPLAY",
  ];

  const CALL_TO_ACTIONS = [
    "LEARN_MORE",
    "SHOP_NOW",
    "SIGN_UP",
    "BOOK_TRAVEL",
    "CONTACT_US",
    "CALL_NOW",
    "GET_QUOTE",
    "SUBSCRIBE",
    "DOWNLOAD",
    "WATCH_MORE",
    "SEND_MESSAGE",
    "GET_DIRECTIONS",
  ] as const;

  server.registerTool(
    "create_ad_set",
    {
      title: "Create an ad set (targeting + budget) under a campaign",
      description:
        "Creates a new ad set inside an existing campaign - this is where targeting (location, age, gender) and " +
        "(usually) the budget live. Always created PAUSED unless status is explicitly ACTIVE. Only set a budget " +
        "here if the campaign itself was created without one; Meta rejects a budget set on both. Placements are " +
        "deliberately left automatic (Facebook + Instagram) - do not try to restrict them unless asked. Interest " +
        "or behavior targeting (e.g. 'people interested in cooking') is not supported yet - only location, age, " +
        "and gender.",
      inputSchema: {
        campaign_id: z.string().min(1).describe("The campaign this ad set belongs to."),
        name: z.string().min(1).describe("Ad set name."),
        optimization_goal: z
          .enum(OPTIMIZATION_GOALS)
          .describe(
            "What Meta optimizes delivery for, e.g. LINK_CLICKS for traffic, OFFSITE_CONVERSIONS for sales, " +
              "LEAD_GENERATION for leads.",
          ),
        billing_event: z
          .enum(["IMPRESSIONS", "LINK_CLICKS"])
          .optional()
          .describe("Defaults to IMPRESSIONS."),
        countries: z
          .array(z.string().length(2))
          .optional()
          .describe("ISO country codes to target, e.g. ['US']."),
        custom_locations: z
          .array(
            z.object({
              latitude: z.number(),
              longitude: z.number(),
              radius: z.number().positive(),
              distance_unit: z.enum(["mile", "kilometer"]).optional(),
            }),
          )
          .optional()
          .describe("Radius-based locations, e.g. a city center + radius in miles."),
        age_min: z.number().int().min(13).max(65).optional(),
        age_max: z.number().int().min(13).max(65).optional(),
        genders: z
          .array(z.union([z.literal(1), z.literal(2)]))
          .optional()
          .describe("1 = male, 2 = female. Omit for all genders."),
        status: z.enum(["ACTIVE", "PAUSED"]).optional().describe("Defaults to PAUSED."),
        daily_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Only if the campaign has no budget of its own. Minor currency unit (cents for USD)."),
        lifetime_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Only if the campaign has no budget of its own. Minor currency unit (cents for USD)."),
        end_time: z
          .string()
          .optional()
          .describe("ISO 8601 end date/time. Required by Meta when lifetime_budget is set."),
      },
    },
    async ({
      campaign_id,
      name,
      optimization_goal,
      billing_event,
      countries,
      custom_locations,
      age_min,
      age_max,
      genders,
      status,
      daily_budget,
      lifetime_budget,
      end_time,
    }) => {
      try {
        return toolResult(
          await createAdSet(config, {
            campaignId: campaign_id,
            name,
            optimizationGoal: optimization_goal,
            billingEvent: billing_event,
            targeting: {
              countries,
              customLocations: custom_locations,
              ageMin: age_min,
              ageMax: age_max,
              genders,
            },
            status,
            dailyBudget: daily_budget,
            lifetimeBudget: lifetime_budget,
            endTime: end_time,
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "create_ad_creative",
    {
      title: "Create an ad creative from an uploaded image or video",
      description:
        "Creates the creative (image/video + copy + button) that an ad shows. Use the image_hash or video_id the " +
        "user got back when they uploaded a file in this conversation - never invent one. Provide exactly one of " +
        "image_hash or video_id, not both. Posts as the ad account's connected Facebook Page automatically.",
      inputSchema: {
        link: z
          .string()
          .url()
          .describe("Where the ad's button sends people - a product or booking page URL from the business's site."),
        message: z.string().min(1).describe("Primary text of the ad."),
        headline: z.string().optional().describe("Short headline."),
        call_to_action: z.enum(CALL_TO_ACTIONS).optional(),
        image_hash: z.string().optional().describe("From a prior image upload in this conversation."),
        video_id: z.string().optional().describe("From a prior video upload in this conversation."),
        video_thumbnail_image_hash: z
          .string()
          .optional()
          .describe("For a video ad: an uploaded image hash to use as the thumbnail."),
      },
    },
    async ({ link, message, headline, call_to_action, image_hash, video_id, video_thumbnail_image_hash }) => {
      if (!pageId) {
        return toolError(
          "No Facebook Page is linked to this account yet, so an ad creative can't be posted. " +
            "The user needs to link a Page on the connect page first.",
        );
      }
      if (image_hash && video_id) {
        return toolError("Provide only one of image_hash or video_id, not both.");
      }
      if (!image_hash && !video_id) {
        return toolError("Provide image_hash or video_id - ask the user to upload a file first if neither exists.");
      }
      try {
        return toolResult(
          await createAdCreative(config, {
            pageId,
            instagramActorId,
            link,
            message,
            headline,
            callToAction: call_to_action,
            imageHash: image_hash,
            videoId: video_id,
            videoThumbnailImageHash: video_thumbnail_image_hash,
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "create_ad",
    {
      title: "Create an ad from an ad set and a creative",
      description:
        "Creates a new ad, pairing an ad set with a creative made by create_ad_creative. Always created PAUSED " +
        "unless status is explicitly ACTIVE.",
      inputSchema: {
        ad_set_id: z.string().min(1).describe("The ad set this ad belongs to."),
        name: z.string().min(1).describe("Ad name."),
        creative_id: z.string().min(1).describe("The id returned by create_ad_creative."),
        status: z.enum(["ACTIVE", "PAUSED"]).optional().describe("Defaults to PAUSED."),
      },
    },
    async ({ ad_set_id, name, creative_id, status }) => {
      try {
        return toolResult(await createAd(config, { adSetId: ad_set_id, name, creativeId: creative_id, status }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "launch_campaign",
    {
      title: "Build and launch a complete new campaign (campaign + ad set + ad) in one call",
      description:
        "Builds a brand-new campaign end to end - the campaign, its ad set (targeting + budget), and one ad using " +
        "an already-uploaded image - as a single proposal with a single confirmation. Use this instead of calling " +
        "create_campaign, create_ad_set, create_ad_creative, and create_ad separately whenever the user wants a " +
        "new campaign built from scratch; keep those individual tools for editing something that already exists. " +
        "Everything is always created PAUSED - there is no status field, and nothing goes live through this tool. " +
        "For an ongoing budget with no planned end date, set daily_budget. For a fixed-length test ('$70 for 7 " +
        "days'), set total_budget (the whole amount) and duration_days instead - never set daily_budget then, and " +
        "never try to compute an end date yourself; it's computed automatically from today's real date. Use the " +
        "image_hash the user got back from a prior image upload in this conversation - never invent one.",
      inputSchema: {
        name: z.string().min(1).describe("Campaign name."),
        objective: z.enum(CAMPAIGN_OBJECTIVES).describe("Campaign objective."),
        special_ad_categories: z
          .array(z.enum(SPECIAL_AD_CATEGORIES))
          .optional()
          .describe("Meta's regulated ad categories that apply, if any. Defaults to none."),

        ad_set_name: z.string().min(1).describe("Ad set name."),
        optimization_goal: z
          .enum(OPTIMIZATION_GOALS)
          .describe(
            "What Meta optimizes delivery for, e.g. LINK_CLICKS for traffic, OFFSITE_CONVERSIONS for sales, " +
              "LEAD_GENERATION for leads.",
          ),
        billing_event: z.enum(["IMPRESSIONS", "LINK_CLICKS"]).optional().describe("Defaults to IMPRESSIONS."),
        countries: z.array(z.string().length(2)).optional().describe("ISO country codes to target, e.g. ['US']."),
        custom_locations: z
          .array(
            z.object({
              latitude: z.number(),
              longitude: z.number(),
              radius: z.number().positive(),
              distance_unit: z.enum(["mile", "kilometer"]).optional(),
            }),
          )
          .optional()
          .describe("Radius-based locations, e.g. a city center + radius in miles."),
        age_min: z.number().int().min(13).max(65).optional(),
        age_max: z.number().int().min(13).max(65).optional(),
        genders: z.array(z.union([z.literal(1), z.literal(2)])).optional().describe("1 = male, 2 = female. Omit for all genders."),

        daily_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Ongoing daily budget, in the ad account's currency minor unit (e.g. cents for USD). Use this for a " +
              "campaign with no planned end date - never combine with total_budget/duration_days.",
          ),
        total_budget: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Total budget for a fixed-length test, in the ad account's currency minor unit (e.g. cents for USD), " +
              "e.g. 7000 for $70. Must be set together with duration_days, never with daily_budget.",
          ),
        duration_days: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Exact number of days a fixed-length test should run, starting now. Pair with total_budget."),
        // The next two are computed server-side from total_budget + duration_days - the model should never set
        // them directly. Declared here only so the already-computed values survive round-tripping through the
        // confirmation flow (see lib/metaWriteGate.ts's prepareLaunchCampaign).
        lifetime_budget: z.number().int().positive().optional().describe("Computed automatically - do not set this."),
        end_time: z.string().optional().describe("Computed automatically - do not set this."),

        ad_name: z.string().min(1).describe("Ad name."),
        link: z
          .string()
          .url()
          .describe("Where the ad's button sends people - a product or booking page URL from the business's site."),
        message: z.string().min(1).describe("Primary text of the ad."),
        headline: z.string().optional().describe("Short headline."),
        call_to_action: z.enum(CALL_TO_ACTIONS).optional(),
        image_hash: z.string().min(1).describe("From a prior image upload in this conversation - never invent one."),

        // Retry-only fields, set internally when retrying just the missing step(s) of a prior partial failure -
        // never set by the model.
        existing_campaign_id: z.string().optional().describe("Internal retry use only - do not set this."),
        existing_ad_set_id: z.string().optional().describe("Internal retry use only - do not set this."),
        existing_creative_id: z.string().optional().describe("Internal retry use only - do not set this."),
      },
    },
    async (args) => {
      try {
        const result = await launchCampaignBundle(config, {
          campaign: {
            name: args.name,
            objective: args.objective,
            specialAdCategories: args.special_ad_categories,
          },
          adSet: {
            name: args.ad_set_name,
            optimizationGoal: args.optimization_goal,
            billingEvent: args.billing_event,
            targeting: {
              countries: args.countries,
              customLocations: args.custom_locations,
              ageMin: args.age_min,
              ageMax: args.age_max,
              genders: args.genders,
            },
            dailyBudget: args.daily_budget,
            lifetimeBudget: args.lifetime_budget,
            endTime: args.end_time,
          },
          ad: {
            name: args.ad_name,
            link: args.link,
            message: args.message,
            headline: args.headline,
            callToAction: args.call_to_action,
            imageHash: args.image_hash,
          },
          pageId,
          instagramActorId,
          existingCampaignId: args.existing_campaign_id,
          existingAdSetId: args.existing_ad_set_id,
          existingCreativeId: args.existing_creative_id,
        });
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "migrate_campaign_budget_to_ad_sets",
    {
      title: "Move an existing campaign's budget down to its ad sets",
      description:
        "Turns off an existing campaign's campaign-level budget and gives each of its ad sets its own budget " +
        "instead - never creates or deletes anything, and the total amount doesn't change, only where it lives. " +
        "Use this for an older campaign that was built with a budget at the campaign level (the pre-fix behavior, " +
        "or Meta's own 'Advantage campaign budget' default) and needs it moved to the ad-set level to match how " +
        "campaigns are built now. First call list_campaigns to get the campaign's real current budget " +
        "(current_budget_type/current_budget_amount) and list_ad_sets to get every ad set under it (ad_sets) - " +
        "never guess either. The actual per-ad-set split is computed automatically from those two things; never " +
        "set allocations yourself.",
      inputSchema: {
        campaign_id: z.string().min(1).describe("The campaign whose budget is moving to its ad sets."),
        campaign_name: z.string().min(1).describe("The campaign's real name, from list_campaigns."),
        current_budget_type: z
          .enum(["daily", "lifetime"])
          .describe("Whether the campaign's current budget (from list_campaigns) is a daily_budget or a lifetime_budget."),
        current_budget_amount: z
          .number()
          .int()
          .positive()
          .describe("The campaign's current daily_budget or lifetime_budget from list_campaigns, in the ad account's currency minor unit."),
        ad_sets: z
          .array(z.object({ ad_set_id: z.string().min(1), ad_set_name: z.string().min(1) }))
          .min(1)
          .describe("Every ad set under this campaign, from list_ad_sets - the budget is split across all of them."),
        // Computed automatically from the fields above by lib/budgetMigration.ts - the model should never set this.
        allocations: z
          .array(
            z.object({
              ad_set_id: z.string().min(1),
              daily_budget: z.number().int().positive().optional(),
              lifetime_budget: z.number().int().positive().optional(),
            }),
          )
          .optional()
          .describe("Computed automatically - do not set this."),
      },
    },
    async (args) => {
      if (!args.allocations || args.allocations.length === 0) {
        return toolError("allocations was not computed - this should never happen; do not set it yourself and retry.");
      }
      try {
        return toolResult(
          await migrateCampaignBudgetToAdSets(
            config,
            args.campaign_id,
            args.allocations.map((allocation) => ({
              adSetId: allocation.ad_set_id,
              dailyBudget: allocation.daily_budget,
              lifetimeBudget: allocation.lifetime_budget,
            })),
          ),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const DELETABLE_OBJECT_TYPES = ["campaign", "ad_set", "ad"] as const;
  const DELETE_OR_ARCHIVE_STATUSES: [DeleteOrArchiveStatus, ...DeleteOrArchiveStatus[]] = ["DELETED", "ARCHIVED"];

  server.registerTool(
    "delete_or_archive_object",
    {
      title: "Permanently delete or archive a campaign, ad set, or ad",
      description:
        "Removes a campaign, ad set, or ad - either by permanently deleting it (cannot be undone) or by " +
        "archiving it (reversible, keeps its reporting history). Which one happens is decided automatically from " +
        "whether it has spent any money - never ask the user to choose between deleting and archiving, and never " +
        "set meta_status yourself. First call get_insights for this object's lifetime spend (date_preset " +
        "'maximum') so the decision and the confirmation card can state the real figure; if insights can't be " +
        "read, omit lifetime_spend and it will be archived rather than deleted, to be safe. Deleting a campaign " +
        "cascades the same removal to every ad set and ad under it.",
      inputSchema: {
        object_type: z.enum(DELETABLE_OBJECT_TYPES).describe("What kind of object this is."),
        object_id: z.string().min(1).describe("The campaign, ad set, or ad id to remove."),
        object_name: z.string().min(1).describe("Its real name, from a prior list_campaigns/list_ad_sets/list_ads call - never invented."),
        lifetime_spend: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("Lifetime spend in the ad account's currency minor unit, from get_insights. Omit only if insights couldn't be read."),
        // Computed automatically from lifetime_spend by lib/deleteCardFields.ts - the model should never set this.
        meta_status: z
          .enum(DELETE_OR_ARCHIVE_STATUSES)
          .optional()
          .describe("Computed automatically - do not set this."),
      },
    },
    async ({ object_id, object_name, meta_status }) => {
      if (!meta_status) {
        return toolError("meta_status was not computed - this should never happen; do not set it yourself and retry.");
      }
      try {
        return toolResult(await deleteOrArchiveVerifiedObject(config, object_id, object_name, meta_status));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const BUDGET_TYPES = ["daily", "lifetime"] as const;

  server.registerTool(
    "activate_campaign",
    {
      title: "Turn an already-built, currently-paused campaign fully on",
      description:
        "Turns an existing campaign on: the campaign itself, every ad set under it, and every ad under those ad " +
        "sets - all three levels, since Meta only actually delivers an ad once all three are ACTIVE. This is " +
        "exactly the 3-toggle flip that used to require going into Meta Ads Manager by hand - do that here " +
        "instead whenever the user wants to turn on, go live with, or activate a campaign that's already sitting " +
        "paused. Starts real ad spend immediately, so this always goes through the same confirm-before-execute " +
        "flow as every other write action here - it never runs right away. First call list_campaigns to confirm " +
        "the campaign is currently paused and get its real name and budget, if set there; if the campaign itself " +
        "has no budget (the usual case for a campaign built through this app - its budget lives on the ad set " +
        "instead), call list_ad_sets for that campaign and use its ad set's budget. Already-ACTIVE levels (e.g. " +
        "retrying after a previous attempt partly succeeded) are left exactly as they are, never re-sent or " +
        "treated as an error.",
      inputSchema: {
        campaign_id: z.string().min(1).describe("The campaign to turn on."),
        campaign_name: z.string().min(1).describe("Its real name, from list_campaigns - never invented."),
        budget_type: z
          .enum(BUDGET_TYPES)
          .describe("Whether the budget below is a daily_budget or a lifetime_budget."),
        budget_amount: z
          .number()
          .int()
          .positive()
          .describe(
            "The real current daily_budget or lifetime_budget, in the ad account's currency minor unit - from " +
              "list_campaigns if the campaign has its own budget, otherwise from its ad set via list_ad_sets.",
          ),
        // Internal retry marker, set only by app/api/meta/confirm-action/route.ts when creating a
        // retry after a partial failure - never set by the model.
        retry_of_activation_failure: z.boolean().optional().describe("Internal retry use only - do not set this."),
      },
    },
    async ({ campaign_id }) => {
      try {
        return toolResult(await activateCampaignBundle(config, campaign_id));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}
