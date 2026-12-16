"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { explainPurchaseFailure } from "@/lib/skins/failure-reasons";

const POLL_MS = 5_000;
// Stop after ~15 minutes; by then the trade is either done or stuck, and
// reopening the page starts a fresh watch.
const MAX_POLLS = Math.round((15 * 60_000) / POLL_MS);

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-[color:var(--color-warning)]/15 text-[color:var(--color-warning)]",
  delivering: "bg-[color:var(--color-accent)]/15 text-[color:var(--color-accent)]",
  trade_sent: "bg-[color:var(--color-accent)]/15 text-[color:var(--color-accent)]",
  completed: "bg-[color:var(--color-success)]/15 text-[color:var(--color-success)]",
  failed: "bg-[color:var(--color-danger)]/15 text-[color:var(--color-danger)]",
};

const STATUS_LABELS: Record<string, string> = {
  // Waiting for the card payment to be confirmed.
  pending: "Awaiting payment",
  // Payment confirmed; the provider is sourcing the skin for the trade offer.
  delivering: "Paid · delivering skin",
  trade_sent: "Trade offer sent",
  completed: "Delivered",
  failed: "Failed",
};

function isOpen(status: string): boolean {
  return status === "pending" || status === "delivering" || status === "trade_sent";
}

/**
 * Live delivery status for one purchase. Polls the owner-scoped status endpoint
 * (which reconciles against the fulfilment provider) so the badge and the Steam
 * trade offer link appear as soon as the skin is on its way — the page used to
 * show whatever was true at render time and only caught up on a reload.
 */
export function TradeStatus({
  purchaseId,
  initialStatus,
  initialTradeOfferUrl,
  initialError = null,
  charged,
}: {
  purchaseId: string;
  initialStatus: string;
  initialTradeOfferUrl: string | null;
  initialError?: string | null;
  // Whether money was taken; decides "refunded" vs "not charged" wording.
  charged?: boolean;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [offerUrl, setOfferUrl] = useState(initialTradeOfferUrl);
  const [error, setError] = useState(initialError);
  const [wasCharged, setWasCharged] = useState(charged);

  useEffect(() => {
    if (!isOpen(status)) return;

    let cancelled = false;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = () => {
      fetch(`/api/skins/purchase/${purchaseId}/status`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (cancelled || !data) return;
          const next = data.displayStatus ?? data.status;
          if (typeof next === "string") setStatus(next);
          if (typeof data.tradeOfferUrl === "string") setOfferUrl(data.tradeOfferUrl);
          if (typeof data.error === "string" || data.error === null) setError(data.error);
          if (typeof data.charged === "boolean") setWasCharged(data.charged);
        })
        .catch(() => {
          // Transient failure — the next tick tries again.
        })
        .finally(() => {
          if (cancelled) return;
          polls += 1;
          if (polls < MAX_POLLS) timer = setTimeout(tick, POLL_MS);
        });
    };

    timer = setTimeout(tick, POLL_MS);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [purchaseId, status]);

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <span
        className={`rounded-full px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-[0.12em] ${
          STATUS_STYLES[status] ?? STATUS_STYLES.pending
        }`}
      >
        {STATUS_LABELS[status] ?? status.replace("_", " ")}
      </span>
      {status === "failed" && <FailureDetails error={error} charged={wasCharged} />}
      {status === "delivering" && (
        <span className="text-[11px] text-[color:var(--color-text-tertiary)]">
          Trade offer usually arrives within 5–10 min
        </span>
      )}
      {status === "trade_sent" && (
        <span className="max-w-[240px] text-right text-[11px] text-[color:var(--color-warning)]">
          Accept it in Steam within ~10 min — otherwise it&apos;s cancelled and refunded
        </span>
      )}
      {offerUrl && status !== "failed" && (
        <a
          href={offerUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[color:var(--color-accent)] hover:underline"
        >
          <ExternalLink className="h-3 w-3" />
          {status === "completed" ? "View trade offer" : "Accept trade offer"}
        </a>
      )}
    </div>
  );
}

function FailureDetails({ error, charged }: { error: string | null; charged?: boolean }) {
  const why = explainPurchaseFailure(error, { charged });
  const external = why.action?.href.startsWith("http");
  return (
    <div className="flex max-w-[260px] flex-col items-end gap-0.5 text-right">
      <span className="text-[11px] font-semibold text-[color:var(--color-text-secondary)]">{why.title}</span>
      <span className="text-[11px] text-[color:var(--color-text-tertiary)]">{why.detail}</span>
      {why.action && (
        <a
          href={why.action.href}
          {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[color:var(--color-accent)] hover:underline"
        >
          {why.action.label}
          {external && <ExternalLink className="h-3 w-3" />}
        </a>
      )}
    </div>
  );
}
