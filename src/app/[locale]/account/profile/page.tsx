"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { Button } from "@/components/ui/Button";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { profileSchema, type ProfileFormData } from "@/lib/validators/profile";
import { useAuth } from "@/providers/AuthProvider";
import { toast } from "sonner";
import { Check, Link2, Lock, ShieldCheck } from "lucide-react";
import { Link } from "@/i18n/routing";
import { InventoryStatusRow, SteamGuardStatusRow, TradeReadinessNotice, type TradeReadiness } from "@/components/account/TradeReadinessNotice";

const INPUT =
  "w-full rounded-lg border border-[color:var(--color-line)] bg-[color:var(--color-bg-elevated)] px-3 py-2.5 text-sm text-[color:var(--color-text)] placeholder:text-[color:var(--color-text-tertiary)] focus:border-[color:var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[color:var(--color-primary)]/20";

interface MeSteam {
  personaName: string | null;
  avatarFull: string | null;
  avatar: string | null;
  profileUrl: string | null;
  tradeUrlVerified: boolean;
}

export default function ProfilePage() {
  const t = useTranslations("account");
  const common = useTranslations("common");
  const locale = useLocale();
  const { user, refresh } = useAuth();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [steam, setSteam] = useState<MeSteam | null>(null);
  const [hasPassword, setHasPassword] = useState(true);
  const [email, setEmail] = useState("");
  const [hasEmail, setHasEmail] = useState(true);
  const [readiness, setReadiness] = useState<TradeReadiness | null>(null);
  const [readinessLoading, setReadinessLoading] = useState(true);

  const { register, handleSubmit, formState: { errors }, reset } = useForm<ProfileFormData>({
    resolver: zodResolver(profileSchema),
  });

  const loadMe = () => {
    fetch("/api/auth/me")
      .then((res) => res.json())
      .then((data) => {
        if (data.user) {
          reset({ name: data.user.name || "", phone: data.user.phone || "" });
          setSteam(data.user.steam ?? null);
          setHasPassword(Boolean(data.user.hasPassword));
          setEmail(data.user.email || "");
          setHasEmail(Boolean(data.user.email));
        }
      });
    // Live Steam check — the stored "verified" flag can't see trade holds.
    fetch("/api/account/trade-url")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setReadiness(data?.readiness ?? null))
      .catch(() => setReadiness(null))
      .finally(() => setReadinessLoading(false));
  };

  useEffect(() => {
    if (user) loadMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    const s = searchParams.get("steam");
    if (s === "linked") toast.success("Steam account linked.");
    else if (s === "taken") toast.error("That Steam account is already linked to another user.");
    else if (s === "already") toast.error("Your account is already linked to a different Steam account.");
  }, [searchParams]);

  const onSubmit = async (data: ProfileFormData) => {
    setLoading(true);
    try {
      const res = await fetch("/api/account/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: data.name,
          phone: data.phone,
          ...(user?.email ? {} : { email }),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error || "Failed to update profile");
        return;
      }
      await refresh();
      loadMe();
      toast.success(t("editProfile"));
    } catch {
      toast.error("Failed to update profile");
    } finally {
      setLoading(false);
    }
  };

  const steamLinkHref =
    `/api/auth/steam?locale=${locale}&link=1&next=${encodeURIComponent(`/${locale}/account/profile`)}`;

  return (
    <div className="max-w-lg">
      <h1 className="mb-6 font-serif text-2xl font-medium tracking-tight text-[color:var(--color-text)] sm:text-3xl">
        {t("editProfile")}
      </h1>

      <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4">
        <div>
          <label className="mb-1 block text-sm font-medium text-[color:var(--color-text-secondary)]">Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            readOnly={hasEmail}
            placeholder={hasEmail ? undefined : "Add an email to finish registration"}
            className={`${INPUT} ${hasEmail ? "opacity-60" : ""}`}
          />
          {!hasEmail && (
            <p className="mt-1 text-xs text-[color:var(--color-text-secondary)]">
              Add an email and set a password below to sign in without Steam.
            </p>
          )}
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-[color:var(--color-text-secondary)]">Name</label>
          <input
            {...register("name")}
            className={`${INPUT} ${errors.name ? "!border-[color:var(--color-danger)]" : ""}`}
          />
          {errors.name && <p className="mt-1 text-xs text-[color:var(--color-danger)]">{errors.name.message}</p>}
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-[color:var(--color-text-secondary)]">Phone</label>
          <input {...register("phone")} className={INPUT} />
        </div>
        <Button type="submit" color="primary" isLoading={loading}>{common("save")}</Button>
      </form>

      {/* Linked accounts */}
      <section className="mt-10">
        <h2 className="mb-3 flex items-center gap-2 font-serif text-xl font-medium tracking-tight text-[color:var(--color-text)]">
          <Link2 size={18} className="text-[color:var(--color-primary)]" /> Linked accounts
        </h2>
        <div className="rounded-2xl border border-[color:var(--color-line)] bg-[color:var(--color-bg-elevated)] p-5">
          {steam ? (
            <>
            <div className="flex items-center gap-3">
              <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[color:var(--color-primary-tint)]">
                {steam.avatarFull || steam.avatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={steam.avatarFull || steam.avatar || ""} alt="" className="h-full w-full object-cover" />
                ) : (
                  <ShieldCheck size={18} className="text-[color:var(--color-primary)]" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-[color:var(--color-text)]">
                  {steam.personaName || "Steam account"}
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-[color:var(--color-success)]/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-[color:var(--color-success)]">
                    <Check size={10} /> Linked
                  </span>
                </div>
                <div className="text-xs text-[color:var(--color-text-secondary)]">
                  <TradeReadinessNotice readiness={readiness} loading={readinessLoading} compact />
                </div>
                {(readiness?.state === "no_trade_url" || readiness?.state === "url_invalid") && (
                  <Link
                    href="/account/trade-url"
                    className="mt-1.5 inline-block text-xs font-semibold text-[color:var(--color-accent)] hover:underline"
                  >
                    {readiness.state === "no_trade_url" ? "Add trade URL" : "Update trade URL"}
                  </Link>
                )}
              </div>
            </div>
            <div className="mt-4 border-t border-[color:var(--color-line)] pt-3">
              <div className="flex flex-col gap-2">
                <SteamGuardStatusRow readiness={readiness} loading={readinessLoading} />
                <InventoryStatusRow readiness={readiness} />
              </div>
            </div>
            </>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="text-sm font-semibold text-[color:var(--color-text)]">Steam not linked</div>
                <div className="text-xs text-[color:var(--color-text-secondary)]">
                  Link Steam to receive skins. Your ConSkins account stays the same.
                </div>
              </div>
              <a
                href={steamLinkHref}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#171a21] px-4 text-sm font-bold text-white transition hover:brightness-125"
              >
                Link Steam
              </a>
            </div>
          )}
        </div>
      </section>

      {/* Password */}
      <section className="mt-10">
        <h2 className="mb-3 flex items-center gap-2 font-serif text-xl font-medium tracking-tight text-[color:var(--color-text)]">
          <Lock size={18} className="text-[color:var(--color-primary)]" /> {hasPassword ? "Change password" : "Set a password"}
        </h2>
        <PasswordForm hasPassword={hasPassword} onDone={loadMe} />
      </section>
    </div>
  );
}

function PasswordForm({ hasPassword, onDone }: { hasPassword: boolean; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Could not update password.");
        return;
      }
      toast.success(hasPassword ? "Password changed." : "Password set.");
      setCurrent("");
      setNext("");
      setConfirm("");
      onDone();
    } catch {
      toast.error("Network error, please retry.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl border border-[color:var(--color-line)] bg-[color:var(--color-bg-elevated)] p-5">
      {hasPassword && (
        <div>
          <label className="mb-1 block text-sm font-medium text-[color:var(--color-text-secondary)]">Current password</label>
          <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required className={INPUT} />
        </div>
      )}
      <div>
        <label className="mb-1 block text-sm font-medium text-[color:var(--color-text-secondary)]">New password</label>
        <input type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={6} className={INPUT} />
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium text-[color:var(--color-text-secondary)]">Confirm new password</label>
        <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={6} className={INPUT} />
      </div>
      <Button type="submit" color="primary" isLoading={saving}>{hasPassword ? "Change password" : "Set password"}</Button>
    </form>
  );
}
