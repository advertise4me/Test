import { describe, expect, it } from "vitest";
import { trimInsightsResult, MAX_INSIGHTS_ROWS } from "../insightsTrimming";

function row(i: number) {
  return {
    date_start: "2026-12-01",
    date_stop: "2026-12-01",
    campaign_name: `Campaign ${i}`,
    spend: "10.5",
    impressions: "1000",
    reach: "900",
    frequency: "1.1",
    clicks: "50",
    inline_link_clicks: "40",
    ctr: "5.0",
    cpc: "0.21",
    cpm: "10.5",
    cpp: "11.0", // unused - should be dropped
    cost_per_action_type: [{ action_type: "lead", value: "2.5" }], // unused - should be dropped
    actions: [{ action_type: "lead", value: "3" }],
    action_values: [{ action_type: "lead", value: "90" }],
    purchase_roas: [{ action_type: "omni_purchase", value: "2.3" }],
  };
}

describe("trimInsightsResult", () => {
  it("passes through non-JSON text (e.g. an error string) unchanged", () => {
    expect(trimInsightsResult("Error: insights could not be read")).toBe("Error: insights could not be read");
  });

  it("passes through JSON without a data array unchanged", () => {
    const text = JSON.stringify({ something: "else" });
    expect(trimInsightsResult(text)).toBe(text);
  });

  it("drops fields nothing in the app reads, keeping the ones chat/kpiConfig use", () => {
    const text = JSON.stringify({ data: [row(0)] });
    const trimmed = JSON.parse(trimInsightsResult(text));
    const keptRow = trimmed.data[0];
    expect(keptRow).toHaveProperty("spend");
    expect(keptRow).toHaveProperty("ctr");
    expect(keptRow).toHaveProperty("actions");
    expect(keptRow).toHaveProperty("purchase_roas");
    expect(keptRow).not.toHaveProperty("cpp");
    expect(keptRow).not.toHaveProperty("cost_per_action_type");
  });

  it("does not add an omitted-rows note when everything fits", () => {
    const text = JSON.stringify({ data: [row(0), row(1)] });
    const trimmed = JSON.parse(trimInsightsResult(text, 50));
    expect(trimmed.data).toHaveLength(2);
    expect(trimmed.omitted_rows).toBeUndefined();
  });

  it("caps row count and notes how many were omitted, without misleading about the total", () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(i));
    const text = JSON.stringify({ data: rows });
    const trimmed = JSON.parse(trimInsightsResult(text, MAX_INSIGHTS_ROWS));
    expect(trimmed.data).toHaveLength(MAX_INSIGHTS_ROWS);
    expect(trimmed.omitted_rows).toBe(120 - MAX_INSIGHTS_ROWS);
    expect(trimmed.note).toContain(String(120 - MAX_INSIGHTS_ROWS));
  });

  it("respects a custom row cap", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i));
    const text = JSON.stringify({ data: rows });
    const trimmed = JSON.parse(trimInsightsResult(text, 3));
    expect(trimmed.data).toHaveLength(3);
    expect(trimmed.omitted_rows).toBe(7);
  });
});
