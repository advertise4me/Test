"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Paperclip, Plus, Send } from "lucide-react";
import { parseAssistantContent, parseUploadConfirmedBlock } from "@/lib/parseAssistantContent";
import { AUTO_SUMMARY_PROMPT } from "@/lib/autoSummary";
import { dashboardIconStrokeWidth, dashboardType } from "@/lib/theme/dashboard";
import StepsWidget from "@/components/StepsWidget";
import AssistantMarkdown from "@/components/AssistantMarkdown";
import LoadingIndicator from "@/components/LoadingIndicator";
import ConfirmActionCard, { type ActionResolution } from "@/components/ConfirmActionCard";
import CreativeUploadCard, { type UploadResolution } from "@/components/CreativeUploadCard";
import NoAccountAssignedCard from "@/components/dashboard/NoAccountAssignedCard";
import CampaignWidget from "@/components/CampaignWidget";

interface ChatTurn {
  // "system" turns are client-generated follow-ups (e.g. confirming a
  // creative image upload) - rendered as a distinct inline marker rather
  // than a user chat bubble. See the matching ChatTurn type in
  // app/api/chat/route.ts.
  role: "user" | "assistant" | "system";
  content: string;
}

interface SessionStatus {
  loggedIn: boolean;
  assigned: boolean;
  adAccountId?: string;
  accountName?: string;
}

export default function ChatPage() {
  return (
    <Suspense fallback={null}>
      <ChatPageInner />
    </Suspense>
  );
}

// useSearchParams() (read below to seed a ?prefill= message) requires a
// Suspense boundary - the wrapper above provides it.
function ChatPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [history, setHistory] = useState<ChatTurn[]>([]);
  // Seeded once from a ?prefill= param (e.g. tapping a recommendation on the
  // AI Summary tab) - read via the lazy initializer so this only happens on
  // the very first render, not sent automatically; the user still has to
  // hit Send.
  const [input, setInput] = useState(() => searchParams.get("prefill") ?? "");
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoOpeningSent, setAutoOpeningSent] = useState(false);
  const [actionResolutions, setActionResolutions] = useState<Record<string, ActionResolution>>({});
  // Keyed by message index - which turns' CreativeUploadCard (if any) has
  // already been resolved, so a page re-render doesn't show it as pending
  // again and so the input stays blocked until it's done.
  const [uploadResolutions, setUploadResolutions] = useState<Record<number, UploadResolution>>({});
  // Keyed by message index - which turns' inline CampaignWidget (shown for a
  // ```campaign_form block, see lib/parseAssistantContent.ts) has been
  // closed, so re-rendering history after a later turn doesn't pop it back
  // open.
  const [campaignWidgetClosed, setCampaignWidgetClosed] = useState<Record<number, boolean>>({});
  // image_hash -> a blob: URL for this browser session, so any ConfirmActionCard
  // or ```upload_confirmed marker referencing that hash can show a thumbnail.
  const [imageHashPreviews, setImageHashPreviews] = useState<Record<string, string>>({});
  // True while the inline new-campaign widget placeholder is shown - either
  // from the header button (no /api/chat call at all) or because the
  // server's keyword intent-shortcut returned { widget: "new_campaign" }
  // for a typed message (see app/api/chat/route.ts). Kept outside `history`
  // on purpose: it never round-trips through the server and never reaches
  // Claude as conversation content.
  const [widgetOpen, setWidgetOpen] = useState(false);
  const autoOpeningTriggeredRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/session")
      .then((res) => res.json())
      .then((data: SessionStatus) => {
        if (!data.loggedIn) {
          router.replace("/login");
          return;
        }
        setStatus(data);
      })
      .catch(() => router.replace("/login"));
  }, [router]);

  // Strips the ?prefill= param from the URL once it's been read into
  // `input` above, so a refresh doesn't re-seed it.
  useEffect(() => {
    if (searchParams.get("prefill")) router.replace("/chat");
  }, [searchParams, router]);

  // Fire the opening account summary automatically the moment a fresh,
  // empty conversation loads - the user shouldn't have to type or click
  // anything to get it. Only ever fires once per page load.
  useEffect(() => {
    if (!status?.assigned || history.length > 0 || autoOpeningTriggeredRef.current) return;
    autoOpeningTriggeredRef.current = true;
    setAutoOpeningSent(true);
    sendMessage(AUTO_SUMMARY_PROMPT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history, sending, uploading, widgetOpen]);

  async function sendMessage(messageOverride?: string, roleOverride: "user" | "system" = "user") {
    const message = (messageOverride ?? input).trim();
    if (!message || sending) return;

    setSending(true);
    setError(null);
    // Only clear the visible input box when the message actually came from
    // it - the internal auto-opening summary (sent via messageOverride)
    // shouldn't wipe out a prefilled message (e.g. from the AI Summary tab)
    // that's waiting for the user to send.
    if (messageOverride === undefined) setInput("");
    setHistory((prev) => [...prev, { role: roleOverride, content: message }]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, history, role: roleOverride }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Something went wrong.");
        setHistory((prev) => prev.slice(0, -1));
        return;
      }
      if (data.widget === "new_campaign") {
        // The keyword intent-shortcut fired server-side - no MCP spawn, no
        // Claude call happened. Keep the just-sent user bubble and open the
        // same inline widget placeholder the header button opens.
        setWidgetOpen(true);
        return;
      }
      setHistory(data.history as ChatTurn[]);
    } catch {
      setError("Network error - please try again.");
      setHistory((prev) => prev.slice(0, -1));
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    sendMessage();
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;

    setUploading(true);
    setError(null);
    let confirmationMessage: string | undefined;
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/media/upload", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not upload this file.");
        return;
      }
      const kindLabel = data.kind === "video" ? "video" : "image";
      const refLabel = data.kind === "video" ? "video_id" : "image_hash";
      confirmationMessage = `Uploaded a ${kindLabel} file "${data.filename}". Meta ${refLabel} reference: ${data.ref}`;
    } catch {
      setError("Network error - please try again.");
    } finally {
      setUploading(false);
    }

    // Send the confirmation through the same sendMessage() entry point a
    // normal typed message uses, so the assistant actually gets a turn and
    // responds right away - previously this only pushed the confirmation
    // into `history` and the model never saw it until the user's next real
    // send. Fired after the `finally` above (not awaited inside the upload's
    // own try/catch) so the "Uploading…" bubble clears before the
    // thinking indicator for this turn appears, instead of both showing at
    // once.
    if (confirmationMessage) {
      await sendMessage(confirmationMessage, "user");
    }
  }

  function handleActionResolved(id: string, resolution: ActionResolution) {
    setActionResolutions((prev) => ({ ...prev, [id]: resolution }));
  }

  // CampaignWidget.tsx's onLaunched - a successful POST /api/campaigns/launch
  // (Phase 6) never goes through Claude, so there's no real assistant turn to
  // append it to; this appends a plain "assistant"-role message instead,
  // which renders exactly like a normal reply (parseAssistantContent finds
  // no fenced blocks in it, just prose) without ever claiming Claude said it.
  function handleCampaignLaunched(message: string) {
    setHistory((prev) => [...prev, { role: "assistant", content: message }]);
  }

  // Called when CreativeUploadCard (shown for a request_creative_upload tool
  // call - see the ```request_upload block parsed below) finishes an
  // upload. Remembers a thumbnail for this image_hash for the rest of the
  // session, then sends the ```upload_confirmed follow-up the model is
  // waiting for (see the system prompt in app/api/chat/route.ts).
  function handleUploadResolved(turnIndex: number, resolution: UploadResolution) {
    setUploadResolutions((prev) => ({ ...prev, [turnIndex]: resolution }));
    setImageHashPreviews((prev) => ({ ...prev, [resolution.imageHash]: resolution.previewUrl }));
    const content =
      `I uploaded an image for the ad creative.\n\n` +
      "```upload_confirmed\n" +
      JSON.stringify({ filename: resolution.filename, imageHash: resolution.imageHash }) +
      "\n```";
    sendMessage(content, "system");
  }

  // While the latest assistant turn has a write action awaiting
  // confirmation, block further sending - the user can still read/scroll,
  // but must resolve it (Confirm or Cancel) in the card first. Same idea for
  // an unresolved image upload request.
  const lastTurn = history[history.length - 1];
  const lastParsed = lastTurn?.role === "assistant" ? parseAssistantContent(lastTurn.content) : undefined;
  const hasUnresolvedAction = (lastParsed?.confirmActions ?? []).some((a) => !actionResolutions[a.id]);

  // The index of the most recent assistant turn that proposed any review
  // card. The server discards an older turn's pending action(s) the moment a
  // newer one is proposed (see app/api/chat/route.ts's
  // supersedePendingActionsForUser) - any earlier turn's still-unresolved
  // card is therefore stale and must render as superseded, not as a live,
  // clickable form that would just fail with "expired or already handled".
  let latestActionTurnIndex = -1;
  history.forEach((turn, i) => {
    if (turn.role === "assistant" && (parseAssistantContent(turn.content).confirmActions?.length ?? 0) > 0) {
      latestActionTurnIndex = i;
    }
  });
  const hasUnresolvedUpload = Boolean(lastParsed?.requestUpload) && !uploadResolutions[history.length - 1];
  const inputDisabled = sending || uploading || hasUnresolvedAction || hasUnresolvedUpload;

  if (status === null) return null;

  if (!status.assigned) {
    return (
      <main className="flex min-h-full flex-1 items-center justify-center px-[var(--db-gutter)] py-16">
        <NoAccountAssignedCard />
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-full w-full max-w-3xl flex-1 flex-col">
      <header
        className="sticky top-0 z-10 flex items-center justify-between px-[var(--db-gutter)] py-4"
        style={{ background: "var(--db-bg)", borderBottom: "var(--db-border-width) solid var(--db-border)" }}
      >
        <div>
          <h1 className={dashboardType.cardTitle} style={{ color: "var(--db-text-primary)" }}>
            Recommendations
          </h1>
          <p className="text-[12px]" style={{ color: "var(--db-text-secondary)" }}>
            {status.accountName ?? status.adAccountId}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setWidgetOpen(true)}
          className="flex shrink-0 items-center gap-1 rounded-[var(--db-radius-pill)] px-3 py-1.5 text-xs font-medium text-white"
          style={{ background: "var(--db-accent)" }}
        >
          <Plus size={14} strokeWidth={dashboardIconStrokeWidth} />
          New campaign
        </button>
      </header>

      <div className="flex-1 space-y-4 px-[var(--db-gutter)] py-4">
        {history.length === 0 && (
          <div
            className="rounded-[var(--db-radius-card)] p-[var(--db-card-padding)] text-sm"
            style={{
              border: "var(--db-border-width) dashed var(--db-border)",
              color: "var(--db-text-secondary)",
            }}
          >
            Ask things like &ldquo;How did spend and ROAS trend over the last 30 days?&rdquo; or
            &ldquo;Build me a new ad for my spring sale&rdquo; - attach an image or video with the
            paperclip button when asked.
          </div>
        )}
        {history.map((turn, i) => {
          if (turn.role === "user") {
            // The opening summary's trigger message is an internal prompt,
            // not something the user actually typed - don't show it as a
            // chat bubble.
            if (i === 0 && autoOpeningSent && turn.content === AUTO_SUMMARY_PROMPT) {
              return null;
            }
            return (
              <div key={i} className="flex justify-end">
                <div
                  className="max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm text-white"
                  style={{ background: "var(--db-accent)" }}
                >
                  {turn.content}
                </div>
              </div>
            );
          }

          if (turn.role === "system") {
            // A client-generated follow-up (e.g. the upload_confirmed
            // message CreativeUploadCard sends) - shown as a small centered
            // marker, never a right-aligned user bubble, so it reads as a
            // distinct event rather than something the user typed.
            const confirmed = parseUploadConfirmedBlock(turn.content);
            const previewUrl = confirmed ? imageHashPreviews[confirmed.imageHash] : undefined;
            return (
              <div key={i} className="flex justify-center">
                <div
                  className="flex items-center gap-2 rounded-[var(--db-radius-pill)] px-3 py-1.5 text-xs"
                  style={{ background: "var(--db-surface-2)", color: "var(--db-text-secondary)" }}
                >
                  {previewUrl && (
                    // eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset
                    <img src={previewUrl} alt="" className="h-6 w-6 rounded object-cover" />
                  )}
                  <span>📎 Uploaded {confirmed?.filename ?? "image"}</span>
                </div>
              </div>
            );
          }

          const parsed = parseAssistantContent(turn.content);
          const isLastTurn = i === history.length - 1;

          return (
            <div key={i} className="flex justify-start">
              <div className="max-w-[85%] space-y-2">
                <div
                  className="rounded-2xl px-4 py-2"
                  style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-border)" }}
                >
                  <AssistantMarkdown content={parsed.text} />
                </div>
                {parsed.steps && <StepsWidget spec={parsed.steps} />}
                {parsed.confirmActions?.map((action) => (
                  <ConfirmActionCard
                    key={action.id}
                    action={action}
                    resolution={actionResolutions[action.id]}
                    onResolve={handleActionResolved}
                    previewUrl={action.imageHash ? imageHashPreviews[action.imageHash] : undefined}
                    superseded={i < latestActionTurnIndex}
                  />
                ))}
                {parsed.requestUpload && (
                  <CreativeUploadCard
                    resolution={uploadResolutions[i]}
                    onResolve={(resolution) => handleUploadResolved(i, resolution)}
                  />
                )}
                {parsed.campaignForm && !campaignWidgetClosed[i] && (
                  <CampaignWidget
                    initialData={parsed.campaignForm}
                    onClose={() => setCampaignWidgetClosed((prev) => ({ ...prev, [i]: true }))}
                    onLaunched={(message) => {
                      handleCampaignLaunched(message);
                      setCampaignWidgetClosed((prev) => ({ ...prev, [i]: true }));
                    }}
                  />
                )}
                {isLastTurn &&
                  !sending &&
                  !hasUnresolvedAction &&
                  !hasUnresolvedUpload &&
                  parsed.suggestions &&
                  parsed.suggestions.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {parsed.suggestions.map((suggestion, j) => (
                        <button
                          key={j}
                          type="button"
                          onClick={() => sendMessage(suggestion)}
                          className="rounded-[var(--db-radius-pill)] px-3 py-1 text-xs"
                          style={{
                            border: "var(--db-border-width) solid var(--db-border)",
                            color: "var(--db-text-primary)",
                          }}
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  )}
              </div>
            </div>
          );
        })}
        {uploading && (
          <div className="flex justify-end">
            <div
              className="max-w-[85%] rounded-2xl px-4 py-2 text-sm text-white"
              style={{ background: "var(--db-accent-strong)" }}
            >
              Uploading…
            </div>
          </div>
        )}
        {sending && (
          <div className="flex justify-start">
            <div
              className="max-w-[85%] rounded-2xl px-4 py-2 text-sm"
              style={{
                background: "var(--db-surface)",
                border: "var(--db-border-width) solid var(--db-border)",
                color: "var(--db-text-secondary)",
              }}
            >
              <LoadingIndicator />
            </div>
          </div>
        )}
        {widgetOpen && (
          <CampaignWidget
            onClose={() => setWidgetOpen(false)}
            onLaunched={(message) => {
              handleCampaignLaunched(message);
              setWidgetOpen(false);
            }}
          />
        )}
        <div ref={bottomRef} />
      </div>

      <div
        className="sticky bottom-0 z-10 px-[var(--db-gutter)] pt-3"
        style={{ background: "var(--db-bg)", paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}
      >
        {error && (
          <p className="mb-2 text-sm" style={{ color: "var(--db-danger-text)" }}>
            {error}
          </p>
        )}
        {hasUnresolvedAction && (
          <p className="mb-2 text-xs" style={{ color: "var(--db-warning-text)" }}>
            Confirm or cancel the pending action above to keep chatting.
          </p>
        )}
        {hasUnresolvedUpload && (
          <p className="mb-2 text-xs" style={{ color: "var(--db-warning-text)" }}>
            Upload an image above to keep chatting.
          </p>
        )}

        <form onSubmit={handleFormSubmit} className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*"
            onChange={handleFileSelected}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={inputDisabled}
            title="Attach an image or video"
            className="flex shrink-0 items-center justify-center rounded-full p-2.5 disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-secondary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            <Paperclip size={18} strokeWidth={dashboardIconStrokeWidth} />
          </button>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={inputDisabled}
            placeholder="Ask about campaigns, spend, CTR, ROAS..."
            className="flex-1 rounded-[var(--db-radius-pill)] px-4 py-2.5 text-sm focus:outline-none disabled:opacity-50"
            style={{
              background: "var(--db-surface)",
              border: "var(--db-border-width) solid var(--db-border)",
              color: "var(--db-text-primary)",
            }}
          />
          <button
            type="submit"
            disabled={inputDisabled || !input.trim()}
            aria-label="Send"
            className="flex shrink-0 items-center justify-center rounded-full p-2.5 text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            <Send size={18} strokeWidth={dashboardIconStrokeWidth} />
          </button>
        </form>
      </div>
    </main>
  );
}
