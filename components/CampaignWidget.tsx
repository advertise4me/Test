"use client";

import { X } from "lucide-react";
import { dashboardIconStrokeWidth } from "@/lib/theme/dashboard";

// Phase 1 placeholder only - proves the "New campaign" button opens an
// inline widget with zero /api/chat call and zero MCP spawn. The real
// 5-step guided widget (goal, location, budget, creative, review) is built
// in a later phase; see AGENTS.md task notes / the new-campaign-widget spec.
export default function CampaignWidget({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="rounded-[var(--db-radius-card)] p-[var(--db-card-padding)] text-sm"
      style={{ border: "var(--db-border-width) solid var(--db-border)", background: "var(--db-surface)" }}
    >
      <div className="flex items-center justify-between">
        <p className="font-medium" style={{ color: "var(--db-text-primary)" }}>
          New campaign
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-full p-1"
          style={{ color: "var(--db-text-secondary)" }}
        >
          <X size={16} strokeWidth={dashboardIconStrokeWidth} />
        </button>
      </div>
      <p className="mt-1" style={{ color: "var(--db-text-secondary)" }}>
        Campaign widget coming soon - this card will guide you through goal, location, budget, and creative in a
        few quick taps, with nothing created until you review and confirm.
      </p>
    </div>
  );
}
