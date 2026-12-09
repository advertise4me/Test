import { describe, expect, it } from "vitest";
import {
  classifyCreativeSpec,
  detectMediaFormat,
  detectMediaKind,
  mapImageSizeFormat,
  MAX_IMAGE_SPEC_BYTES,
  MIN_DIMENSION_PX,
  RECOMMENDED_SHORT_SIDE_PX,
} from "@/lib/creativeSpec";

const image = (overrides: Partial<Parameters<typeof classifyCreativeSpec>[0]> = {}) =>
  classifyCreativeSpec({ kind: "image", format: "jpeg", width: 1440, height: 1800, fileSizeBytes: 1_000_000, ...overrides });

describe("classifyCreativeSpec - Good", () => {
  it("a 1440x1800 (4:5) image at full resolution is Good", () => {
    const result = image({ width: 1440, height: 1800 });
    expect(result.status).toBe("good");
    expect(result.warnings).toEqual([]);
  });

  it("an exact 1.91:1 landscape image at full resolution is still only 'limited' - it's within the supported range but not a standard ratio", () => {
    const result = image({ width: 1910, height: 1000 });
    expect(result.status).toBe("limited");
  });

  it("a video at 4:5, >=1080 short side, <=60s, with audio is Good", () => {
    const result = classifyCreativeSpec({
      kind: "video",
      format: "mp4",
      width: 1440,
      height: 1800,
      fileSizeBytes: 5_000_000,
      durationSeconds: 30,
      hasAudio: true,
    });
    expect(result.status).toBe("good");
  });
});

describe("classifyCreativeSpec - Will run, with limits", () => {
  it("a 1080x1920 (9:16) image is limited - Feed will crop it", () => {
    const result = image({ width: 1080, height: 1920 });
    expect(result.status).toBe("limited");
    expect(result.warnings.join(" ")).toMatch(/crop/i);
  });

  it("a 1080x1080 (1:1) image is limited - Stories/Reels will letterbox it", () => {
    const result = image({ width: 1080, height: 1080 });
    expect(result.status).toBe("limited");
    expect(result.warnings.join(" ")).toMatch(/letterbox/i);
  });

  it("a non-standard ratio within 1.91:1-4:5 is limited", () => {
    const result = image({ width: 1700, height: 1200 }); // ratio ~1.42, not within 3% of any standard
    expect(result.status).toBe("limited");
    expect(result.warnings.join(" ")).toMatch(/non-standard|cropped to fit/i);
  });

  it("short side between 600 and 1079 is limited even at a standard ratio", () => {
    const result = image({ width: 800, height: 1000 }); // 4:5, short side 800
    expect(result.status).toBe("limited");
    expect(result.warnings.join(" ")).toMatch(/resolution/i);
  });

  it("short side exactly at the 600px boundary is limited, not blocked", () => {
    const result = image({ width: 600, height: 750 }); // 4:5, short side exactly 600
    expect(result.status).toBe("limited");
  });

  it("short side exactly at the 1080px boundary (with a standard ratio) is Good", () => {
    const result = image({ width: 1080, height: 1350 }); // 4:5, short side exactly 1080
    expect(result.status).toBe("good");
  });

  it("a video longer than 60s is limited even if everything else is Good", () => {
    const result = classifyCreativeSpec({
      kind: "video",
      format: "mp4",
      width: 1440,
      height: 1800,
      fileSizeBytes: 5_000_000,
      durationSeconds: 61,
      hasAudio: true,
    });
    expect(result.status).toBe("limited");
    expect(result.warnings.join(" ")).toMatch(/60s/);
  });

  it("a video exactly at 60s is not flagged for length", () => {
    const result = classifyCreativeSpec({
      kind: "video",
      format: "mp4",
      width: 1440,
      height: 1800,
      fileSizeBytes: 5_000_000,
      durationSeconds: 60,
      hasAudio: true,
    });
    expect(result.status).toBe("good");
  });

  it("a video without audio is limited", () => {
    const result = classifyCreativeSpec({
      kind: "video",
      format: "mp4",
      width: 1440,
      height: 1800,
      fileSizeBytes: 5_000_000,
      durationSeconds: 30,
      hasAudio: false,
    });
    expect(result.status).toBe("limited");
    expect(result.warnings.join(" ")).toMatch(/audio/i);
  });

  it("a video with unknown (undefined) audio status is not warned", () => {
    const result = classifyCreativeSpec({
      kind: "video",
      format: "mp4",
      width: 1440,
      height: 1800,
      fileSizeBytes: 5_000_000,
      durationSeconds: 30,
      hasAudio: undefined,
    });
    expect(result.status).toBe("good");
  });
});

describe("classifyCreativeSpec - Blocked", () => {
  it("a ~400x400 image is blocked (under the 600px minimum)", () => {
    const result = image({ width: 400, height: 400 });
    expect(result.status).toBe("blocked");
    expect(result.warnings[0]).toMatch(/600/);
  });

  it("width under 600 but height over is still blocked", () => {
    const result = image({ width: 599, height: 2000 });
    expect(result.status).toBe("blocked");
  });

  it("599px short side is blocked, one below the 600px boundary", () => {
    const result = image({ width: 599, height: 749 });
    expect(result.status).toBe("blocked");
  });

  it("HEIC images are blocked and marked convertible", () => {
    const result = image({ format: "heic" });
    expect(result.status).toBe("blocked");
    expect(result.convertible).toBe(true);
  });

  it("WEBP images are blocked and marked convertible", () => {
    const result = image({ format: "webp" });
    expect(result.status).toBe("blocked");
    expect(result.convertible).toBe(true);
  });

  it("an unsupported format (e.g. GIF) is blocked and not marked convertible", () => {
    const result = image({ format: "other" });
    expect(result.status).toBe("blocked");
    expect(result.convertible).toBeUndefined();
  });

  it("an image over 30MB is blocked", () => {
    const result = image({ fileSizeBytes: MAX_IMAGE_SPEC_BYTES + 1 });
    expect(result.status).toBe("blocked");
    expect(result.warnings[0]).toMatch(/30MB/);
  });

  it("an image at exactly 30MB is not blocked on size", () => {
    const result = image({ fileSizeBytes: MAX_IMAGE_SPEC_BYTES, width: 1440, height: 1800 });
    expect(result.status).toBe("good");
  });

  it("an aspect ratio outside 4:5-1.91:1 (too tall, not 9:16) is blocked", () => {
    const result = image({ width: 700, height: 1500 }); // ratio ~0.47, below 4:5 and not near 9:16
    expect(result.status).toBe("blocked");
    expect(result.warnings[0]).toMatch(/aspect ratio/i);
  });

  it("an aspect ratio outside 4:5-1.91:1 (too wide) is blocked", () => {
    const result = image({ width: 2500, height: 1000 }); // ratio 2.5, above 1.91
    expect(result.status).toBe("blocked");
  });
});

describe("detectMediaKind / detectMediaFormat", () => {
  it("classifies by MIME type first", () => {
    expect(detectMediaKind({ type: "image/jpeg", name: "a.jpg" })).toBe("image");
    expect(detectMediaKind({ type: "video/mp4", name: "a.mp4" })).toBe("video");
  });

  it("falls back to extension when the MIME type is empty (common for HEIC in some browsers)", () => {
    expect(detectMediaKind({ type: "", name: "photo.heic" })).toBe("image");
    expect(detectMediaKind({ type: "", name: "clip.mov" })).toBe("video");
  });

  it("flags a totally unrecognized file as unsupported", () => {
    expect(detectMediaKind({ type: "application/pdf", name: "doc.pdf" })).toBe("unsupported");
  });

  it("detects heic/webp distinctly from jpeg/png", () => {
    expect(detectMediaFormat({ type: "image/heic", name: "a.heic" }, "image")).toBe("heic");
    expect(detectMediaFormat({ type: "image/webp", name: "a.webp" }, "image")).toBe("webp");
    expect(detectMediaFormat({ type: "image/jpeg", name: "a.jpg" }, "image")).toBe("jpeg");
    expect(detectMediaFormat({ type: "image/png", name: "a.png" }, "image")).toBe("png");
  });

  it("detects mp4/mov", () => {
    expect(detectMediaFormat({ type: "video/mp4", name: "a.mp4" }, "video")).toBe("mp4");
    expect(detectMediaFormat({ type: "video/quicktime", name: "a.mov" }, "video")).toBe("mov");
  });
});

describe("mapImageSizeFormat", () => {
  it("maps image-size's type strings onto our MediaFormat", () => {
    expect(mapImageSizeFormat("jpg")).toBe("jpeg");
    expect(mapImageSizeFormat("png")).toBe("png");
    expect(mapImageSizeFormat("webp")).toBe("webp");
    expect(mapImageSizeFormat("heif")).toBe("heic");
    expect(mapImageSizeFormat("gif")).toBe("other");
    expect(mapImageSizeFormat(undefined)).toBe("other");
  });
});

describe("constants stay in sync with the spec doc's thresholds", () => {
  it("exposes the documented boundary values", () => {
    expect(MIN_DIMENSION_PX).toBe(600);
    expect(RECOMMENDED_SHORT_SIDE_PX).toBe(1080);
    expect(MAX_IMAGE_SPEC_BYTES).toBe(30 * 1024 * 1024);
  });
});
