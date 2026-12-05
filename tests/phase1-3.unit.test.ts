import { describe, expect, it, vi } from "vitest";
import { can } from "@/lib/permissions";
import { barcodeTypeEnum, scanStatusEnum } from "@/db/schema";

const mockListPending = vi.fn();
const mockUpdatePending = vi.fn();
const mockRemovePending = vi.fn();
const mockApiFetch = vi.fn();

vi.mock("@/lib/offline/db", () => ({
  listPendingSales: (...args: unknown[]) => mockListPending(...args),
  updatePendingSale: (...args: unknown[]) => mockUpdatePending(...args),
  removePendingSale: (...args: unknown[]) => mockRemovePending(...args),
}));

vi.mock("@/lib/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client")>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  };
});

describe("Esthy Scan schema enums", () => {
  it("supports manufacturer, shop_generated, replacement and carton barcodes", () => {
    expect(barcodeTypeEnum.enumValues).toEqual([
      "manufacturer",
      "shop_generated",
      "replacement",
      "carton",
    ]);
  });

  it("tracks verified, suggested and unknown scan statuses", () => {
    expect(scanStatusEnum.enumValues).toEqual(["verified", "suggested", "unknown"]);
  });
});

describe("Esthy Intelligence & Sync permissions", () => {
  it("restricts ai.view to owner and manager", () => {
    expect(can("owner", "ai.view")).toBe(true);
    expect(can("manager", "ai.view")).toBe(true);
    expect(can("cashier", "ai.view")).toBe(false);
  });

  it("grants sync.view to owner, manager and cashier", () => {
    expect(can("owner", "sync.view")).toBe(true);
    expect(can("manager", "sync.view")).toBe(true);
    expect(can("cashier", "sync.view")).toBe(true);
  });
});

describe("Esthy Sync replay engine", () => {
  it("removes synced sales, marks 4xx as failed, and keeps network errors pending", async () => {
    const { syncPendingSales } = await import("@/lib/offline/sync");
    const { ApiError } = await import("@/lib/client");

    const baseSale = {
      businessId: "biz-1",
      createdAt: "2026-12-04T00:00:00.000Z",
      payload: {
        items: [{ productId: "p-1", variantId: null, quantity: 1 }],
        discountType: "none" as const,
        discountValue: 0,
        paymentMethod: "cash" as const,
        paymentProvider: "Cash",
        paymentReference: null,
        senderName: null,
        amountTendered: 100,
        customerId: null,
        idempotencyKey: "k-1",
      },
      previewSale: {} as never,
      status: "pending" as const,
      attempts: 0,
      lastError: null,
    };

    mockListPending
      .mockResolvedValueOnce([
        { ...baseSale, id: "k-1" },
        { ...baseSale, id: "k-2" },
        { ...baseSale, id: "k-3" },
      ])
      .mockResolvedValueOnce([{ id: "k-2" }, { id: "k-3" }]);

    mockApiFetch
      .mockResolvedValueOnce({ duplicate: false })
      .mockRejectedValueOnce(new ApiError("Not enough stock", 409))
      .mockRejectedValueOnce(new ApiError("Network error", 0));

    const res = await syncPendingSales("biz-1");
    expect(res).toEqual({ synced: 1, failed: 1, remaining: 2 });
    expect(mockRemovePending).toHaveBeenCalledWith("k-1");
    expect(mockUpdatePending).toHaveBeenCalledWith("k-2", {
      status: "failed",
      attempts: 1,
      lastError: "Not enough stock",
    });
    expect(mockUpdatePending).toHaveBeenCalledWith("k-3", {
      status: "pending",
      attempts: 1,
      lastError: "Network error",
    });
  });
});
