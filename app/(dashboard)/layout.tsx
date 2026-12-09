import { redirect } from "next/navigation";
import DashboardShell from "@/components/dashboard/DashboardShell";
import { getCurrentUserId } from "@/lib/session";
import { prisma } from "@/lib/db";
import { getCurrentTermsVersion } from "@/lib/legal";

// Layout-level shell (tab bar + the AI Summary header) shared by all four
// tabs: /summary, /chat, /ideate, /settings. Keeping it a route group means
// the existing /chat URL doesn't change.
//
// Also the version-change re-acceptance gate (Phase 5b): if a logged-in
// user's most recent terms_acceptances row doesn't match the current Terms
// of Service version (including no row at all), every authenticated tab
// redirects to /accept-terms until they re-accept. Not logged in at all is
// left alone - each tab's own client-side fetch already redirects that case
// to /login.
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const userId = await getCurrentUserId();
  if (userId) {
    const latestAcceptance = await prisma.termsAcceptance.findFirst({
      where: { userId },
      orderBy: { acceptedAt: "desc" },
    });
    if (!latestAcceptance || latestAcceptance.termsVersion !== getCurrentTermsVersion()) {
      redirect("/accept-terms");
    }

    // One-time business-profile follow-up (new-campaign-widget spec,
    // section 2): once an admin has assigned this user an ad account, send
    // them to confirm/edit the seeded business details exactly once, before
    // they reach the dashboard. A user with no assignment yet still has no
    // BusinessProfile row (see app/api/admin/ad-accounts/assignment/route.ts),
    // so this never fires for the "account is being set up" waiting state.
    const profile = await prisma.businessProfile.findUnique({ where: { userId } });
    if (profile && !profile.profileConfirmedAt) {
      redirect("/complete-profile");
    }
  }

  return <DashboardShell>{children}</DashboardShell>;
}
