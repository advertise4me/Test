"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { AlertTriangle, CheckCircle2, ChevronLeft, FileText, Globe, ImageUp, MessageCircle, Phone, X } from "lucide-react";
import { dashboardIconStrokeWidth } from "@/lib/theme/dashboard";
import ChoosePageModal from "@/components/dashboard/ChoosePageModal";
import {
  CAMPAIGN_GOALS,
  getBudgetSuggestions,
  getCampaignGoalPreset,
  isCampaignGoal,
  type BudgetSuggestion,
  type CampaignDraftTemplate,
  type CampaignGoal,
} from "@/lib/campaignPresets";
import type { CampaignFormSpec } from "@/lib/parseAssistantContent";
import {
  LOCATION_GRANULARITIES,
  isLocationSelectionComplete,
  type GeoKey,
  type LocationGeoSuggestion,
  type LocationGranularity,
} from "@/lib/locationTargeting";
import {
  classifyCreativeSpec,
  convertImageToJpeg,
  detectMediaFormat,
  detectMediaKind,
  generateVideoThumbnail,
  isConvertibleFormat,
  readImageDimensions,
  readVideoMetadata,
  type MediaKind,
  type SpecStatus,
} from "@/lib/creativeSpec";

// The real 5-step guided widget (new-campaign-widget spec, section 3): Goal,
// Where, Budget, Creative+copy, Review. Step 5's "Create" buttons call the
// real launch endpoint (Phase 6, POST /api/campaigns/launch -
// lib/campaignLaunch.ts) - never Claude/chat, a plain server-side call
// straight into mcp-server/meta-client.ts.
//
// Step 3's budget chips and step 4's ad copy are now drafted by one cheap
// Claude call each (Phase 4, POST /api/campaigns/draft - see
// lib/draftCopy.ts) - called once reaching the Budget step, and again with
// the chosen creative once an image is picked so the copy matches it. Both
// calls fall back to the deterministic rule-based chips/template from
// lib/campaignPresets.ts if the draft call fails or is slow, so the widget
// never blocks on it.

// Stable per in-progress widget instance - generated once (lazily) and
// persisted to sessionStorage so a page refresh or re-render mid-flow keeps
// using the same id rather than ever risking two campaigns for one Review-
// step submission (see lib/campaignLaunch.ts's idempotency check, keyed on
// this value). Cleared once a launch actually completes, so the next
// brand-new campaign gets its own fresh id.
const LAUNCH_ID_STORAGE_KEY = "campaign-widget-launch-id";

function readOrCreateLaunchId(): string {
  try {
    const existing = sessionStorage.getItem(LAUNCH_ID_STORAGE_KEY);
    if (existing) return existing;
  } catch {
    // sessionStorage unavailable (private mode, etc.) - fall through to a
    // fresh, in-memory-only id; it just won't survive a refresh.
  }
  const id = crypto.randomUUID();
  try {
    sessionStorage.setItem(LAUNCH_ID_STORAGE_KEY, id);
  } catch {
    // Best-effort only.
  }
  return id;
}

function clearStoredLaunchId(): void {
  try {
    sessionStorage.removeItem(LAUNCH_ID_STORAGE_KEY);
  } catch {
    // Best-effort only.
  }
}

// Meta's other two basic placement shapes (new-campaign-widget spec,
// Creative step) - 1:1 (square, Feed) stays the single required upload
// (form.mediaRef/mediaKind/mediaPreviewUrl above); these two are optional
// add-ons, image-only (no extra formats for a video creative), each
// independently removable. See handleAdditionalImageFile/clearAdditionalImage below.
type AdditionalFormatKey = "fourFive" | "nineSixteen";

interface AdditionalImageSlot {
  ref: string;
  previewUrl: string;
  specStatus: SpecStatus;
  specWarnings: string[];
}

const ADDITIONAL_FORMATS: { key: AdditionalFormatKey; label: string }[] = [
  { key: "fourFive", label: "4:5 Portrait" },
  { key: "nineSixteen", label: "9:16 Vertical" },
];

interface LaunchSuccess {
  campaignId?: string;
  adSetId?: string;
  adId?: string;
  live?: boolean;
  adsManagerUrl?: string;
  /** Set only when the launch succeeded but with a caveat worth flagging - e.g. a linked Instagram account turned out to be unusable for ads, so the ad is Facebook-only (see app/api/campaigns/launch/route.ts). Never set on an actual failure. */
  note?: string;
}

/** The one short assistant-style chat message a successful launch appends - see onLaunched below. */
function buildLaunchMessage(result: LaunchSuccess): string {
  const statusLabel = result.live ? "Live - spending now" : "Paused - not spending yet";
  const idsLine = `Campaign id: ${result.campaignId ?? "—"} · Ad set id: ${result.adSetId ?? "—"} · Ad id: ${result.adId ?? "—"}`;
  const link = result.adsManagerUrl ? `\n\n[View in Ads Manager](${result.adsManagerUrl})` : "";
  const note = result.note ? `\n\n${result.note}` : "";
  return `Your campaign is ready. Status: **${statusLabel}**.\n\n${idsLine}${link}${note}`;
}

interface LaunchError {
  message: string;
  /** True when something was already created and a same-step retry can pick up where it left off (lib/campaignLaunch.ts resumes from the stored createdIds either way - this only changes the button label/framing). */
  retryable: boolean;
  /** Set when the server's error has a known actionable fix - see lib/pageAssignmentGate.ts's PAGE_NOT_ASSIGNED_CODE. */
  code?: string;
}

const PAGE_NOT_ASSIGNED_CODE = "page_not_assigned";

const GOAL_ICONS: Record<CampaignGoal, typeof Phone> = {
  calls: Phone,
  leads: FileText,
  website: Globe,
  messages: MessageCircle,
};

const STEP_LABELS = ["Goal", "Where", "Budget", "Creative", "Review"];
const RADIUS_CHIPS = [5, 10, 15, 25, 50];

/** Plain-language place name for the chosen granularity - naming/display only (new-campaign-widget spec, Phase 8). Targeting itself comes from lib/locationTargeting.ts's buildLocationTargeting. */
function locationPlaceName(form: Pick<CampaignFormData, "locationGranularity" | "locationCountry" | "locationRegion" | "locationCity">): string {
  switch (form.locationGranularity) {
    case "country":
      return form.locationCountry?.name ?? "";
    case "state":
      return form.locationRegion?.name ?? "";
    case "city":
      return form.locationCity?.name ?? "";
    case "open":
      return form.locationCountry?.name ?? "";
  }
}

/** The Review step's plain-language description of where the campaign will run. */
function describeLocation(form: Pick<CampaignFormData, "locationGranularity" | "locationCountry" | "locationRegion" | "locationCity" | "radiusMiles">): string {
  const place = locationPlaceName(form);
  if (!place) return "your area";
  if (form.locationGranularity === "city") return `${place} (within ${form.radiusMiles} miles)`;
  if (form.locationGranularity === "open") return `all of ${place}`;
  return place;
}

const SPEC_BADGE: Record<SpecStatus, { label: string; bg: string; text: string }> = {
  good: { label: "Good", bg: "var(--db-success-bg)", text: "var(--db-success-text)" },
  limited: { label: "Will run, with limits", bg: "var(--db-warning-bg)", text: "var(--db-warning-text)" },
  blocked: { label: "Blocked", bg: "var(--db-danger-bg)", text: "var(--db-danger-text)" },
};

interface BusinessProfileDefaults {
  businessName: string | null;
  websiteUrl: string | null;
  phone: string | null;
  city: string | null;
  category: string | null;
  radiusMiles: number | null;
  defaultDailyBudgetCents: number | null;
  lastCampaignDefaults: Record<string, unknown> | null;
  /** One Meta location-search lookup of `city`, cached server-side (new-campaign-widget spec, Phase 8) - pre-fills all four Where-step granularities at once. */
  geoSuggestion: LocationGeoSuggestion | null;
}

/** One /api/geo/search result - see that route and lib/metaGeoSearch.ts. */
interface GeoSearchResult {
  key: string;
  name: string;
  context: string;
  /** Only populated for a city-type result - the same one-lookup data BusinessProfile's own geoSuggestion carries. */
  country?: GeoKey | null;
  region?: GeoKey | null;
}

const GRANULARITY_TO_SEARCH_TYPE: Record<Exclude<LocationGranularity, "open">, "country" | "region" | "city"> = {
  country: "country",
  state: "region",
  city: "city",
};

interface CampaignFormData {
  goal: CampaignGoal | null;
  locationGranularity: LocationGranularity;
  locationCountry: GeoKey | null;
  locationRegion: GeoKey | null;
  locationCity: GeoKey | null;
  /** Only meaningful for "city" granularity - Meta's per-city radius targeting. */
  radiusMiles: number;
  dailyBudget: number;
  /** Image hash or video id, whichever the upload returned. */
  mediaKind: MediaKind | null;
  mediaRef: string | null;
  /** Transient local blob: preview - the image itself, or the generated thumbnail for a video. */
  mediaPreviewUrl: string | null;
  /** Image hash of the auto-generated thumbnail, carried along for whenever Phase 6's launch endpoint builds a video_data creative - Meta requires one there. */
  videoThumbnailHash: string | null;
  headline: string;
  primaryText: string;
  /**
   * Where the ad actually links to - every goal's ad currently sends this as
   * its `link` (lib/campaignLaunchPayload.ts's buildLaunchBundleInput), and
   * the launch route hard-rejects a missing one, so it has to be shown and
   * editable before Review, not silently pulled from BusinessProfile.websiteUrl.
   */
  destinationUrl: string;
}

export default function CampaignWidget({
  onClose,
  onLaunched,
  initialData,
}: {
  onClose: () => void;
  /**
   * Called once, right after a successful launch (POST /api/campaigns/launch
   * returns status "complete") - message is the one short assistant-style
   * line to append to the chat history (see components used for "system"-role
   * turns in app/(dashboard)/chat/page.tsx; this uses the plain "assistant"
   * role instead, since it reads as a normal reply, just not one Claude
   * generated). The caller is responsible for both appending it and closing
   * this widget - this component never touches chat history itself.
   */
  onLaunched?: (message: string) => void;
  /** Whatever the assistant already gathered before handing off - see the ```campaign_form fence in app/api/chat/route.ts's system prompt. Takes priority over any BusinessProfile/lastCampaignDefaults value for the same field. */
  initialData?: CampaignFormSpec;
}) {
  const [step, setStep] = useState(0);
  const [category, setCategory] = useState<string | null>(null);
  const [form, setForm] = useState<CampaignFormData>({
    goal: initialData?.goal ?? null,
    locationGranularity: "city",
    locationCountry: null,
    locationRegion: null,
    locationCity: null,
    radiusMiles: initialData?.radiusMiles ?? 10,
    dailyBudget: initialData?.dailyBudget ?? 20,
    mediaKind: null,
    mediaRef: null,
    mediaPreviewUrl: null,
    videoThumbnailHash: null,
    headline: "",
    primaryText: "",
    destinationUrl: "",
  });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [specStatus, setSpecStatus] = useState<SpecStatus | null>(null);
  const [specWarnings, setSpecWarnings] = useState<string[]>([]);
  // The optional 4:5/9:16 extra image uploads - see ADDITIONAL_FORMATS above.
  const [additionalImages, setAdditionalImages] = useState<Record<AdditionalFormatKey, AdditionalImageSlot | null>>({
    fourFive: null,
    nineSixteen: null,
  });
  const [additionalUploading, setAdditionalUploading] = useState<AdditionalFormatKey | null>(null);
  const [additionalUploadError, setAdditionalUploadError] = useState<Record<AdditionalFormatKey, string | null>>({
    fourFive: null,
    nineSixteen: null,
  });
  const fourFiveFileInputRef = useRef<HTMLInputElement>(null);
  const nineSixteenFileInputRef = useRef<HTMLInputElement>(null);
  const additionalFileInputRefs: Record<AdditionalFormatKey, RefObject<HTMLInputElement | null>> = {
    fourFive: fourFiveFileInputRef,
    nineSixteen: nineSixteenFileInputRef,
  };
  const [goLiveChecked, setGoLiveChecked] = useState(false);
  const [launchId] = useState(readOrCreateLaunchId);
  // Which button's request is in flight, if any - also doubles as the retry
  // target (a retry re-sends the same goLive intent the failed attempt had).
  const [launching, setLaunching] = useState<"paused" | "live" | null>(null);
  const [launchError, setLaunchError] = useState<LaunchError | null>(null);
  const [showPagePicker, setShowPagePicker] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Live testing found that dropping a file onto the upload box "didn't
  // work": preventDefault was already in place on both onDragOver and
  // onDrop (verified a real OS-level drop fires handleCreativeFile just
  // fine), but the box gave zero visual feedback while a file was being
  // dragged over it, so a user had no way to tell the drag had registered
  // and assumed it was broken. This tracks whether a drag is currently over
  // the box, purely to show that feedback.
  const [creativeDragActive, setCreativeDragActive] = useState(false);

  // Where step (Phase 8): free-text box backing whichever granularity is
  // selected, its live autocomplete results, and a debounce handle - see
  // handleLocationQueryChange/searchLocations/pickLocationResult below.
  const [locationQuery, setLocationQuery] = useState(initialData?.city ?? "");
  const [locationResults, setLocationResults] = useState<GeoSearchResult[]>([]);
  const [locationSearching, setLocationSearching] = useState(false);
  const locationDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // AI-drafted budgets + copy (Phase 4). draftBudgets stays null until the
  // first /api/campaigns/draft response lands, so the Budget step shows the
  // plain rule-based chips (getBudgetSuggestions) until then or if it never
  // resolves. draftExtras holds fields the draft returns but this widget
  // doesn't yet have dedicated inputs for.
  const [draftBudgets, setDraftBudgets] = useState<BudgetSuggestion[] | null>(null);
  const [draftExtras, setDraftExtras] = useState<{ cta: string; audienceNote: string } | null>(null);
  const draftFetchedRef = useRef(false);
  // Tracks the last AI-suggested headline/body so a second draft call (once
  // a creative is picked) can refresh them without clobbering anything the
  // user has since typed themselves.
  const lastAiHeadlineRef = useRef("");
  const lastAiPrimaryTextRef = useRef("");

  async function requestDraft(goal: CampaignGoal, imageFile?: File) {
    try {
      const body = new FormData();
      body.append("goal", goal);
      if (imageFile) body.append("image", imageFile);
      const res = await fetch("/api/campaigns/draft", { method: "POST", body });
      if (!res.ok) return;
      const data = (await res.json()) as CampaignDraftTemplate;
      if (!Array.isArray(data.budgets) || typeof data.primaryText !== "string") return;

      setDraftBudgets(data.budgets);
      setDraftExtras({ cta: data.cta, audienceNote: data.audienceNote });
      setForm((f) => ({
        ...f,
        headline: f.headline === "" || f.headline === lastAiHeadlineRef.current ? data.headline : f.headline,
        primaryText:
          f.primaryText === "" || f.primaryText === lastAiPrimaryTextRef.current ? data.primaryText : f.primaryText,
      }));
      lastAiHeadlineRef.current = data.headline;
      lastAiPrimaryTextRef.current = data.primaryText;
    } catch {
      // Network error - keep whatever chips/copy are already showing.
    }
  }

  // Fires once, the first time the widget reaches the Budget step.
  useEffect(() => {
    if (step === 2 && form.goal && !draftFetchedRef.current) {
      draftFetchedRef.current = true;
      void requestDraft(form.goal);
    }
  }, [step, form.goal]);

  // Pre-fill from BusinessProfile + lastCampaignDefaults, but only for
  // fields initialData didn't already supply - initialData is what the user
  // just told Claude in this conversation, so it always wins.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/business-profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BusinessProfileDefaults | null) => {
        if (cancelled || !data) return;
        setCategory(data.category);
        const last = data.lastCampaignDefaults ?? {};
        const lastGoal = last.goal;
        const lastDailyBudget = typeof last.dailyBudget === "number" ? last.dailyBudget : undefined;

        setForm((prev) => ({
          ...prev,
          goal: initialData?.goal ?? (isCampaignGoal(lastGoal) ? lastGoal : prev.goal),
          dailyBudget:
            initialData?.dailyBudget ??
            lastDailyBudget ??
            (data.defaultDailyBudgetCents != null ? data.defaultDailyBudgetCents / 100 : prev.dailyBudget),
          // Only seed it if the user hasn't already typed something - a
          // same-mount double-fire of this effect (e.g. React strict mode)
          // must never clobber an edit the user already made.
          destinationUrl: prev.destinationUrl === "" ? data.websiteUrl ?? "" : prev.destinationUrl,
        }));

        // The Where step's one-lookup pre-fill (new-campaign-widget spec,
        // Phase 8) - only when initialData.city didn't already seed its own
        // resolution above (that one wins, same priority order as every
        // other field here).
        if (!initialData?.city && data.geoSuggestion) {
          const suggestion = data.geoSuggestion;
          setForm((prev) => ({ ...prev, locationCountry: suggestion.country, locationRegion: suggestion.region, locationCity: suggestion.city }));
          setLocationQuery(suggestion.city?.name ?? suggestion.region?.name ?? suggestion.country?.name ?? "");
        }
      })
      .catch(() => {
        // No profile yet (e.g. a brand-new user) - the hardcoded fallbacks above stand.
      });
    return () => {
      cancelled = true;
    };
    // Runs once on mount only - initialData is this widget instance's fixed seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // initialData.city (section 1's chat handoff - e.g. "build me a campaign
  // in Tampa") takes priority over BusinessProfile's own cached suggestion
  // above, but it's just a free-text hint, not a resolved Meta geo key -
  // resolve it once, the same way, so it can actually drive targeting.
  useEffect(() => {
    if (!initialData?.city) return;
    let cancelled = false;
    fetch(`/api/geo/search?type=city&q=${encodeURIComponent(initialData.city)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { results?: GeoSearchResult[] } | null) => {
        if (cancelled || !data) return;
        const best = data.results?.[0];
        if (!best) return;
        setForm((f) => ({
          ...f,
          locationCity: { key: best.key, name: best.name },
          locationCountry: best.country ?? f.locationCountry,
          locationRegion: best.region ?? f.locationRegion,
        }));
        setLocationQuery(best.name);
      })
      .catch(() => {
        // No resolved key - the free-text hint stays in the box, but the user has to pick a match before Next enables.
      });
    return () => {
      cancelled = true;
    };
    // Runs once on mount only - initialData is this widget instance's fixed seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Shared by the Where step's autocomplete box and the pre-fill resolution above. */
  async function searchLocations(type: "country" | "region" | "city", query: string) {
    if (query.trim().length < 2) {
      setLocationResults([]);
      return;
    }
    setLocationSearching(true);
    try {
      const res = await fetch(`/api/geo/search?type=${type}&q=${encodeURIComponent(query)}`);
      const data = res.ok ? await res.json() : null;
      setLocationResults(Array.isArray(data?.results) ? data.results : []);
    } catch {
      setLocationResults([]);
    } finally {
      setLocationSearching(false);
    }
  }

  /** The Where step's granularity chips - switches which field is shown/required without losing whatever's already resolved for the other granularities. */
  function setLocationGranularity(granularity: LocationGranularity) {
    setLocationResults([]);
    setForm((f) => {
      const next = { ...f, locationGranularity: granularity };
      setLocationQuery(locationPlaceName(next));
      return next;
    });
  }

  /** Typing invalidates whatever was previously resolved for this granularity - only picking a suggestion below produces a real geo key. */
  function handleLocationQueryChange(value: string) {
    setLocationQuery(value);
    setForm((f) => ({
      ...f,
      locationCountry: f.locationGranularity === "country" ? null : f.locationCountry,
      locationRegion: f.locationGranularity === "state" ? null : f.locationRegion,
      locationCity: f.locationGranularity === "city" ? null : f.locationCity,
    }));
    if (locationDebounceRef.current) clearTimeout(locationDebounceRef.current);
    if (form.locationGranularity === "open") return;
    const type = GRANULARITY_TO_SEARCH_TYPE[form.locationGranularity];
    locationDebounceRef.current = setTimeout(() => void searchLocations(type, value), 300);
  }

  function pickLocationResult(result: GeoSearchResult) {
    setLocationResults([]);
    setLocationQuery(result.name);
    setForm((f) => {
      if (f.locationGranularity === "country") return { ...f, locationCountry: { key: result.key, name: result.name } };
      if (f.locationGranularity === "state") return { ...f, locationRegion: { key: result.key, name: result.name } };
      // City results carry their own country/region (one Meta lookup resolves all three - same idea as the automatic BusinessProfile suggestion), so picking a city keeps the other granularities consistent too.
      return {
        ...f,
        locationCity: { key: result.key, name: result.name },
        locationCountry: result.country ?? f.locationCountry,
        locationRegion: result.region ?? f.locationRegion,
      };
    });
  }

  // Creative spec check (new-campaign-widget spec, Phase 5): classifies the
  // file the moment it's picked, before any upload happens, so a Blocked
  // file is rejected locally with a plain-language fix instead of wasting a
  // round trip. Good/Limited files proceed to upload, carrying the badge the
  // widget shows in this step and in Review. Videos additionally get an
  // auto-generated thumbnail uploaded alongside them, since Meta requires
  // one for a video_data creative.
  async function handleCreativeFile(file: File) {
    setUploadError(null);
    setSpecStatus(null);
    setSpecWarnings([]);

    const kind = detectMediaKind(file);
    if (kind === "unsupported") {
      setUploadError("Please choose an image (JPG, PNG) or video (MP4, MOV) file.");
      return;
    }

    let workingFile = file;
    let format = detectMediaFormat(file, kind);

    if (kind === "image" && isConvertibleFormat(format)) {
      setUploading(true);
      try {
        workingFile = await convertImageToJpeg(file);
        format = "jpeg";
      } catch {
        setUploading(false);
        setUploadError(
          `${format.toUpperCase()} files can't be converted automatically in this browser - export this image as a JPG and upload that instead.`,
        );
        return;
      }
    }

    let width: number;
    let height: number;
    let durationSeconds: number | undefined;
    let hasAudio: boolean | undefined;
    try {
      if (kind === "image") {
        const dims = await readImageDimensions(workingFile);
        width = dims.width;
        height = dims.height;
      } else {
        const meta = await readVideoMetadata(workingFile);
        width = meta.width;
        height = meta.height;
        durationSeconds = meta.durationSeconds;
        hasAudio = meta.hasAudio;
      }
    } catch (err) {
      setUploading(false);
      setUploadError((err as Error).message);
      return;
    }

    const spec = classifyCreativeSpec({
      kind,
      format,
      width,
      height,
      fileSizeBytes: workingFile.size,
      durationSeconds,
      hasAudio,
    });
    if (spec.status === "blocked") {
      setUploading(false);
      setUploadError(spec.warnings[0]);
      return;
    }
    setSpecStatus(spec.status);
    setSpecWarnings(spec.warnings);

    setUploading(true);
    try {
      let thumbnailHash: string | null = null;
      let previewUrl: string | null = null;

      if (kind === "video") {
        let thumbBlob: Blob;
        try {
          thumbBlob = await generateVideoThumbnail(workingFile);
        } catch (err) {
          setUploadError((err as Error).message);
          return;
        }
        const thumbForm = new FormData();
        thumbForm.append("file", new File([thumbBlob], "thumbnail.jpg", { type: "image/jpeg" }));
        const thumbRes = await fetch("/api/media/upload", { method: "POST", body: thumbForm });
        const thumbData = await thumbRes.json();
        if (!thumbRes.ok || thumbData.kind !== "image") {
          setUploadError("Could not generate a thumbnail for this video - try a different file.");
          return;
        }
        thumbnailHash = thumbData.ref as string;
        previewUrl = URL.createObjectURL(thumbBlob);
      } else {
        previewUrl = URL.createObjectURL(workingFile);
      }

      const formData = new FormData();
      formData.append("file", workingFile);
      if (kind === "video") {
        formData.append("width", String(width));
        formData.append("height", String(height));
        if (durationSeconds != null) formData.append("durationSeconds", String(durationSeconds));
        if (hasAudio != null) formData.append("hasAudio", String(hasAudio));
      }
      const res = await fetch("/api/media/upload", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) {
        setUploadError(data.error || "Could not upload this file.");
        return;
      }
      if (data.kind !== kind) {
        setUploadError("That didn't come back as expected - try a different file.");
        return;
      }

      setForm((f) => ({
        ...f,
        mediaKind: kind,
        mediaRef: data.ref as string,
        mediaPreviewUrl: previewUrl,
        videoThumbnailHash: thumbnailHash,
      }));
      // Re-draft the copy to match the chosen creative (one vision-capable
      // call) - image only, video creatives are out of scope for the draft
      // endpoint (new-campaign-widget spec, Phase 4).
      if (kind === "image" && form.goal) void requestDraft(form.goal, workingFile);
    } catch {
      setUploadError("Network error - please try again.");
    } finally {
      setUploading(false);
    }
  }

  function clearCreative() {
    if (form.mediaPreviewUrl) URL.revokeObjectURL(form.mediaPreviewUrl);
    setForm((f) => ({ ...f, mediaKind: null, mediaRef: null, mediaPreviewUrl: null, videoThumbnailHash: null }));
    setSpecStatus(null);
    setSpecWarnings([]);
  }

  /**
   * One of the two optional 4:5/9:16 extra formats (new-campaign-widget
   * spec, Creative step - real user feedback: "It recommends to add another
   * format, but doesn't have the option to add it"). Image-only - unlike
   * the primary upload above, there's no video_data equivalent here. Each
   * slot gets its own spec-check badge from the same classifyCreativeSpec
   * used for the primary image, and is independently removable
   * (clearAdditionalImage below) without touching the primary or the other
   * slot.
   */
  async function handleAdditionalImageFile(key: AdditionalFormatKey, file: File) {
    setAdditionalUploadError((prev) => ({ ...prev, [key]: null }));

    const kind = detectMediaKind(file);
    if (kind !== "image") {
      setAdditionalUploadError((prev) => ({ ...prev, [key]: "Please choose an image file (JPG, PNG)." }));
      return;
    }

    let workingFile = file;
    let format = detectMediaFormat(file, "image");
    if (isConvertibleFormat(format)) {
      setAdditionalUploading(key);
      try {
        workingFile = await convertImageToJpeg(file);
        format = "jpeg";
      } catch {
        setAdditionalUploading(null);
        setAdditionalUploadError((prev) => ({
          ...prev,
          [key]: `${format.toUpperCase()} files can't be converted automatically in this browser - export this image as a JPG and upload that instead.`,
        }));
        return;
      }
    }

    let width: number;
    let height: number;
    try {
      const dims = await readImageDimensions(workingFile);
      width = dims.width;
      height = dims.height;
    } catch (err) {
      setAdditionalUploading(null);
      setAdditionalUploadError((prev) => ({ ...prev, [key]: (err as Error).message }));
      return;
    }

    const spec = classifyCreativeSpec({ kind: "image", format, width, height, fileSizeBytes: workingFile.size });
    if (spec.status === "blocked") {
      setAdditionalUploading(null);
      setAdditionalUploadError((prev) => ({ ...prev, [key]: spec.warnings[0] }));
      return;
    }

    setAdditionalUploading(key);
    try {
      const formData = new FormData();
      formData.append("file", workingFile);
      const res = await fetch("/api/media/upload", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok || data.kind !== "image") {
        setAdditionalUploadError((prev) => ({ ...prev, [key]: data.error || "Could not upload this file." }));
        return;
      }

      const previewUrl = URL.createObjectURL(workingFile);
      setAdditionalImages((prev) => {
        if (prev[key]) URL.revokeObjectURL(prev[key]!.previewUrl);
        return { ...prev, [key]: { ref: data.ref as string, previewUrl, specStatus: spec.status, specWarnings: spec.warnings } };
      });
    } catch {
      setAdditionalUploadError((prev) => ({ ...prev, [key]: "Network error - please try again." }));
    } finally {
      setAdditionalUploading(null);
    }
  }

  function clearAdditionalImage(key: AdditionalFormatKey) {
    setAdditionalImages((prev) => {
      if (prev[key]) URL.revokeObjectURL(prev[key]!.previewUrl);
      return { ...prev, [key]: null };
    });
    setAdditionalUploadError((prev) => ({ ...prev, [key]: null }));
  }

  async function handleCreate(goLive: boolean) {
    if (launching) return;
    setLaunching(goLive ? "live" : "paused");
    setLaunchError(null);
    try {
      const res = await fetch("/api/campaigns/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          launchId,
          goal: form.goal,
          destinationUrl: form.destinationUrl.trim(),
          location: {
            granularity: form.locationGranularity,
            country: form.locationCountry,
            region: form.locationRegion,
            city: form.locationCity,
            radiusMiles: form.radiusMiles,
          },
          locationLabel: locationPlaceName(form),
          dailyBudget: form.dailyBudget,
          mediaKind: form.mediaKind,
          mediaRef: form.mediaRef,
          videoThumbnailHash: form.videoThumbnailHash,
          // Optional 4:5/9:16 extras (image creatives only) - see
          // ADDITIONAL_FORMATS above. JSON.stringify drops an undefined
          // value, so an unset slot is simply absent from the request body,
          // matching lib/campaignSchema.ts's optional fields.
          ...(form.mediaKind === "image"
            ? {
                additionalImageHashes: {
                  fourFive: additionalImages.fourFive?.ref,
                  nineSixteen: additionalImages.nineSixteen?.ref,
                },
              }
            : {}),
          headline: form.headline,
          primaryText: form.primaryText,
          goLive,
          // Only the explicit widget checkbox counts - never implied by goLive alone (lib/campaignLaunch.ts requires both).
          confirmedSpend: goLive && goLiveChecked,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLaunchError({
          message: data.error || "Something went wrong talking to Meta.",
          retryable: data.status === "partial",
          code: data.code,
        });
        return;
      }
      clearStoredLaunchId();
      onLaunched?.(buildLaunchMessage(data as LaunchSuccess));
    } catch {
      setLaunchError({ message: "Network error - please try again.", retryable: true });
    } finally {
      setLaunching(null);
    }
  }

  const preset = form.goal ? getCampaignGoalPreset(form.goal) : null;
  const budgetChips: BudgetSuggestion[] =
    draftBudgets ?? getBudgetSuggestions(category).map((amount) => ({ label: `$${amount}/day`, dailyUsd: amount, why: "" }));
  const canNext =
    step === 0
      ? form.goal !== null && form.destinationUrl.trim().length > 0
      : step === 1
        ? isLocationSelectionComplete({
            granularity: form.locationGranularity,
            country: form.locationCountry,
            region: form.locationRegion,
            city: form.locationCity,
            radiusMiles: form.radiusMiles,
          })
        : step === 2
          ? form.dailyBudget > 0
          : step === 3
            ? form.mediaRef !== null && form.primaryText.trim().length > 0
            : true;

  return (
    <div
      className="rounded-[var(--db-radius-card)] p-[var(--db-card-padding)] text-sm"
      style={{ border: "var(--db-border-width) solid var(--db-border)", background: "var(--db-surface)" }}
    >
      <div className="mb-3 flex items-center justify-between">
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

      <div className="mb-4 flex items-center justify-center gap-1.5">
        {STEP_LABELS.map((label, i) => (
          <span
            key={label}
            aria-label={label}
            className="h-1.5 rounded-full transition-all"
            style={{ width: i === step ? 20 : 6, background: i <= step ? "var(--db-accent)" : "var(--db-border)" }}
          />
        ))}
      </div>

      <p className="mb-3 text-[13px] font-semibold uppercase tracking-wide" style={{ color: "var(--db-text-secondary)" }}>
        {STEP_LABELS[step]}
      </p>

      {step === 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {CAMPAIGN_GOALS.map((goalPreset) => {
              const Icon = GOAL_ICONS[goalPreset.goal];
              const selected = form.goal === goalPreset.goal;
              return (
                <button
                  key={goalPreset.goal}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, goal: goalPreset.goal }))}
                  className="flex flex-col items-center gap-2 rounded-[var(--db-radius-card)] p-4 text-sm font-medium"
                  style={{
                    background: selected ? "var(--db-accent)" : "var(--db-surface-2)",
                    color: selected ? "#ffffff" : "var(--db-text-primary)",
                    border: "var(--db-border-width) solid var(--db-border)",
                  }}
                >
                  <Icon size={20} strokeWidth={dashboardIconStrokeWidth} />
                  {goalPreset.label}
                </button>
              );
            })}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
              Website URL
            </label>
            <input
              value={form.destinationUrl}
              onChange={(e) => setForm((f) => ({ ...f, destinationUrl: e.target.value }))}
              placeholder="https://example.com"
              className="w-full rounded-[var(--db-radius-pill)] px-4 py-2.5 text-sm focus:outline-none"
              style={{ background: "var(--db-bg)", border: "var(--db-border-width) solid var(--db-border)", color: "var(--db-text-primary)" }}
            />
            <p className="mt-1 text-xs" style={{ color: "var(--db-text-secondary)" }}>
              Where the ad sends people - pre-filled from your business profile, but check it&apos;s right before continuing.
            </p>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <div>
            <label className="mb-2 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
              Targeting granularity
            </label>
            <div className="flex flex-wrap gap-2">
              {LOCATION_GRANULARITIES.map((g) => (
                <button
                  key={g.value}
                  type="button"
                  onClick={() => setLocationGranularity(g.value)}
                  className="rounded-[var(--db-radius-pill)] px-3 py-1.5 text-sm font-medium"
                  style={{
                    background: form.locationGranularity === g.value ? "var(--db-accent)" : "var(--db-surface-2)",
                    color: form.locationGranularity === g.value ? "#ffffff" : "var(--db-text-primary)",
                    border: "var(--db-border-width) solid var(--db-border)",
                  }}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          {form.locationGranularity === "open" ? (
            <p className="text-sm" style={{ color: "var(--db-text-secondary)" }}>
              {form.locationCountry
                ? `No manual restriction - this will target all of ${form.locationCountry.name}.`
                : "We don't know your home country yet - pick Country, State, or City instead."}
            </p>
          ) : (
            <div className="relative">
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
                {form.locationGranularity === "country" ? "Country" : form.locationGranularity === "state" ? "State" : "City"}
              </label>
              <input
                value={locationQuery}
                onChange={(e) => handleLocationQueryChange(e.target.value)}
                placeholder={
                  form.locationGranularity === "country" ? "e.g. United States" : form.locationGranularity === "state" ? "e.g. Florida" : "e.g. Miami, FL"
                }
                className="w-full rounded-[var(--db-radius-pill)] px-4 py-2.5 text-sm focus:outline-none"
                style={{ background: "var(--db-bg)", border: "var(--db-border-width) solid var(--db-border)", color: "var(--db-text-primary)" }}
              />
              {locationResults.length > 0 && (
                <ul
                  className="absolute left-0 right-0 z-10 mt-1 max-h-48 overflow-auto rounded-[var(--db-radius-card)] text-sm"
                  style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-border)" }}
                >
                  {locationResults.map((result) => (
                    <li key={result.key}>
                      <button
                        type="button"
                        onClick={() => pickLocationResult(result)}
                        className="block w-full px-3 py-2 text-left"
                        style={{ color: "var(--db-text-primary)" }}
                      >
                        {result.name}
                        {result.context && <span style={{ color: "var(--db-text-secondary)" }}> · {result.context}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {!canNext && !locationSearching && locationResults.length === 0 && locationQuery.trim().length >= 2 && (
                <p className="mt-1 text-xs" style={{ color: "var(--db-text-secondary)" }}>
                  Keep typing or try a different spelling - pick a match once it appears.
                </p>
              )}
            </div>
          )}

          {form.locationGranularity === "city" && (
            <div>
              <label className="mb-2 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
                Radius
              </label>
              <div className="flex flex-wrap gap-2">
                {RADIUS_CHIPS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, radiusMiles: r }))}
                    className="rounded-[var(--db-radius-pill)] px-3 py-1.5 text-sm font-medium"
                    style={{
                      background: form.radiusMiles === r ? "var(--db-accent)" : "var(--db-surface-2)",
                      color: form.radiusMiles === r ? "#ffffff" : "var(--db-text-primary)",
                      border: "var(--db-border-width) solid var(--db-border)",
                    }}
                  >
                    {r} mi
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <p className="text-xs" style={{ color: "var(--db-text-secondary)" }}>
            Suggested daily budgets{category ? ` for ${category}` : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            {budgetChips.map((chip) => (
              <button
                key={chip.label}
                type="button"
                title={chip.why || undefined}
                onClick={() => setForm((f) => ({ ...f, dailyBudget: chip.dailyUsd }))}
                className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold"
                style={{
                  background: form.dailyBudget === chip.dailyUsd ? "var(--db-accent)" : "var(--db-surface-2)",
                  color: form.dailyBudget === chip.dailyUsd ? "#ffffff" : "var(--db-text-primary)",
                  border: "var(--db-border-width) solid var(--db-border)",
                }}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
              Or enter a custom amount
            </label>
            <div
              className="flex items-center gap-1 rounded-[var(--db-radius-pill)] px-4 py-2.5"
              style={{ background: "var(--db-bg)", border: "var(--db-border-width) solid var(--db-border)" }}
            >
              <span style={{ color: "var(--db-text-secondary)" }}>$</span>
              <input
                type="number"
                min={1}
                value={form.dailyBudget}
                onChange={(e) => setForm((f) => ({ ...f, dailyBudget: Math.max(1, Number(e.target.value) || 1) }))}
                className="w-full bg-transparent text-sm focus:outline-none"
                style={{ color: "var(--db-text-primary)" }}
              />
              <span style={{ color: "var(--db-text-secondary)" }}>/day</span>
            </div>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          {form.mediaRef ? (
            <div className="space-y-2">
              <div className="flex items-center gap-3 rounded-[var(--db-radius-card)] p-3" style={{ background: "var(--db-surface-2)" }}>
                {form.mediaPreviewUrl && (
                  // eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset
                  <img src={form.mediaPreviewUrl} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
                )}
                <div className="flex-1">
                  <p className="text-sm font-medium" style={{ color: "var(--db-text-primary)" }}>
                    {form.mediaKind === "video" ? "Video uploaded" : "Image uploaded"}
                  </p>
                  <button
                    type="button"
                    onClick={clearCreative}
                    className="text-xs underline"
                    style={{ color: "var(--db-text-secondary)" }}
                  >
                    Replace
                  </button>
                </div>
                {specStatus && (
                  <span
                    className="flex shrink-0 items-center gap-1 rounded-[var(--db-radius-pill)] px-2.5 py-1 text-xs font-semibold"
                    style={{ background: SPEC_BADGE[specStatus].bg, color: SPEC_BADGE[specStatus].text }}
                  >
                    {specStatus === "good" && <CheckCircle2 size={12} strokeWidth={dashboardIconStrokeWidth} />}
                    {SPEC_BADGE[specStatus].label}
                  </span>
                )}
              </div>
              {specWarnings.length > 0 && (
                <ul className="space-y-1">
                  {specWarnings.map((warning) => (
                    <li
                      key={warning}
                      className="flex items-start gap-2 rounded-[var(--db-radius-pill)] p-2.5 text-xs"
                      style={{ background: "var(--db-warning-bg)", color: "var(--db-warning-text)" }}
                    >
                      <AlertTriangle size={14} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
                      <span>{warning}</span>
                    </li>
                  ))}
                </ul>
              )}

              {form.mediaKind === "image" && (
                <div className="space-y-2">
                  <p className="text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
                    Add more formats (optional) - Meta can show a different image per placement.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {ADDITIONAL_FORMATS.map(({ key, label }) => {
                      const slot = additionalImages[key];
                      return (
                        <div key={key} className="rounded-[var(--db-radius-card)] p-2" style={{ background: "var(--db-surface-2)" }}>
                          {slot ? (
                            <div className="flex items-center gap-2">
                              {/* eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset */}
                              <img src={slot.previewUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium" style={{ color: "var(--db-text-primary)" }}>
                                  {label}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => clearAdditionalImage(key)}
                                  className="text-xs underline"
                                  style={{ color: "var(--db-text-secondary)" }}
                                >
                                  Remove
                                </button>
                              </div>
                              <span
                                className="shrink-0 rounded-[var(--db-radius-pill)] px-2 py-0.5 text-[10px] font-semibold"
                                style={{ background: SPEC_BADGE[slot.specStatus].bg, color: SPEC_BADGE[slot.specStatus].text }}
                              >
                                {SPEC_BADGE[slot.specStatus].label}
                              </span>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => additionalFileInputRefs[key].current?.click()}
                              disabled={additionalUploading === key}
                              className="flex w-full flex-col items-center gap-1 py-2 text-xs disabled:opacity-50"
                              style={{ color: "var(--db-text-secondary)" }}
                            >
                              <ImageUp size={16} strokeWidth={dashboardIconStrokeWidth} />
                              {additionalUploading === key ? "Uploading…" : `+ Add ${label}`}
                            </button>
                          )}
                          {additionalUploadError[key] && (
                            <p className="mt-1 text-xs" style={{ color: "var(--db-danger-text)" }}>
                              {additionalUploadError[key]}
                            </p>
                          )}
                          <input
                            ref={additionalFileInputRefs[key]}
                            type="file"
                            accept="image/*"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = "";
                              if (file) void handleAdditionalImageFile(key, file);
                            }}
                            className="hidden"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div
              onDragEnter={(e) => {
                e.preventDefault();
                setCreativeDragActive(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setCreativeDragActive(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setCreativeDragActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleCreativeFile(file);
              }}
              className="flex flex-col items-center gap-2 rounded-[var(--db-radius-card)] px-4 py-6 text-center transition-colors"
              style={{
                border: `var(--db-border-width) dashed ${creativeDragActive ? "var(--db-accent)" : "var(--db-border)"}`,
                background: creativeDragActive ? "var(--db-surface-2)" : undefined,
              }}
            >
              <ImageUp size={22} strokeWidth={dashboardIconStrokeWidth} color={creativeDragActive ? "var(--db-accent)" : "var(--db-text-secondary)"} />
              <p className="text-sm font-medium" style={{ color: "var(--db-text-primary)" }}>
                Upload your ad image or video
              </p>
              <p className="text-xs" style={{ color: "var(--db-text-secondary)" }}>
                Drag and drop, or
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                style={{ background: "var(--db-accent)" }}
              >
                {uploading ? "Uploading…" : "Choose file"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void handleCreativeFile(file);
                }}
                className="hidden"
              />
            </div>
          )}
          {uploadError && (
            <div
              className="flex items-start gap-2 rounded-[var(--db-radius-pill)] p-2.5 text-xs"
              style={{ background: "var(--db-danger-bg)", color: "var(--db-danger-text)" }}
            >
              <AlertTriangle size={14} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
              <span>{uploadError}</span>
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
              Headline (optional)
            </label>
            <input
              value={form.headline}
              onChange={(e) => setForm((f) => ({ ...f, headline: e.target.value.slice(0, 40) }))}
              placeholder="e.g. Fast, friendly service"
              maxLength={40}
              className="w-full rounded-[var(--db-radius-pill)] px-4 py-2.5 text-sm focus:outline-none"
              style={{ background: "var(--db-bg)", border: "var(--db-border-width) solid var(--db-border)", color: "var(--db-text-primary)" }}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--db-text-secondary)" }}>
              Ad copy
            </label>
            <textarea
              value={form.primaryText}
              onChange={(e) => setForm((f) => ({ ...f, primaryText: e.target.value.slice(0, 300) }))}
              placeholder="What should the ad say?"
              rows={3}
              className="w-full rounded-[var(--db-radius-card)] px-4 py-2.5 text-sm focus:outline-none"
              style={{ background: "var(--db-bg)", border: "var(--db-border-width) solid var(--db-border)", color: "var(--db-text-primary)" }}
            />
          </div>
          {draftExtras && (
            <p className="text-xs" style={{ color: "var(--db-text-secondary)" }}>
              {draftExtras.audienceNote}
            </p>
          )}
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4">
          <dl className="space-y-2 rounded-[var(--db-radius-card)] p-4 text-sm" style={{ background: "var(--db-surface-2)" }}>
            <div className="flex justify-between gap-3">
              <dt style={{ color: "var(--db-text-secondary)" }}>Goal</dt>
              <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
                {preset?.label ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt style={{ color: "var(--db-text-secondary)" }}>Destination</dt>
              <dd className="truncate text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
                {form.destinationUrl || "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt style={{ color: "var(--db-text-secondary)" }}>Where</dt>
              <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
                {describeLocation(form)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt style={{ color: "var(--db-text-secondary)" }}>Budget</dt>
              <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
                ${form.dailyBudget}/day
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt style={{ color: "var(--db-text-secondary)" }}>Creative</dt>
              <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
                {form.headline || form.primaryText.slice(0, 30) || "—"}
              </dd>
            </div>
          </dl>

          {form.mediaPreviewUrl && (
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset */}
              <img src={form.mediaPreviewUrl} alt="" className="h-28 w-full rounded-[var(--db-radius-card)] object-cover" />
              {specStatus && (
                <span
                  className="absolute right-2 top-2 flex items-center gap-1 rounded-[var(--db-radius-pill)] px-2.5 py-1 text-xs font-semibold"
                  style={{ background: SPEC_BADGE[specStatus].bg, color: SPEC_BADGE[specStatus].text }}
                >
                  {specStatus === "good" && <CheckCircle2 size={12} strokeWidth={dashboardIconStrokeWidth} />}
                  {SPEC_BADGE[specStatus].label}
                </span>
              )}
            </div>
          )}

          {(additionalImages.fourFive || additionalImages.nineSixteen) && (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                {ADDITIONAL_FORMATS.map(({ key, label }) => {
                  const slot = additionalImages[key];
                  if (!slot) return null;
                  return (
                    <div key={key} className="relative flex-1">
                      {/* eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset */}
                      <img src={slot.previewUrl} alt="" className="h-16 w-full rounded-[var(--db-radius-card)] object-cover" />
                      <span
                        className="absolute right-1 top-1 rounded-[var(--db-radius-pill)] px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ background: SPEC_BADGE[slot.specStatus].bg, color: SPEC_BADGE[slot.specStatus].text }}
                      >
                        {label}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs" style={{ color: "var(--db-text-secondary)" }}>
                Saved for later - only the square (1:1) image above is used for this ad right now.
              </p>
            </div>
          )}

          <p className="text-sm" style={{ color: "var(--db-text-secondary)" }}>
            This will create a {preset ? preset.label.toLowerCase() : "new"} campaign targeting {describeLocation(form)}, spending $
            {form.dailyBudget}/day.
          </p>

          <label className="flex items-start gap-2 text-xs" style={{ color: "var(--db-text-secondary)" }}>
            <input
              type="checkbox"
              checked={goLiveChecked}
              onChange={(e) => setGoLiveChecked(e.target.checked)}
              className="mt-0.5"
            />
            I understand that going live now will start spending money on my Meta ad account immediately.
          </label>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={launching !== null}
              onClick={() => handleCreate(false)}
              className="rounded-[var(--db-radius-pill)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              style={{ background: "var(--db-accent)" }}
            >
              {launching === "paused" ? "Creating…" : launchError ? "Retry (paused)" : "Create (paused)"}
            </button>
            <button
              type="button"
              disabled={!goLiveChecked || launching !== null}
              onClick={() => handleCreate(true)}
              className="rounded-[var(--db-radius-pill)] px-4 py-2.5 text-sm font-medium disabled:opacity-50"
              style={{ background: "var(--db-surface-2)", color: "var(--db-text-primary)", border: "var(--db-border-width) solid var(--db-border)" }}
            >
              {launching === "live" ? "Creating…" : launchError ? "Retry and go live now" : "Create and go live now"}
            </button>
          </div>

          {launchError && (
            <div
              className="flex items-start gap-2 rounded-[var(--db-radius-pill)] p-3 text-xs"
              style={{ background: "var(--db-danger-bg)", color: "var(--db-danger-text)" }}
            >
              <AlertTriangle size={14} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
              <span>
                {launchError.message}
                {launchError.retryable ? " Whatever was already created stays paused - pick a button above to retry." : ""}
                {launchError.code === PAGE_NOT_ASSIGNED_CODE && (
                  <>
                    {" "}
                    <button
                      type="button"
                      onClick={() => setShowPagePicker(true)}
                      className="font-semibold underline underline-offset-2"
                    >
                      Choose Facebook Page
                    </button>
                  </>
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {showPagePicker && (
        <ChoosePageModal
          onClose={() => setShowPagePicker(false)}
          onAssigned={() => {
            setShowPagePicker(false);
            setLaunchError(null);
          }}
        />
      )}

      {step < 4 && (
        <div className="mt-4 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0}
            className="flex items-center gap-1 rounded-[var(--db-radius-pill)] px-3 py-2 text-sm font-medium disabled:opacity-0"
            style={{ color: "var(--db-text-secondary)" }}
          >
            <ChevronLeft size={16} strokeWidth={dashboardIconStrokeWidth} />
            Back
          </button>
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(4, s + 1))}
            disabled={!canNext}
            className="rounded-[var(--db-radius-pill)] px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            Next
          </button>
        </div>
      )}
      {step === 4 && (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setStep(3)}
            className="flex items-center gap-1 rounded-[var(--db-radius-pill)] px-3 py-2 text-sm font-medium"
            style={{ color: "var(--db-text-secondary)" }}
          >
            <ChevronLeft size={16} strokeWidth={dashboardIconStrokeWidth} />
            Back
          </button>
        </div>
      )}
    </div>
  );
}
