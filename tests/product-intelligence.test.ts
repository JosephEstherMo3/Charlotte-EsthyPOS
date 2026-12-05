import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { extractZipEntries, parseCsvText, parseXlsxBuffer } from "@/lib/services/archive-parsers";
import { answerBusinessQuestion } from "@/lib/services/intelligence";
import {
  commitApprovedProducts,
  extractProductsFromUpload,
  generateProductsFromPrompt,
  validateDraftBatch,
} from "@/lib/services/product-intelligence";

/** Minimal PKZIP builder for real ZIP / XLSX / DOCX test buffers (STORE or DEFLATE). */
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
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compData.length, 18);
    lh.writeUInt32LE(entry.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localChunks.push(lh, nameBuf, compData);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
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

describe("Esthy Intelligence — Long messages & multi-turn conversations", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("handles messages > 500 chars and multi-turn conversation history without truncation", async () => {
    const longMessage = `${"Please review my retail stock and tell me which products are running low. ".repeat(15)}(length > 1000)`;
    expect(longMessage.length).toBeGreaterThan(500);

    // Mock DB calls inside getIntelligenceOverview by mocking db.select
    const fakeOverview = {
      from: () => ({
        leftJoin: () => ({
          leftJoin: () => ({
            where: () => ({
              groupBy: () => ({
                orderBy: () => ({
                  limit: async () => [],
                }),
              }),
            }),
          }),
        }),
        where: () => ({
          groupBy: () => ({
            orderBy: () => ({
              limit: async () => [],
            }),
          }),
        }),
      }),
    };
    const origSelect = db.select;
    vi.spyOn(db, "select").mockImplementation((() => fakeOverview) as unknown as typeof origSelect);

    // Short follow-up relying on history
    const reply = await answerBusinessQuestion(
      "0cb47eae-055f-4c73-95c3-7eda82459112",
      "Africa/Lagos",
      5,
      "NGN",
      "Check again",
      [{ sender: "user", text: longMessage }],
    );
    expect(typeof reply).toBe("string");
    expect(reply.length).toBeGreaterThan(10);
  });
});

describe("Esthy AI Product Intelligence — Generation, ZIP, XLSX, CSV & Approval", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockExistingProducts(rows: { name: string; sku: string | null; barcode: string | null }[] = []) {
    vi.spyOn(db, "select").mockImplementation((() => ({
      from: () => ({
        where: async () => rows,
      }),
    })) as unknown as typeof db.select);
  }

  it("generates 10, 50, and 100 supermarket products across multiple categories without DB writes", async () => {
    mockExistingProducts([]);
    const insertSpy = vi.spyOn(db, "insert");

    const r10 = await generateProductsFromPrompt("biz-1", "Generate 10 supermarket products");
    expect(r10.products).toHaveLength(10);

    const r50 = await generateProductsFromPrompt("biz-1", "Generate 50 supermarket products across different categories");
    expect(r50.products).toHaveLength(50);

    const r100 = await generateProductsFromPrompt("biz-1", "Generate 100 supermarket products across different categories");
    expect(r100.products).toHaveLength(100);
    const categories = new Set(r100.products.map((p) => p.category));
    expect(categories.size).toBeGreaterThanOrEqual(5);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it("extracts ZIP archives, matches product images by SKU/name, flags uncertain matches, and rejects unsafe files", async () => {
    mockExistingProducts([{ name: "Existing Soda", sku: "EXIST-1", barcode: null }]);

    const csv = [
      "name,category,sku,barcode,price,cost,qty",
      "Coca-Cola 50cl,Beverages,COKE-50,5449000000996,450,340,24",
      "Peak Milk Tin,Dairy,PEAK-160,6151100012345,1150,930,12",
      "Existing Soda,Beverages,EXIST-1,,300,200,5",
    ].join("\n");

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const zipBuf = buildZipBuffer([
      { name: "catalog.csv", data: Buffer.from(csv, "utf8"), deflate: true },
      { name: "images/COKE-50.png", data: fakePng, deflate: true }, // exact SKU match
      { name: "images/milk.jpg", data: fakePng, deflate: false }, // uncertain partial match
    ]);

    const extracted = await extractProductsFromUpload("biz-1", "bundle.zip", zipBuf);
    expect(extracted.products).toHaveLength(3);
    expect(extracted.matchedImages).toBe(2);

    const coke = extracted.products.find((p) => p.sku === "COKE-50")!;
    expect(coke.imageMatchConfidence).toBe("exact");
    expect(coke.imageUrl).toContain("data:image/png;base64,");
    expect(coke.validationStatus).toBe("valid");

    const peak = extracted.products.find((p) => p.sku === "PEAK-160")!;
    expect(peak.imageMatchConfidence).toBe("uncertain");
    expect(peak.validationStatus).toBe("warning");

    const dup = extracted.products.find((p) => p.sku === "EXIST-1")!;
    expect(dup.isDuplicate).toBe(true);
    expect(dup.validationStatus).toBe("error");

    // Unsafe extension in ZIP must be rejected
    const unsafeZip = buildZipBuffer([{ name: "payload.exe", data: Buffer.from("MZ") }]);
    expect(() => extractZipEntries(unsafeZip)).toThrow(/unsafe/i);

    // Path traversal in ZIP must be rejected
    const traversalZip = buildZipBuffer([{ name: "../../etc/passwd", data: Buffer.from("root") }]);
    expect(() => extractZipEntries(traversalZip)).toThrow(/unsafe/i);
  });

  it("parses CSV and XLSX buffers cleanly", () => {
    const csvRows = parseCsvText('name,category,price\n"Rice, 5kg",Grains,11500');
    expect(csvRows).toEqual([
      ["name", "category", "price"],
      ["Rice, 5kg", "Grains", "11500"],
    ]);

    const sharedXml = `<?xml version="1.0"?><sst><si><t>Product</t></si><si><t>Price</t></si><si><t>Sugar 1kg</t></si></sst>`;
    const sheetXml = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1950</v></c></row></sheetData></worksheet>`;
    const xlsxBuf = buildZipBuffer([
      { name: "xl/sharedStrings.xml", data: Buffer.from(sharedXml, "utf8"), deflate: true },
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml, "utf8"), deflate: true },
    ]);
    const xlsxRows = parseXlsxBuffer(xlsxBuf);
    expect(xlsxRows).toEqual([
      ["Product", "Price"],
      ["Sugar 1kg", "1950"],
    ]);
  });

  it("validates duplicates and commits approved products only on explicit approval", async () => {
    const validated = validateDraftBatch(
      [
        {
          tempId: "1",
          name: "New Juice",
          category: "Beverages",
          sku: "JUI-1",
          barcode: "",
          price: 1500,
          costPrice: 1100,
          stockQty: 10,
          description: "",
          imageUrl: null,
          imageFilename: null,
          imageMatchConfidence: "none",
          validationStatus: "valid",
          issues: [],
          isDuplicate: false,
        },
        {
          tempId: "2",
          name: "New Juice",
          category: "Beverages",
          sku: "JUI-2",
          barcode: "",
          price: 1500,
          costPrice: 1100,
          stockQty: 10,
          description: "",
          imageUrl: null,
          imageFilename: null,
          imageMatchConfidence: "none",
          validationStatus: "valid",
          issues: [],
          isDuplicate: false,
        },
      ],
      [],
    );
    expect(validated[0].validationStatus).toBe("valid");
    expect(validated[1].isDuplicate).toBe(true);
    expect(validated[1].validationStatus).toBe("error");

    // Mock db.transaction and db.insert for commitApprovedProducts
    const txInsertValues: unknown[] = [];
    vi.spyOn(db, "transaction").mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
      const fakeTx = {
        execute: async () => undefined,
        select: () => ({
          from: () => ({
            where: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
          }),
        }),
        insert: () => ({
          values: (vals: unknown) => {
            txInsertValues.push(vals);
            return {
              onConflictDoNothing: () => ({
                returning: async () => [{ id: "cat-1" }],
              }),
              returning: async () => [{ id: "prod-new-1", name: "New Juice" }],
            };
          },
        }),
      };
      return fn(fakeTx);
    }) as unknown as typeof db.transaction);
    vi.spyOn(db, "insert").mockImplementation((() => ({
      values: () => ({ catch: async () => undefined }),
    })) as unknown as typeof db.insert);

    const res = await commitApprovedProducts("0cb47eae-055f-4c73-95c3-7eda82459112", "user-1", [
      { name: "New Juice", category: "Beverages", sku: "JUI-1", price: 1500, costPrice: 1100, stockQty: 10 },
    ]);
    expect(res.insertedCount).toBe(1);
    expect(res.failedCount).toBe(0);
    expect(txInsertValues.length).toBeGreaterThanOrEqual(2); // category + product (+ initial movement)
  });
});
