import CompleteProfileForm from "@/components/CompleteProfileForm";

// app/(dashboard)/layout.tsx redirects here, server-side, for a user whose
// BusinessProfile hasn't been confirmed yet (new-campaign-widget spec,
// section 2) - same gate pattern as app/accept-terms/page.tsx.
export default function CompleteProfilePage() {
  return (
    <main className="dashboard-shell flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <h1 className="text-[22px] font-bold" style={{ color: "var(--db-text-primary)" }}>
            Tell us about your business
          </h1>
          <p className="mt-2 text-[14px]" style={{ color: "var(--db-text-secondary)" }}>
            We&apos;ve pre-filled what we could from your connected account - confirm or edit these details so we
            can build better campaigns for you.
          </p>
        </div>

        <CompleteProfileForm />
      </div>
    </main>
  );
}
