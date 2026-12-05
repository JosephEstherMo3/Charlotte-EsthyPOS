import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barcodeScanHistory, productBarcodes, products, productVariants } from "@/db/schema";
import { HttpError, parseQuery, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { optText, uuidField } from "@/lib/validation";

const lookupQuerySchema = z.object({
  code: z.string().trim().min(1).max(64).optional(),
  productId: uuidField.optional(),
});

/**
 * GET /api/barcodes?code=...  -> Lookup a barcode (and log scan history)
 * GET /api/barcodes?productId=... -> List registered barcodes for a product
 */
export const GET = route({ permission: "products.view" }, async ({ url, auth }) => {
  const q = parseQuery(url, lookupQuerySchema);
  const biz = auth.business.id;

  if (q.productId && !q.code) {
    const rows = await db
      .select({
        id: productBarcodes.id,
        productId: productBarcodes.productId,
        variantId: productBarcodes.variantId,
        barcode: productBarcodes.barcode,
        type: productBarcodes.type,
        isPrimary: productBarcodes.isPrimary,
        unitCount: productBarcodes.unitCount,
        notes: productBarcodes.notes,
        createdAt: productBarcodes.createdAt,
      })
      .from(productBarcodes)
      .where(and(eq(productBarcodes.businessId, biz), eq(productBarcodes.productId, q.productId)))
      .orderBy(asc(productBarcodes.createdAt));

    return {
      barcodes: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    };
  }

  if (!q.code) {
    throw new HttpError(400, "Provide either code or productId");
  }

  const code = q.code;

  // 1. Exact match in product_barcodes
  const [match] = await db
    .select({
      barcode: productBarcodes,
      product: products,
      variant: productVariants,
    })
    .from(productBarcodes)
    .innerJoin(products, eq(products.id, productBarcodes.productId))
    .leftJoin(productVariants, eq(productVariants.id, productBarcodes.variantId))
    .where(and(eq(productBarcodes.businessId, biz), eq(productBarcodes.barcode, code)))
    .limit(1);

  if (match && match.product.isActive) {
    await db.insert(barcodeScanHistory).values({
      businessId: biz,
      barcode: code,
      matchedProductId: match.product.id,
      matchedVariantId: match.variant?.id ?? null,
      status: "verified",
      scannedBy: auth.user.id,
      rawInput: code,
    });

    return {
      barcodeId: match.barcode.id,
      code: match.barcode.barcode,
      type: match.barcode.type,
      unitCount: match.barcode.unitCount,
      product: {
        id: match.product.id,
        name: match.product.name,
        sku: match.product.sku,
        price: match.product.price,
        stockQty: match.product.stockQty,
      },
      variant: match.variant
        ? {
            id: match.variant.id,
            name: match.variant.name,
            sku: match.variant.sku,
            price: match.variant.price,
            stockQty: match.variant.stockQty,
            unitConversionFactor: match.variant.unitConversionFactor,
          }
        : null,
    };
  }

  // 2. Fallback to legacy products.barcode column
  const [legacyProd] = await db
    .select()
    .from(products)
    .where(and(eq(products.businessId, biz), eq(products.barcode, code), eq(products.isActive, true)))
    .limit(1);

  if (legacyProd) {
    await db.insert(barcodeScanHistory).values({
      businessId: biz,
      barcode: code,
      matchedProductId: legacyProd.id,
      matchedVariantId: null,
      status: "verified",
      scannedBy: auth.user.id,
      rawInput: code,
    });

    return {
      barcodeId: null,
      code,
      type: "manufacturer",
      unitCount: 1,
      product: {
        id: legacyProd.id,
        name: legacyProd.name,
        sku: legacyProd.sku,
        price: legacyProd.price,
        stockQty: legacyProd.stockQty,
      },
      variant: null,
    };
  }

  // 3. Unknown barcode — log scan history and return 404
  await db.insert(barcodeScanHistory).values({
    businessId: biz,
    barcode: code,
    matchedProductId: null,
    matchedVariantId: null,
    status: "unknown",
    scannedBy: auth.user.id,
    rawInput: code,
  });

  throw new HttpError(404, `No product found for barcode "${code}"`);
});

const createBarcodeSchema = z.object({
  productId: uuidField,
  variantId: uuidField.nullish(),
  barcode: z.string().trim().min(1, "Barcode is required").max(64),
  type: z.enum(["manufacturer", "shop_generated", "replacement", "carton"]).default("manufacturer"),
  isPrimary: z.boolean().default(false),
  unitCount: z.number().int().min(1).max(100_000).default(1),
  notes: optText(300),
});

export const POST = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const input = await readJson(req, createBarcodeSchema);
  const biz = auth.business.id;

  const [prod] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, input.productId), eq(products.businessId, biz)))
    .limit(1);
  if (!prod) throw new HttpError(404, "Product not found");

  if (input.variantId) {
    const [variant] = await db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(
        and(
          eq(productVariants.id, input.variantId),
          eq(productVariants.productId, input.productId),
          eq(productVariants.businessId, biz),
        ),
      )
      .limit(1);
    if (!variant) throw new HttpError(404, "Variant not found for this product");
  }

  const [existing] = await db
    .select({ id: productBarcodes.id })
    .from(productBarcodes)
    .where(and(eq(productBarcodes.businessId, biz), eq(productBarcodes.barcode, input.barcode)))
    .limit(1);
  if (existing) throw new HttpError(409, "That barcode is already registered in this business");

  const [created] = await db
    .insert(productBarcodes)
    .values({
      businessId: biz,
      productId: input.productId,
      variantId: input.variantId ?? null,
      barcode: input.barcode,
      type: input.type,
      isPrimary: input.isPrimary,
      unitCount: input.unitCount,
      notes: input.notes ?? null,
    })
    .returning();

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "barcode.created",
    entityType: "barcode",
    entityId: created.id,
    metadata: { barcode: input.barcode, productId: input.productId, variantId: input.variantId ?? null },
  });

  return Response.json({ id: created.id, barcode: created }, { status: 201 });
});

export const DELETE = route({ permission: "products.manage" }, async ({ url, auth }) => {
  const { id } = parseQuery(url, z.object({ id: uuidField }));
  const biz = auth.business.id;

  const [existing] = await db
    .select({ id: productBarcodes.id, barcode: productBarcodes.barcode })
    .from(productBarcodes)
    .where(and(eq(productBarcodes.id, id), eq(productBarcodes.businessId, biz)))
    .limit(1);
  if (!existing) throw new HttpError(404, "Barcode not found");

  await db.delete(productBarcodes).where(eq(productBarcodes.id, id));

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "barcode.deleted",
    entityType: "barcode",
    entityId: id,
    metadata: { barcode: existing.barcode },
  });

  return { ok: true };
});
