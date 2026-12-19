// activate_campaign's confirmation-card fields - the plain-language "turn
// this campaign fully on" review the user approves before any Meta write
// happens. Same convention as lib/launchCardFields.ts / lib/deleteCardFields.ts /
// lib/budgetMigration.ts: pure data shaping, no I/O, derived only from
// values the model actually looked up (never invented), so the card and
// whatever the chat said about the same proposal can't disagree.
//
// Unlike launch_campaign - which builds its own campaign/ad set/ad and so
// always knows the budget it's about to set - activate_campaign turns on
// something that already exists. The model has to look the real budget up
// first: either on the campaign itself (list_campaigns, if it was built
// with a campaign-level budget) or on its ad set (list_ad_sets - the usual
// case here, since launch_campaign always puts the budget on the ad set,
// never the campaign - see mcp-server/meta-client.ts's launchCampaignBundle).

export interface ActivateCampaignCardInput {
  campaignName: string;
  budgetType: "daily" | "lifetime";
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  budgetAmount: number;
}

export interface ActivateCampaignCardFields {
  campaignName: string;
  /** e.g. "$20.00/day" or "$500.00 total". */
  budgetLabel: string;
}

function formatMoney(minorUnits: number, currency?: string): string {
  const value = (minorUnits / 100).toFixed(2);
  return currency ? `$${value} ${currency}` : `$${value}`;
}

/**
 * Derives the activation confirmation card's fields directly from the
 * budget the model looked up - never a separate, independently-worded
 * description of the same amount.
 */
export function deriveActivateCampaignCardFields(
  input: ActivateCampaignCardInput,
  currency?: string,
): ActivateCampaignCardFields {
  const amount = formatMoney(input.budgetAmount, currency);
  return {
    campaignName: input.campaignName,
    budgetLabel: input.budgetType === "daily" ? `${amount}/day` : `${amount} total`,
  };
}
