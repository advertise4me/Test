// Creative spec check (new-campaign-widget spec, Phase 5 - see
// docs/CAMPAIGN_WIDGET_SPEC.md). classifyCreativeSpec is the pure,
// isomorphic part: CampaignWidget.tsx runs it client-side the moment a file
// is picked (before/during upload, so a Blocked file never gets uploaded),
// and app/api/media/upload/route.ts re-runs it server-side on whatever it
// can cheaply re-verify itself, since the client's report can't be trusted
// alone. Everything below it is browser-only (Image/<video>/canvas) and is
// only ever called from the widget.

export type MediaKind = "image" | "video";
export type MediaFormat = "jpeg" | "png" | "heic" | "webp" | "mp4" | "mov" | "other";
export type SpecStatus = "good" | "limited" | "blocked";

export interface ClassifyInput {
  kind: MediaKind;
  format: MediaFormat;
  width: number;
  height: number;
  fileSizeBytes: number;
  /** Video only. */
  durationSeconds?: number;
  /** Video only. undefined = couldn't be detected - never warned on. */
  hasAudio?: boolean;
}

export interface ClassifyResult {
  status: SpecStatus;
  ratio: number;
  /** For "blocked", a single reason. For "limited", every applicable warning. Empty for "good". */
  warnings: string[];
  /** True only for a blocked HEIC/WEBP image - signals the UI to offer in-browser conversion. */
  convertible?: boolean;
}

export const MIN_DIMENSION_PX = 600;
export const RECOMMENDED_SHORT_SIDE_PX = 1080;
export const MAX_IMAGE_SPEC_BYTES = 30 * 1024 * 1024; // Meta's actual adimages limit
export const MAX_VIDEO_DURATION_SECONDS = 60;

const RATIO_TOLERANCE = 0.03;
// 4:5 is the one ratio that reads reasonably across every placement (Feed,
// Stories, Reels) with the least cropping, so it's the only one that reaches
// "good" on ratio alone. 1:1 and 9:16 are each native to only one placement
// family - still fine to run, but always get the placement-crop warning
// below rather than an unqualified "good".
const STANDARD_RATIOS = { square: 1, fourFive: 0.8, nineSixteen: 9 / 16 };
const MIN_SUPPORTED_RATIO = STANDARD_RATIOS.fourFive; // 4:5
const MAX_SUPPORTED_RATIO = 1.91; // 1.91:1, Meta's widest supported feed/story ratio

function withinTolerance(ratio: number, target: number): boolean {
  return Math.abs(ratio - target) <= target * RATIO_TOLERANCE;
}

export function isConvertibleFormat(format: MediaFormat): boolean {
  return format === "heic" || format === "webp";
}

export function classifyCreativeSpec(input: ClassifyInput): ClassifyResult {
  const { kind, format, width, height, fileSizeBytes, durationSeconds, hasAudio } = input;
  const roughRatio = width > 0 && height > 0 ? width / height : 0;

  if (isConvertibleFormat(format)) {
    return {
      status: "blocked",
      ratio: roughRatio,
      warnings: [`${format.toUpperCase()} isn't supported directly - convert it to JPG first.`],
      convertible: true,
    };
  }
  if (format === "other") {
    return {
      status: "blocked",
      ratio: roughRatio,
      warnings: [
        kind === "image" ? "Unsupported file type - upload a JPG or PNG." : "Unsupported file type - upload an MP4 or MOV.",
      ],
    };
  }

  if (kind === "image" && fileSizeBytes > MAX_IMAGE_SPEC_BYTES) {
    return {
      status: "blocked",
      ratio: roughRatio,
      warnings: [
        `This image is ${(fileSizeBytes / (1024 * 1024)).toFixed(1)}MB - the max is ${MAX_IMAGE_SPEC_BYTES / (1024 * 1024)}MB. Compress or resize it and try again.`,
      ],
    };
  }

  if (width < MIN_DIMENSION_PX || height < MIN_DIMENSION_PX) {
    return {
      status: "blocked",
      ratio: roughRatio,
      warnings: [
        `This file is ${width}×${height}px - both sides need to be at least ${MIN_DIMENSION_PX}px. Use a larger source file.`,
      ],
    };
  }

  const ratio = width / height;
  const warnings: string[] = [];
  const isSquare = withinTolerance(ratio, STANDARD_RATIOS.square);
  const isNineSixteen = withinTolerance(ratio, STANDARD_RATIOS.nineSixteen);
  const isFourFive = withinTolerance(ratio, STANDARD_RATIOS.fourFive);

  if (isSquare) {
    warnings.push(
      "This is a 1:1 square - it'll run great in Feed but Stories/Reels will letterbox it (add black bars). Add a 9:16 version for full coverage.",
    );
  } else if (isNineSixteen) {
    warnings.push(
      "This is a 9:16 vertical clip - it'll run great in Stories/Reels but Feed will crop it. Add a 1:1 or 4:5 version for full coverage.",
    );
  } else if (isFourFive) {
    // The one ratio that's fine everywhere - no placement warning.
  } else if (ratio >= MIN_SUPPORTED_RATIO && ratio <= MAX_SUPPORTED_RATIO) {
    warnings.push(
      "Aspect ratio isn't one of the standard sizes, but it's close enough to run - it'll be cropped to fit most placements. Crop to 1:1, 4:5, or 9:16 for the cleanest result.",
    );
  } else {
    return {
      status: "blocked",
      ratio,
      warnings: [
        `This aspect ratio (${ratio.toFixed(2)}:1) is outside what Meta supports here - crop to roughly square (1:1), portrait (4:5), or vertical (9:16).`,
      ],
    };
  }

  const shortSide = Math.min(width, height);
  if (shortSide < RECOMMENDED_SHORT_SIDE_PX) {
    warnings.push(
      `Resolution is a bit low (${shortSide}px on the short side) - Meta recommends at least ${RECOMMENDED_SHORT_SIDE_PX}px for crisp delivery. It'll still run.`,
    );
  }

  if (kind === "video") {
    if (durationSeconds != null && durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
      warnings.push(
        `This video is ${Math.round(durationSeconds)}s, longer than the recommended ${MAX_VIDEO_DURATION_SECONDS}s - engagement tends to drop on longer ads.`,
      );
    }
    if (hasAudio === false) {
      warnings.push("No audio track detected - most ads do better with sound or captions, but this will still run.");
    }
  }

  return { status: warnings.length > 0 ? "limited" : "good", ratio, warnings };
}

// --- File-type detection (shared by the client picker and, with image-size
// in place of the browser APIs below, the server route) -------------------

export function detectMediaKind(file: { type: string; name: string }): MediaKind | "unsupported" {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext && ["jpg", "jpeg", "png", "heic", "heif", "webp"].includes(ext)) return "image";
  if (ext && ["mp4", "mov"].includes(ext)) return "video";
  return "unsupported";
}

export function detectMediaFormat(file: { type: string; name: string }, kind: MediaKind): MediaFormat {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const mime = file.type.toLowerCase();
  if (kind === "image") {
    if (mime.includes("heic") || mime.includes("heif") || ext === "heic" || ext === "heif") return "heic";
    if (mime.includes("webp") || ext === "webp") return "webp";
    if (mime.includes("png") || ext === "png") return "png";
    if (mime.includes("jpeg") || mime === "image/jpg" || ext === "jpg" || ext === "jpeg") return "jpeg";
    return "other";
  }
  if (mime.includes("mp4") || ext === "mp4") return "mp4";
  if (mime.includes("quicktime") || ext === "mov") return "mov";
  return "other";
}

/** Maps the `type` field image-size reports to our own MediaFormat (server-side re-check). */
export function mapImageSizeFormat(type: string | undefined): MediaFormat {
  switch (type) {
    case "jpg":
    case "jpeg":
      return "jpeg";
    case "png":
      return "png";
    case "webp":
      return "webp";
    case "heif":
      return "heic";
    default:
      return "other";
  }
}

// --- Browser-only helpers. Never imported for their side effects at module
// scope (no top-level `window`/`Image`/`document` access), so this file is
// safe to import from the server route too - only classifyCreativeSpec and
// the pure detectors above actually run there. --------------------------

export function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read this image - it may be corrupt or an unsupported format."));
    };
    img.src = url;
  });
}

export interface VideoMetadata {
  width: number;
  height: number;
  durationSeconds: number;
  /** undefined when this browser gives us no way to tell. */
  hasAudio: boolean | undefined;
}

// Audio-track detection has no reliable synchronous API across browsers.
// mozHasAudio/audioTracks answer instantly where supported; everywhere else
// (Chromium) webkitAudioDecodedByteCount only turns nonzero once some audio
// has actually been decoded, so this nudges a muted autoplay for a moment
// first. Still a best-effort heuristic, not a guarantee.
async function detectHasAudio(video: HTMLVideoElement): Promise<boolean | undefined> {
  const v = video as HTMLVideoElement & {
    mozHasAudio?: boolean;
    audioTracks?: { length: number };
    webkitAudioDecodedByteCount?: number;
  };
  if (typeof v.mozHasAudio === "boolean") return v.mozHasAudio;
  if (v.audioTracks) return v.audioTracks.length > 0;
  if (typeof v.webkitAudioDecodedByteCount === "number") {
    try {
      await video.play();
      await new Promise((r) => setTimeout(r, 150));
      video.pause();
    } catch {
      // Autoplay blocked - fall through to whatever byte count we already have.
    }
    return v.webkitAudioDecodedByteCount > 0;
  }
  return undefined;
}

export function readVideoMetadata(file: File): Promise<VideoMetadata> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      detectHasAudio(video)
        .then((hasAudio) =>
          resolve({ width: video.videoWidth, height: video.videoHeight, durationSeconds: video.duration, hasAudio }),
        )
        .catch(reject)
        .finally(() => URL.revokeObjectURL(url));
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read this video - it may be corrupt or an unsupported format."));
    };
    video.src = url;
  });
}

/** Converts a HEIC/WEBP image to JPEG via canvas. Only actually succeeds where the browser can decode the source format in an <img> - in practice that's WEBP everywhere and HEIC only in Safari; elsewhere this rejects and the caller should tell the user to export as JPG themselves. */
export async function convertImageToJpeg(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("This browser can't decode that format to convert it."));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not convert this image.");
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) throw new Error("Could not convert this image.");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Draws the video's frame at ~1s (or the midpoint, if shorter) to a canvas sized to its own aspect ratio and exports it as a JPEG blob - Meta requires a thumbnail for video_data creatives. */
export async function generateVideoThumbnail(file: File, atSeconds = 1): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("Could not read this video to generate a thumbnail."));
    });

    const seekTo = Math.min(atSeconds, Math.max(0, video.duration / 2));
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(new Error("Could not read this video to generate a thumbnail."));
      video.currentTime = seekTo;
    });

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not generate a thumbnail for this video.");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Could not generate a thumbnail for this video.");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}
