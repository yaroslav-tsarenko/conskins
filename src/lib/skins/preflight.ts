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
  | "steam_inventory_private"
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
      error:
        steamGuardFromHold(holdDays) === "not_enabled"
          ? `Steam Guard Mobile Authenticator is not enabled on your Steam account, so Steam holds every trade for ${holdDays} days and the skin can't be delivered. Enable it in the Steam app — once Steam lifts the hold (up to 7 days after enabling it), you can buy instantly. You have not been charged.`
          : `Your Steam account has a ${holdDays}-day trade hold (Steam Guard was enabled recently or your account security changed), so the skin can't be delivered right now. You can buy once the hold ends. You have not been charged.`,
    };
  }
  return { ok: true };
}

// SIH refuses buyers whose Steam inventory is private ("private inventory").
// steamcommunity.com answers 403 for a private inventory; it also rate-limits
// datacenter IPs (429), so only a definite 403 blocks — anything else passes
// and the failure, if it still happens, is explained and refunded.
export type InventoryVisibility = "public" | "private" | "unknown";

export async function checkSteamInventoryVisibility(steamId64: string): Promise<InventoryVisibility> {
  try {
    const res = await fetch(`https://steamcommunity.com/inventory/${steamId64}/730/2?l=english&count=1`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (res.status === 403) return "private";
    if (res.ok) return "public";
    return "unknown";
  } catch {
    return "unknown";
  }
}

const INVENTORY_PRIVATE_ERROR =
  "Your Steam inventory is private, so the trade offer can't be sent. Set Inventory to Public in your Steam privacy settings, then try again. You have not been charged.";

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
  const [steam, inventory, item] = await Promise.all([
    checkSteamTradeReceivable(params),
    checkSteamInventoryVisibility(params.steamId64),
    checkItemDeliverable(params),
  ]);
  // Buyer-side problems first: the buyer can fix those; stock they can't.
  if (!steam.ok) return steam;
  if (inventory === "private") {
    return { ok: false, code: "steam_inventory_private", error: INVENTORY_PRIVATE_ERROR };
  }
  if (!item.ok) return item;
  return { ok: true };
}

// What the account pages show about the buyer's Steam side, from a live
// Steam check (not the stored "trade URL saved" flag, which says nothing about
// trade holds or a token that was reset on Steam).
// Steam doesn't expose "is Steam Guard on" directly, but the trade hold it
// would apply to our offer encodes it: no hold = Mobile Authenticator active
// for 7+ days; Steam's flat 15-day hold = no Mobile Authenticator; a shorter
// hold = authenticator enabled recently / new device / password change.
export type SteamGuardStatus = "enabled" | "not_enabled" | "recent";

export function steamGuardFromHold(holdDays: number): SteamGuardStatus {
  if (holdDays <= 0) return "enabled";
  return holdDays >= 15 ? "not_enabled" : "recent";
}

export type TradeReadiness =
  | { state: "ready"; steamGuard: "enabled"; inventory: InventoryVisibility }
  | { state: "inventory_private"; steamGuard: "enabled"; inventory: "private"; message: string }
  | { state: "no_trade_url" }
  | { state: "trade_hold"; holdDays: number; steamGuard: SteamGuardStatus; message: string }
  | { state: "url_invalid"; message: string }
  | { state: "unknown"; message: string };

export async function getTradeReadiness(steam: {
  steamId64: string;
  tradeToken: string | null;
  tradeUrlVerified: boolean;
} | null): Promise<TradeReadiness> {
  if (!steam || !steam.tradeUrlVerified || !steam.tradeToken) return { state: "no_trade_url" };
  const [check, inventory] = await Promise.all([
    checkSteamTradeReceivable({ steamId64: steam.steamId64, tradeToken: steam.tradeToken }),
    checkSteamInventoryVisibility(steam.steamId64),
  ]);
  return readinessFromSteamCheck(check, inventory);
}

export function readinessFromSteamCheck(
  r: PreflightResult,
  inventory: InventoryVisibility = "unknown",
): TradeReadiness {
  if (r.ok && inventory === "private") {
    return {
      state: "inventory_private",
      steamGuard: "enabled",
      inventory: "private",
      message: INVENTORY_PRIVATE_ERROR.replace(/ You have not been charged\.$/, ""),
    };
  }
  if (r.ok) return { state: "ready", steamGuard: "enabled", inventory };
  if (r.code === "steam_trade_hold") {
    const holdDays = r.holdDays ?? 1;
    return {
      state: "trade_hold",
      holdDays,
      steamGuard: steamGuardFromHold(holdDays),
      message: r.error.replace(/ You have not been charged\.$/, ""),
    };
  }
  if (r.code === "steam_trade_url_invalid") return { state: "url_invalid", message: r.error };
  return { state: "unknown", message: "We couldn't check your Steam account right now." };
}

function checkUnavailable(): PreflightResult {
  return {
    ok: false,
    code: "check_unavailable",
    error: "We couldn't confirm delivery to your Steam account right now. Please try again in a minute — you have not been charged.",
  };
}
