// SIH Market API client (https://docs.sih.app/guide/).
//
// SIH fulfils a skin purchase by buying the item on the market and dispatching
// a Steam trade offer to the buyer. Authentication is a project `apikey` header
// — never expose it client-side. All calls are server-only.

const DEFAULT_BASE_URL = "https://api.sih.market/api/v1";

// CS2 / CS:GO app id used for every listing on this store.
export const SIH_APP_ID = 730;

function baseUrl(): string {
  const raw = process.env.SIH_API_BASE_URL?.trim();
  // The env historically pointed at api.sih.app; the documented API host is
  // api.sih.market. Fall back to the documented host when unset or clearly the
  // marketing domain, so a stale env value can't silently break fulfilment.
  if (!raw || /(^https?:\/\/)?(www\.)?sih\.app\/?$/i.test(raw)) return DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

function apiKey(): string | null {
  return process.env.SIH_API_KEY?.trim() || null;
}

export function isSihConfigured(): boolean {
  return apiKey() !== null;
}

// The Steam trade offer SIH dispatched for an order. Present once the order
// reaches `sent`; fields are optional because SIH fills them in progressively.
export interface SihOrderSender {
  offerId?: number | string | null;
  timeout?: number | null;
  nickname?: string | null;
  avatar?: string | null;
}

export interface SihOrder {
  id: number | string;
  customId?: string;
  steamId?: string;
  item?: string;
  amount?: number;
  expectedAmount?: number;
  status: SihOrderStatus;
  error?: string | null;
  sender?: SihOrderSender | null;
  created?: number;
  updated?: number;
}

// SIH lifecycle: created → processing → sent → finished, or failed / penalized.
export type SihOrderStatus =
  | "created"
  | "processing"
  | "sent"
  | "finished"
  | "failed"
  | "penalized";

export interface CreateOrderInput {
  // Buyer's SteamID64 and trade-URL token — SIH delivers the trade offer here.
  steamId: string;
  token: string;
  // Market hash name, e.g. "AWP | Dragon Lore (Field-Tested)".
  item: string;
  // Maximum amount (in the project's wallet currency) to spend on the item.
  amount: number;
  // Our internal SkinPurchase id — lets us reconcile status idempotently.
  customId: string;
  // When true, SIH simulates the purchase without debiting the wallet.
  test?: boolean;
  appId?: number;
}

export interface CreateOrderResult {
  success: boolean;
  id?: number | string;
  balance?: number;
  error?: string;
  status?: number;
}

class SihError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SihError";
  }
}

async function request<T>(
  method: "GET" | "POST",
  path: string,
  init: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {},
): Promise<T> {
  const key = apiKey();
  if (!key) throw new SihError("SIH_API_KEY is not configured", 500);

  const url = new URL(`${baseUrl()}/${path.replace(/^\/+/, "")}`);
  if (init.query) {
    for (const [k, v] of Object.entries(init.query)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }

  const res = await fetch(url, {
    method,
    headers: {
      apikey: key,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });

  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON response — surface the raw text as the error message.
  }
  if (!res.ok) {
    const jsonError =
      json && typeof json === "object" && "error" in json
        ? String((json as { error: unknown }).error)
        : "";
    const message = jsonError || text || `SIH request failed (${res.status})`;
    throw new SihError(message, res.status);
  }
  return json as T;
}

// POST /create-order — buy an item and dispatch a Steam trade offer.
export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
  try {
    const data = await request<{ success?: boolean; id?: number | string; balance?: number; error?: string }>(
      "POST",
      "create-order",
      {
        body: {
          steamId: input.steamId,
          token: input.token,
          item: input.item,
          amount: input.amount,
          customId: input.customId,
          appId: input.appId ?? SIH_APP_ID,
          test: input.test ?? false,
        },
      },
    );
    return {
      success: data.success ?? true,
      id: data.id,
      balance: data.balance,
    };
  } catch (err) {
    if (err instanceof SihError) {
      return { success: false, error: err.message, status: err.status };
    }
    return { success: false, error: err instanceof Error ? err.message : "Unknown error" };
  }
}

// GET /get-order — fetch a single order by SIH id or by our customId.
export async function getOrder(params: { id?: string | number; customId?: string }): Promise<SihOrder | null> {
  if (params.id === undefined && !params.customId) return null;
  try {
    // SIH wraps the order: { success: true, order: { id, status, sender, ... } }.
    // Reading `status` off the top level yields undefined, which maps to
    // "pending" forever — a sent or failed order would never surface.
    const data = await request<{ success?: boolean; order?: SihOrder } & Partial<SihOrder>>(
      "GET",
      "get-order",
      { query: { id: params.id, customId: params.customId } },
    );
    if (!data || data.success === false) return null;
    const order = (data.order ?? data) as SihOrder;
    if (typeof order.status !== "string") return null;
    return order;
  } catch {
    return null;
  }
}

// Shape of one entry in the GET /get-items map (extended payload).
export interface SihItem {
  price: number;
  count?: number;
  image?: string;
  color?: string;
  phase?: string;
  // Present on some items; absent in the CS2 catalog we've observed.
  steam?: number;
  sell?: number;
  market?: string;
}

// GET /get-items — the entire live market catalog, keyed by market hash name.
// One call returns every currently-sellable item (~17k for CS2), so callers
// should treat it as a bulk snapshot rather than paginate.
export async function getItems(
  opts: { appId?: number; extended?: boolean; minified?: boolean } = {},
): Promise<Record<string, SihItem>> {
  const data = await request<{ success?: boolean; items?: Record<string, SihItem> }>(
    "GET",
    "get-items",
    {
      query: {
        appId: opts.appId ?? SIH_APP_ID,
        extended: opts.extended ? true : undefined,
        minified: opts.minified ? true : undefined,
      },
    },
  );
  return data?.items ?? {};
}

// Module-level cache of the full get-items map. The catalog is ~17k items and
// SIH returns it in one call, so we memoise it briefly and let per-page-view
// price refreshes read from this snapshot instead of hitting SIH every time.
let itemsCache: { at: number; items: Record<string, SihItem> } | null = null;
let itemsInflight: Promise<Record<string, SihItem>> | null = null;
const ITEMS_TTL_MS = 10 * 60 * 1000; // 10 minutes

export async function getCachedItems(
  opts: { appId?: number; extended?: boolean; maxAgeMs?: number } = {},
): Promise<Record<string, SihItem>> {
  const maxAge = opts.maxAgeMs ?? ITEMS_TTL_MS;
  if (itemsCache && Date.now() - itemsCache.at < maxAge) return itemsCache.items;
  if (itemsInflight) return itemsInflight;
  itemsInflight = getItems({ appId: opts.appId, extended: opts.extended ?? true })
    .then((items) => {
      itemsCache = { at: Date.now(), items };
      return items;
    })
    .finally(() => {
      itemsInflight = null;
    });
  return itemsInflight;
}

// GET /get-min-item — lowest available offer for a market hash name.
// SIH answers { success, items: { "<market hash name>": { price, count } } }
// (with `minified` the value is just the price number) and `items: {}` when
// nothing is on offer. Returns null for "not in stock"; throws when SIH itself
// can't be reached, so callers can tell the two apart.
export async function getMinItem(
  item: string,
  appId = SIH_APP_ID,
): Promise<{ price: number; count: number } | null> {
  const data = await request<{
    success?: boolean;
    items?: Record<string, number | { price?: number; count?: number }>;
  }>("GET", "get-min-item", { query: { item, appId } });
  const entry = data?.items?.[item];
  if (typeof entry === "number") return { price: entry, count: 1 };
  if (!entry || typeof entry.price !== "number") return null;
  return { price: entry.price, count: typeof entry.count === "number" ? entry.count : 1 };
}

export async function getMinItemPrice(item: string, appId = SIH_APP_ID): Promise<number | null> {
  try {
    return (await getMinItem(item, appId))?.price ?? null;
  } catch {
    return null;
  }
}

// Map a raw SIH status onto our internal SkinPurchase status vocabulary.
export function mapSihStatus(status: SihOrderStatus | string): "pending" | "trade_sent" | "completed" | "failed" {
  switch (status) {
    case "sent":
      return "trade_sent";
    case "finished":
      return "completed";
    case "failed":
    case "penalized":
      return "failed";
    case "created":
    case "processing":
    default:
      return "pending";
  }
}

// Link to an incoming Steam trade offer by id, so the buyer can open the exact
// offer SIH sent. Returns null while SIH has not reported an offer id yet.
export function tradeOfferUrl(offerId: string | number | null | undefined): string | null {
  if (offerId === null || offerId === undefined) return null;
  const id = String(offerId).trim();
  if (!/^\d+$/.test(id)) return null;
  return `https://steamcommunity.com/tradeoffer/${id}/`;
}
