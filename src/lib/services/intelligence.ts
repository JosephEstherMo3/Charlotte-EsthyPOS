import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { barcodeScanHistory, products, saleItems, sales } from "@/db/schema";
import { resolveRange } from "@/lib/services/catalog";
import { getLowStock, getSummary, getTopProducts } from "@/lib/services/reports";

export interface VelocityPrediction {
  productId: string;
  name: string;
  sku: string | null;
  stockQty: number;
  sold14d: number;
  dailyVelocity: number;
  daysUntilStockout: number | null;
  recommendedReorderQty: number;
}

export interface UnknownBarcodeSummary {
  barcode: string;
  scanCount: number;
  lastScannedAt: string;
}

export async function getIntelligenceOverview(
  businessId: string,
  tz: string,
  defaultLowStockThreshold: number,
) {
  const { from, to, today } = resolveRange({}, tz, 14);
  const since14d = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);

  const [todaySummary, periodSummary, topProducts, lowStock, velocityRows, unknownBarcodes] =
    await Promise.all([
      getSummary({ businessId, tz, from: today, to: today }),
      getSummary({ businessId, tz, from, to }),
      getTopProducts({ businessId, tz, from, to }, 8),
      getLowStock(businessId, defaultLowStockThreshold, 12),
      db
        .select({
          productId: products.id,
          name: products.name,
          sku: products.sku,
          stockQty: products.stockQty,
          sold14d: sql<number>`coalesce(sum(${saleItems.quantity} - ${saleItems.refundedQuantity}), 0)::int`,
        })
        .from(products)
        .leftJoin(
          saleItems,
          and(
            eq(saleItems.productId, products.id),
            eq(saleItems.businessId, businessId),
          ),
        )
        .leftJoin(
          sales,
          and(
            eq(sales.id, saleItems.saleId),
            eq(sales.status, "completed"),
            gte(sales.createdAt, since14d),
          ),
        )
        .where(and(eq(products.businessId, businessId), eq(products.isActive, true)))
        .groupBy(products.id, products.name, products.sku, products.stockQty)
        .orderBy(desc(sql`coalesce(sum(${saleItems.quantity} - ${saleItems.refundedQuantity}), 0)`))
        .limit(20),
      db
        .select({
          barcode: barcodeScanHistory.barcode,
          scanCount: sql<number>`count(*)::int`,
          lastScannedAt: sql<Date>`max(${barcodeScanHistory.createdAt})`,
        })
        .from(barcodeScanHistory)
        .where(and(eq(barcodeScanHistory.businessId, businessId), eq(barcodeScanHistory.status, "unknown")))
        .groupBy(barcodeScanHistory.barcode)
        .orderBy(desc(sql`max(${barcodeScanHistory.createdAt})`))
        .limit(15),
    ]);

  const predictions: VelocityPrediction[] = velocityRows
    .filter((r) => r.sold14d > 0)
    .map((r) => {
      const dailyVelocity = Number((r.sold14d / 14).toFixed(2));
      const daysUntilStockout = dailyVelocity > 0 ? Math.max(0, Math.floor(r.stockQty / dailyVelocity)) : null;
      const target14d = Math.ceil(dailyVelocity * 14);
      const recommendedReorderQty = Math.max(0, target14d - r.stockQty);
      return {
        productId: r.productId,
        name: r.name,
        sku: r.sku,
        stockQty: r.stockQty,
        sold14d: r.sold14d,
        dailyVelocity,
        daysUntilStockout,
        recommendedReorderQty,
      };
    });

  return {
    today,
    todaySummary,
    periodSummary,
    topProducts,
    lowStock,
    predictions,
    unknownBarcodes: unknownBarcodes.map((u) => ({
      barcode: u.barcode,
      scanCount: u.scanCount,
      lastScannedAt: new Date(u.lastScannedAt).toISOString(),
    })),
  };
}

export interface ChatTurn {
  sender: "user" | "esthy";
  text: string;
}

export async function answerBusinessQuestion(
  businessId: string,
  tz: string,
  defaultLowStockThreshold: number,
  currency: string,
  question: string,
  history: ChatTurn[] = [],
): Promise<string> {
  const data = await getIntelligenceOverview(businessId, tz, defaultLowStockThreshold);
  // Combine recent user context for multi-turn follow-ups while keeping full current message intact
  const recentUserContext = history
    .filter((m) => m.sender === "user")
    .slice(-3)
    .map((m) => m.text)
    .join(" ");
  const q = `${question} ${question.length < 40 ? recentUserContext : ""}`.toLowerCase();

  if (
    (q.includes("generate") || q.includes("create") || q.includes("import")) &&
    (q.includes("product") || q.includes("item") || q.includes("supermarket") || q.includes("catalog"))
  ) {
    return `You can generate or import products directly in Esthy AI Product Intelligence (open the "Product Intelligence" tab in Esthy Intelligence). Enter instructions like "${question.slice(0, 120)}${question.length > 120 ? "..." : ""}" or upload CSV, XLSX, PDF, DOCX, TXT, JSON, or ZIP files with images — nothing is saved to your database until you review and approve.`;
  }

  if (q.includes("unknown") || q.includes("barcode") || q.includes("scan")) {
    if (data.unknownBarcodes.length === 0) {
      return "There are currently zero unresolved unknown barcode scans in your scan history.";
    }
    const list = data.unknownBarcodes
      .slice(0, 5)
      .map((u) => `${u.barcode} (${u.scanCount}x)`)
      .join(", ");
    return `Found ${data.unknownBarcodes.length} unknown barcode(s) needing review: ${list}. You can register them under Products → Variants & Barcodes.`;
  }

  if (q.includes("restock") || q.includes("low") || q.includes("stockout") || q.includes("order")) {
    const urgent = data.predictions.filter((p) => p.daysUntilStockout !== null && p.daysUntilStockout <= 7);
    if (urgent.length > 0) {
      const list = urgent
        .slice(0, 5)
        .map((p) => `${p.name} (${p.stockQty} left, ~${p.daysUntilStockout}d left, suggest +${p.recommendedReorderQty})`)
        .join("; ");
      return `Urgent reorder recommendations based on 14-day sales velocity: ${list}.`;
    }
    if (data.lowStock.count > 0) {
      const list = data.lowStock.items
        .slice(0, 5)
        .map((p) => `${p.name} (${p.stockQty} left)`)
        .join(", ");
      return `${data.lowStock.count} item(s) are at or below your low-stock threshold: ${list}.`;
    }
    return "All active products currently have healthy stock levels relative to their thresholds.";
  }

  if (q.includes("fast") || q.includes("top") || q.includes("best") || q.includes("selling")) {
    if (data.topProducts.length === 0) {
      return "No completed sales were recorded in the last 14 days yet.";
    }
    const list = data.topProducts
      .slice(0, 5)
      .map((p, i) => `${i + 1}. ${p.name} (${p.units} units, ${currency} ${p.revenue.toFixed(2)})`)
      .join(" | ");
    return `Top selling products over the last 14 days: ${list}.`;
  }

  return `Today (${data.today}): ${data.todaySummary.transactions} completed sale(s) totaling ${currency} ${data.todaySummary.net.toFixed(2)}. Over the last 14 days: ${data.periodSummary.transactions} sale(s) totaling ${currency} ${data.periodSummary.net.toFixed(2)}. Low-stock items: ${data.lowStock.count}. Unknown barcode scans: ${data.unknownBarcodes.length}.`;
}
