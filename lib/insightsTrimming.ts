// Truncates get_insights tool results before they're fed back to Claude in
// app/api/chat/route.ts's tool loop (docs/CAMPAIGN_WIDGET_SPEC.md, Phase 7).
// A raw Meta insights response can carry dozens of fields per row and,
// broken down by day/campaign/ad set, hundreds of rows - most of which
// nothing in this app ever reads. Pure function (parses/re-serializes the
// JSON text the MCP tool call already returned - no network, no Claude
// call), so it's unit-testable on its own.

// Every field this app actually reads off an insights row:
// - date_start/date_stop, campaign_name/adset_name/ad_name: row identity -
//   Claude needs these to say *which* campaign/ad/day a number belongs to.
// - spend, impressions, reach, frequency, clicks, inline_link_clicks, ctr,
//   cpc, cpm: named explicitly in app/api/chat/route.ts's system prompt
//   ("spend, impressions, clicks, CTR, CPC, CPM, reach, frequency,
//   conversions, and ROAS").
// - actions, action_values: the raw [{action_type, value}] lists "conversions"
//   above is drawn from (see lib/kpiConfig.ts's aggregateInsights, used by
//   the dashboard's own AI Summary tab).
// - purchase_roas: Meta's own pre-computed ROAS figure.
// Dropped: cost_per_action_type and cpp - not referenced anywhere in the
// system prompt or lib/kpiConfig.ts, so chat never needs them to answer.
const KEPT_INSIGHTS_FIELDS = [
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
  "actions",
  "action_values",
  "purchase_roas",
];

// Same default-cap precedent as list_campaigns/list_ad_sets/list_ads' own
// `limit` parameter (mcp-server/index.ts: default 50, max 200).
export const MAX_INSIGHTS_ROWS = 50;

interface InsightsPayload {
  data?: unknown;
  [key: string]: unknown;
}

/**
 * Drops unused fields from each row and caps the row count, noting how many
 * rows (if any) were omitted so Claude - and transitively the user, via its
 * answer - isn't misled into thinking it saw the complete result. Returns
 * the input unchanged if it isn't a JSON object with a `data` array (e.g. an
 * `Error: ...` string from a failed tool call).
 */
export function trimInsightsResult(rawText: string, maxRows: number = MAX_INSIGHTS_ROWS): string {
  let parsed: InsightsPayload;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return rawText;
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.data)) return rawText;

  const rows = parsed.data as Array<Record<string, unknown>>;
  const totalRows = rows.length;
  const kept = rows.slice(0, maxRows).map((row) => {
    const trimmedRow: Record<string, unknown> = {};
    for (const field of KEPT_INSIGHTS_FIELDS) {
      if (field in row) trimmedRow[field] = row[field];
    }
    return trimmedRow;
  });

  const result: Record<string, unknown> = { data: kept };
  const omitted = totalRows - kept.length;
  if (omitted > 0) {
    result.omitted_rows = omitted;
    result.note =
      `${omitted} additional row(s) beyond the ${kept.length} shown were omitted from this result to save space - ` +
      "this is not the complete result set. Say so if you report a total based on it, or ask for a narrower " +
      "date range/level instead of assuming these rows are everything.";
  }
  return JSON.stringify(result, null, 2);
}
