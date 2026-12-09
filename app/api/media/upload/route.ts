import { NextRequest, NextResponse } from "next/server";
import { imageSize } from "image-size";
import { getCurrentUserId } from "@/lib/session";
import { resolveUserAdAccount } from "@/lib/adAccountAccess";
import { MetaApiError, uploadAdImage, uploadAdVideo } from "@/mcp-server/meta-client";
import { classifyCreativeSpec, mapImageSizeFormat, MAX_IMAGE_SPEC_BYTES, type ClassifyResult } from "@/lib/creativeSpec";

const MAX_IMAGE_BYTES = MAX_IMAGE_SPEC_BYTES; // 30MB, Meta's actual adimages limit (raised from an earlier, overly conservative 10MB - new-campaign-widget spec, Phase 5)
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024; // 1GB, generous ceiling - Meta enforces its own limits too

// Uploads an image or video straight to Meta (never stored on our own disk
// or database) and hands back the reference (image hash / video id) Claude
// needs to build an ad creative. This does not go through the chat tool-use
// loop - Claude can't invent file bytes, so the upload happens here and the
// resulting reference is surfaced to the chat as plain text.
//
// Also re-runs the creative spec check (new-campaign-widget spec, Phase 5)
// server-side on whatever is cheaply re-verifiable - file type, byte size,
// and (for images) real dimensions via image-size - since the client's
// report can never be trusted alone. A server-confirmed Blocked image is
// rejected outright rather than sent to Meta. Video width/height/duration/
// audio aren't independently re-checkable here (no ffprobe in this route),
// so those come from whatever the caller reports in the form fields below;
// CampaignWidget.tsx's own client-side check already blocks a bad video
// before it ever gets this far.
export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  let account: Awaited<ReturnType<typeof resolveUserAdAccount>>;
  try {
    account = await resolveUserAdAccount(userId);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
  if (!account) {
    return NextResponse.json(
      { error: "No ad account has been assigned to you yet. Ask the agency to assign one to your login." },
      { status: 403 },
    );
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid upload." }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file was uploaded." }, { status: 400 });
  }

  const isImage = file.type.startsWith("image/");
  const isVideo = file.type.startsWith("video/");
  if (!isImage && !isVideo) {
    return NextResponse.json({ error: "Only image or video files are supported." }, { status: 400 });
  }

  const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  if (file.size > maxBytes) {
    return NextResponse.json(
      { error: `File is too large (max ${Math.round(maxBytes / (1024 * 1024))}MB).` },
      { status: 400 },
    );
  }

  const config = { accessToken: account.accessToken, adAccountId: account.adAccountId };
  const buffer = Buffer.from(await file.arrayBuffer());
  const uploadedFile = {
    filename: file.name || (isImage ? "upload.jpg" : "upload.mp4"),
    mimeType: file.type,
    data: buffer,
  };

  let spec: ClassifyResult | undefined;
  let specWidth: number | undefined;
  let specHeight: number | undefined;
  if (isImage) {
    let dims: { width?: number; height?: number; type?: string };
    try {
      dims = imageSize(buffer);
    } catch {
      return NextResponse.json(
        { error: "Could not read this image - it may be corrupt or an unsupported format." },
        { status: 400 },
      );
    }
    if (!dims.width || !dims.height) {
      return NextResponse.json({ error: "Could not read this image's dimensions." }, { status: 400 });
    }
    specWidth = dims.width;
    specHeight = dims.height;
    spec = classifyCreativeSpec({
      kind: "image",
      format: mapImageSizeFormat(dims.type),
      width: dims.width,
      height: dims.height,
      fileSizeBytes: buffer.length,
    });
    if (spec.status === "blocked") {
      return NextResponse.json({ error: spec.warnings[0], specStatus: spec.status }, { status: 400 });
    }
  } else {
    // Video dimensions/duration/audio aren't cheaply re-verifiable here - take
    // the caller's own report (CampaignWidget.tsx always sends these; older
    // callers like CreativeUploadCard.tsx that only handle images never hit
    // this branch) and classify with it, without re-deriving it ourselves.
    const width = Number(formData.get("width"));
    const height = Number(formData.get("height"));
    if (width > 0 && height > 0) {
      specWidth = width;
      specHeight = height;
      const durationRaw = formData.get("durationSeconds");
      const hasAudioRaw = formData.get("hasAudio");
      spec = classifyCreativeSpec({
        kind: "video",
        format: file.type.includes("quicktime") ? "mov" : "mp4",
        width,
        height,
        fileSizeBytes: buffer.length,
        durationSeconds: durationRaw != null ? Number(durationRaw) : undefined,
        hasAudio: hasAudioRaw == null ? undefined : hasAudioRaw === "true",
      });
    }
  }

  try {
    const specFields = spec
      ? { width: specWidth, height: specHeight, ratio: spec.ratio, specStatus: spec.status, warnings: spec.warnings }
      : { specStatus: "unknown" as const, warnings: [] as string[] };

    if (isImage) {
      const { hash } = await uploadAdImage(config, uploadedFile);
      return NextResponse.json({
        kind: "image",
        ref: hash,
        filename: uploadedFile.filename,
        ...specFields,
      });
    }
    const { videoId } = await uploadAdVideo(config, uploadedFile);
    return NextResponse.json({
      kind: "video",
      ref: videoId,
      filename: uploadedFile.filename,
      ...specFields,
    });
  } catch (error) {
    const message = error instanceof MetaApiError ? error.message : "Could not upload this file to Meta.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
