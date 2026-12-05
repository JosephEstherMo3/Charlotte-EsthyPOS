import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  businesses,
  businessSettings,
  customers,
  inventoryMovements,
  payments,
  products,
  productVariants,
  refundItems,
  refunds,
  saleItems,
  sales,
  users,
} from "@/db/schema";
import { audit } from "@/lib/audit";
import { HttpError } from "@/lib/errors";
import { calculateTotals, fromCents, MoneyError, toCents, type DiscountType } from "@/lib/money";
import { formatReceiptNumber, type BusinessInfo, type SaleDetail } from "@/lib/receipt";

export interface PaymentComponentInput {
  method: "cash" | "transfer" | "card";
  amount: number;
  provider?: string | null;
  reference?: string | null;
  senderName?: string | null;
  tendered?: number | null;
  verified?: boolean;
}

export interface CheckoutInput {
  businessId: string;
  cashierId: string;
  items: {
    productId: string;
    variantId?: string | null;
    unitCount?: number;
    offlineUnitPrice?: number | null;
    quantity: number;
  }[];
  discountType: DiscountType;
  discountValue: number;
  paymentMethod?: "cash" | "transfer" | "card";
  paymentProvider?: string | null;
  paymentReference?: string | null;
  senderName?: string | null;
  amountTendered?: number | null;
  payments?: PaymentComponentInput[];
  allowPartial?: boolean;
  isOfflineSync?: boolean;
  customerId?: string | null;
  note?: string | null;
  idempotencyKey: string;
}

/**
 * Creates a sale atomically.
 *  - Locks the business settings row, which serialises receipt numbering and
 *    guarantees unique, gap-free sequence numbers per business.
 *  - Re-reads prices from the database (client totals are never trusted).
 *  - Deducts stock with a conditional UPDATE so stock can never be oversold.
 *  - Is idempotent per (business, idempotencyKey): duplicate submissions return
 *    the original sale instead of creating another one.
 */
export async function createSale(input: CheckoutInput) {
  const { businessId, cashierId } = input;
  return db.transaction(async (tx) => {
    const [settings] = await tx
      .select()
      .from(businessSettings)
      .where(eq(businessSettings.businessId, businessId))
      .for("update");
    if (!settings) throw new HttpError(404, "Business not found");

    const [dup] = await tx
      .select({ id: sales.id, receiptNumber: sales.receiptNumber })
      .from(sales)
      .where(and(eq(sales.businessId, businessId), eq(sales.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (dup) return { saleId: dup.id, receiptNumber: dup.receiptNumber, duplicate: true };

    const lineMap = new Map<
      string,
      { productId: string; variantId: string | null; unitCount: number; offlineUnitPrice: number | null; quantity: number }
    >();
    for (const it of input.items) {
      const variantId = it.variantId ?? null;
      const unitCount = Math.max(1, it.unitCount ?? 1);
      const key = `${it.productId}:${variantId ?? ""}:${unitCount}`;
      const existing = lineMap.get(key);
      if (existing) existing.quantity += it.quantity;
      else {
        lineMap.set(key, {
          productId: it.productId,
          variantId,
          unitCount,
          offlineUnitPrice: it.offlineUnitPrice ?? null,
          quantity: it.quantity,
        });
      }
    }
    if (lineMap.size === 0) throw new HttpError(422, "The cart is empty");

    const lines = [...lineMap.values()].sort((a, b) =>
      `${a.productId}:${a.variantId ?? ""}:${a.unitCount}`.localeCompare(`${b.productId}:${b.variantId ?? ""}:${b.unitCount}`),
    );
    const prodIds = [...new Set(lines.map((l) => l.productId))].sort();
    const variantIds = [...new Set(lines.map((l) => l.variantId).filter((v): v is string => !!v))].sort();

    const prods = await tx
      .select()
      .from(products)
      .where(and(eq(products.businessId, businessId), inArray(products.id, prodIds), eq(products.isActive, true)));
    if (prods.length !== prodIds.length) throw new HttpError(422, "One or more products are no longer available");
    const byId = new Map(prods.map((p) => [p.id, p]));

    const variantById = new Map<string, typeof productVariants.$inferSelect>();
    if (variantIds.length > 0) {
      const vars = await tx
        .select()
        .from(productVariants)
        .where(
          and(
            eq(productVariants.businessId, businessId),
            inArray(productVariants.id, variantIds),
            eq(productVariants.isActive, true),
          ),
        );
      if (vars.length !== variantIds.length) throw new HttpError(422, "One or more product variants are no longer available");
      for (const v of vars) variantById.set(v.id, v);
      for (const l of lines) {
        if (l.variantId && variantById.get(l.variantId)?.productId !== l.productId) {
          throw new HttpError(422, "Variant does not belong to the selected product");
        }
      }
    }

    if (input.customerId) {
      const [c] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.id, input.customerId), eq(customers.businessId, businessId)));
      if (!c) throw new HttpError(422, "Customer not found");
    }

    const varianceNotes: string[] = [];
    const resolvedLines = lines.map((l) => {
      const p = byId.get(l.productId)!;
      const v = l.variantId ? variantById.get(l.variantId)! : null;
      const baseServerPriceCents = toCents(v ? v.price : p.price);
      const serverPriceCents = !v && l.unitCount > 1 ? baseServerPriceCents * l.unitCount : baseServerPriceCents;
      const serverUnitPrice = fromCents(serverPriceCents);
      const baseCostCents = toCents(v ? v.costPrice : p.costPrice);
      const unitCost = fromCents(!v && l.unitCount > 1 ? baseCostCents * l.unitCount : baseCostCents);

      let effectiveUnitPrice = serverUnitPrice;
      let offlinePriceStr: string | null = null;
      if (input.isOfflineSync && l.offlineUnitPrice !== null && l.offlineUnitPrice !== undefined) {
        const offlineCents = toCents(l.offlineUnitPrice);
        offlinePriceStr = fromCents(offlineCents);
        if (offlineCents !== serverPriceCents) {
          varianceNotes.push(`${v ? `${p.name} — ${v.name}` : p.name}: offline ${offlinePriceStr} vs server ${serverUnitPrice}`);
        }
        // Preserve the original offline receipt price so the customer is never silently recharged
        effectiveUnitPrice = offlinePriceStr;
      }

      const displayName = v
        ? `${p.name} — ${v.name}`
        : l.unitCount > 1
          ? `${p.name} (Carton ×${l.unitCount})`
          : p.name;

      return {
        productId: l.productId,
        variantId: l.variantId,
        unitCount: v ? 1 : l.unitCount,
        quantity: l.quantity,
        stockDeductQty: v ? l.quantity : l.quantity * l.unitCount,
        name: displayName,
        sku: v?.sku ?? p.sku,
        unitPrice: effectiveUnitPrice,
        offlineUnitPrice: offlinePriceStr,
        unitCost,
      };
    });
    const priceVariance = varianceNotes.length > 0;
    const priceVarianceNote = priceVariance ? varianceNotes.join("; ") : null;

    let totals;
    try {
      totals = calculateTotals({
        lines: resolvedLines.map((l) => ({ unitPriceCents: toCents(l.unitPrice), quantity: l.quantity })),
        discountType: input.discountType,
        discountValue: input.discountValue,
        taxRatePercent: Number(settings.taxRate),
        taxInclusive: settings.taxInclusive,
      });
    } catch (e) {
      if (e instanceof MoneyError) throw new HttpError(422, e.message);
      throw e;
    }
    if (totals.totalCents <= 0) throw new HttpError(422, "The sale total must be greater than zero");

    const rawComponents: PaymentComponentInput[] =
      input.payments && input.payments.length > 0
        ? input.payments
        : [
            {
              method: input.paymentMethod ?? "cash",
              amount: Number(fromCents(totals.totalCents)),
              provider: input.paymentProvider,
              reference: input.paymentReference,
              senderName: input.senderName,
              tendered: input.amountTendered,
              verified: true,
            },
          ];

    let paidCents = 0;
    let totalTenderedCents = 0;
    let changeCents = 0;
    let hasUnverified = false;
    const normalizedPayments = rawComponents.map((c) => {
      const amountCents = toCents(c.amount);
      if (amountCents <= 0) throw new HttpError(422, "Payment amount must be greater than zero");
      let compTenderedCents = amountCents;
      let compChangeCents = 0;
      if (c.method === "cash") {
        if (rawComponents.length === 1 && input.payments === undefined) {
          if (c.tendered === null || c.tendered === undefined) {
            throw new HttpError(422, "Enter the cash amount received");
          }
          compTenderedCents = toCents(c.tendered);
          if (compTenderedCents < amountCents) throw new HttpError(422, "Cash received is less than the total due");
          compChangeCents = compTenderedCents - amountCents;
        } else if (c.tendered !== null && c.tendered !== undefined) {
          compTenderedCents = toCents(c.tendered);
          if (compTenderedCents < amountCents) throw new HttpError(422, "Cash received is less than the cash payment amount");
          compChangeCents = compTenderedCents - amountCents;
        }
      }
      const verified = c.verified ?? (c.method === "cash");
      if (!verified) hasUnverified = true;
      paidCents += amountCents;
      totalTenderedCents += compTenderedCents;
      changeCents += compChangeCents;
      return {
        method: c.method,
        provider: c.provider?.trim() || null,
        reference: c.reference?.trim() || null,
        senderName: c.senderName?.trim() || null,
        amount: fromCents(amountCents),
        tendered: fromCents(compTenderedCents),
        changeDue: fromCents(compChangeCents),
        verified,
      };
    });

    if (!input.allowPartial && paidCents < totals.totalCents) {
      throw new HttpError(422, "Total payment is less than the amount due");
    }
    const paymentStatus =
      paidCents < totals.totalCents
        ? "partial"
        : hasUnverified
          ? "pending_verification"
          : "paid";
    const primaryPayment = normalizedPayments[0];

    // Atomic, conditional stock deduction (sorted lines → consistent lock order).
    const movementRows: (typeof inventoryMovements.$inferInsert)[] = [];
    for (const l of resolvedLines) {
      if (l.variantId) {
        const [updated] = await tx
          .update(productVariants)
          .set({ stockQty: sql`${productVariants.stockQty} - ${l.quantity}`, updatedAt: new Date() })
          .where(
            and(
              eq(productVariants.id, l.variantId),
              eq(productVariants.businessId, businessId),
              settings.allowNegativeStock ? undefined : gte(productVariants.stockQty, l.quantity),
            ),
          )
          .returning({ stockQty: productVariants.stockQty });
        if (!updated) throw new HttpError(409, `Not enough stock for "${l.name}"`);
        movementRows.push({
          businessId,
          productId: l.productId,
          type: "sale",
          quantityChange: -l.quantity,
          balanceAfter: updated.stockQty,
          reason: `Sale (${l.name})`,
          userId: cashierId,
        });
      } else {
        const deduct = l.stockDeductQty;
        const [updated] = await tx
          .update(products)
          .set({ stockQty: sql`${products.stockQty} - ${deduct}`, updatedAt: new Date() })
          .where(
            and(
              eq(products.id, l.productId),
              eq(products.businessId, businessId),
              settings.allowNegativeStock ? undefined : gte(products.stockQty, deduct),
            ),
          )
          .returning({ stockQty: products.stockQty });
        if (!updated) throw new HttpError(409, `Not enough stock for "${l.name}"`);
        movementRows.push({
          businessId,
          productId: l.productId,
          type: "sale",
          quantityChange: -deduct,
          balanceAfter: updated.stockQty,
          reason: l.unitCount > 1 ? `Sale (${l.name})` : "Sale",
          userId: cashierId,
        });
      }
    }

    const seq = Number(settings.nextReceiptNumber);
    const receiptNumber = formatReceiptNumber(settings.receiptPrefix, settings.receiptPadding, seq);
    await tx
      .update(businessSettings)
      .set({ nextReceiptNumber: seq + 1, updatedAt: new Date() })
      .where(eq(businessSettings.businessId, businessId));

    const [sale] = await tx
      .insert(sales)
      .values({
        businessId,
        receiptNumber,
        receiptSeq: seq,
        customerId: input.customerId ?? null,
        cashierId,
        status: "completed",
        currency: settings.currency,
        subtotal: fromCents(totals.subtotalCents),
        discountType: input.discountType,
        discountValue: input.discountType === "none" ? "0.00" : Number(input.discountValue).toFixed(2),
        discountAmount: fromCents(totals.discountCents),
        taxRate: settings.taxRate,
        taxInclusive: settings.taxInclusive,
        taxAmount: fromCents(totals.taxCents),
        total: fromCents(totals.totalCents),
        amountPaid: fromCents(totalTenderedCents),
        changeDue: fromCents(changeCents),
        paymentMethod: primaryPayment.method,
        paymentProvider: normalizedPayments.length > 1 ? `Split (${normalizedPayments.length})` : primaryPayment.provider,
        paymentReference: primaryPayment.reference,
        senderName: primaryPayment.senderName,
        paymentStatus,
        priceVariance,
        priceVarianceNote,
        note: input.note?.trim() || null,
        idempotencyKey: input.idempotencyKey,
      })
      .returning({ id: sales.id });

    await tx.insert(saleItems).values(
      resolvedLines.map((l) => ({
        saleId: sale.id,
        businessId,
        productId: l.productId,
        variantId: l.variantId,
        name: l.name,
        sku: l.sku,
        quantity: l.quantity,
        unitCount: l.unitCount,
        unitPrice: l.unitPrice,
        offlineUnitPrice: l.offlineUnitPrice,
        unitCost: l.unitCost,
        lineTotal: fromCents(toCents(l.unitPrice) * l.quantity),
      })),
    );
    await tx.insert(payments).values(
      normalizedPayments.map((p) => ({
        businessId,
        saleId: sale.id,
        method: p.method,
        provider: p.provider,
        reference: p.reference,
        senderName: p.senderName,
        amount: p.amount,
        tendered: p.tendered,
        changeDue: p.changeDue,
        verified: p.verified,
      })),
    );
    await tx.insert(inventoryMovements).values(movementRows.map((m) => ({ ...m, saleId: sale.id })));
    await audit(tx, {
      businessId,
      userId: cashierId,
      action: "sale.created",
      entityType: "sale",
      entityId: sale.id,
      metadata: {
        receiptNumber,
        total: fromCents(totals.totalCents),
        method: primaryPayment.method,
        paymentCount: normalizedPayments.length,
        paymentStatus,
        priceVariance,
      },
    });
    if (priceVariance) {
      await audit(tx, {
        businessId,
        userId: cashierId,
        action: "sale.price_variance",
        entityType: "sale",
        entityId: sale.id,
        metadata: { receiptNumber, note: priceVarianceNote },
      });
    }

    return { saleId: sale.id, receiptNumber, duplicate: false };
  });
}

export interface RefundInput {
  businessId: string;
  saleId: string;
  userId: string;
  kind: "refund" | "void";
  items?: { saleItemId: string; quantity: number }[];
  reason: string;
  restock: boolean;
}

/**
 * Refunds (full/partial) or cancels a sale. Completed sales are never deleted:
 * a refund record, optional stock return, and an audit event are written
 * atomically while the sale row is locked.
 */
export async function refundSale(input: RefundInput) {
  const { businessId, saleId, userId, kind } = input;
  return db.transaction(async (tx) => {
    const [sale] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.businessId, businessId)))
      .for("update");
    if (!sale) throw new HttpError(404, "Sale not found");
    if (sale.status === "refunded" || sale.status === "voided") {
      throw new HttpError(409, "This sale has already been fully reversed");
    }
    if (kind === "void" && sale.status !== "completed") {
      throw new HttpError(409, "Only sales without refunds can be cancelled. Use a refund instead.");
    }

    const items = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
    const byId = new Map(items.map((i) => [i.id, i]));

    const merged = new Map<string, number>();
    if (kind === "void") {
      for (const i of items) if (i.quantity - i.refundedQuantity > 0) merged.set(i.id, i.quantity - i.refundedQuantity);
    } else {
      for (const r of input.items ?? []) {
        if (r.quantity > 0) merged.set(r.saleItemId, (merged.get(r.saleItemId) ?? 0) + r.quantity);
      }
    }
    if (merged.size === 0) throw new HttpError(422, "Select at least one item to refund");

    let lineSum = 0;
    let requestedQty = 0;
    const lineValues = new Map<string, number>();
    for (const [itemId, qty] of merged) {
      const it = byId.get(itemId);
      if (!it) throw new HttpError(422, "Invalid sale item");
      if (qty > it.quantity - it.refundedQuantity) {
        throw new HttpError(422, `Cannot refund more than the remaining quantity of "${it.name}"`);
      }
      const v = toCents(it.unitPrice) * qty;
      lineValues.set(itemId, v);
      lineSum += v;
      requestedQty += qty;
    }

    const remainingQtyAfter = items.reduce((s, i) => s + (i.quantity - i.refundedQuantity), 0) - requestedQty;
    const totalCents = toCents(sale.total);
    const subtotalCents = toCents(sale.subtotal);
    const remainingCents = totalCents - toCents(sale.refundedAmount);
    const amountCents =
      remainingQtyAfter === 0
        ? remainingCents
        : Math.min(remainingCents, subtotalCents > 0 ? Math.round((totalCents * lineSum) / subtotalCents) : 0);

    const [refund] = await tx
      .insert(refunds)
      .values({
        businessId,
        saleId,
        kind,
        amount: fromCents(amountCents),
        reason: input.reason.trim(),
        restocked: input.restock,
        createdBy: userId,
      })
      .returning({ id: refunds.id });

    let allocated = 0;
    const entries = [...merged.entries()];
    for (let idx = 0; idx < entries.length; idx++) {
      const [itemId, qty] = entries[idx];
      const it = byId.get(itemId)!;
      const share =
        idx === entries.length - 1
          ? amountCents - allocated
          : lineSum > 0
            ? Math.round((amountCents * lineValues.get(itemId)!) / lineSum)
            : 0;
      allocated += share;
      await tx.insert(refundItems).values({ refundId: refund.id, saleItemId: itemId, quantity: qty, amount: fromCents(share) });
      await tx
        .update(saleItems)
        .set({ refundedQuantity: sql`${saleItems.refundedQuantity} + ${qty}` })
        .where(eq(saleItems.id, itemId));
      if (input.restock && it.productId) {
        if (it.variantId) {
          const [v] = await tx
            .update(productVariants)
            .set({ stockQty: sql`${productVariants.stockQty} + ${qty}`, updatedAt: new Date() })
            .where(and(eq(productVariants.id, it.variantId), eq(productVariants.businessId, businessId)))
            .returning({ stockQty: productVariants.stockQty });
          if (v) {
            await tx.insert(inventoryMovements).values({
              businessId,
              productId: it.productId,
              type: "refund",
              quantityChange: qty,
              balanceAfter: v.stockQty,
              reason: `${kind === "void" ? "Cancelled" : "Refunded"} sale ${sale.receiptNumber} (${it.name})`,
              saleId,
              userId,
            });
          }
        } else {
          const restockUnits = qty * (it.unitCount ?? 1);
          const [p] = await tx
            .update(products)
            .set({ stockQty: sql`${products.stockQty} + ${restockUnits}`, updatedAt: new Date() })
            .where(and(eq(products.id, it.productId), eq(products.businessId, businessId)))
            .returning({ stockQty: products.stockQty });
          if (p) {
            await tx.insert(inventoryMovements).values({
              businessId,
              productId: it.productId,
              type: "refund",
              quantityChange: restockUnits,
              balanceAfter: p.stockQty,
              reason: `${kind === "void" ? "Cancelled" : "Refunded"} sale ${sale.receiptNumber}`,
              saleId,
              userId,
            });
          }
        }
      }
    }

    const status = remainingQtyAfter === 0 ? (kind === "void" ? "voided" : "refunded") : "partially_refunded";
    await tx
      .update(sales)
      .set({ status, refundedAmount: fromCents(toCents(sale.refundedAmount) + amountCents) })
      .where(eq(sales.id, saleId));

    await audit(tx, {
      businessId,
      userId,
      action: kind === "void" ? "sale.voided" : "sale.refunded",
      entityType: "sale",
      entityId: saleId,
      metadata: { receiptNumber: sale.receiptNumber, amount: fromCents(amountCents), reason: input.reason, restocked: input.restock },
    });
    return { refundId: refund.id, amount: fromCents(amountCents), status };
  });
}

export async function getBusinessInfo(businessId: string): Promise<BusinessInfo> {
  const [r] = await db
    .select({ name: businesses.name, s: businessSettings })
    .from(businesses)
    .innerJoin(businessSettings, eq(businessSettings.businessId, businesses.id))
    .where(eq(businesses.id, businessId));
  if (!r) throw new HttpError(404, "Business not found");
  return {
    name: r.name,
    receiptName: r.s.receiptBusinessName,
    address: r.s.address,
    phone: r.s.phone,
    email: r.s.email,
    logoUrl: r.s.logoUrl,
    footer: r.s.receiptFooter,
    receiptWidth: r.s.receiptWidth,
    currency: r.s.currency,
    locale: r.s.locale,
    timezone: r.s.timezone,
    taxName: r.s.taxName,
  };
}

/** Loads a sale with items, refunds and customer. Always scoped to the business (and optionally cashier). */
export async function getSaleDetail(
  businessId: string,
  saleId: string,
  opts: { cashierId?: string } = {},
): Promise<SaleDetail | null> {
  const [row] = await db
    .select({ sale: sales, cashierName: users.fullName })
    .from(sales)
    .leftJoin(users, eq(users.id, sales.cashierId))
    .where(
      and(
        eq(sales.id, saleId),
        eq(sales.businessId, businessId),
        opts.cashierId ? eq(sales.cashierId, opts.cashierId) : undefined,
      ),
    )
    .limit(1);
  if (!row) return null;
  const s = row.sale;
  const [items, paymentRows, refundRows, customer] = await Promise.all([
    db.select().from(saleItems).where(eq(saleItems.saleId, s.id)).orderBy(saleItems.name),
    db.select().from(payments).where(and(eq(payments.saleId, s.id), eq(payments.businessId, businessId))).orderBy(payments.createdAt),
    db
      .select({ r: refunds, name: users.fullName })
      .from(refunds)
      .leftJoin(users, eq(users.id, refunds.createdBy))
      .where(and(eq(refunds.saleId, s.id), eq(refunds.businessId, businessId)))
      .orderBy(refunds.createdAt),
    s.customerId
      ? db
          .select({ id: customers.id, name: customers.name, phone: customers.phone, email: customers.email })
          .from(customers)
          .where(and(eq(customers.id, s.customerId), eq(customers.businessId, businessId)))
      : Promise.resolve([]),
  ]);
  return {
    id: s.id,
    receiptNumber: s.receiptNumber,
    status: s.status,
    createdAt: s.createdAt.toISOString(),
    currency: s.currency,
    subtotal: s.subtotal,
    discountType: s.discountType,
    discountValue: s.discountValue,
    discountAmount: s.discountAmount,
    taxRate: s.taxRate,
    taxInclusive: s.taxInclusive,
    taxAmount: s.taxAmount,
    total: s.total,
    amountPaid: s.amountPaid,
    changeDue: s.changeDue,
    paymentMethod: s.paymentMethod,
    paymentProvider: s.paymentProvider,
    paymentReference: s.paymentReference,
    senderName: s.senderName,
    paymentStatus: s.paymentStatus,
    priceVariance: s.priceVariance,
    priceVarianceNote: s.priceVarianceNote,
    payments: paymentRows.map((p) => ({
      id: p.id,
      method: p.method,
      provider: p.provider,
      reference: p.reference,
      senderName: p.senderName,
      amount: p.amount,
      tendered: p.tendered,
      changeDue: p.changeDue,
      verified: p.verified,
    })),
    refundedAmount: s.refundedAmount,
    note: s.note,
    cashierName: row.cashierName,
    customer: customer[0] ?? null,
    items: items.map((i) => ({
      id: i.id,
      productId: i.productId,
      variantId: i.variantId,
      name: i.name,
      sku: i.sku,
      quantity: i.quantity,
      unitCount: i.unitCount,
      unitPrice: i.unitPrice,
      lineTotal: i.lineTotal,
      refundedQuantity: i.refundedQuantity,
    })),
    refunds: refundRows.map(({ r, name }) => ({
      id: r.id,
      kind: r.kind,
      amount: r.amount,
      reason: r.reason,
      restocked: r.restocked,
      createdAt: r.createdAt.toISOString(),
      createdByName: name,
    })),
  };
}
