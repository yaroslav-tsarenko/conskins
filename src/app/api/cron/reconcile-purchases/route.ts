import { NextResponse } from "next/server";
import { reconcileOpenPurchases } from "@/lib/skins/delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Vercel Cron (see vercel.json, every 5 min). Catches skin purchases whose
// Transfermit or SIH callback never arrived, and paid purchases that were never
// handed to SIH. Vercel sends `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[Cron reconcile-purchases] CRON_SECRET is not set");
    return NextResponse.json({ error: "Cron not configured" }, { status: 500 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const started = Date.now();
  const summary = await reconcileOpenPurchases();
  console.log("[Cron reconcile-purchases]", { ...summary, ms: Date.now() - started });
  return NextResponse.json({ ok: true, ...summary });
}
