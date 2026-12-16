// Buyer-facing explanation for a failed skin purchase, from the raw
// providerError we store (SIH / Transfermit / our own messages). Shared by the
// trades list and the status endpoint so every failure says what happened,
// whether money was taken, and what the buyer can do — instead of a generic
// "Delivery failed" that turns into a support question.

export interface FailureExplanation {
  title: string;
  detail: string;
  // false → nothing was charged; true → charged and refunded to site balance.
  refunded: boolean;
  action?: { label: string; href: string };
}

const REFUND = "The full amount was refunded to your ConSkins balance.";

// Did money actually leave the buyer for this purchase? Balance purchases are
// debited up front; card purchases only once the gateway confirmed payment
// (providerStatus "paid") or the order reached SIH. Legacy rows without
// paidWith predate payments and never charged anyone.
export function wasCharged(p: {
  paidWith: string | null;
  provider: string | null;
  providerStatus: string | null;
}): boolean {
  if (!p.paidWith) return false;
  if (p.paidWith === "balance") return true;
  return p.provider === "sih" || p.providerStatus === "paid";
}

export function explainPurchaseFailure(
  error: string | null | undefined,
  opts: { charged?: boolean } = {},
): FailureExplanation {
  const why = explainRaw(error);
  // A failure that happened before any money moved must not claim a refund.
  if (opts.charged === false && why.refunded) {
    return { ...why, refunded: false, detail: why.detail.replace(REFUND, "You were not charged.") };
  }
  return why;
}

function explainRaw(error: string | null | undefined): FailureExplanation {
  const e = (error ?? "").toLowerCase();

  // ── Never charged ────────────────────────────────────────────────────────
  if (e.includes("payment cancelled") || e.includes("payment canceled")) {
    return { title: "Payment cancelled", detail: "The card payment was cancelled. You were not charged.", refunded: false };
  }
  if (e.includes("payment declined") || e.includes("payment rejected") || e.includes("payment failed")) {
    return {
      title: "Card declined",
      detail: "Your bank declined the payment. You were not charged — try another card or pay from balance.",
      refunded: false,
    };
  }
  if (e.includes("payment expired")) {
    return { title: "Payment expired", detail: "The payment page expired before it was completed. You were not charged.", refunded: false };
  }
  if (e.startsWith("payment gateway") || e.includes("transfermit")) {
    return {
      title: "Payment service unavailable",
      detail: "The card payment service didn't respond. You were not charged — please try again in a few minutes.",
      refunded: false,
    };
  }
  if (e.includes("balance debit")) {
    return { title: "Balance payment failed", detail: "We couldn't debit your balance. You were not charged.", refunded: false };
  }
  if (e.startsWith("payment")) {
    return { title: "Payment not completed", detail: "The payment was not completed. You were not charged.", refunded: false };
  }

  // ── Charged, then refunded: buyer-side Steam problems ───────────────────
  if (e.includes("steam guard") || e.includes("escrow") || e.includes("trade hold")) {
    return {
      title: "Steam Guard not enabled",
      detail: `Steam holds trades for accounts without Steam Guard Mobile Authenticator, so the skin couldn't be sent. Enable it in the Steam app and buy again once the hold is lifted. ${REFUND}`,
      refunded: true,
      action: { label: "Enable Steam Guard Mobile", href: "https://store.steampowered.com/mobile" },
    };
  }
  if (e.includes("private inventory") || e.includes("inventory is private")) {
    return {
      title: "Steam inventory is private",
      detail: `Your Steam inventory is set to private, so the trade offer couldn't be sent. Set Inventory to Public in your Steam privacy settings and buy again. ${REFUND}`,
      refunded: true,
      action: { label: "Open Steam privacy settings", href: "https://steamcommunity.com/my/edit/settings" },
    };
  }
  if (e.includes("receiver")) {
    return {
      title: "Trade offer not accepted",
      detail: `The trade offer was sent but not accepted in time (about 10 minutes), so it was cancelled. Next time, accept it in Steam right away. ${REFUND}`,
      refunded: true,
    };
  }
  if (e.includes("trade url") || e.includes("token") || e.includes("no steam")) {
    return {
      title: "Trade URL problem",
      detail: `Your Steam trade URL was missing or out of date, so the trade offer couldn't be sent. Save your current trade URL and buy again. ${REFUND}`,
      refunded: true,
      action: { label: "Update trade URL", href: "/account/trade-url" },
    };
  }
  if (e.includes("trade ban") || e.includes("banned") || e.includes("trade restricted")) {
    return {
      title: "Steam trading restricted",
      detail: `Steam doesn't allow your account to receive trades right now (trade ban or restriction). ${REFUND}`,
      refunded: true,
    };
  }

  // ── Charged, then refunded: our / supplier side ─────────────────────────
  if (e.includes("not enough balance") || e.includes("insufficient")) {
    return {
      title: "Skin temporarily unavailable",
      detail: `Our supplier couldn't complete the purchase right now. ${REFUND} Please try again later.`,
      refunded: true,
    };
  }
  if (e.includes("not found") || e.includes("out of stock") || e.includes("no items") || e.includes("price")) {
    return {
      title: "Skin sold out",
      detail: `This skin sold out or its price changed before it could be bought. ${REFUND}`,
      refunded: true,
    };
  }
  if (e.includes("fetch failed") || e.includes("timed out") || e.includes("timeout") || e.includes("522") || e.includes("cloudflare")) {
    return {
      title: "Delivery service unavailable",
      detail: `Our delivery service didn't respond, so the skin wasn't bought. ${REFUND} Please try again in a few minutes.`,
      refunded: true,
    };
  }
  return { title: "Delivery failed", detail: `The skin couldn't be delivered. ${REFUND}`, refunded: true };
}
