"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, Check, CreditCard, ExternalLink, Landmark, Loader2, Lock, Smartphone, Wallet, X } from "lucide-react";
import { useSkinPrice } from "@/components/shared/SkinPrice";
import { useCurrency } from "@/providers/CurrencyProvider";

export type PurchaseState = "anon" | "no-steam" | "no-trade-url" | "ready";

interface Fees {
  itemPrice: number;
  serviceFee: number;
  total: number;
}

interface Quote {
  ok: true;
  available: boolean;
  currency: string;
  fees: Fees;
  balance: number;
  shortfall: number;
  balanceEur: number;
  sufficient: boolean;
  // Server-side deliverability check (Steam trade hold, trade URL, stock).
  deliverable?: boolean;
  blockCode?: string | null;
  blockReason?: string | null;
}

// Codes from the deliverability check that mean "this skin can't reach you".
const PREFLIGHT_CODES = new Set([
  "steam_trade_hold",
  "steam_trade_url_invalid",
  "steam_inventory_private",
  "item_unavailable",
  "item_price_moved",
  "delivery_unavailable",
  "check_unavailable",
]);

export function TradeSetupModal({
  open,
  onClose,
  initialState,
  locale,
  skinName,
  price,
  priceValue,
  listingId,
  next,
}: {
  open: boolean;
  onClose: () => void;
  initialState: PurchaseState;
  locale: string;
  skinName: string;
  price: string;
  priceValue: number;
  listingId: string;
  next: string;
}) {
  const fmt = useSkinPrice();
  const { currency } = useCurrency();
  const [state, setState] = useState<PurchaseState>(initialState);
  const [tradeUrl, setTradeUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [soldOut, setSoldOut] = useState(false);
  const [done, setDone] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"BASIC_CARD" | "APPLEPAYTOKEN" | "OPENBANKING" | "balance">("BASIC_CARD");
  const [quote, setQuote] = useState<Quote | null>(null);
  // Starts true: until the first quote lands we don't know the balance, so the
  // balance option reads as "checking" rather than as ready to charge.
  const [quoteLoading, setQuoteLoading] = useState(true);
  // Bumped to re-read the balance after the server refuses a balance payment.
  const [quoteNonce, setQuoteNonce] = useState(0);

  // Site balance for this listing, straight from the server (wallet money is
  // EUR, listings are priced in their own currency, so only the server can say
  // whether the balance covers it). Paying from balance stays blocked until
  // this says it is covered; the purchase route checks again anyway.
  useEffect(() => {
    if (!open || state !== "ready") return;
    let cancelled = false;
    fetch(`/api/skins/purchase/quote?listingId=${encodeURIComponent(listingId)}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return;
        setQuote(json?.ok ? (json as Quote) : null);
        setQuoteLoading(false);
      })
      .catch(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, state, listingId, quoteNonce]);

  if (!open) return null;

  const steamHref = `/api/auth/steam?locale=${locale}&next=${encodeURIComponent(next)}`;
  // Signed-in email-only buyer: attach Steam to the SAME account instead of
  // spinning up a duplicate Steam-only user.
  const steamLinkHref = `${steamHref}&link=1`;
  const authHref = `/${locale}/auth?next=${encodeURIComponent(next)}`;

  // Buyer-facing fee breakdown. Mirrors computeFees() on the server; the
  // authoritative total comes back from the purchase response.
  const fees: Fees = {
    itemPrice: priceValue,
    serviceFee: 0,
    total: priceValue,
  };

  const saveTradeUrl = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/account/trade-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tradeUrl }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not save trade URL");
        return;
      }
      setState("ready");
    } catch {
      setError("Network error, please retry");
    } finally {
      setSaving(false);
    }
  };

  const confirmPurchase = async () => {
    if (paymentMethod === "balance" && quote && !quote.sufficient) {
      setBuyError(
        `Not enough balance — you're ${fmt(quote.shortfall)} short. Top up, or pay by card instead.`,
      );
      return;
    }
    setBuying(true);
    setBuyError(null);
    try {
      const res = await fetch("/api/skins/purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ listingId, paymentMethod, currency }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (json.code === "no_steam") {
          setState("no-steam");
        } else if (json.code === "no_trade_url") {
          setState("no-trade-url");
        } else if (json.code === "sold" || json.code === "not_found") {
          setSoldOut(true);
        } else if (json.code === "steam_trade_url_invalid") {
          setState("no-trade-url");
        } else if (json.code === "item_unavailable") {
          setSoldOut(true);
        } else if (PREFLIGHT_CODES.has(json.code)) {
          // Re-read so the blocking notice below matches what the server said.
          setQuoteLoading(true);
          setQuoteNonce((n) => n + 1);
        } else if (json.code === "insufficient_balance") {
          // Balance moved under us (or another tab spent it) — re-read it so
          // the panel below matches what the server just refused.
          setQuoteLoading(true);
          setQuoteNonce((n) => n + 1);
        }
        setBuyError(json.error ?? "Could not complete the purchase.");
        return;
      }
      if (json.redirectUrl) {
        window.location.href = json.redirectUrl;
        return;
      }
      setDone(true);
    } catch {
      setBuyError("Network error, please retry.");
    } finally {
      setBuying(false);
    }
  };

  // Paying from balance is held back while the balance is known to be short, or
  // while it is still unknown — the one thing we must not do is wave the buyer
  // through to a charge that cannot settle.
  const balanceBlocked =
    paymentMethod === "balance" &&
    (quoteLoading || (quote != null && !quote.sufficient));
  // Delivery can't succeed (trade hold, stale trade URL, out of stock) — block
  // every payment method so no one pays for a skin that won't arrive.
  const deliveryBlocked = quote != null && quote.deliverable === false;
  const isTradeHold = quote?.blockCode === "steam_trade_hold";

  let payLabel: string;
  if (deliveryBlocked) payLabel = "Can't deliver to your Steam";
  else if (quoteLoading && !quote) payLabel = "Checking delivery…";
  else if (paymentMethod !== "balance") payLabel = `Pay ${price}`;
  else if (quoteLoading) payLabel = "Checking balance…";
  else if (balanceBlocked) payLabel = "Balance too low";
  else payLabel = `Pay from Balance ${price}`;

  const step = state === "anon" || state === "no-steam" ? 1 : state === "no-trade-url" ? 2 : 3;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="glass relative w-full max-w-md rounded-2xl border border-[color:var(--color-border)] p-6">
        <button onClick={onClose} className="absolute right-4 top-4 text-[color:var(--color-text-tertiary)] hover:text-[color:var(--color-text)]">
          <X className="h-5 w-5" />
        </button>

        {/* stepper */}
        <div className="mb-5 flex items-center gap-2">
          {[1, 2, 3].map((n) => (
            <div key={n} className="flex flex-1 items-center gap-2">
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                  step > n
                    ? "bg-[color:var(--color-success)] text-black"
                    : step === n
                      ? "bg-[color:var(--color-primary)] text-[color:var(--color-primary-fg)]"
                      : "bg-[color:var(--color-bg-tertiary)] text-[color:var(--color-text-tertiary)]"
                }`}
              >
                {step > n ? <Check className="h-3.5 w-3.5" /> : n}
              </span>
              {n < 3 && <span className="h-px flex-1 bg-[color:var(--color-border)]" />}
            </div>
          ))}
        </div>

        {state === "anon" && (
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[color:var(--color-primary-tint)]">
              <Lock className="h-5 w-5 text-[color:var(--color-primary)]" />
            </div>
            <h3 className="font-display text-lg font-bold text-[color:var(--color-text)]">Sign in to buy</h3>
            <p className="mt-1 text-sm text-[color:var(--color-text-secondary)]">
              Create an account to buy <span className="font-semibold text-[color:var(--color-text)]">{skinName}</span>.
              You&apos;ll link Steam in the next step to receive the skin.
            </p>
            <Link
              href={authHref}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[color:var(--color-primary)] px-5 py-3 text-sm font-bold text-[color:var(--color-primary-fg)] shadow-[var(--shadow-glow-volt)] hover:brightness-110"
            >
              Continue with Email
            </Link>
          </div>
        )}

        {state === "no-steam" && (
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[color:var(--color-primary-tint)]">
              <Lock className="h-5 w-5 text-[color:var(--color-primary)]" />
            </div>
            <h3 className="font-display text-lg font-bold text-[color:var(--color-text)]">Link your Steam account</h3>
            <p className="mt-1 text-sm text-[color:var(--color-text-secondary)]">
              Skins are delivered through Steam. Link your Steam account to receive{" "}
              <span className="font-semibold text-[color:var(--color-text)]">{skinName}</span> — your ConSkins
              account stays the same.
            </p>
            <a
              href={steamLinkHref}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#171a21] px-5 py-3 text-sm font-bold text-white hover:brightness-125"
            >
              Link Steam account
            </a>
            <p className="mt-2 text-center text-xs text-[color:var(--color-text-tertiary)]">
              We never see your Steam password. Auth is handled by Steam OpenID.
            </p>
          </div>
        )}

        {state === "no-trade-url" && (
          <div>
            <h3 className="font-display text-lg font-bold text-[color:var(--color-text)]">Add your Trade URL</h3>
            <p className="mt-1 text-sm text-[color:var(--color-text-secondary)]">
              We send skins to your Steam via a trade offer. Paste your Trade URL below.
            </p>
            <a
              href="https://steamcommunity.com/id/me/tradeoffers/privacy"
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--color-accent)] hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Where do I find it?
            </a>
            <input
              value={tradeUrl}
              onChange={(e) => setTradeUrl(e.target.value)}
              placeholder="https://steamcommunity.com/tradeoffer/new/?partner=…&token=…"
              className="mt-3 w-full rounded-lg border border-[color:var(--color-border)] bg-[color:var(--color-bg)] px-3 py-2 text-sm text-[color:var(--color-text)] outline-none focus:border-[color:var(--color-primary)]"
            />
            {error && <p className="mt-2 text-sm text-[color:var(--color-danger)]">{error}</p>}
            <button
              onClick={saveTradeUrl}
              disabled={saving || !tradeUrl}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[color:var(--color-primary)] px-5 py-3 text-sm font-bold text-[color:var(--color-primary-fg)] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save & continue
            </button>
            <p className="mt-2 text-center text-xs text-[color:var(--color-text-tertiary)]">
              Make sure Steam Mobile Guard is active and your inventory is public.
            </p>
          </div>
        )}

        {state === "ready" && (
          <div>
            {done ? (
              <div className="text-center">
                <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[color:var(--color-success)]/15">
                  <Check className="h-5 w-5 text-[color:var(--color-success)]" />
                </div>
                <h3 className="font-display text-lg font-bold text-[color:var(--color-text)]">Trade offer on its way</h3>
                <p className="mt-1 text-sm text-[color:var(--color-text-secondary)]">
                  We&apos;re sending <span className="font-semibold text-[color:var(--color-text)]">{skinName}</span> to your
                  Steam. Accept the offer to receive it — track progress in My Trades.
                </p>
                <Link
                  href={`/${locale}/account/trades`}
                  className="mt-5 flex w-full items-center justify-center rounded-xl bg-[color:var(--color-primary)] px-5 py-3 text-sm font-bold text-[color:var(--color-primary-fg)]"
                >
                  View my trades
                </Link>
                <button onClick={onClose} className="mt-2 w-full rounded-xl border border-[color:var(--color-border)] px-5 py-3 text-sm font-semibold text-[color:var(--color-text)]">
                  Keep browsing
                </button>
              </div>
            ) : (
              <>
                <h3 className="font-display text-lg font-bold text-[color:var(--color-text)]">Confirm purchase</h3>
                <div className="mt-4 rounded-lg border border-[color:var(--color-border)] bg-[color:var(--color-bg)] p-3">
                  <div className="mb-2 border-b border-[color:var(--color-border)] pb-2 text-sm font-semibold text-[color:var(--color-text)]">
                    {skinName}
                  </div>
                  <div className="flex items-center justify-between py-0.5 text-sm">
                    <span className="text-[color:var(--color-text-secondary)]">Item price</span>
                    <span className="tnum text-[color:var(--color-text)]">{fmt(fees.itemPrice)}</span>
                  </div>
                  <div className="flex items-center justify-between py-0.5 text-sm">
                    <span className="text-[color:var(--color-text-secondary)]">Buyer protection</span>
                    <span className="tnum font-semibold text-[color:var(--color-success)]">Free</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-[color:var(--color-border)] pt-2 text-sm">
                    <span className="font-semibold text-[color:var(--color-text)]">Total</span>
                    <span className="tnum font-bold text-[color:var(--color-text)]">{fmt(fees.total)}</span>
                  </div>
                </div>

                {/* payment method */}
                <div className="mt-3">
                  <span className="text-xs font-semibold text-[color:var(--color-text-secondary)]">Payment method</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("BASIC_CARD")}
                      className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                        paymentMethod === "BASIC_CARD"
                          ? "border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/10 text-[color:var(--color-text)]"
                          : "border-[color:var(--color-border)] bg-[color:var(--color-bg)] text-[color:var(--color-text-secondary)] hover:border-[color:var(--color-text-tertiary)]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[color:var(--color-text)]">
                        <CreditCard className="h-3.5 w-3.5" />
                        Card
                      </div>
                      <span className="mt-0.5 text-[11px] text-[color:var(--color-text-tertiary)]">
                        Visa / MC
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("APPLEPAYTOKEN")}
                      className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                        paymentMethod === "APPLEPAYTOKEN"
                          ? "border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/10 text-[color:var(--color-text)]"
                          : "border-[color:var(--color-border)] bg-[color:var(--color-bg)] text-[color:var(--color-text-secondary)] hover:border-[color:var(--color-text-tertiary)]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[color:var(--color-text)]">
                        <Smartphone className="h-3.5 w-3.5" />
                        Apple Pay
                      </div>
                      <span className="mt-0.5 text-[11px] text-[color:var(--color-text-tertiary)]">
                        Express Pay
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("OPENBANKING")}
                      className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                        paymentMethod === "OPENBANKING"
                          ? "border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/10 text-[color:var(--color-text)]"
                          : "border-[color:var(--color-border)] bg-[color:var(--color-bg)] text-[color:var(--color-text-secondary)] hover:border-[color:var(--color-text-tertiary)]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[color:var(--color-text)]">
                        <Landmark className="h-3.5 w-3.5" />
                        Open Banking
                      </div>
                      <span className="mt-0.5 text-[11px] text-[color:var(--color-text-tertiary)]">
                        Bank transfer
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("balance")}
                      className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                        paymentMethod === "balance"
                          ? "border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/10 text-[color:var(--color-text)]"
                          : "border-[color:var(--color-border)] bg-[color:var(--color-bg)] text-[color:var(--color-text-secondary)] hover:border-[color:var(--color-text-tertiary)]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[color:var(--color-text)]">
                        <Wallet className="h-3.5 w-3.5" />
                        Site Balance
                      </div>
                      <span className="mt-0.5 text-[11px] text-[color:var(--color-text-tertiary)]">
                        {quoteLoading && !quote
                          ? "Checking balance…"
                          : quote
                            ? `You have ${fmt(quote.balance)}`
                            : "Pay with balance"}
                      </span>
                    </button>
                  </div>
                </div>

                {paymentMethod === "balance" && quote && !quote.sufficient && (
                  <div className="mt-3 rounded-lg border border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning)]/10 px-3 py-2 text-sm text-[color:var(--color-warning)]">
                    <p className="font-semibold">Not enough site balance</p>
                    <p className="mt-0.5 text-xs">
                      This skin costs {fmt(quote.fees.total)} and your balance is{" "}
                      {fmt(quote.balance)} — {fmt(quote.shortfall)} short.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs font-semibold">
                      <Link
                        href={`/${locale}/account/wallet`}
                        className="underline hover:no-underline"
                      >
                        Top up balance
                      </Link>
                      <button
                        type="button"
                        onClick={() => setPaymentMethod("BASIC_CARD")}
                        className="underline hover:no-underline"
                      >
                        Or pay by card
                      </button>
                    </div>
                  </div>
                )}

                {deliveryBlocked && (
                  <div className="mt-3 rounded-lg border border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning)]/10 px-3 py-2 text-sm text-[color:var(--color-warning)]">
                    <p className="font-semibold">
                      {isTradeHold
                        ? "Steam Guard / trade hold on your account"
                        : quote?.blockCode === "steam_inventory_private"
                          ? "Your Steam inventory is private"
                          : "This skin can't be delivered right now"}
                    </p>
                    <p className="mt-0.5 text-xs">{quote?.blockReason}</p>
                    {isTradeHold && (
                      <a
                        href="https://store.steampowered.com/mobile"
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-block text-xs font-semibold underline hover:no-underline"
                      >
                        How to enable Steam Guard Mobile Authenticator
                      </a>
                    )}
                    {quote?.blockCode === "steam_trade_url_invalid" && (
                      <button
                        type="button"
                        onClick={() => setState("no-trade-url")}
                        className="mt-2 text-xs font-semibold underline hover:no-underline"
                      >
                        Update trade URL
                      </button>
                    )}
                    {quote?.blockCode === "steam_inventory_private" && (
                      <a
                        href="https://steamcommunity.com/my/edit/settings"
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 mr-3 inline-block text-xs font-semibold underline hover:no-underline"
                      >
                        Open Steam privacy settings
                      </a>
                    )}
                    {(quote?.blockCode === "check_unavailable" || quote?.blockCode === "steam_inventory_private") && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuoteLoading(true);
                          setQuoteNonce((n) => n + 1);
                        }}
                        className="mt-2 text-xs font-semibold underline hover:no-underline"
                      >
                        Check again
                      </button>
                    )}
                  </div>
                )}

                {buyError && !deliveryBlocked && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-[color:var(--color-danger)]/40 bg-[color:var(--color-danger)]/10 px-3 py-2 text-sm text-[color:var(--color-danger)]">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    {buyError}
                  </div>
                )}

                {soldOut ? (
                  <button
                    onClick={onClose}
                    className="mt-4 w-full rounded-xl border border-[color:var(--color-border)] px-5 py-3 text-sm font-semibold text-[color:var(--color-text)]"
                  >
                    Browse other offers
                  </button>
                ) : (
                  <button
                    onClick={confirmPurchase}
                    disabled={buying || balanceBlocked || deliveryBlocked || (quoteLoading && !quote)}
                    className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[color:var(--color-primary)] px-5 py-3 text-sm font-bold text-[color:var(--color-primary-fg)] shadow-[var(--shadow-glow-volt)] disabled:opacity-50"
                  >
                    {buying && <Loader2 className="h-4 w-4 animate-spin" />}
                    {payLabel}
                  </button>
                )}
                <p className="mt-2 text-center text-xs text-[color:var(--color-text-tertiary)]">
                  {paymentMethod !== "balance"
                    ? "Redirecting to secure payment page. Nothing is taken from your site balance."
                    : "Paid from your site balance. The skin is sent to your Steam via trade offer right after."}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
