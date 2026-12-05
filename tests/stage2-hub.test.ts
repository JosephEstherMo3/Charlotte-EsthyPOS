import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer } from "@/local-hub/server";
import { LocalHubStore } from "@/local-hub/store";
import type { OfflineCatalogSnapshot, PendingSaleRecord } from "@/lib/offline/db";

const BIZ_ID = "0cb47eae-055f-4c73-95c3-7eda82459112";
const OTHER_BIZ_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "test-hub-pairing-token-123456";
const PREV_TOKEN = "old-hub-pairing-token-123456";

function sampleCatalog(stockQty = 50, allowNegativeStock = false): OfflineCatalogSnapshot & { allowNegativeStock: boolean } {
  return {
    businessId: BIZ_ID,
    updatedAt: "2026-12-05T04:00:00.000Z",
    allowNegativeStock,
    products: [
      {
        id: "prod-1",
        name: "Coca-Cola 50cl",
        sku: "DRK-001",
        barcode: "8901234567890",
        imageUrl: null,
        price: "500.00",
        stockQty,
        categoryId: null,
        categoryName: null,
        isLow: false,
      },
    ],
    variants: [],
    barcodes: [],
    aliases: [],
    categories: [],
    customers: [],
    business: {
      name: "Test Store",
      receiptName: "Test Store",
      address: null,
      phone: null,
      email: null,
      logoUrl: null,
      footer: null,
      receiptWidth: "80mm",
      currency: "NGN",
      locale: "en-NG",
      timezone: "Africa/Lagos",
      taxName: "VAT",
    },
  };
}

function sampleSale(id: string, cashierId: string, qty = 1, unitCount = 1): PendingSaleRecord {
  return {
    id,
    businessId: BIZ_ID,
    cashierId,
    createdAt: "2026-12-05T04:01:00.000Z",
    payload: {
      items: [{ productId: "prod-1", quantity: qty, unitCount, offlineUnitPrice: 500 }],
      discountType: "none",
      discountValue: 0,
      paymentMethod: "cash",
      amountTendered: 500 * qty * unitCount,
      isOfflineSync: true,
      customerId: null,
      idempotencyKey: id,
    },
    previewSale: {
      id: "preview",
      receiptNumber: `OFF-${id.slice(0, 6)}`,
      status: "completed",
      createdAt: "2026-12-05T04:01:00.000Z",
      currency: "NGN",
      subtotal: "500.00",
      discountType: "none",
      discountValue: "0",
      discountAmount: "0.00",
      taxRate: "0",
      taxInclusive: false,
      taxAmount: "0.00",
      total: "500.00",
      amountPaid: "500.00",
      changeDue: "0.00",
      paymentMethod: "cash",
      paymentProvider: "Cash",
      paymentReference: null,
      senderName: null,
      refundedAmount: "0.00",
      note: null,
      cashierName: "Cashier",
      customer: null,
      items: [],
      refunds: [],
    },
    status: "pending",
    attempts: 0,
    lastError: null,
  };
}

async function startTestHub(
  dir: string,
  opts?: { allowedBusinessId?: string; previousToken?: string },
) {
  const store = new LocalHubStore(dir);
  const server = createHubServer(store, TOKEN, opts);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP port");
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Stage 2.1 Local In-Store Hub Verification", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it("prevents multi-terminal overselling, isolates businesses/cashiers, revokes terminals, and survives restart", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "esthy-hub-21-"));
    dirs.push(dir);

    let hub = await startTestHub(dir, { allowedBusinessId: BIZ_ID, previousToken: PREV_TOKEN });
    try {
      // Unauthenticated rejected
      const unauth = await fetch(`${hub.baseUrl}/health?businessId=${BIZ_ID}`);
      expect(unauth.status).toBe(401);

      // Wrong business rejected with 403
      const wrongBiz = await fetch(`${hub.baseUrl}/health?businessId=${OTHER_BIZ_ID}`, {
        headers: { "x-esthy-hub-token": TOKEN },
      });
      expect(wrongBiz.status).toBe(403);

      // Previous token works during rotation
      const rotRes = await fetch(`${hub.baseUrl}/health?businessId=${BIZ_ID}`, {
        headers: { "x-esthy-hub-token": PREV_TOKEN },
      });
      expect(rotRes.status).toBe(200);

      // Push catalog with stock = 1
      await fetch(`${hub.baseUrl}/catalog`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-esthy-hub-token": TOKEN },
        body: JSON.stringify(sampleCatalog(1, false)),
      });

      // Two terminals race for the last 1 unit simultaneously
      const t0 = performance.now();
      const [r1, r2] = await Promise.all([
        fetch(`${hub.baseUrl}/sales`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-esthy-hub-token": TOKEN, "x-esthy-terminal-id": "term-A" },
          body: JSON.stringify(sampleSale("race-1", "cashier-a", 1, 1)),
        }),
        fetch(`${hub.baseUrl}/sales`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-esthy-hub-token": TOKEN, "x-esthy-terminal-id": "term-B" },
          body: JSON.stringify(sampleSale("race-2", "cashier-b", 1, 1)),
        }),
      ]);
      const elapsedMs = Math.round(performance.now() - t0);
      expect(elapsedMs).toBeLessThan(2000);

      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([201, 409]);

      // Terminal revocation
      const revokeRes = await fetch(`${hub.baseUrl}/terminals/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-esthy-hub-token": TOKEN },
        body: JSON.stringify({ businessId: BIZ_ID, terminalId: "term-B" }),
      });
      expect(revokeRes.status).toBe(200);

      const revokedAttempt = await fetch(`${hub.baseUrl}/health?businessId=${BIZ_ID}`, {
        headers: { "x-esthy-hub-token": TOKEN, "x-esthy-terminal-id": "term-B" },
      });
      expect(revokedAttempt.status).toBe(401);
    } finally {
      await hub.close();
    }

    // Restart hub process on the same data directory and confirm persistence
    hub = await startTestHub(dir, { allowedBusinessId: BIZ_ID });
    try {
      const catRes = await fetch(`${hub.baseUrl}/catalog?businessId=${BIZ_ID}`, {
        headers: { "x-esthy-hub-token": TOKEN },
      });
      const catJson = (await catRes.json()) as { catalog: OfflineCatalogSnapshot };
      expect(catJson.catalog.products[0].stockQty).toBe(0);

      const listRes = await fetch(`${hub.baseUrl}/sales?businessId=${BIZ_ID}`, {
        headers: { "x-esthy-hub-token": TOKEN },
      });
      const listJson = (await listRes.json()) as { sales: { id: string; status: string }[] };
      expect(listJson.sales).toHaveLength(1);
      const survivingId = listJson.sales[0].id;

      // Simulate cloud 4xx failure -> marked failed and retained
      const failAck = await fetch(`${hub.baseUrl}/sales/ack`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-esthy-hub-token": TOKEN },
        body: JSON.stringify({ businessId: BIZ_ID, id: survivingId, ok: false, error: "Temporary conflict" }),
      });
      expect(failAck.status).toBe(200);

      const afterFail = await fetch(`${hub.baseUrl}/sales?businessId=${BIZ_ID}`, {
        headers: { "x-esthy-hub-token": TOKEN },
      });
      const afterFailJson = (await afterFail.json()) as { sales: { status: string; lastError: string }[] };
      expect(afterFailJson.sales[0].status).toBe("failed");
      expect(afterFailJson.sales[0].lastError).toBe("Temporary conflict");

      // Simulate successful cloud ack -> synced
      const okAck = await fetch(`${hub.baseUrl}/sales/ack`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-esthy-hub-token": TOKEN },
        body: JSON.stringify({ businessId: BIZ_ID, id: survivingId, ok: true }),
      });
      expect(okAck.status).toBe(200);
    } finally {
      await hub.close();
    }
  });
});
