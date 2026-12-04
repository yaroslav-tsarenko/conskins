import { wasCharged } from "@/lib/skins/failure-reasons";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  displayStatus,
  reconcilePurchaseFromProvider,
  reconcileSkinPayment,
} from "@/lib/skins/delivery";
import { tradeOfferUrl } from "@/lib/skins/sih";

export const runtime = "nodejs";

// Owner-scoped status endpoint. Reconciles the purchase on demand — first the
// card payment against Transfermit (in case its webhook never arrived), then the
// order against SIH — and returns the current status so the buyer's "My Trades"
// view can self-update.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const purchase = await prisma.skinPurchase.findFirst({
    where: { id, userId: user.id },
    select: { id: true, status: true, provider: true },
  });
  if (!purchase) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (purchase.provider === "transfermit" && purchase.status === "pending") {
    await reconcileSkinPayment(purchase.id);
  }
  await reconcilePurchaseFromProvider(purchase.id);

  // Re-read after reconciliation: that is when the trade offer id lands, and
  // the buyer's "My Trades" row needs it to link straight to the offer.
  const fresh = await prisma.skinPurchase.findUnique({
    where: { id: purchase.id },
    select: {
      status: true,
      provider: true,
      providerStatus: true,
      tradeOfferId: true,
      tradeOfferSender: true,
      providerError: true,
      paidWith: true,
    },
  });

  const status = fresh?.status ?? purchase.status;
  return NextResponse.json({
    id: purchase.id,
    status,
    displayStatus: fresh ? displayStatus(fresh) : status,
    tradeOfferUrl: tradeOfferUrl(fresh?.tradeOfferId ?? null),
    tradeOfferSender: fresh?.tradeOfferSender ?? null,
    error: fresh?.providerError ?? null,
    charged: fresh ? wasCharged(fresh) : null,
    open: status === "pending" || status === "trade_sent",
  });
}
