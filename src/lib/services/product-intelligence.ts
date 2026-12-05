import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { inventoryMovements, products } from "@/db/schema";
import { audit } from "@/lib/audit";
import { resolveCategoryId } from "@/lib/services/catalog";
import {
  extractPdfText,
  extractZipEntries,
  getExtension,
  isUnsafeFilename,
  parseCsvText,
  parseDocxBuffer,
  parseXlsxBuffer,
} from "@/lib/services/archive-parsers";

export type ImageMatchConfidence = "exact" | "fuzzy" | "uncertain" | "none";
export type ValidationStatus = "valid" | "warning" | "error";

export interface StagedProductDraft {
  tempId: string;
  name: string;
  category: string;
  sku: string;
  barcode: string;
  price: number;
  costPrice: number | null;
  stockQty: number | null;
  description: string;
  imageUrl: string | null;
  imageFilename: string | null;
  imageMatchConfidence: ImageMatchConfidence;
  validationStatus: ValidationStatus;
  issues: string[];
  isDuplicate: boolean;
}

interface ExistingProductRef {
  name: string;
  sku: string | null;
  barcode: string | null;
}

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const MAX_IMAGE_BYTES = 1_500_000;

async function loadExistingProductRefs(businessId: string): Promise<ExistingProductRef[]> {
  return db
    .select({
      name: products.name,
      sku: products.sku,
      barcode: products.barcode,
    })
    .from(products)
    .where(eq(products.businessId, businessId));
}

function normalizeKey(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

export function validateDraftBatch(
  drafts: StagedProductDraft[],
  existing: ExistingProductRef[],
): StagedProductDraft[] {
  const dbNames = new Set(existing.map((e) => e.name.trim().toLowerCase()));
  const dbSkus = new Set(existing.map((e) => (e.sku ?? "").trim().toLowerCase()).filter(Boolean));
  const dbBarcodes = new Set(existing.map((e) => (e.barcode ?? "").trim().toLowerCase()).filter(Boolean));

  const seenNames = new Set<string>();
  const seenSkus = new Set<string>();
  const seenBarcodes = new Set<string>();

  return drafts.map((d) => {
    const issues: string[] = [];
    let isDuplicate = false;

    const nameTrim = d.name.trim();
    const skuTrim = d.sku.trim();
    const barcodeTrim = d.barcode.trim();

    if (!nameTrim) {
      issues.push("Product name is required.");
    } else {
      const nl = nameTrim.toLowerCase();
      if (dbNames.has(nl)) {
        isDuplicate = true;
        issues.push("Duplicate product name already exists in catalogue.");
      } else if (seenNames.has(nl)) {
        isDuplicate = true;
        issues.push("Duplicate product name within this import batch.");
      }
      seenNames.add(nl);
    }

    if (skuTrim) {
      const sl = skuTrim.toLowerCase();
      if (dbSkus.has(sl)) {
        isDuplicate = true;
        issues.push(`SKU "${skuTrim}" already exists in catalogue.`);
      } else if (seenSkus.has(sl)) {
        isDuplicate = true;
        issues.push(`Duplicate SKU "${skuTrim}" within this import batch.`);
      }
      seenSkus.add(sl);
    }

    if (barcodeTrim) {
      const bl = barcodeTrim.toLowerCase();
      if (dbBarcodes.has(bl)) {
        isDuplicate = true;
        issues.push(`Barcode "${barcodeTrim}" already exists in catalogue.`);
      } else if (seenBarcodes.has(bl)) {
        isDuplicate = true;
        issues.push(`Duplicate barcode "${barcodeTrim}" within this import batch.`);
      }
      seenBarcodes.add(bl);
    }

    if (!Number.isFinite(d.price) || d.price < 0) {
      issues.push("Selling price must be 0 or greater.");
    }
    if (d.costPrice !== null && (!Number.isFinite(d.costPrice) || d.costPrice < 0)) {
      issues.push("Purchase cost cannot be negative.");
    }
    if (d.stockQty !== null && (!Number.isInteger(d.stockQty) || d.stockQty < 0)) {
      issues.push("Quantity must be a whole number >= 0.");
    }
    if (d.imageMatchConfidence === "uncertain") {
      issues.push(`Uncertain image match (${d.imageFilename ?? "image"}) — please verify.`);
    }

    const hasHardError =
      !nameTrim ||
      !Number.isFinite(d.price) ||
      d.price < 0 ||
      isDuplicate;
    const validationStatus: ValidationStatus = hasHardError
      ? "error"
      : issues.length > 0 || d.price === 0
      ? "warning"
      : "valid";

    if (d.price === 0 && !issues.some((i) => i.includes("price"))) {
      issues.push("Selling price is 0.00 — confirm if intentional.");
    }

    return {
      ...d,
      name: nameTrim,
      category: d.category.trim(),
      sku: skuTrim,
      barcode: barcodeTrim,
      issues,
      isDuplicate,
      validationStatus,
    };
  });
}

// ─────────────────────── Bulk Product Catalog Generator ───────────────────────

const SUPERMARKET_SEEDS: Record<string, { name: string; price: number; cost: number; qty: number }[]> = {
  Beverages: [
    { name: "Coca-Cola 50cl PET", price: 450, cost: 340, qty: 48 },
    { name: "Pepsi 50cl PET", price: 400, cost: 300, qty: 48 },
    { name: "Sprite 50cl PET", price: 450, cost: 340, qty: 36 },
    { name: "Fanta Orange 50cl", price: 450, cost: 340, qty: 36 },
    { name: "Eva Bottled Water 75cl", price: 250, cost: 160, qty: 72 },
    { name: "Nestle Pure Life 60cl", price: 250, cost: 165, qty: 72 },
    { name: "Chivita Active Juice 1L", price: 1850, cost: 1450, qty: 24 },
    { name: "Hollandia Yoghurt Plain 1L", price: 2200, cost: 1750, qty: 20 },
    { name: "Maltina Classic Can 33cl", price: 650, cost: 500, qty: 48 },
    { name: "Amstel Malta Can 33cl", price: 700, cost: 540, qty: 48 },
    { name: "Lipton Yellow Label Tea 25s", price: 1400, cost: 1100, qty: 24 },
    { name: "Nescafe Classic Jar 50g", price: 2600, cost: 2100, qty: 18 },
    { name: "Milo Tin 400g", price: 4800, cost: 4050, qty: 20 },
  ],
  "Grains & Staples": [
    { name: "Mama Gold Long Grain Rice 5kg", price: 11500, cost: 9800, qty: 15 },
    { name: "Royal Stallion Rice 2kg", price: 4900, cost: 4100, qty: 20 },
    { name: "Golden Penny Spaghetti 500g", price: 1150, cost: 920, qty: 40 },
    { name: "Dangote Macaroni 500g", price: 1100, cost: 880, qty: 35 },
    { name: "Indomie Chicken Noodles 70g", price: 320, cost: 250, qty: 120 },
    { name: "Indomie Hungry Man 180g", price: 750, cost: 600, qty: 60 },
    { name: "Honeywell Semolina 1kg", price: 1650, cost: 1350, qty: 25 },
    { name: "Golden Penny Garri White 1kg", price: 1500, cost: 1200, qty: 25 },
    { name: "Honeywell Wheat Meal 1kg", price: 1800, cost: 1480, qty: 20 },
    { name: "Olam Brown Beans 1kg", price: 2400, cost: 1950, qty: 20 },
    { name: "Quaker Oats Tin 500g", price: 3600, cost: 2950, qty: 18 },
    { name: "Golden Morn Cereal 600g", price: 3200, cost: 2650, qty: 20 },
  ],
  "Cooking Oils & Condiments": [
    { name: "Devon King's Vegetable Oil 1L", price: 3800, cost: 3200, qty: 24 },
    { name: "Mamador Cooking Oil 750ml", price: 2950, cost: 2450, qty: 24 },
    { name: "Power Oil Sachet 75ml", price: 350, cost: 270, qty: 60 },
    { name: "Knorr Chicken Seasoning Cubes 400g", price: 1800, cost: 1450, qty: 30 },
    { name: "Maggi Star Seasoning 400g", price: 1700, cost: 1380, qty: 30 },
    { name: "Gino Tomato Paste 70g", price: 280, cost: 215, qty: 80 },
    { name: "Tasty Tom Tomato Mix 210g", price: 950, cost: 760, qty: 40 },
    { name: "Dangote Refined Salt 500g", price: 450, cost: 340, qty: 40 },
    { name: "Dangote Granulated Sugar 1kg", price: 1950, cost: 1600, qty: 30 },
    { name: "Bama Real Mayonnaise 473ml", price: 4200, cost: 3500, qty: 16 },
    { name: "Heinz Tomato Ketchup 460g", price: 3900, cost: 3200, qty: 16 },
    { name: "Dabur Pure Honey 250g", price: 3200, cost: 2600, qty: 14 },
  ],
  "Dairy & Bakery": [
    { name: "Peak Evaporated Milk Tin 160g", price: 1150, cost: 930, qty: 48 },
    { name: "Peak Powdered Milk Sachet 360g", price: 3900, cost: 3250, qty: 24 },
    { name: "Dano Full Cream Milk 350g", price: 3400, cost: 2800, qty: 24 },
    { name: "Three Crowns Milk Tin 160g", price: 950, cost: 780, qty: 48 },
    { name: "Blue Band Margarine 250g", price: 1900, cost: 1550, qty: 24 },
    { name: "Kerrygold Salted Butter 200g", price: 4600, cost: 3850, qty: 14 },
    { name: "Sliced Family Bread Loaf 800g", price: 1600, cost: 1250, qty: 20 },
    { name: "Nutella Hazelnut Spread 350g", price: 5400, cost: 4500, qty: 12 },
    { name: "La Casera Cheese Slices 200g", price: 2400, cost: 1950, qty: 15 },
    { name: "Fresh Farm Eggs Crate (30s)", price: 5800, cost: 4900, qty: 12 },
    { name: "FanIce Vanilla Cup 200ml", price: 850, cost: 650, qty: 24 },
    { name: "Peak Chocolate Drink 180ml", price: 650, cost: 510, qty: 36 },
  ],
  "Snacks & Confectionery": [
    { name: "McVitie's Digestive Biscuits 250g", price: 1650, cost: 1320, qty: 30 },
    { name: "Oreo Vanilla Cookies 154g", price: 1450, cost: 1150, qty: 30 },
    { name: "Pringles Original 165g", price: 3400, cost: 2800, qty: 20 },
    { name: "Minimie Chin Chin 45g", price: 250, cost: 190, qty: 60 },
    { name: "Gala Beef Sausage Roll", price: 350, cost: 275, qty: 50 },
    { name: "Cadbury Dairy Milk 45g", price: 1350, cost: 1080, qty: 24 },
    { name: "Mentos Mint Roll", price: 450, cost: 350, qty: 40 },
    { name: "TomTom Classic Candy Pack", price: 600, cost: 460, qty: 36 },
    { name: "Maryland Chocolate Chip Cookies 200g", price: 2300, cost: 1850, qty: 20 },
    { name: "Plantain Chips Salted 80g", price: 650, cost: 480, qty: 30 },
    { name: "Roasted Cashew Nuts 100g", price: 2200, cost: 1750, qty: 18 },
    { name: "kellogg's Corn Flakes 300g", price: 2950, cost: 2400, qty: 18 },
  ],
  "Personal Care": [
    { name: "Dettol Original Antiseptic Soap 110g", price: 950, cost: 750, qty: 36 },
    { name: "Lux Soft Touch Soap 100g", price: 750, cost: 580, qty: 36 },
    { name: "Nivea Roll-On Deodorant 50ml", price: 2600, cost: 2100, qty: 24 },
    { name: "Nivea Nourishing Body Lotion 400ml", price: 5800, cost: 4800, qty: 16 },
    { name: "Colgate Maximum Cavity Toothpaste 100ml", price: 1450, cost: 1150, qty: 30 },
    { name: "Close-Up Red Hot Toothpaste 130g", price: 1350, cost: 1080, qty: 30 },
    { name: "Oral-B Classic Toothbrush Medium", price: 850, cost: 650, qty: 30 },
    { name: "Vaseline Petroleum Jelly 100ml", price: 1600, cost: 1280, qty: 24 },
    { name: "Always Ultra Sanitary Pads 8s", price: 1550, cost: 1220, qty: 30 },
    { name: "Pampers Baby Dry Diapers Size 4 (22s)", price: 6900, cost: 5800, qty: 14 },
    { name: "Dove Beauty Cream Bar 100g", price: 1650, cost: 1320, qty: 24 },
    { name: "Head & Shoulders Shampoo 400ml", price: 5200, cost: 4300, qty: 12 },
  ],
  "Household & Cleaning": [
    { name: "Ariel Detergent Powder 400g", price: 1650, cost: 1320, qty: 30 },
    { name: "Omo Fast Action Detergent 450g", price: 1600, cost: 1280, qty: 30 },
    { name: "Morning Fresh Dishwashing Liquid 450ml", price: 1950, cost: 1550, qty: 24 },
    { name: "Hypo Bleach Sachet 200ml", price: 350, cost: 265, qty: 60 },
    { name: "Harpic Toilet Cleaner 500ml", price: 2400, cost: 1950, qty: 20 },
    { name: "Dettol Disinfectant Liquid 250ml", price: 2650, cost: 2150, qty: 20 },
    { name: "Mortein Insecticide Spray 300ml", price: 2950, cost: 2400, qty: 18 },
    { name: "Rose Toilet Tissue Pack (4 Rolls)", price: 1800, cost: 1420, qty: 24 },
    { name: "Viva Paper Towel Twin Pack", price: 2100, cost: 1680, qty: 18 },
    { name: "Refuse Bin Bags Heavy Duty (20s)", price: 1450, cost: 1120, qty: 24 },
    { name: "Scrubbing Sponge Pack (3s)", price: 750, cost: 540, qty: 30 },
    { name: "Air Wick Lavender Air Freshener 300ml", price: 2800, cost: 2250, qty: 16 },
  ],
  "Canned & Packaged": [
    { name: "Titus Sardines in Vegetable Oil 125g", price: 1450, cost: 1180, qty: 40 },
    { name: "Geisha Mackerel in Tomato Sauce 155g", price: 1350, cost: 1080, qty: 36 },
    { name: "Exeter Corned Beef 340g", price: 4200, cost: 3500, qty: 18 },
    { name: "Heinz Baked Beans 415g", price: 2300, cost: 1850, qty: 24 },
    { name: "Sweet Corn Canned 340g", price: 1650, cost: 1320, qty: 24 },
    { name: "Green Peas Canned 400g", price: 1500, cost: 1200, qty: 24 },
    { name: "Checkers Custard Powder 400g", price: 2100, cost: 1700, qty: 20 },
    { name: "Bournvita Refill Pack 400g", price: 3900, cost: 3250, qty: 18 },
    { name: "Peak Instant Coffee Sachet Pack", price: 1400, cost: 1100, qty: 24 },
    { name: "Tate & Lyle Icing Sugar 500g", price: 2200, cost: 1780, qty: 16 },
    { name: "Golden Penny Baking Flour 1kg", price: 1750, cost: 1420, qty: 20 },
    { name: "Crown Coconut Milk Can 400ml", price: 1950, cost: 1580, qty: 18 },
  ],
  "Health & Baby": [
    { name: "Panadol Extra Caplets (10s)", price: 950, cost: 720, qty: 30 },
    { name: "Vitamin C 1000mg Effervescent", price: 2600, cost: 2050, qty: 18 },
    { name: "Cerelac Wheat Infant Cereal 400g", price: 4900, cost: 4100, qty: 15 },
    { name: "SMA Gold Infant Formula 400g", price: 8900, cost: 7600, qty: 10 },
    { name: "Johnson's Baby Oil 200ml", price: 3200, cost: 2600, qty: 16 },
    { name: "Huggies Baby Wipes (72s)", price: 2100, cost: 1680, qty: 24 },
    { name: "Robb Menthol Rub 23ml", price: 850, cost: 650, qty: 24 },
    { name: "Band-Aid Adhesive Strips (20s)", price: 1200, cost: 920, qty: 24 },
  ],
};

function parseRequestedCount(prompt: string): number {
  const match = prompt.match(/\b(\d{1,3})\b/);
  if (!match) return 20;
  const n = Number(match[1]);
  return Math.max(1, Math.min(250, n));
}

function buildSeededProducts(prompt: string, count: number): StagedProductDraft[] {
  const lower = prompt.toLowerCase();
  const categories = Object.keys(SUPERMARKET_SEEDS);
  const prioritized = categories.filter((c) =>
    lower.includes(c.toLowerCase().split(" ")[0]),
  );
  const orderedCategories = prioritized.length > 0
    ? [...prioritized, ...categories.filter((c) => !prioritized.includes(c))]
    : categories;

  const flat: { category: string; name: string; price: number; cost: number; qty: number }[] = [];
  let round = 0;
  let baseSeedCount = 0;
  let extraIdx = 0;
  while (flat.length < count) {
    let addedInRound = false;
    for (const cat of orderedCategories) {
      const pool = SUPERMARKET_SEEDS[cat];
      if (round < pool.length) {
        flat.push({ category: cat, ...pool[round] });
        addedInRound = true;
        if (flat.length >= count) break;
      }
    }
    if (!addedInRound) {
      if (baseSeedCount === 0) baseSeedCount = flat.length;
      const base = flat[extraIdx % Math.max(1, baseSeedCount)];
      const packNum = Math.floor(extraIdx / Math.max(1, baseSeedCount)) + 2;
      flat.push({
        category: base.category,
        name: `${base.name} (Pack #${packNum})`,
        price: base.price * packNum,
        cost: base.cost * packNum,
        qty: Math.max(4, Math.floor(base.qty / 2)),
      });
      extraIdx++;
    }
    round++;
  }

  return flat.slice(0, count).map((item, idx) => {
    const prefix = item.category.slice(0, 3).toUpperCase().replace(/[^A-Z]/g, "X");
    const num = String(idx + 1).padStart(4, "0");
    return {
      tempId: crypto.randomUUID(),
      name: item.name,
      category: item.category,
      sku: `${prefix}-${num}`,
      barcode: `615000${num}${String((idx * 7) % 10)}`,
      price: item.price,
      costPrice: item.cost,
      stockQty: item.qty,
      description: `${item.category} retail item`,
      imageUrl: null,
      imageFilename: null,
      imageMatchConfidence: "none",
      validationStatus: "valid",
      issues: [],
      isDuplicate: false,
    };
  });
}

export async function generateProductsFromPrompt(
  businessId: string,
  prompt: string,
): Promise<{ products: StagedProductDraft[]; source: "ai" | "catalog-generator" }> {
  const existing = await loadExistingProductRefs(businessId);
  const count = parseRequestedCount(prompt);

  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey && count <= 100) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `Generate exactly ${count} structured retail products for this request: "${prompt}". Return ONLY a JSON array where each item has: name (string), category (string), sku (string), barcode (string), price (number), costPrice (number), stockQty (integer), description (string).`,
                  },
                ],
              },
            ],
            generationConfig: { responseMimeType: "application/json" },
          }),
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        };
        const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        const parsed = JSON.parse(rawText) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const mapped = parsed.slice(0, count).map((row: Record<string, unknown>, i) => ({
            tempId: crypto.randomUUID(),
            name: String(row.name ?? "").trim(),
            category: String(row.category ?? "General").trim(),
            sku: String(row.sku ?? `GEN-${String(i + 1).padStart(4, "0")}`).trim(),
            barcode: String(row.barcode ?? "").trim(),
            price: Math.max(0, Number(row.price ?? 0) || 0),
            costPrice: row.costPrice !== undefined && row.costPrice !== null ? Math.max(0, Number(row.costPrice) || 0) : null,
            stockQty: row.stockQty !== undefined && row.stockQty !== null ? Math.max(0, Math.round(Number(row.stockQty) || 0)) : null,
            description: String(row.description ?? "").trim(),
            imageUrl: null,
            imageFilename: null,
            imageMatchConfidence: "none" as const,
            validationStatus: "valid" as const,
            issues: [],
            isDuplicate: false,
          }));
          return { products: validateDraftBatch(mapped, existing), source: "ai" };
        }
      }
    } catch {
      /* fall through to deterministic generator */
    }
  }

  const seeded = buildSeededProducts(prompt, count);
  return { products: validateDraftBatch(seeded, existing), source: "catalog-generator" };
}

// ─────────────────────── Tabular & Document Parsing ───────────────────────

function rowsToDrafts(rows: string[][]): StagedProductDraft[] {
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const hasHeader = header.some((h) =>
    ["name", "product", "productname", "title", "item", "price", "sellingprice", "sku"].includes(h),
  );

  const findCol = (aliases: string[]) => header.findIndex((h) => aliases.includes(h));
  const idxName = hasHeader ? findCol(["name", "product", "productname", "title", "item", "itemname"]) : 0;
  const idxCat = hasHeader ? findCol(["category", "categoryname", "group", "department"]) : -1;
  const idxSku = hasHeader ? findCol(["sku", "code", "itemcode"]) : -1;
  const idxBarcode = hasHeader ? findCol(["barcode", "ean", "upc", "gtin"]) : -1;
  const idxPrice = hasHeader ? findCol(["price", "sellingprice", "unitprice", "retailprice", "amount"]) : 1;
  const idxCost = hasHeader ? findCol(["cost", "costprice", "purchasecost", "buyprice"]) : -1;
  const idxQty = hasHeader ? findCol(["qty", "quantity", "stock", "stockqty", "onhand"]) : -1;
  const idxDesc = hasHeader ? findCol(["description", "desc", "notes"]) : -1;

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const drafts: StagedProductDraft[] = [];

  for (const r of dataRows) {
    const name = (idxName >= 0 ? r[idxName] : r[0]) ?? "";
    if (!name.trim()) continue;
    const rawPrice = (idxPrice >= 0 ? r[idxPrice] : "")?.replace(/[^0-9.-]/g, "") ?? "";
    const rawCost = (idxCost >= 0 ? r[idxCost] : "")?.replace(/[^0-9.-]/g, "") ?? "";
    const rawQty = (idxQty >= 0 ? r[idxQty] : "")?.replace(/[^0-9-]/g, "") ?? "";

    drafts.push({
      tempId: crypto.randomUUID(),
      name: name.trim(),
      category: (idxCat >= 0 ? r[idxCat] : "")?.trim() || "General",
      sku: (idxSku >= 0 ? r[idxSku] : "")?.trim() || "",
      barcode: (idxBarcode >= 0 ? r[idxBarcode] : "")?.trim() || "",
      price: rawPrice ? Number(rawPrice) : 0,
      costPrice: rawCost ? Number(rawCost) : null,
      stockQty: rawQty ? parseInt(rawQty, 10) : null,
      description: (idxDesc >= 0 ? r[idxDesc] : "")?.trim() || "",
      imageUrl: null,
      imageFilename: null,
      imageMatchConfidence: "none",
      validationStatus: "valid",
      issues: [],
      isDuplicate: false,
    });
  }
  return drafts;
}

function textLinesToDrafts(text: string): StagedProductDraft[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  // If pipe-delimited or tab-delimited or comma-delimited tabular lines
  if (lines.some((l) => l.includes("|") || l.includes("\t"))) {
    const sep = lines.some((l) => l.includes("|")) ? "|" : "\t";
    const rows = lines.map((l) => l.split(sep).map((c) => c.trim()));
    return rowsToDrafts(rows);
  }
  if (lines[0].includes(",") && lines.length >= 2) {
    return rowsToDrafts(parseCsvText(text));
  }

  // Fallback: freeform lines like "Coca-Cola 50cl - 450" or "Rice 5kg ₦11500"
  const drafts: StagedProductDraft[] = [];
  for (const line of lines) {
    const priceMatch = line.match(/(?:₦|NGN|\$|USD)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*$/i);
    const price = priceMatch ? Number(priceMatch[1].replace(/,/g, "")) : 0;
    const name = (priceMatch ? line.slice(0, priceMatch.index) : line)
      .replace(/[-–:|]+$/g, "")
      .trim();
    if (!name || name.length < 2) continue;
    drafts.push({
      tempId: crypto.randomUUID(),
      name,
      category: "General",
      sku: "",
      barcode: "",
      price: Number.isFinite(price) ? price : 0,
      costPrice: null,
      stockQty: null,
      description: "",
      imageUrl: null,
      imageFilename: null,
      imageMatchConfidence: "none",
      validationStatus: "valid",
      issues: [],
      isDuplicate: false,
    });
  }
  return drafts;
}

function matchImagesToDrafts(
  drafts: StagedProductDraft[],
  images: { filename: string; dataUrl: string }[],
): { drafts: StagedProductDraft[]; unmatchedImages: string[] } {
  if (images.length === 0) return { drafts, unmatchedImages: [] };

  const usedImages = new Set<string>();
  const updated = drafts.map((d) => {
    const skuKey = normalizeKey(d.sku);
    const barcodeKey = normalizeKey(d.barcode);
    const nameKey = normalizeKey(d.name);
    const nameTokens = tokenize(d.name);

    let bestImg: { filename: string; dataUrl: string; confidence: ImageMatchConfidence } | null = null;

    for (const img of images) {
      const base = img.filename.split("/").pop() ?? img.filename;
      const stem = base.replace(/\.[^.]+$/, "");
      const stemKey = normalizeKey(stem);

      // 1. Exact SKU, barcode, or full normalized name match
      if ((skuKey && stemKey === skuKey) || (barcodeKey && stemKey === barcodeKey) || (nameKey && stemKey === nameKey)) {
        bestImg = { ...img, confidence: "exact" };
        break;
      }

      // 2. Token overlap
      const stemTokens = tokenize(stem);
      const overlap = nameTokens.filter((t) => stemTokens.includes(t)).length;
      if (overlap >= 2 || (overlap === 1 && stemTokens.length === 1 && nameTokens.length <= 2)) {
        if (!bestImg || bestImg.confidence === "uncertain") {
          bestImg = { ...img, confidence: "fuzzy" };
        }
      } else if (overlap === 1 || (stemKey.length >= 4 && nameKey.includes(stemKey))) {
        if (!bestImg) {
          bestImg = { ...img, confidence: "uncertain" };
        }
      }
    }

    if (bestImg) {
      usedImages.add(bestImg.filename);
      return {
        ...d,
        imageUrl: bestImg.dataUrl,
        imageFilename: bestImg.filename.split("/").pop() ?? bestImg.filename,
        imageMatchConfidence: bestImg.confidence,
      };
    }
    return d;
  });

  const unmatchedImages = images.filter((i) => !usedImages.has(i.filename)).map((i) => i.filename);
  return { drafts: updated, unmatchedImages };
}

function parseSingleDataFile(fileName: string, data: Buffer): StagedProductDraft[] {
  const ext = getExtension(fileName);
  if (ext === ".csv") {
    return rowsToDrafts(parseCsvText(data.toString("utf8")));
  }
  if (ext === ".xlsx") {
    return rowsToDrafts(parseXlsxBuffer(data));
  }
  if (ext === ".json") {
    const parsed = JSON.parse(data.toString("utf8")) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { products?: unknown[] }).products)
      ? (parsed as { products: unknown[] }).products
      : [];
    return arr.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        tempId: crypto.randomUUID(),
        name: String(r.name ?? r.product ?? r.title ?? "").trim(),
        category: String(r.category ?? r.categoryName ?? "General").trim(),
        sku: String(r.sku ?? "").trim(),
        barcode: String(r.barcode ?? r.ean ?? "").trim(),
        price: Math.max(0, Number(r.price ?? r.sellingPrice ?? 0) || 0),
        costPrice: r.costPrice !== undefined && r.costPrice !== null ? Math.max(0, Number(r.costPrice) || 0) : null,
        stockQty: r.stockQty !== undefined && r.stockQty !== null ? Math.max(0, Math.round(Number(r.stockQty) || 0)) : null,
        description: String(r.description ?? "").trim(),
        imageUrl: null,
        imageFilename: null,
        imageMatchConfidence: "none" as const,
        validationStatus: "valid" as const,
        issues: [],
        isDuplicate: false,
      };
    });
  }
  if (ext === ".docx") {
    return textLinesToDrafts(parseDocxBuffer(data));
  }
  if (ext === ".pdf") {
    const text = extractPdfText(data);
    if (!text) {
      throw new Error("Could not extract readable text from PDF (it may be a scanned image PDF).");
    }
    return textLinesToDrafts(text);
  }
  if (ext === ".txt") {
    return textLinesToDrafts(data.toString("utf8"));
  }
  throw new Error(`Unsupported file format: ${ext || "unknown"}`);
}

export async function extractProductsFromUpload(
  businessId: string,
  fileName: string,
  buffer: Buffer,
): Promise<{
  products: StagedProductDraft[];
  extractedFiles: string[];
  matchedImages: number;
  unmatchedImages: string[];
}> {
  if (isUnsafeFilename(fileName)) {
    throw new Error("Rejected unsafe filename.");
  }

  const existing = await loadExistingProductRefs(businessId);
  const ext = getExtension(fileName);

  if (ext === ".zip") {
    const entries = extractZipEntries(buffer);
    const dataDrafts: StagedProductDraft[] = [];
    const images: { filename: string; dataUrl: string }[] = [];
    const extractedFiles: string[] = [];

    for (const entry of entries) {
      const entryExt = getExtension(entry.name);
      if (IMAGE_MIME[entryExt]) {
        if (entry.data.length <= MAX_IMAGE_BYTES) {
          images.push({
            filename: entry.name,
            dataUrl: `data:${IMAGE_MIME[entryExt]};base64,${entry.data.toString("base64")}`,
          });
          extractedFiles.push(entry.name);
        }
        continue;
      }
      if ([".csv", ".xlsx", ".json", ".txt", ".pdf", ".docx"].includes(entryExt)) {
        const parsed = parseSingleDataFile(entry.name, entry.data);
        dataDrafts.push(...parsed);
        extractedFiles.push(entry.name);
      }
    }

    if (dataDrafts.length === 0 && images.length > 0) {
      // Create draft products directly from image filenames if no spreadsheet was included
      for (const img of images) {
        const base = (img.filename.split("/").pop() ?? img.filename).replace(/\.[^.]+$/, "");
        const cleanName = base.replace(/[_-]+/g, " ").trim();
        if (!cleanName) continue;
        dataDrafts.push({
          tempId: crypto.randomUUID(),
          name: cleanName,
          category: "General",
          sku: "",
          barcode: "",
          price: 0,
          costPrice: null,
          stockQty: null,
          description: "",
          imageUrl: img.dataUrl,
          imageFilename: img.filename.split("/").pop() ?? img.filename,
          imageMatchConfidence: "exact",
          validationStatus: "warning",
          issues: [],
          isDuplicate: false,
        });
      }
      const validated = validateDraftBatch(dataDrafts, existing);
      return {
        products: validated,
        extractedFiles,
        matchedImages: validated.filter((p) => !!p.imageUrl).length,
        unmatchedImages: [],
      };
    }

    const { drafts: withImages, unmatchedImages } = matchImagesToDrafts(dataDrafts, images);
    const validated = validateDraftBatch(withImages, existing);
    return {
      products: validated,
      extractedFiles,
      matchedImages: validated.filter((p) => !!p.imageUrl).length,
      unmatchedImages,
    };
  }

  const drafts = parseSingleDataFile(fileName, buffer);
  const validated = validateDraftBatch(drafts, existing);
  return {
    products: validated,
    extractedFiles: [fileName],
    matchedImages: 0,
    unmatchedImages: [],
  };
}

// ─────────────────────── Owner-Approved Database Insertion ───────────────────────

export interface ApprovedProductInput {
  name: string;
  category?: string | null;
  sku?: string | null;
  barcode?: string | null;
  price: number;
  costPrice?: number | null;
  stockQty?: number | null;
  description?: string | null;
  imageUrl?: string | null;
}

export async function commitApprovedProducts(
  businessId: string,
  userId: string,
  items: ApprovedProductInput[],
): Promise<{
  insertedCount: number;
  failedCount: number;
  inserted: { id: string; name: string }[];
  failures: { name: string; error: string }[];
}> {
  const inserted: { id: string; name: string }[] = [];
  const failures: { name: string; error: string }[] = [];

  for (const item of items) {
    const cleanName = item.name.trim();
    if (!cleanName) {
      failures.push({ name: "(unnamed)", error: "Product name is required." });
      continue;
    }
    try {
      const created = await db.transaction(async (tx) => {
        const sku = item.sku?.trim() || null;
        const barcode = item.barcode?.trim() || null;

        const [dupName] = await tx
          .select({ id: products.id })
          .from(products)
          .where(sql`${products.businessId} = ${businessId} and lower(${products.name}) = ${cleanName.toLowerCase()}`)
          .limit(1);
        if (dupName) {
          throw new Error(`Product "${cleanName}" already exists in catalogue.`);
        }

        const categoryId = (await resolveCategoryId(tx, businessId, item.category ?? null)) ?? null;
        const qty = Math.max(0, Math.round(item.stockQty ?? 0));
        const priceStr = Math.max(0, Number(item.price) || 0).toFixed(2);
        const costStr = Math.max(0, Number(item.costPrice ?? 0) || 0).toFixed(2);

        const [p] = await tx
          .insert(products)
          .values({
            businessId,
            categoryId,
            name: cleanName,
            sku,
            barcode,
            description: item.description?.trim() || null,
            imageUrl: item.imageUrl || null,
            price: priceStr,
            costPrice: costStr,
            stockQty: qty,
          })
          .returning({ id: products.id, name: products.name });

        if (qty > 0) {
          await tx.insert(inventoryMovements).values({
            businessId,
            productId: p.id,
            type: "initial",
            quantityChange: qty,
            balanceAfter: qty,
            reason: "AI Product Intelligence bulk import",
            userId,
          });
        }
        return p;
      });
      inserted.push(created);
    } catch (err) {
      const pgCode = (err as { cause?: { code?: string }; code?: string })?.cause?.code ?? (err as { code?: string })?.code;
      const msg =
        pgCode === "23505"
          ? "Duplicate SKU or barcode already exists."
          : err instanceof Error
          ? err.message
          : "Failed to save product.";
      failures.push({ name: cleanName, error: msg });
    }
  }

  if (inserted.length > 0) {
    await audit(db, {
      businessId,
      userId,
      action: "product.bulk_imported",
      entityType: "product",
      metadata: {
        insertedCount: inserted.length,
        failedCount: failures.length,
      },
    });
  }

  return {
    insertedCount: inserted.length,
    failedCount: failures.length,
    inserted,
    failures,
  };
}
