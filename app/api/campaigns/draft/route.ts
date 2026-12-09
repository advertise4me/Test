import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/session";
import { getBusinessProfile } from "@/lib/businessProfile";
import { isCampaignGoal } from "@/lib/campaignPresets";
import { generateCampaignDraft } from "@/lib/draftCopy";
import { downscaleImageForDraft } from "@/lib/downscaleImage";

// Backs the new-campaign widget's "one cheap Claude call for
// recommendations" (new-campaign-widget spec, Phase 4): drafts budget
// suggestions + ad copy for the widget's Budget and Creative steps. See
// lib/draftCopy.ts for the actual Claude call + fallback, and
// CampaignWidget.tsx for where this is called from.
//
// The business profile is looked up server-side from the logged-in user's
// BusinessProfile, not trusted from the client - only the in-progress goal
// (not yet saved anywhere) and an optional creative image come from the
// request body.

// Same ceiling as app/api/media/upload/route.ts's own image limit - this is
// downscaled server-side before it ever reaches Claude, so the limit here
// is just about not accepting an absurdly large upload, not about what gets
// sent.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const goal = formData.get("goal");
  if (!isCampaignGoal(goal)) {
    return NextResponse.json({ error: "A valid campaign goal is required." }, { status: 400 });
  }

  let imageBase64: string | undefined;
  const image = formData.get("image");
  if (image instanceof File) {
    if (!image.type.startsWith("image/")) {
      return NextResponse.json({ error: "Only image files are supported for the creative preview." }, { status: 400 });
    }
    if (image.size > MAX_IMAGE_BYTES) {
      return NextResponse.json(
        { error: `Image is too large (max ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))}MB).` },
        { status: 400 },
      );
    }
    try {
      imageBase64 = await downscaleImageForDraft(Buffer.from(await image.arrayBuffer()));
    } catch {
      // Downscaling failed (corrupt/unsupported image) - draft without it rather than erroring out.
      imageBase64 = undefined;
    }
  }

  const profile = await getBusinessProfile(userId);
  const draft = await generateCampaignDraft({
    profile: {
      businessName: profile?.businessName ?? null,
      category: profile?.category ?? null,
      city: profile?.city ?? null,
      websiteUrl: profile?.websiteUrl ?? null,
      phone: profile?.phone ?? null,
    },
    goal,
    language: profile?.language ?? "en",
    imageBase64,
    userId,
  });

  return NextResponse.json(draft);
}
