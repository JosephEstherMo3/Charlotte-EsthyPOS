import { and, asc, eq, ilike } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { productAliases, products } from "@/db/schema";
import { HttpError, parseQuery, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { uuidField } from "@/lib/validation";

const listSchema = z.object({
  productId: uuidField.optional(),
  q: z.string().trim().max(100).optional(),
});

export const GET = route({ permission: "products.view" }, async ({ url, auth }) => {
  const q = parseQuery(url, listSchema);
  const biz = auth.business.id;

  const conds = [eq(productAliases.businessId, biz)];
  if (q.productId) conds.push(eq(productAliases.productId, q.productId));
  if (q.q) conds.push(ilike(productAliases.aliasName, `%${q.q}%`));

  const rows = await db
    .select({
      id: productAliases.id,
      productId: productAliases.productId,
      aliasName: productAliases.aliasName,
      createdAt: productAliases.createdAt,
    })
    .from(productAliases)
    .where(and(...conds))
    .orderBy(asc(productAliases.aliasName))
    .limit(500);

  return {
    aliases: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  };
});

const createAliasSchema = z.object({
  productId: uuidField,
  aliasName: z.string().trim().min(1, "Alias name is required").max(120),
});

export const POST = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const input = await readJson(req, createAliasSchema);
  const biz = auth.business.id;

  const [prod] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, input.productId), eq(products.businessId, biz)))
    .limit(1);
  if (!prod) throw new HttpError(404, "Product not found");

  const [dup] = await db
    .select({ id: productAliases.id })
    .from(productAliases)
    .where(
      and(
        eq(productAliases.businessId, biz),
        eq(productAliases.productId, input.productId),
        ilike(productAliases.aliasName, input.aliasName),
      ),
    )
    .limit(1);
  if (dup) throw new HttpError(409, "That alias is already registered for this product");

  const [created] = await db
    .insert(productAliases)
    .values({
      businessId: biz,
      productId: input.productId,
      aliasName: input.aliasName,
    })
    .returning();

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "product_alias.created",
    entityType: "product_alias",
    entityId: created.id,
    metadata: { productId: input.productId, aliasName: input.aliasName },
  });

  return Response.json({ id: created.id, alias: created }, { status: 201 });
});

const updateAliasSchema = z.object({
  id: uuidField,
  aliasName: z.string().trim().min(1, "Alias name is required").max(120),
});

export const PUT = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const input = await readJson(req, updateAliasSchema);
  const biz = auth.business.id;

  const [existing] = await db
    .select()
    .from(productAliases)
    .where(and(eq(productAliases.id, input.id), eq(productAliases.businessId, biz)))
    .limit(1);
  if (!existing) throw new HttpError(404, "Alias not found");

  const [dup] = await db
    .select({ id: productAliases.id })
    .from(productAliases)
    .where(
      and(
        eq(productAliases.businessId, biz),
        eq(productAliases.productId, existing.productId),
        ilike(productAliases.aliasName, input.aliasName),
      ),
    )
    .limit(1);
  if (dup && dup.id !== existing.id) {
    throw new HttpError(409, "That alias is already registered for this product");
  }

  const [updated] = await db
    .update(productAliases)
    .set({ aliasName: input.aliasName })
    .where(eq(productAliases.id, input.id))
    .returning();

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "product_alias.updated",
    entityType: "product_alias",
    entityId: input.id,
    metadata: { aliasName: input.aliasName },
  });

  return { alias: updated };
});

export const DELETE = route({ permission: "products.manage" }, async ({ url, auth }) => {
  const { id } = parseQuery(url, z.object({ id: uuidField }));
  const biz = auth.business.id;

  const [existing] = await db
    .select()
    .from(productAliases)
    .where(and(eq(productAliases.id, id), eq(productAliases.businessId, biz)))
    .limit(1);
  if (!existing) throw new HttpError(404, "Alias not found");

  await db.delete(productAliases).where(eq(productAliases.id, id));

  await audit(db, {
    businessId: biz,
    userId: auth.user.id,
    action: "product_alias.deleted",
    entityType: "product_alias",
    entityId: id,
    metadata: { aliasName: existing.aliasName },
  });

  return { ok: true };
});
