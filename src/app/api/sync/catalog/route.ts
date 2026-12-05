import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { categories, customers, productAliases, productBarcodes, products, productVariants } from "@/db/schema";
import { route } from "@/lib/api";
import { getBusinessInfo } from "@/lib/services/sales";

/**
 * GET /api/sync/catalog
 * Returns the minimum catalog snapshot needed for Offline-First POS:
 * active products, active variants, registered barcodes, categories, customers, and business receipt info.
 */
export const GET = route({ permission: "pos.sell" }, async ({ auth }) => {
  const biz = auth.business.id;
  const threshold = sql`coalesce(${products.lowStockThreshold}, ${auth.settings.defaultLowStockThreshold})`;

  const [prodRows, varRows, barcodeRows, aliasRows, catRows, custRows, business] = await Promise.all([
    db
      .select({
        p: products,
        categoryName: categories.name,
        threshold: sql<number>`${threshold}::int`,
      })
      .from(products)
      .leftJoin(categories, eq(categories.id, products.categoryId))
      .where(and(eq(products.businessId, biz), eq(products.isActive, true)))
      .orderBy(asc(products.name)),
    db
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.businessId, biz), eq(productVariants.isActive, true)))
      .orderBy(asc(productVariants.name)),
    db
      .select()
      .from(productBarcodes)
      .where(eq(productBarcodes.businessId, biz)),
    db
      .select({ id: productAliases.id, productId: productAliases.productId, aliasName: productAliases.aliasName })
      .from(productAliases)
      .where(eq(productAliases.businessId, biz)),
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.businessId, biz))
      .orderBy(asc(categories.name)),
    db
      .select({ id: customers.id, name: customers.name, phone: customers.phone })
      .from(customers)
      .where(eq(customers.businessId, biz))
      .orderBy(asc(customers.name)),
    getBusinessInfo(biz),
  ]);

  return {
    businessId: biz,
    updatedAt: new Date().toISOString(),
    products: prodRows.map(({ p, categoryName, threshold: th }) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      imageUrl: p.imageUrl,
      price: p.price,
      stockQty: p.stockQty,
      categoryId: p.categoryId,
      categoryName,
      isLow: p.stockQty <= th,
    })),
    variants: varRows.map((v) => ({
      id: v.id,
      productId: v.productId,
      name: v.name,
      sku: v.sku,
      price: v.price,
      stockQty: v.stockQty,
      unitConversionFactor: v.unitConversionFactor,
    })),
    barcodes: barcodeRows.map((b) => ({
      id: b.id,
      productId: b.productId,
      variantId: b.variantId,
      barcode: b.barcode,
      type: b.type,
      unitCount: b.unitCount,
    })),
    aliases: aliasRows,
    categories: catRows,
    customers: custRows,
    business,
  };
});
