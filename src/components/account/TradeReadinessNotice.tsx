"use client";

import { AlertTriangle, Check, ExternalLink, Loader2, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { TradeReadiness } from "@/lib/skins/preflight";

export type { TradeReadiness };

// Live Steam-side status of the buyer's account: can a trade offer actually
// reach them right now? Shown wherever the trade URL is managed so a trade
// hold (no Steam Guard Mobile) is visible before anyone tries to buy.
export function TradeReadinessNotice({
  readiness,
  loading,
  compact = false,
}: {
  readiness: TradeReadiness | null;
  loading?: boolean;
  compact?: boolean;
}) {
  if (loading && !readiness) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-[color:var(--color-text-tertiary)]">
        <Loader2 size={12} className="animate-spin" /> Checking your Steam account…
      </span>
    );
  }
  if (!readiness) return null;

  if (readiness.state === "ready") {
    return compact ? (
      <span className="text-xs text-[color:var(--color-success)]">Trade URL verified — ready to trade</span>
    ) : (
      <div className="flex items-center gap-2 rounded-xl border border-[color:var(--color-success)]/40 bg-[color:var(--color-success)]/10 px-4 py-3 text-sm font-semibold text-[color:var(--color-success)]">
        <Check size={16} /> Your trade URL is verified and Steam can deliver skins to you.
      </div>
    );
  }

  if (readiness.state === "no_trade_url") {
    return compact ? (
      <span className="text-xs text-[color:var(--color-text-secondary)]">Add your Trade URL to receive skins</span>
    ) : null;
  }

  const title =
    readiness.state === "trade_hold"
      ? readiness.steamGuard === "not_enabled"
        ? "Steam Guard is not enabled — skins can't be delivered"
        : `Steam trade hold: ${readiness.holdDays} day${readiness.holdDays === 1 ? "" : "s"} — skins can't be delivered yet`
      : readiness.state === "url_invalid"
        ? "Trade URL is out of date"
        : readiness.state === "inventory_private"
          ? "Steam inventory is private — skins can't be delivered"
        : "Couldn't check your Steam account";
  const tone = readiness.state === "unknown" ? "warning" : "danger";

  return (
    <div
      className={`mt-1 rounded-lg border px-3 py-2 text-xs ${
        tone === "danger"
          ? "border-[color:var(--color-danger)]/40 bg-[color:var(--color-danger)]/10 text-[color:var(--color-danger)]"
          : "border-[color:var(--color-warning,#d97706)]/40 bg-[color:var(--color-warning,#d97706)]/10 text-[color:var(--color-warning,#d97706)]"
      }`}
    >
      <div className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle size={13} className="shrink-0" /> {title}
      </div>
      <p className="mt-1 text-[color:var(--color-text-secondary)]">{readiness.message}</p>
      {readiness.state === "trade_hold" && readiness.steamGuard === "not_enabled" && (
        <a
          href="https://store.steampowered.com/mobile"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1.5 inline-flex items-center gap-1 font-semibold text-[color:var(--color-accent)] hover:underline"
        >
          How to enable Steam Guard Mobile <ExternalLink size={11} />
        </a>
      )}
      {readiness.state === "inventory_private" && (
        <a
          href="https://steamcommunity.com/my/edit/settings"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1.5 inline-flex items-center gap-1 font-semibold text-[color:var(--color-accent)] hover:underline"
        >
          Open Steam privacy settings <ExternalLink size={11} />
        </a>
      )}
      {readiness.state === "url_invalid" && (
        <a
          href="https://steamcommunity.com/id/me/tradeoffers/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1.5 inline-flex items-center gap-1 font-semibold text-[color:var(--color-accent)] hover:underline"
        >
          Copy your current trade URL from Steam <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}

// One-line "Steam Guard Mobile: Enabled / Not enabled" status, derived from the
// live trade-hold check (see steamGuardFromHold).
export function SteamGuardStatusRow({
  readiness,
  loading,
}: {
  readiness: TradeReadiness | null;
  loading?: boolean;
}) {
  let icon = <ShieldQuestion size={14} />;
  let text = "Checking…";
  let color = "text-[color:var(--color-text-tertiary)]";

  if (!loading || readiness) {
    if (readiness?.state === "ready" || readiness?.state === "inventory_private") {
      icon = <ShieldCheck size={14} />;
      text = "Enabled";
      color = "text-[color:var(--color-success)]";
    } else if (readiness?.state === "trade_hold" && readiness.steamGuard === "not_enabled") {
      icon = <ShieldAlert size={14} />;
      text = "Not enabled";
      color = "text-[color:var(--color-danger)]";
    } else if (readiness?.state === "trade_hold") {
      icon = <ShieldCheck size={14} />;
      text = `Enabled recently — trades on hold for ${readiness.holdDays} day${readiness.holdDays === 1 ? "" : "s"}`;
      color = "text-[color:var(--color-warning,#d97706)]";
    } else if (readiness?.state === "no_trade_url" || readiness?.state === "url_invalid") {
      text = "Add a valid trade URL to check";
    } else {
      text = "Couldn't check right now";
    }
  }

  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="text-[color:var(--color-text-secondary)]">Steam Guard Mobile</span>
      <span className={`inline-flex items-center gap-1 font-semibold ${color}`}>
        {loading && !readiness ? <Loader2 size={12} className="animate-spin" /> : icon} {text}
      </span>
    </div>
  );
}

// "Steam inventory: Public / Private". steamcommunity.com often rate-limits our
// servers, so "unknown" is common — then we just remind the buyer it must be
// public rather than claiming either way.
export function InventoryStatusRow({ readiness }: { readiness: TradeReadiness | null }) {
  if (!readiness || readiness.state === "no_trade_url") return null;
  const inv = "inventory" in readiness ? readiness.inventory : "unknown";
  const view =
    inv === "public"
      ? { text: "Public", color: "text-[color:var(--color-success)]", icon: <ShieldCheck size={14} /> }
      : inv === "private"
        ? { text: "Private", color: "text-[color:var(--color-danger)]", icon: <ShieldAlert size={14} /> }
        : { text: "Must be set to Public", color: "text-[color:var(--color-text-secondary)]", icon: <ShieldQuestion size={14} /> };
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="text-[color:var(--color-text-secondary)]">Steam inventory</span>
      {inv === "public" ? (
        <span className={`inline-flex items-center gap-1 font-semibold ${view.color}`}>
          {view.icon} {view.text}
        </span>
      ) : (
        <a
          href="https://steamcommunity.com/my/edit/settings"
          target="_blank"
          rel="noopener noreferrer"
          className={`inline-flex items-center gap-1 font-semibold hover:underline ${view.color}`}
        >
          {view.icon} {view.text} <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}
