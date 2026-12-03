// Pre-purchase deliverability checks. Run BEFORE any money moves (balance
// debit or card payment), so a buyer is never charged for a skin that cannot
// reach them. Every check fails closed: if we can't confirm delivery will
// work, the purchase is refused with a clear reason and nothing is charged.
//
// Covered:
//  - Steam trade hold (no Steam Guard Mobile Authenticator / recently enabled)
//    → SIH rejects with "steam guard is not enabled" / trade offer never lands.
//  - Stale or wrong trade-URL token → trade offer can't be sent.
//  - Item not in stock at the supplier, or supplier price above what the buyer
//    pays → SIH can't buy it within the order amount.
//  - Fulfilment provider not configured in production.

import { isSihConfigured, getMinItem } from "@/lib/skins/sih";
import { fromEur, isCurrency, toEur, type Currency } from "@/lib/rates";

export type PreflightCode =
  | "steam_trade_hold"
  | "steam_trade_url_invalid"
  | "item_unavailable"
  | "item_price_moved"
  | "delivery_unavailable"
  | "check_unavailable";

export type PreflightResult =
  | { ok: true }
  | { ok: false; code: PreflightCode; error: string; holdDays?: number };

const STEAM_TIMEOUT_MS = 8_000;

// Steam tells us, for this exact buyer + trade token, how long a trade offer
// from us would be held. Anything above zero means the item can't be delivered
// instantly — SIH refuses such buyers outright. An empty response means the
// token doesn't match the account (trade URL changed or was reset).
export async function checkSteamTradeReceivable(params: {
  steamId64: string;
  tradeToken: string | null;
}): Promise<PreflightResult> {
  if (!params.tradeToken) {
    return {
      ok: false,
      code: "steam_trade_url_invalid",
      error: "Your Steam trade URL is missing its token. Update your trade URL to receive the skin.",
    };
  }

  const key = process.env.STEAM_API_KEY?.trim();
  if (!key) {
    if (process.env.NODE_ENV !== "production") return { ok: true };
    console.error("[Preflight] STEAM_API_KEY is not set — cannot verify trade holds");
    return checkUnavailable();
  }

  const url = new URL("https://api.steampowered.com/IEconService/GetTradeHoldDurations/v1/");
  url.searchParams.set("key", key);
  url.searchParams.set("steamid_target", params.steamId64);
  url.searchParams.set("trade_offer_access_token", params.tradeToken);

  let body: {
    response?: { their_escrow?: { escrow_end_duration_seconds?: number } };
  } | null = null;
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(STEAM_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[Preflight] Steam GetTradeHoldDurations returned ${res.status}`);
      return checkUnavailable();
    }
    body = await res.json();
  } catch (err) {
    console.error("[Preflight] Steam GetTradeHoldDurations failed:", err);
    return checkUnavailable();
  }

  const escrow = body?.response?.their_escrow?.escrow_end_duration_seconds;
  if (typeof escrow !== "number") {
    return {
      ok: false,
      code: "steam_trade_url_invalid",
      error:
        "Your Steam trade URL is out of date (it doesn't match your Steam account). Copy your current trade URL from Steam and save it again.",
    };
  }
  if (escrow > 0) {
    const holdDays = Math.max(1, Math.ceil(escrow / 86_400));
    return {
      ok: false,
      code: "steam_trade_hold",
      holdDays,
      error: `Your Steam account has a ${holdDays}-day trade hold, so the skin can't be delivered right now. Enable Steam Guard Mobile Authenticator in the Steam app — once Steam lifts the hold (up to 7 days after enabling it), you can buy instantly. You have not been charged.`,
    };
  }
  return { ok: true };
}

// The supplier must have the item and be able to buy it for no more than the
// buyer pays (the SIH order amount is a hard ceiling). SIH prices are USD.
export async function checkItemDeliverable(params: {
  marketHashName: string;
  amount: number;
  currency: string;
}): Promise<PreflightResult> {
  if (!isSihConfigured()) {
    if (process.env.NODE_ENV !== "production") return { ok: true };
    return {
      ok: false,
      code: "delivery_unavailable",
      error: "Skin delivery is temporarily unavailable. Please try again later — you have not been charged.",
    };
  }

  let offer: { price: number; count: number } | null;
  try {
    offer = await getMinItem(params.marketHashName);
  } catch (err) {
    console.error(`[Preflight] SIH get-min-item failed for ${params.marketHashName}:`, err);
    return checkUnavailable();
  }

  if (!offer || offer.count <= 0) {
    return {
      ok: false,
      code: "item_unavailable",
      error: "This skin just went out of stock. Pick another offer — you have not been charged.",
    };
  }

  const currency: Currency = isCurrency(params.currency) ? params.currency : "USD";
  const amountUsd =
    currency === "USD" ? params.amount : await fromEur(await toEur(params.amount, currency), "USD");
  // Half a cent of slack for rounding between our stored price and SIH's.
  if (offer.price > amountUsd + 0.005) {
    console.warn(
      `[Preflight] ${params.marketHashName}: supplier price $${offer.price} above order amount $${amountUsd}`,
    );
    return {
      ok: false,
      code: "item_price_moved",
      error: "The price of this skin just changed. Refresh the page to see the current offer — you have not been charged.",
    };
  }
  return { ok: true };
}

export async function preflightPurchase(params: {
  steamId64: string;
  tradeToken: string | null;
  marketHashName: string;
  amount: number;
  currency: string;
}): Promise<PreflightResult> {
  const [steam, item] = await Promise.all([
    checkSteamTradeReceivable(params),
    checkItemDeliverable(params),
  ]);
  // Buyer-side problems first: the buyer can fix those; stock they can't.
  if (!steam.ok) return steam;
  if (!item.ok) return item;
  return { ok: true };
}

function checkUnavailable(): PreflightResult {
  return {
    ok: false,
    code: "check_unavailable",
    error: "We couldn't confirm delivery to your Steam account right now. Please try again in a minute — you have not been charged.",
  };
}
