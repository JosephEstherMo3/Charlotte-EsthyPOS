"use client";

import type { BusinessInfo, SaleDetail } from "@/lib/receipt";

export interface OfflineProduct {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  imageUrl: string | null;
  price: string;
  stockQty: number;
  categoryId: string | null;
  categoryName: string | null;
  isLow: boolean;
}

export interface OfflineVariant {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  price: string;
  stockQty: number;
  unitConversionFactor: number;
}

export interface OfflineBarcode {
  id: string;
  productId: string;
  variantId: string | null;
  barcode: string;
  type: string;
  unitCount: number;
}

export interface OfflineAlias {
  id: string;
  productId: string;
  aliasName: string;
}

export interface OfflineCatalogSnapshot {
  businessId: string;
  updatedAt: string;
  products: OfflineProduct[];
  variants: OfflineVariant[];
  barcodes: OfflineBarcode[];
  aliases: OfflineAlias[];
  categories: { id: string; name: string }[];
  customers: { id: string; name: string; phone: string | null }[];
  business: BusinessInfo;
}

export interface OfflinePaymentComponent {
  method: "cash" | "transfer" | "card";
  amount: number;
  provider?: string | null;
  reference?: string | null;
  senderName?: string | null;
  tendered?: number | null;
  verified?: boolean;
}

export interface PendingSaleRecord {
  id: string; // idempotencyKey
  businessId: string;
  cashierId?: string;
  createdAt: string;
  payload: {
    items: {
      productId: string;
      variantId?: string | null;
      unitCount?: number;
      offlineUnitPrice?: number | null;
      quantity: number;
    }[];
    discountType: "none" | "percent" | "fixed";
    discountValue: number;
    paymentMethod?: "cash" | "transfer" | "card";
    paymentProvider?: string | null;
    paymentReference?: string | null;
    senderName?: string | null;
    amountTendered?: number | null;
    payments?: OfflinePaymentComponent[];
    isOfflineSync?: boolean;
    customerId: string | null;
    idempotencyKey: string;
  };
  previewSale: SaleDetail;
  status: "pending" | "syncing" | "failed";
  attempts: number;
  lastError: string | null;
}

export interface OfflineSessionGrant {
  businessId: string;
  userId: string;
  role: string;
  grantedAt: string;
  expiresAt: string;
}

const OFFLINE_SHIFT_MS = 12 * 60 * 60 * 1000; // 12-hour offline shift limit
const DB_NAME = "esthy_pos_offline";
const DB_VERSION = 2;
const STORE_CATALOG = "catalog";
const STORE_SALES = "pending_sales";
const STORE_SESSION = "offline_session";

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CATALOG)) {
        db.createObjectStore(STORE_CATALOG, { keyPath: "businessId" });
      }
      if (!db.objectStoreNames.contains(STORE_SALES)) {
        const store = db.createObjectStore(STORE_SALES, { keyPath: "id" });
        store.createIndex("businessId", "businessId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SESSION)) {
        db.createObjectStore(STORE_SESSION, { keyPath: "businessId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
}

function txPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

export async function grantOfflineSession(params: {
  businessId: string;
  userId: string;
  role: string;
  ttlMs?: number;
}): Promise<OfflineSessionGrant> {
  const now = Date.now();
  const grant: OfflineSessionGrant = {
    businessId: params.businessId,
    userId: params.userId,
    role: params.role,
    grantedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + (params.ttlMs ?? OFFLINE_SHIFT_MS)).toISOString(),
  };
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SESSION, "readwrite");
  await txPromise(tx.objectStore(STORE_SESSION).put(grant));
  db.close();
  return grant;
}

export async function getValidOfflineSession(
  businessId: string,
  userId: string,
): Promise<OfflineSessionGrant | null> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SESSION, "readonly");
  const grant = (await txPromise(tx.objectStore(STORE_SESSION).get(businessId))) as OfflineSessionGrant | undefined;
  db.close();
  if (!grant) return null;
  if (grant.userId !== userId) return null;
  if (Date.now() > Date.parse(grant.expiresAt)) return null;
  return grant;
}

/**
 * Clears cached user session and catalog on logout while preserving unsynchronised
 * pending_sales so no offline transactions are ever lost.
 */
export async function clearOfflineUserSession(businessId?: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openOfflineDb();
  const tx = db.transaction([STORE_SESSION, STORE_CATALOG], "readwrite");
  if (businessId) {
    await Promise.all([
      txPromise(tx.objectStore(STORE_SESSION).delete(businessId)),
      txPromise(tx.objectStore(STORE_CATALOG).delete(businessId)),
    ]);
  } else {
    await Promise.all([
      txPromise(tx.objectStore(STORE_SESSION).clear()),
      txPromise(tx.objectStore(STORE_CATALOG).clear()),
    ]);
  }
  db.close();
}

export async function saveCatalogSnapshot(snapshot: OfflineCatalogSnapshot): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CATALOG, "readwrite");
  await txPromise(tx.objectStore(STORE_CATALOG).put(snapshot));
  db.close();
}

export async function getCatalogSnapshot(businessId: string): Promise<OfflineCatalogSnapshot | null> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CATALOG, "readonly");
  const res = await txPromise(tx.objectStore(STORE_CATALOG).get(businessId));
  db.close();
  return (res as OfflineCatalogSnapshot | undefined) ?? null;
}

export async function lookupOfflineBarcode(
  businessId: string,
  code: string,
): Promise<{ product: OfflineProduct; variant: OfflineVariant | null; unitCount: number; barcodeType: string } | null> {
  const snap = await getCatalogSnapshot(businessId);
  if (!snap) return null;

  const trimmed = code.trim();
  const prodById = new Map(snap.products.map((p) => [p.id, p]));
  const varById = new Map(snap.variants.map((v) => [v.id, v]));

  const barcodeMatch = snap.barcodes.find((b) => b.barcode === trimmed);
  if (barcodeMatch) {
    const product = prodById.get(barcodeMatch.productId);
    if (!product) return null;
    const variant = barcodeMatch.variantId ? varById.get(barcodeMatch.variantId) ?? null : null;
    return { product, variant, unitCount: barcodeMatch.unitCount, barcodeType: barcodeMatch.type };
  }

  const legacyProd = snap.products.find((p) => p.barcode === trimmed || p.sku === trimmed);
  if (legacyProd) {
    return { product: legacyProd, variant: null, unitCount: 1, barcodeType: "manufacturer" };
  }

  return null;
}

export async function decrementOfflineStock(
  businessId: string,
  items: { productId: string; variantId?: string | null; unitCount?: number; quantity: number }[],
): Promise<void> {
  const snap = await getCatalogSnapshot(businessId);
  if (!snap) return;

  for (const it of items) {
    if (it.variantId) {
      const v = snap.variants.find((x) => x.id === it.variantId);
      if (v) v.stockQty -= it.quantity;
    } else {
      const p = snap.products.find((x) => x.id === it.productId);
      if (p) p.stockQty -= it.quantity * Math.max(1, it.unitCount ?? 1);
    }
  }
  await saveCatalogSnapshot(snap);
}

export async function enqueueOfflineSale(record: PendingSaleRecord): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readwrite");
  await txPromise(tx.objectStore(STORE_SALES).put(record));
  db.close();
}

export async function listPendingSales(businessId: string, cashierId?: string): Promise<PendingSaleRecord[]> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readonly");
  const idx = tx.objectStore(STORE_SALES).index("businessId");
  const res = (await txPromise(idx.getAll(businessId))) as PendingSaleRecord[];
  db.close();
  const filtered = cashierId ? res.filter((r) => r.cashierId === cashierId) : res;
  return filtered.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function updatePendingSale(id: string, patch: Partial<PendingSaleRecord>): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readwrite");
  const store = tx.objectStore(STORE_SALES);
  const existing = (await txPromise(store.get(id))) as PendingSaleRecord | undefined;
  if (existing) {
    await txPromise(store.put({ ...existing, ...patch }));
  }
  db.close();
}

export async function removePendingSale(id: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readwrite");
  await txPromise(tx.objectStore(STORE_SALES).delete(id));
  db.close();
}
