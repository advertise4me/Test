import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/session";
import { confirmBusinessProfile, getBusinessProfile } from "@/lib/businessProfile";

// Backs the one-time /complete-profile follow-up screen (new-campaign-widget
// spec, section 2): GET returns the seeded defaults to prefill the form,
// POST saves the user's confirmed/edited values and marks the profile
// confirmed so app/(dashboard)/layout.tsx's gate stops redirecting here.

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, maxLength);
}

export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  const profile = await getBusinessProfile(userId);
  return NextResponse.json({
    businessName: profile?.businessName ?? null,
    websiteUrl: profile?.websiteUrl ?? null,
    phone: profile?.phone ?? null,
    city: profile?.city ?? null,
    // Additive fields for the new-campaign widget (section 3) - not read by
    // the /complete-profile form above, only by CampaignWidget's prefill.
    category: profile?.category ?? null,
    radiusMiles: profile?.radiusMiles ?? null,
    defaultDailyBudgetCents: profile?.defaultDailyBudgetCents ?? null,
    lastCampaignDefaults: profile?.lastCampaignDefaults ?? null,
  });
}

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Log in first." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const { businessName, websiteUrl, phone, city } = (body ?? {}) as Record<string, unknown>;

  const profile = await confirmBusinessProfile(userId, {
    businessName: cleanString(businessName, 120),
    websiteUrl: cleanString(websiteUrl, 200),
    phone: cleanString(phone, 40),
    city: cleanString(city, 100),
  });

  return NextResponse.json({
    ok: true,
    businessName: profile.businessName,
    websiteUrl: profile.websiteUrl,
    phone: profile.phone,
    city: profile.city,
  });
}
