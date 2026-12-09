"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Field, inputClassName, inputStyle } from "@/components/dashboard/settings/Field";

// One-time follow-up for the campaign widget's BusinessProfile (new-
// campaign-widget spec, section 2). app/(dashboard)/layout.tsx redirects
// here, server-side, until the user has confirmed/edited the business
// details an admin's ad-account assignment seeded.
export default function CompleteProfileForm() {
  const router = useRouter();
  const [businessName, setBusinessName] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [phone, setPhone] = useState("");
  const [city, setCity] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/business-profile");
        const data = await res.json();
        if (cancelled) return;
        if (res.ok) {
          setBusinessName(data.businessName ?? "");
          setWebsiteUrl(data.websiteUrl ?? "");
          setPhone(data.phone ?? "");
          setCity(data.city ?? "");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/business-profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessName, websiteUrl, phone, city }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not save your business details.");
        return;
      }
      router.replace("/summary");
    } catch {
      setError("Network error - please try again.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <p className="text-center text-[14px]" style={{ color: "var(--db-text-secondary)" }}>
        Loading…
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Field label="Business name">
        <input
          value={businessName}
          onChange={(e) => setBusinessName(e.target.value)}
          className={inputClassName}
          style={inputStyle}
          placeholder="Your business name"
        />
      </Field>
      <Field label="Website">
        <input
          value={websiteUrl}
          onChange={(e) => setWebsiteUrl(e.target.value)}
          className={inputClassName}
          style={inputStyle}
          placeholder="https://example.com"
          type="url"
        />
      </Field>
      <Field label="Phone">
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className={inputClassName}
          style={inputStyle}
          placeholder="(555) 555-5555"
          type="tel"
        />
      </Field>
      <Field label="City">
        <input
          value={city}
          onChange={(e) => setCity(e.target.value)}
          className={inputClassName}
          style={inputStyle}
          placeholder="Your city"
        />
      </Field>

      {error && (
        <p className="text-[13px]" style={{ color: "var(--db-danger-text)" }}>
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={save}
        disabled={saving}
        className="rounded-[var(--db-radius-pill)] px-4 py-2.5 text-[15px] font-medium text-white disabled:opacity-50"
        style={{ background: "var(--db-accent)" }}
      >
        {saving ? "Saving…" : "Continue"}
      </button>
    </div>
  );
}
