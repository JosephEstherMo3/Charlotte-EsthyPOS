import crypto from "node:crypto";
import zlib from "node:zlib";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { auditEvents, businesses, businessSettings, categories, inventoryMovements, products, users } from "@/db/schema";
import { can } from "@/lib/permissions";
import { extractZipEntries } from "@/lib/services/archive-parsers";
import {
  commitApprovedProducts,
  extractProductsFromUpload,
  generateProductsFromPrompt,
} from "@/lib/services/product-intelligence";

function buildZipBuffer(entries: { name: string; data: Buffer; deflate?: boolean }[]): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const method = entry.deflate ? 8 : 0;
    const compData = entry.deflate ? zlib.deflateRawSync(entry.data) : entry.data;
    const crc = zlib.crc32(entry.data) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compData.length, 18);
    lh.writeUInt32LE(entry.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(lh, nameBuf, compData);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);

    offset += 30 + nameBuf.length + compData.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function buildMinimalPdf(lines: string[]): Buffer {
  const streamText = lines.map((l) => `BT (${l}) Tj ET`).join("\n");
  const compressed = zlib.deflateSync(Buffer.from(streamText, "latin1"));
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj << /Length " + compressed.length + " /Filter /FlateDecode >>\nstream\n", "latin1"),
    compressed,
    Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
  ]);
}

describe("Verification: 250-product generation & all document formats", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockNoExistingProducts() {
    vi.spyOn(db, "select").mockImplementation((() => ({
      from: () => ({
        where: async () => [],
      }),
    })) as unknown as typeof db.select);
  }

  it("generates 250 unique supermarket products with zero duplicates", async () => {
    mockNoExistingProducts();
    const res = await generateProductsFromPrompt("biz-1", "Generate 250 supermarket products across different categories");
    expect(res.products).toHaveLength(250);
    expect(res.products.filter((p) => p.isDuplicate)).toHaveLength(0);
    expect(new Set(res.products.map((p) => p.name.toLowerCase())).size).toBe(250);
    expect(new Set(res.products.map((p) => p.sku)).size).toBe(250);
  });

  it("extracts TXT, JSON, DOCX, and FlateDecode PDF sample files", async () => {
    mockNoExistingProducts();

    // TXT (pipe-delimited)
    const txtRes = await extractProductsFromUpload(
      "biz-1",
      "list.txt",
      Buffer.from("name | category | price | qty\nBottled Water | Beverages | 250 | 40", "utf8"),
    );
    expect(txtRes.products).toHaveLength(1);
    expect(txtRes.products[0]).toMatchObject({ name: "Bottled Water", category: "Beverages", price: 250, stockQty: 40 });

    // JSON
    const jsonRes = await extractProductsFromUpload(
      "biz-1",
      "items.json",
      Buffer.from(JSON.stringify([{ name: "Oat Milk 1L", category: "Dairy", sku: "OAT-1", price: 3200, stockQty: 12 }])),
    );
    expect(jsonRes.products).toHaveLength(1);
    expect(jsonRes.products[0]).toMatchObject({ name: "Oat Milk 1L", sku: "OAT-1", price: 3200 });

    // DOCX
    const docXml =
      '<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>name | category | price</w:t></w:r></w:p><w:p><w:r><w:t>Honey Jar 250g | Pantry | 3500</w:t></w:r></w:p></w:body></w:document>';
    const docxBuf = buildZipBuffer([{ name: "word/document.xml", data: Buffer.from(docXml, "utf8"), deflate: true }]);
    const docxRes = await extractProductsFromUpload("biz-1", "catalog.docx", docxBuf);
    expect(docxRes.products).toHaveLength(1);
    expect(docxRes.products[0]).toMatchObject({ name: "Honey Jar 250g", category: "Pantry", price: 3500 });

    // PDF (FlateDecode stream)
    const pdfBuf = buildMinimalPdf(["name | category | price", "Basmati Rice 2kg | Grains | 5500"]);
    const pdfRes = await extractProductsFromUpload("biz-1", "price-list.pdf", pdfBuf);
    expect(pdfRes.products).toHaveLength(1);
    expect(pdfRes.products[0]).toMatchObject({ name: "Basmati Rice 2kg", category: "Grains", price: 5500 });
  });

  it("enforces role permissions and ZIP security", () => {
    expect(can("cashier", "ai.view")).toBe(false);
    expect(can("cashier", "products.manage")).toBe(false);
    expect(can("manager", "ai.view")).toBe(true);
    expect(can("manager", "products.manage")).toBe(true);
    expect(can("owner", "products.manage")).toBe(true);

    const svgZip = buildZipBuffer([{ name: "xss.svg", data: Buffer.from("<svg/>") }]);
    expect(() => extractZipEntries(svgZip)).toThrow(/unsafe/i);

    const htmlZip = buildZipBuffer([{ name: "phish.html", data: Buffer.from("<html/>") }]);
    expect(() => extractZipEntries(htmlZip)).toThrow(/unsafe/i);
  });
});

describe("Verification: Live Supabase DB safety (isolated test business)", () => {
  it("writes zero rows during generation/rejection and persists only after explicit approval", async () => {
    const suffix = crypto.randomBytes(4).toString("hex");
    const [biz] = await db.insert(businesses).values({ name: `Verify AI Biz ${suffix}` }).returning({ id: businesses.id });
    await db.insert(businessSettings).values({ businessId: biz.id, receiptBusinessName: `Verify AI Biz ${suffix}` });
    const [user] = await db
      .insert(users)
      .values({
        email: `verify-ai-${suffix}@example.com`,
        fullName: "Verify Owner",
        passwordHash: "not-used-for-login",
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });

    try {
      // 1. Generate 10 products -> 0 rows in DB (also simulates Reject All)
      const gen = await generateProductsFromPrompt(biz.id, "Generate 10 supermarket products");
      expect(gen.products).toHaveLength(10);

      const beforeApprove = await db.select().from(products).where(eq(products.businessId, biz.id));
      expect(beforeApprove).toHaveLength(0);

      // 2. Approve first 2 products -> actually saved in Supabase PostgreSQL
      const approved = await commitApprovedProducts(
        biz.id,
        user.id,
        gen.products.slice(0, 2).map((p) => ({
          name: p.name,
          category: p.category,
          sku: p.sku,
          barcode: p.barcode,
          price: p.price,
          costPrice: p.costPrice,
          stockQty: p.stockQty,
          description: p.description,
        })),
      );
      expect(approved.insertedCount).toBe(2);
      expect(approved.failedCount).toBe(0);

      const savedProducts = await db.select().from(products).where(eq(products.businessId, biz.id));
      const savedCats = await db.select().from(categories).where(eq(categories.businessId, biz.id));
      const savedMoves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.businessId, biz.id));
      const savedAudit = await db.select().from(auditEvents).where(eq(auditEvents.businessId, biz.id));

      expect(savedProducts).toHaveLength(2);
      expect(savedCats.length).toBeGreaterThanOrEqual(1);
      expect(savedMoves).toHaveLength(2);
      expect(savedAudit.some((a) => a.action === "product.bulk_imported")).toBe(true);

      // 3. Re-approving same items catches duplicates cleanly
      const dupRetry = await commitApprovedProducts(biz.id, user.id, [
        { name: gen.products[0].name, sku: gen.products[0].sku, price: gen.products[0].price },
      ]);
      expect(dupRetry.insertedCount).toBe(0);
      expect(dupRetry.failedCount).toBe(1);
    } finally {
      await db.delete(businesses).where(eq(businesses.id, biz.id));
      await db.delete(users).where(eq(users.id, user.id));
    }
  }, 25_000);
});
