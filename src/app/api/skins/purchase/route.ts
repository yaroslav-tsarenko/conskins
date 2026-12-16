import { NextResponse, after } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  activeDeliveryProvider,
  computeFees,
} from "@/lib/skins/delivery";
import {
  TransfermitAPI,
  isTransfermitPaymentMethod,
  resolvePaymentBaseUrl,
  resolveTransfermitWebhookUrl,
  type TransfermitPaymentMethod,
} from "@/lib/payments/transfermit";
import { getBalanceEur, applyLedger } from "@/lib/wallet";
import { preflightPurchase } from "@/lib/skins/preflight";
import { convertCurrency, isCurrency, toEur, type Currency } from "@/lib/rates";

export const runtime = "nodejs";

type PurchaseSeed = {
  listingId: string;
  userId: string;
  price: Prisma.Decimal;
  currency: string;
  tradeUrl: string;
  provider: string;
  paidWith: string;
};

// SkinPurchase.listingId is unique, but failed payments / deliveries put the
// listing back on sale while leaving their failed purchase row behind. A plain
// create would then hit the unique constraint on every later attempt, so a
// failed row is recycled for the new buyer instead.
async function recordPurchase(seed: PurchaseSeed) {
  const fresh = {
    ...seed,
    status: "pending",
    providerOrderId: null,
    providerStatus: null,
    providerError: null,
    tradeOfferId: null,
    tradeOfferSender: null,
  };
  const select = { id: true, status: true, createdAt: true } as const;
  const existing = await prisma.skinPurchase.findUnique({
    where: { listingId: seed.listingId },
    select: { id: true, status: true },
  });
  if (!existing) {
    return prisma.skinPurchase.create({ data: fresh, select });
  }
  if (existing.status !== "failed") {
    throw new Error(`Listing ${seed.listingId} already has a ${existing.status} purchase`);
  }
  return prisma.skinPurchase.update({
    where: { id: existing.id },
    data: { ...fresh, createdAt: new Date() },
    select,
  });
}

// Buy a specific listing. Supports:
// 1. "direct" (default): creates a Transfermit payment link without debiting wallet balance.
// 2. "balance": checks and debits the user's wallet balance, triggering immediate Steam delivery.
export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json(
      { code: "unauthenticated", error: "Sign in to buy." },
      { status: 401 },
    );
  }

  const steam = user.steamAccount;
  if (!steam) {
    return NextResponse.json(
      { code: "no_steam", error: "Link your Steam account first." },
      { status: 400 },
    );
  }
  if (!steam.tradeUrlVerified || !steam.tradeUrl) {
    return NextResponse.json(
      { code: "no_trade_url", error: "Add your Steam trade URL to receive the item." },
      { status: 400 },
    );
  }

  let body: {
    listingId?: string;
    paymentMethod?: "direct" | "balance" | TransfermitPaymentMethod;
    gatewayMethod?: TransfermitPaymentMethod;
    currency?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ code: "bad_request", error: "Invalid body" }, { status: 400 });
  }
  const listingId = body.listingId?.trim();
  if (!listingId) {
    return NextResponse.json(
      { code: "bad_request", error: "Missing listing." },
      { status: 400 },
    );
  }

  const listing = await prisma.skinListing.findUnique({
    where: { id: listingId },
    select: {
      id: true,
      price: true,
      currency: true,
      status: true,
      marketHashName: true,
      skin: { select: { name: true } },
    },
  });
  if (!listing) {
    return NextResponse.json(
      { code: "not_found", error: "This offer no longer exists." },
      { status: 404 },
    );
  }
  if (listing.status !== "available") {
    return NextResponse.json(
      { code: "sold", error: "This skin was just sold. Pick another offer." },
      { status: 409 },
    );
  }

  const price = Number(listing.price);
  const fees = computeFees(price);
  const paymentMethod = body.paymentMethod === "balance" ? "balance" : "direct";

  // Deliverability gate — before any money moves. If Steam would hold the
  // trade, the trade URL is stale, or the supplier can't buy the item within
  // this price, refuse now instead of charging and refunding later.
  const preflight = await preflightPurchase({
    steamId64: steam.steamId64,
    tradeToken: steam.tradeToken,
    marketHashName: listing.marketHashName,
    amount: fees.total,
    currency: listing.currency,
  });
  if (!preflight.ok) {
    console.warn(
      `[Skin Purchase] Preflight blocked ${listing.marketHashName} for user ${user.id}: ${preflight.code}`,
    );
    return NextResponse.json(
      { code: preflight.code, error: preflight.error, holdDays: preflight.holdDays },
      { status: preflight.code === "check_unavailable" ? 503 : 409 },
    );
  }

  // ── Balance payment path ──────────────────────────────────────────
  if (paymentMethod === "balance") {
    const rawCurrency = listing.currency;
    const currency: Currency = isCurrency(rawCurrency) ? rawCurrency : "USD";
    const priceEur = await toEur(fees.total, currency);
    const balanceEur = await getBalanceEur(user.id);

    if (balanceEur < priceEur) {
      return NextResponse.json(
        {
          code: "insufficient_balance",
          error: "Insufficient balance. Top up your wallet to complete this purchase.",
        },
        { status: 402 },
      );
    }

    const claimed = await prisma.skinListing.updateMany({
      where: { id: listingId, status: "available" },
      data: { status: "sold" },
    });
    if (claimed.count === 0) {
      return NextResponse.json(
        { code: "sold", error: "This skin was just sold. Pick another offer." },
        { status: 409 },
      );
    }

    let purchase;
    try {
      purchase = await recordPurchase({
        listingId: listing.id,
        userId: user.id,
        price: listing.price,
        currency: listing.currency,
        tradeUrl: steam.tradeUrl,
        provider: "balance",
        paidWith: "balance",
      });

      await applyLedger({
        userId: user.id,
        type: "PURCHASE",
        amountEur: -priceEur,
        description: `Skin purchase: ${listing.marketHashName}`,
        sourceAmount: fees.total,
        sourceCurrency: listing.currency,
      });
    } catch (err) {
      console.error("[Skin Purchase] Balance purchase failed:", err);
      // The row may exist without the debit having gone through — mark it
      // failed so nothing (e.g. the reconcile cron) ever delivers it unpaid.
      if (purchase) {
        await prisma.skinPurchase
          .update({
            where: { id: purchase.id },
            data: { status: "failed", providerError: "Balance debit failed" },
          })
          .catch(() => {});
      }
      await prisma.skinListing
        .updateMany({ where: { id: listingId }, data: { status: "available" } })
        .catch(() => {});
      return NextResponse.json(
        { code: "error", error: "Could not complete the purchase. Try again." },
        { status: 500 },
      );
    }

    // Deliver right after responding, since balance has been deducted. `after`
    // keeps the function alive until the SIH order is placed; a bare `void`
    // promise can be frozen mid-flight on Vercel. The reconcile cron re-dispatches
    // anything that still slips through.
    const paidPurchaseId = purchase.id;
    const buyerTradeUrl = steam.tradeUrl;
    after(() =>
      activeDeliveryProvider.deliver({
        purchaseId: paidPurchaseId,
        tradeUrl: buyerTradeUrl,
        marketHashName: listing.marketHashName,
        steamId64: steam.steamId64,
        tradeToken: steam.tradeToken ?? "",
        amount: fees.total,
      }),
    );

    return NextResponse.json({
      ok: true,
      purchase: {
        id: purchase.id,
        status: purchase.status,
        skinName: listing.skin.name,
        fees,
        currency: listing.currency,
      },
    });
  }

  // ── Direct Transfermit payment path (no balance deduction) ────────
  const claimed = await prisma.skinListing.updateMany({
    where: { id: listingId, status: "available" },
    data: { status: "reserved" },
  });
  if (claimed.count === 0) {
    return NextResponse.json(
      { code: "sold", error: "This skin was just sold. Pick another offer." },
      { status: 409 },
    );
  }

  let purchase;
  try {
    purchase = await recordPurchase({
      listingId: listing.id,
      userId: user.id,
      price: listing.price,
      currency: listing.currency,
      tradeUrl: steam.tradeUrl,
      provider: "transfermit",
      paidWith: "transfermit",
    });
  } catch (err) {
    console.error("[Skin Purchase] Could not record purchase:", err);
    await prisma.skinListing
      .updateMany({ where: { id: listingId }, data: { status: "available" } })
      .catch(() => {});
    return NextResponse.json(
      { code: "error", error: "Could not record the purchase. Try again." },
      { status: 500 },
    );
  }

  const baseUrl = resolvePaymentBaseUrl(req);
  const clientIp =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "127.0.0.1";

  const defaultAddress = user.addresses?.[0];
  const customerName = user.name || user.firstName || steam.personaName || "Customer";
  const nameParts = customerName.trim().split(/\s+/);
  const firstName = user.firstName || nameParts[0] || "Customer";
  const lastName = user.lastName || nameParts.slice(1).join(" ") || "Customer";

  const referenceId = `skin_purchase_${purchase.id}`;
  const returnUrl = `${baseUrl}/account/trades?status=return&purchaseId=${purchase.id}&ref=${referenceId}`;
  const webhookUrl = resolveTransfermitWebhookUrl(req);

  const transfermitMethod: TransfermitPaymentMethod = isTransfermitPaymentMethod(body.gatewayMethod)
    ? body.gatewayMethod
    : isTransfermitPaymentMethod(body.paymentMethod)
      ? body.paymentMethod
      : "BASIC_CARD";

  const listingCurrency: Currency = isCurrency(listing.currency) ? listing.currency : "USD";
  const checkoutCurrency: Currency = isCurrency(body.currency) ? body.currency : listingCurrency;
  const checkoutItemPrice = await convertCurrency(price, listingCurrency, checkoutCurrency);
  const checkoutFees = computeFees(checkoutItemPrice);

  const transfermit = new TransfermitAPI();
  try {
    const paymentRes = await transfermit.createPayment({
      amount: checkoutFees.total,
      currency: checkoutCurrency,
      referenceId,
      description: `Purchase: ${listing.marketHashName}`,
      paymentMethod: transfermitMethod,
      customer: {
        referenceId: user.id,
        email: user.email || `${steam.steamId64 || user.id}@conskins.com`,
        firstName,
        lastName,
        phone: user.phone || defaultAddress?.phone || undefined,
        ip: clientIp,
      },
      billingAddress: defaultAddress
        ? {
            addressLine1: defaultAddress.address1,
            addressLine2: defaultAddress.address2 || undefined,
            city: defaultAddress.city,
            countryCode: defaultAddress.country,
            postalCode: defaultAddress.postalCode,
            state: defaultAddress.province || undefined,
          }
        : {
            addressLine1: "Digital Goods",
            city: "London",
            countryCode: "GB",
            postalCode: "00000",
          },
      returnUrl,
      webhookUrl,
    });

    const rawRes = paymentRes as Record<string, unknown>;
    const resResult = (paymentRes?.result || rawRes?.result || {}) as Record<string, unknown>;
    const paymentId = (resResult.id || rawRes.id) as string | undefined;

    const redirectUrl =
      (resResult.redirectUrl as string) ||
      (resResult.url as string) ||
      (rawRes.redirectUrl as string) ||
      (rawRes.url as string);

    if (!redirectUrl) {
      throw new Error(
        paymentRes?.message ||
        paymentRes?.error ||
        "Payment gateway did not return a checkout URL"
      );
    }

    if (paymentId) {
      await prisma.skinPurchase
        .update({
          where: { id: purchase.id },
          data: { providerOrderId: paymentId },
        })
        .catch(() => {});
    }

    return NextResponse.json({
      ok: true,
      redirectUrl,
      purchase: {
        id: purchase.id,
        status: purchase.status,
        skinName: listing.skin.name,
        fees: checkoutFees,
        currency: checkoutCurrency,
      },
    });
  } catch (err: unknown) {
    console.error("[Skin Purchase] Transfermit creation failed:", err);
    await prisma.skinListing
      .updateMany({ where: { id: listingId }, data: { status: "available" } })
      .catch(() => {});
    await prisma.skinPurchase
      .update({
        where: { id: purchase.id },
        data: {
          status: "failed",
          // Prefixed so the buyer's trades view knows no money was taken.
          providerError: `Payment gateway unavailable: ${err instanceof Error ? err.message : "unknown error"}`,
        },
      })
      .catch(() => {});

    return NextResponse.json(
      {
        code: "payment_failed",
        error: err instanceof Error ? err.message : "Could not initialize payment gateway.",
      },
      { status: 502 },
    );
  }
}
