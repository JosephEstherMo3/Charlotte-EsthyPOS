import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { products, productVariants } from "@/db/schema";
import { HttpError, parseQuery, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { can } from "@/lib/permissions";
import { moneyField, optText, uuidField } from "@/lib/validation";

const createVariantSchema = z.object({
  productId: uuidField,
  name: z.string().trim().min(1, "Variant name is required").max(120),
  sku: optText(64),
  price: moneyField,
  costPrice: moneyField.default("0.00"),
  stockQty: z.number().int().min(0).max(10_000_000).default(0),
  unitConversionFactor: z.number().int().min(1).max(100_000).default(1),
  isActive: z.boolean().default(true),
});

const updateVariantSchema = createVariantSchema
  .omit({ productId: true })
  .partial()
  .extend({ id: uuidField });

export const GET = route({ permission: "products.view" }, async ({ url, auth }) => {
  const q = parseQuery(
    url,
    z.object({
      productId: uuidField.optional(),
      includeInactive: z.enum(["1"]).optional(),
    }),
  );
  const biz = auth.business.id;
  const showCost = can(auth.role, "cost.view");

  const conds = [eq(productVariants.businessId, biz)];
  if (q.productId) conds.push(eq(productVariants.productId, q.productId));
  if (!q.includeInactive) conds.push(eq(productVariants.isActive, true));

  const rows = await db
    .select()
    .from(productVariants)
    .where(and(...conds))
    .orderBy(asc(productVariants.name));

  return {
    variants: rows.map((v) => ({
      id: v.id,
      productId: v.productId,
      name: v.name,
      sku: v.sku,
      price: v.price,
      costPrice: showCost ? v.costPrice : null,
      stockQty: v.stockQty,
      unitConversionFactor: v.unitConversionFactor,
      isActive: v.isActive,
      createdAt: v.createdAt.toISOString(),
      updatedAt: v.updatedAt.toISOString(),
    })),
  };
});

export const POST = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const input = await readJson(req, createVariantSchema);
  const biz = auth.business.id;

  const [parent] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, input.productId), eq(products.businessId, biz)))
    .limit(1);
  if (!parent) throw new HttpError(404, "Parent product not found");

  const [variant] = await db
    .insert(productVariants)
    .values({
      businessId: biz,
      productId: input.productId,
      name: input.name,
      sku: input.sku ?? null,
      price: input.price,
      costPrice: input.costPrice,
      stockQty: input.stockQty,
      unitConversionFactor: input.unitConversionFactor,
      isActive: input.isActive,
    })
    .returning();

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "product_variant.created",
    entityType: "product_variant",
    entityId: variant.id,
    metadata: { productId: input.productId, name: variant.name },
  });

  return Response.json({ id: variant.id, variant }, { status: 201 });
});

export const PUT = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const input = await readJson(req, updateVariantSchema);
  const biz = auth.business.id;

  const [existing] = await db
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(and(eq(productVariants.id, input.id), eq(productVariants.businessId, biz)))
    .limit(1);
  if (!existing) throw new HttpError(404, "Variant not found");

  const patch: Partial<typeof productVariants.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.name !== undefined) patch.name = input.name;
  if (input.sku !== undefined) patch.sku = input.sku;
  if (input.price !== undefined) patch.price = input.price;
  if (input.costPrice !== undefined) patch.costPrice = input.costPrice;
  if (input.stockQty !== undefined) patch.stockQty = input.stockQty;
  if (input.unitConversionFactor !== undefined) patch.unitConversionFactor = input.unitConversionFactor;
  if (input.isActive !== undefined) patch.isActive = input.isActive;

  const [updated] = await db
    .update(productVariants)
    .set(patch)
    .where(eq(productVariants.id, input.id))
    .returning();

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "product_variant.updated",
    entityType: "product_variant",
    entityId: input.id,
    metadata: { name: updated.name },
  });

  return { variant: updated };
});

export const DELETE = route({ permission: "products.manage" }, async ({ url, auth }) => {
  const { id } = parseQuery(url, z.object({ id: uuidField }));
  const biz = auth.business.id;

  const [existing] = await db
    .select({ id: productVariants.id, name: productVariants.name })
    .from(productVariants)
    .where(and(eq(productVariants.id, id), eq(productVariants.businessId, biz)))
    .limit(1);
  if (!existing) throw new HttpError(404, "Variant not found");

  await db.delete(productVariants).where(eq(productVariants.id, id));

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "product_variant.deleted",
    entityType: "product_variant",
    entityId: id,
    metadata: { name: existing.name },
  });

  return { ok: true };
});
