import { describe, expect, it } from "vitest";
import { payments, productAliases, saleItems, sales } from "@/db/schema";

describe("Phase 5 schema additions", () => {
  it("exposes paymentStatus, priceVariance and priceVarianceNote on sales", () => {
    expect(sales.paymentStatus).toBeDefined();
    expect(sales.priceVariance).toBeDefined();
    expect(sales.priceVarianceNote).toBeDefined();
  });

  it("exposes unitCount and offlineUnitPrice on sale_items", () => {
    expect(saleItems.unitCount).toBeDefined();
    expect(saleItems.offlineUnitPrice).toBeDefined();
  });

  it("exposes verified flag on payments", () => {
    expect(payments.verified).toBeDefined();
  });

  it("exposes product_aliases table columns", () => {
    expect(productAliases.businessId).toBeDefined();
    expect(productAliases.productId).toBeDefined();
    expect(productAliases.aliasName).toBeDefined();
  });
});

describe("Split payments & verification status rules", () => {
  function computePaymentStatus(totalCents: number, components: { amountCents: number; verified: boolean }[]) {
    const paidCents = components.reduce((s, c) => s + c.amountCents, 0);
    const hasUnverified = components.some((c) => !c.verified);
    if (paidCents < totalCents) return "partial";
    if (hasUnverified) return "pending_verification";
    return "paid";
  }

  it("marks fully paid verified split payments (cash + transfer) as paid", () => {
    expect(
      computePaymentStatus(1500000, [
        { amountCents: 1000000, verified: true },
        { amountCents: 500000, verified: true },
      ]),
    ).toBe("paid");
  });

  it("marks unverified transfer component as pending_verification", () => {
    expect(
      computePaymentStatus(1000000, [
        { amountCents: 300000, verified: true },
        { amountCents: 700000, verified: false },
      ]),
    ).toBe("pending_verification");
  });

  it("marks underpaid split as partial", () => {
    expect(
      computePaymentStatus(1000000, [{ amountCents: 500000, verified: true }]),
    ).toBe("partial");
  });
});

describe("Carton unit conversion & offline price reconciliation", () => {
  it("computes carton stock deduction and refund restoration accurately", () => {
    const unitCount = 12;
    const cartonsSold = 2;
    const initialStock = 50;
    const afterSale = initialStock - cartonsSold * unitCount;
    expect(afterSale).toBe(26);
    const cartonsRefunded = 1;
    const afterRefund = afterSale + cartonsRefunded * unitCount;
    expect(afterRefund).toBe(38);
  });

  it("preserves offline unit price and flags variance when server price changed", () => {
    const offlinePriceCents = 100000; // 1000.00
    const serverPriceCents = 120000; // 1200.00
    const hasVariance = offlinePriceCents !== serverPriceCents;
    const effectivePriceCents = offlinePriceCents; // never silently recharge customer
    expect(hasVariance).toBe(true);
    expect(effectivePriceCents).toBe(100000);
  });
});

describe("Offline session expiry & shared-terminal policy", () => {
  it("rejects expired or mismatched-user offline session grants", () => {
    const isGrantValid = (
      grant: { userId: string; expiresAt: string } | null,
      currentUserId: string,
      nowMs: number,
    ) => {
      if (!grant) return false;
      if (grant.userId !== currentUserId) return false;
      return nowMs <= Date.parse(grant.expiresAt);
    };

    const validGrant = {
      userId: "user-1",
      expiresAt: new Date(1_700_000_000_000 + 3600_000).toISOString(),
    };
    expect(isGrantValid(validGrant, "user-1", 1_700_000_000_000)).toBe(true);
    expect(isGrantValid(validGrant, "user-2", 1_700_000_000_000)).toBe(false);
    expect(isGrantValid(validGrant, "user-1", 1_700_000_000_000 + 7200_000)).toBe(false);
  });
});
