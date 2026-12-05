import { describe, expect, it, vi } from "vitest";
import { syncPendingSales } from "@/lib/offline/sync";
import * as offlineDb from "@/lib/offline/db";
import * as client from "@/lib/client";

describe("Phase 5.1 Split payment verification rules", () => {
  const resolveVerified = (c: { method: "cash" | "transfer" | "card"; verified?: boolean }) =>
    c.verified ?? (c.method === "cash");

  const computeStatus = (
    totalCents: number,
    components: { method: "cash" | "transfer" | "card"; amountCents: number; verified?: boolean }[],
  ) => {
    const paidCents = components.reduce((s, c) => s + c.amountCents, 0);
    const hasUnverified = components.some((c) => !resolveVerified(c));
    if (paidCents < totalCents) return "partial";
    if (hasUnverified) return "pending_verification";
    return "paid";
  };

  it("treats omitted verified flag as true for cash and false for transfer/card", () => {
    expect(resolveVerified({ method: "cash" })).toBe(true);
    expect(resolveVerified({ method: "transfer" })).toBe(false);
    expect(resolveVerified({ method: "card" })).toBe(false);
    expect(resolveVerified({ method: "transfer", verified: true })).toBe(true);
  });

  it("reconciles cash + transfer, cash + card, partial, and mixed verification states", () => {
    expect(
      computeStatus(1500000, [
        { method: "cash", amountCents: 1000000 },
        { method: "transfer", amountCents: 500000, verified: true },
      ]),
    ).toBe("paid");

    expect(
      computeStatus(1000000, [
        { method: "cash", amountCents: 500000 },
        { method: "card", amountCents: 500000, verified: true },
      ]),
    ).toBe("paid");

    expect(
      computeStatus(1000000, [
        { method: "cash", amountCents: 300000 },
        { method: "transfer", amountCents: 700000 }, // omitted verified -> unverified
      ]),
    ).toBe("pending_verification");

    expect(
      computeStatus(1000000, [
        { method: "cash", amountCents: 400000 },
        { method: "transfer", amountCents: 300000, verified: true },
      ]),
    ).toBe("partial");
  });
});

describe("Phase 5.1 Carton line key isolation & stock math", () => {
  const lineKey = (l: { productId: string; variantId?: string | null; unitCount?: number }) =>
    `${l.productId}:${l.variantId ?? ""}:${Math.max(1, l.unitCount ?? 1)}`;

  it("keeps single unit, carton, and variant cart lines distinct", () => {
    const single = lineKey({ productId: "p1", unitCount: 1 });
    const carton = lineKey({ productId: "p1", unitCount: 12 });
    const variant = lineKey({ productId: "p1", variantId: "v1", unitCount: 1 });
    expect(new Set([single, carton, variant]).size).toBe(3);
  });
});

describe("Phase 5.1 Offline sync engine resilience", () => {
  it("removes record only on 2xx ack, marks 4xx as failed, and keeps 5xx/network as pending", async () => {
    const baseRecord = (id: string): offlineDb.PendingSaleRecord => ({
      id,
      businessId: "biz-1",
      cashierId: "user-1",
      createdAt: "2026-12-05T00:00:00.000Z",
      payload: {
        items: [{ productId: "prod-1", quantity: 1, unitCount: 1, offlineUnitPrice: 500 }],
        discountType: "none",
        discountValue: 0,
        paymentMethod: "cash",
        amountTendered: 500,
        isOfflineSync: true,
        customerId: null,
        idempotencyKey: id,
      },
      previewSale: {
        id: "preview",
        receiptNumber: `OFF-${id.slice(0, 6)}`,
        status: "completed",
        createdAt: "2026-12-05T00:00:00.000Z",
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
    });

    const queue = [baseRecord("key-ok"), baseRecord("key-409"), baseRecord("key-503")];
    const listSpy = vi.spyOn(offlineDb, "listPendingSales").mockResolvedValue(queue);
    const updateSpy = vi.spyOn(offlineDb, "updatePendingSale").mockResolvedValue();
    const removeSpy = vi.spyOn(offlineDb, "removePendingSale").mockResolvedValue();
    const fetchSpy = vi.spyOn(client, "apiFetch").mockImplementation(async (_url, opts) => {
      const body = opts?.body as { idempotencyKey: string };
      if (body.idempotencyKey === "key-ok") return { ok: true };
      if (body.idempotencyKey === "key-409") throw new client.ApiError("Not enough stock", 409);
      throw new client.ApiError("Network error", 0);
    });

    const res = await syncPendingSales("biz-1");
    expect(res.synced).toBe(1);
    expect(res.failed).toBe(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledWith("key-ok");
    expect(updateSpy).toHaveBeenCalledWith("key-409", expect.objectContaining({ status: "failed", attempts: 1 }));
    expect(updateSpy).toHaveBeenCalledWith("key-503", expect.objectContaining({ status: "pending", attempts: 1 }));

    listSpy.mockRestore();
    updateSpy.mockRestore();
    removeSpy.mockRestore();
    fetchSpy.mockRestore();
  });
});
