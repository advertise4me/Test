"use client";

import { useState } from "react";
import type { SettingsResponse } from "@/lib/settingsTypes";
import ChoosePageModal from "@/components/dashboard/ChoosePageModal";
import SettingsCard from "./SettingsCard";

const SUPPORT_EMAIL = "admin@advertise4me.com";

// Which ad ACCOUNT a client sees is still assigned by the admin
// (AdAccountAssignment, Phase A) - not chosen or changed by the client, so
// there's no Reconnect/Switch/Disconnect for that here (those stay
// admin-only, on the /admin page, Phase B). The Facebook PAGE on that same
// row is now additionally self-service (Dec 2026 fix): this section shows
// it and lets the client claim/change it via the same picker the campaign
// widget's review card opens on its "no Page connected" error.
export default function ConnectedAccountSection({
  adAccountAssignment,
}: {
  adAccountAssignment: SettingsResponse["adAccountAssignment"];
}) {
  const [showPagePicker, setShowPagePicker] = useState(false);
  const [pageOverride, setPageOverride] = useState<{ pageName: string; instagramUsername: string | null } | null>(
    null,
  );

  if (!adAccountAssignment.assigned) {
    return (
      <SettingsCard title="Connected accounts">
        <p className="text-[14px]" style={{ color: "var(--db-text-secondary)" }}>
          No ad account assigned yet. Your account is being set up.
        </p>
        <p className="text-[12px]" style={{ color: "var(--db-text-secondary)" }}>
          Contact{" "}
          <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: "var(--db-accent)" }}>
            {SUPPORT_EMAIL}
          </a>{" "}
          with any questions.
        </p>
      </SettingsCard>
    );
  }

  const pageName = pageOverride?.pageName ?? adAccountAssignment.pageName;
  const instagramUsername = pageOverride?.instagramUsername ?? adAccountAssignment.instagramUsername;
  const hasPage = Boolean(pageName ?? adAccountAssignment.pageId);

  return (
    <SettingsCard title="Connected accounts">
      <div className="flex items-start gap-3">
        <span
          className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ background: "var(--db-success-text)" }}
          aria-label="Assigned"
        />
        <div className="min-w-0">
          <p className="text-[15px] font-medium" style={{ color: "var(--db-text-primary)" }}>
            {adAccountAssignment.adAccountName ?? adAccountAssignment.adAccountId}
          </p>
          <p className="text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
            {adAccountAssignment.adAccountId}
          </p>
        </div>
      </div>

      <div>
        <p className="text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
          Facebook Page: {hasPage ? pageName : "Not connected yet"}
          {instagramUsername ? ` · Instagram @${instagramUsername}` : ""}
        </p>
        <button
          type="button"
          onClick={() => setShowPagePicker(true)}
          className="mt-1 text-[12px] font-medium underline-offset-2 hover:underline"
          style={{ color: "var(--db-accent)" }}
        >
          {hasPage ? "Change Facebook Page" : "Choose Facebook Page"}
        </button>
      </div>

      <p className="text-[12px]" style={{ color: "var(--db-text-secondary)" }}>
        Your ad account is managed by Advertise4Me - contact{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: "var(--db-accent)" }}>
          {SUPPORT_EMAIL}
        </a>{" "}
        if this needs to change.
      </p>

      {showPagePicker && (
        <ChoosePageModal
          onClose={() => setShowPagePicker(false)}
          onAssigned={(page) => {
            setPageOverride({ pageName: page.pageName, instagramUsername: page.instagramUsername });
            setShowPagePicker(false);
          }}
        />
      )}
    </SettingsCard>
  );
}
