import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { commitApprovedProducts } from "@/lib/services/product-intelligence";

const approveSchema = z.object({
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Product name is required").max(120),
        category: z.string().trim().max(60).nullish(),
        sku: z.string().trim().max(64).nullish(),
        barcode: z.string().trim().max(64).nullish(),
        price: z.number().finite().min(0).max(999_999_999),
        costPrice: z.number().finite().min(0).max(999_999_999).nullish(),
        stockQty: z.number().int().min(0).max(10_000_000).nullish(),
        description: z.string().trim().max(500).nullish(),
        imageUrl: z.string().max(2_200_000).nullish(),
      }),
    )
    .min(1, "Select at least one product to approve")
    .max(250, "Approve at most 250 products at once"),
});

export const POST = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const { items } = await readJson(req, approveSchema);
  return commitApprovedProducts(auth.business.id, auth.user.id, items);
});
