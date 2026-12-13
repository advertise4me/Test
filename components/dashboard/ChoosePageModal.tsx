"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { dashboardIconStrokeWidth } from "@/lib/theme/dashboard";

interface AvailablePage {
  id: string;
  name: string;
}

interface PagesResponse {
  currentPageId: string | null;
  currentPageName: string | null;
  availablePages: AvailablePage[];
}

interface AssignedPage {
  pageId: string;
  pageName: string;
  instagramUsername: string | null;
}

/**
 * Self-service "Choose Facebook Page" picker (new-campaign-widget spec gap
 * fix, Dec 2026): lets the current user claim one of the Pages the shared
 * Meta System User token can see, reusing GET /api/meta/pages (itself a
 * thin wrapper over mcp-server/meta-client.ts's listPages - the same call
 * the admin assignment page already makes, never duplicated here) and
 * POST /api/meta/pages/assign. Used both from the campaign-widget review
 * card's "no Page connected" error (components/CampaignWidget.tsx) and from
 * Settings > Connected accounts (ConnectedAccountSection.tsx) for changing
 * it later - same modal, different trigger.
 */
export default function ChoosePageModal({
  onClose,
  onAssigned,
}: {
  onClose: () => void;
  onAssigned: (page: AssignedPage) => void;
}) {
  const [data, setData] = useState<PagesResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/meta/pages")
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Could not load Facebook Pages.");
        return body as PagesResponse;
      })
      .then((body) => {
        if (!cancelled) setData(body);
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleChoose(pageId: string, pageName: string) {
    setAssigning(pageId);
    setAssignError(null);
    try {
      const res = await fetch("/api/meta/pages/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not connect that Page.");
      onAssigned({
        pageId: body.pageId ?? pageId,
        pageName: body.pageName ?? pageName,
        instagramUsername: body.instagramUsername ?? null,
      });
    } catch (err) {
      setAssignError((err as Error).message);
    } finally {
      setAssigning(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      role="dialog"
      aria-modal="true"
      aria-label="Choose Facebook Page"
    >
      <div
        className="w-full max-w-sm rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-border)" }}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold" style={{ color: "var(--db-text-primary)" }}>
            Choose Facebook Page
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ color: "var(--db-text-secondary)" }}>
            <X size={18} strokeWidth={dashboardIconStrokeWidth} />
          </button>
        </div>

        <p className="mt-2 text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
          Pick the Facebook Page ads should post as. This only lists Pages Advertise4Me&apos;s Meta connection can already
          see that aren&apos;t connected to another account yet.
        </p>

        <div className="mt-4 max-h-64 space-y-1.5 overflow-y-auto">
          {loadError && (
            <p className="text-[13px]" style={{ color: "var(--db-danger-text)" }}>
              {loadError}
            </p>
          )}
          {!loadError && !data && (
            <p className="text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
              Loading…
            </p>
          )}
          {data && data.availablePages.length === 0 && (
            <p className="text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
              No unclaimed Facebook Pages are visible right now - contact support to get one connected.
            </p>
          )}
          {data?.availablePages.map((page) => (
            <button
              key={page.id}
              type="button"
              disabled={assigning !== null}
              onClick={() => handleChoose(page.id, page.name)}
              className="flex w-full items-center justify-between rounded-[var(--db-radius-pill)] px-3 py-2.5 text-left text-[14px] disabled:opacity-50"
              style={{ background: "var(--db-surface-2)", color: "var(--db-text-primary)" }}
            >
              <span className="truncate">{page.name}</span>
              <span className="shrink-0 text-[12px]" style={{ color: "var(--db-accent)" }}>
                {assigning === page.id ? "Connecting…" : "Choose"}
              </span>
            </button>
          ))}
        </div>

        {assignError && (
          <p className="mt-3 text-[13px]" style={{ color: "var(--db-danger-text)" }}>
            {assignError}
          </p>
        )}
      </div>
    </div>
  );
}
