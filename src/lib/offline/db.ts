"use client";

import type { BusinessInfo, SaleDetail } from "@/lib/receipt";
import {
  clearActiveShiftDek,
  decryptJsonWithKey,
  encryptJsonWithKey,
  getActiveShiftDek,
  type EncryptedEnvelope,
  type WrappedKeyRecord,
} from "@/lib/offline/crypto";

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

export interface PendingSalePayload {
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
}

export interface PendingSaleRecord {
  id: string; // idempotencyKey
  businessId: string;
  cashierId?: string;
  createdAt: string;
  payload: PendingSalePayload;
  previewSale: SaleDetail;
  status: "pending" | "syncing" | "failed";
  attempts: number;
  lastError: string | null;
}

interface StoredPendingSaleRecord {
  id: string;
  businessId: string;
  cashierId?: string;
  createdAt: string;
  payload?: PendingSalePayload;
  previewSale?: SaleDetail;
  encryptedData?: EncryptedEnvelope;
  status: "pending" | "syncing" | "failed";
  attempts: number;
  lastError: string | null;
}

interface StoredCatalogRecord {
  businessId: string;
  updatedAt: string;
  snapshot?: OfflineCatalogSnapshot;
  encryptedSnapshot?: EncryptedEnvelope;
  // Backward compatibility with v2 plain records
  products?: OfflineProduct[];
  variants?: OfflineVariant[];
  barcodes?: OfflineBarcode[];
  aliases?: OfflineAlias[];
  categories?: { id: string; name: string }[];
  customers?: { id: string; name: string; phone: string | null }[];
  business?: BusinessInfo;
}

export interface OfflineSessionGrant {
  businessId: string;
  userId: string;
  role: string;
  grantedAt: string;
  expiresAt: string;
}

export interface OfflinePinEnrollment {
  key: string; // `${businessId}:${userId}`
  businessId: string;
  userId: string;
  fullName: string;
  email: string;
  role: string;
  offlineVerifier: string;
  wrappedDek?: WrappedKeyRecord | null;
  failedAttempts: number;
  lockedUntil: string | null;
  lastSyncedAt: string;
}

export interface TerminalLockState {
  businessId: string;
  terminalId: string;
  locked: boolean;
  lockedAt: string | null;
  lockedByUserId: string | null;
  lockedReason: "manual" | "inactivity" | "switch" | null;
  activeCashierId: string;
  activeCashierName: string;
  activeCashierRole: string;
  timeoutMinutes: number;
  lastActivityAt: string;
}

export interface OfflineSecurityEvent {
  id: string;
  businessId: string;
  userId: string | null;
  action: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

const OFFLINE_SHIFT_MS = 12 * 60 * 60 * 1000;
const OFFLINE_PIN_MAX_ATTEMPTS = 5;
const OFFLINE_PIN_LOCKOUT_MS = 5 * 60 * 1000;

const DB_NAME = "esthy_pos_offline";
const DB_VERSION = 3;
const STORE_CATALOG = "catalog";
const STORE_SALES = "pending_sales";
const STORE_SESSION = "offline_session";
const STORE_ENROLLMENTS = "pin_enrollments";
const STORE_TERMINAL = "terminal_state";
const STORE_SECURITY_EVENTS = "security_events";
const TERMINAL_ID_STORAGE_KEY = "esthy_terminal_id";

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
      if (!db.objectStoreNames.contains(STORE_ENROLLMENTS)) {
        const store = db.createObjectStore(STORE_ENROLLMENTS, { keyPath: "key" });
        store.createIndex("businessId", "businessId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_TERMINAL)) {
        db.createObjectStore(STORE_TERMINAL, { keyPath: "businessId" });
      }
      if (!db.objectStoreNames.contains(STORE_SECURITY_EVENTS)) {
        const store = db.createObjectStore(STORE_SECURITY_EVENTS, { keyPath: "id" });
        store.createIndex("businessId", "businessId", { unique: false });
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

export function getOrCreateTerminalId(): string {
  if (typeof window === "undefined") return "server-terminal";
  try {
    const existing = window.localStorage.getItem(TERMINAL_ID_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,128}$/.test(existing)) return existing;
    const created = `term_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
    window.localStorage.setItem(TERMINAL_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `term_${Date.now().toString(36)}`;
  }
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
 * Clears cached user session and catalog on explicit logout while preserving
 * unsynchronised pending_sales so no offline transactions are ever lost.
 */
export async function clearOfflineUserSession(businessId?: string): Promise<void> {
  clearActiveShiftDek(businessId);
  if (typeof indexedDB === "undefined") return;
  const db = await openOfflineDb();
  const tx = db.transaction([STORE_SESSION, STORE_CATALOG, STORE_TERMINAL], "readwrite");
  if (businessId) {
    await Promise.all([
      txPromise(tx.objectStore(STORE_SESSION).delete(businessId)),
      txPromise(tx.objectStore(STORE_CATALOG).delete(businessId)),
      txPromise(tx.objectStore(STORE_TERMINAL).delete(businessId)),
    ]);
  } else {
    await Promise.all([
      txPromise(tx.objectStore(STORE_SESSION).clear()),
      txPromise(tx.objectStore(STORE_CATALOG).clear()),
      txPromise(tx.objectStore(STORE_TERMINAL).clear()),
    ]);
  }
  db.close();
}

export async function saveCatalogSnapshot(snapshot: OfflineCatalogSnapshot): Promise<void> {
  const dek = getActiveShiftDek(snapshot.businessId);
  let record: StoredCatalogRecord;
  if (dek) {
    record = {
      businessId: snapshot.businessId,
      updatedAt: snapshot.updatedAt,
      encryptedSnapshot: await encryptJsonWithKey(dek, snapshot),
    };
  } else {
    record = { ...snapshot };
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CATALOG, "readwrite");
  await txPromise(tx.objectStore(STORE_CATALOG).put(record));
  db.close();
}

async function decodeCatalogRecord(businessId: string, raw: StoredCatalogRecord | undefined): Promise<OfflineCatalogSnapshot | null> {
  if (!raw) return null;
  if (raw.encryptedSnapshot) {
    const dek = getActiveShiftDek(businessId);
    if (!dek) return null;
    return decryptJsonWithKey<OfflineCatalogSnapshot>(dek, raw.encryptedSnapshot);
  }
  if (raw.snapshot) return raw.snapshot;
  if (raw.products && raw.business) {
    return {
      businessId: raw.businessId,
      updatedAt: raw.updatedAt,
      products: raw.products,
      variants: raw.variants ?? [],
      barcodes: raw.barcodes ?? [],
      aliases: raw.aliases ?? [],
      categories: raw.categories ?? [],
      customers: raw.customers ?? [],
      business: raw.business,
    };
  }
  return null;
}

export async function getCatalogSnapshot(businessId: string): Promise<OfflineCatalogSnapshot | null> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CATALOG, "readonly");
  const res = (await txPromise(tx.objectStore(STORE_CATALOG).get(businessId))) as StoredCatalogRecord | undefined;
  db.close();
  return decodeCatalogRecord(businessId, res);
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
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CATALOG, "readwrite");
  const store = tx.objectStore(STORE_CATALOG);
  const raw = (await txPromise(store.get(businessId))) as StoredCatalogRecord | undefined;
  const snap = await decodeCatalogRecord(businessId, raw);
  if (!snap) {
    db.close();
    return;
  }

  for (const it of items) {
    if (it.variantId) {
      const v = snap.variants.find((x) => x.id === it.variantId);
      if (v) v.stockQty -= it.quantity;
    } else {
      const p = snap.products.find((x) => x.id === it.productId);
      if (p) p.stockQty -= it.quantity * Math.max(1, it.unitCount ?? 1);
    }
  }

  const dek = getActiveShiftDek(businessId);
  const updatedRecord: StoredCatalogRecord = dek
    ? {
        businessId: snap.businessId,
        updatedAt: snap.updatedAt,
        encryptedSnapshot: await encryptJsonWithKey(dek, snap),
      }
    : { ...snap };

  await txPromise(store.put(updatedRecord));
  db.close();
}

export async function enqueueOfflineSale(record: PendingSaleRecord): Promise<void> {
  const dek = getActiveShiftDek(record.businessId);
  const stored: StoredPendingSaleRecord = dek
    ? {
        id: record.id,
        businessId: record.businessId,
        cashierId: record.cashierId,
        createdAt: record.createdAt,
        encryptedData: await encryptJsonWithKey(dek, {
          payload: record.payload,
          previewSale: record.previewSale,
        }),
        status: record.status,
        attempts: record.attempts,
        lastError: record.lastError,
      }
    : { ...record };

  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readwrite");
  await txPromise(tx.objectStore(STORE_SALES).put(stored));
  db.close();
}

export async function listPendingSales(businessId: string, cashierId?: string): Promise<PendingSaleRecord[]> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readonly");
  const idx = tx.objectStore(STORE_SALES).index("businessId");
  const rawList = (await txPromise(idx.getAll(businessId))) as StoredPendingSaleRecord[];
  db.close();

  const dek = getActiveShiftDek(businessId);
  const decoded: PendingSaleRecord[] = [];
  for (const raw of rawList) {
    if (cashierId && raw.cashierId !== cashierId) continue;
    if (raw.encryptedData) {
      if (!dek) continue; // Locked without shift DEK in memory — stays safely queued in IndexedDB
      try {
        const inner = await decryptJsonWithKey<{ payload: PendingSalePayload; previewSale: SaleDetail }>(
          dek,
          raw.encryptedData,
        );
        decoded.push({
          id: raw.id,
          businessId: raw.businessId,
          cashierId: raw.cashierId,
          createdAt: raw.createdAt,
          payload: inner.payload,
          previewSale: inner.previewSale,
          status: raw.status,
          attempts: raw.attempts,
          lastError: raw.lastError,
        });
      } catch {
        /* Skip if key mismatch; record remains intact */
      }
    } else if (raw.payload && raw.previewSale) {
      decoded.push({
        id: raw.id,
        businessId: raw.businessId,
        cashierId: raw.cashierId,
        createdAt: raw.createdAt,
        payload: raw.payload,
        previewSale: raw.previewSale,
        status: raw.status,
        attempts: raw.attempts,
        lastError: raw.lastError,
      });
    }
  }
  return decoded.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function countPendingSales(businessId: string): Promise<number> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readonly");
  const idx = tx.objectStore(STORE_SALES).index("businessId");
  const count = await txPromise(idx.count(businessId));
  db.close();
  return count;
}

export async function updatePendingSale(id: string, patch: Partial<PendingSaleRecord>): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readwrite");
  const store = tx.objectStore(STORE_SALES);
  const existing = (await txPromise(store.get(id))) as StoredPendingSaleRecord | undefined;
  if (existing) {
    await txPromise(
      store.put({
        ...existing,
        status: patch.status ?? existing.status,
        attempts: patch.attempts ?? existing.attempts,
        lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
      }),
    );
  }
  db.close();
}

export async function removePendingSale(id: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SALES, "readwrite");
  await txPromise(tx.objectStore(STORE_SALES).delete(id));
  db.close();
}

// ───────── Offline PIN Enrollments, Terminal Lock State & Audit Queue ─────────

export async function saveOfflineEnrollmentBundle(
  businessId: string,
  enrollments: {
    userId: string;
    fullName: string;
    email: string;
    role: string;
    offlineVerifier: string;
    lastSyncedAt: string;
  }[],
): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ENROLLMENTS, "readwrite");
  const store = tx.objectStore(STORE_ENROLLMENTS);
  const idx = store.index("businessId");
  const existing = (await txPromise(idx.getAll(businessId))) as OfflinePinEnrollment[];
  const existingByKey = new Map(existing.map((e) => [e.key, e]));
  const nextKeys = new Set<string>();

  for (const item of enrollments) {
    const key = `${businessId}:${item.userId}`;
    nextKeys.add(key);
    const prev = existingByKey.get(key);
    await txPromise(
      store.put({
        key,
        businessId,
        userId: item.userId,
        fullName: item.fullName,
        email: item.email,
        role: item.role,
        offlineVerifier: item.offlineVerifier,
        wrappedDek: prev?.wrappedDek ?? null,
        failedAttempts: prev?.failedAttempts ?? 0,
        lockedUntil: prev?.lockedUntil ?? null,
        lastSyncedAt: item.lastSyncedAt,
      } satisfies OfflinePinEnrollment),
    );
  }

  for (const prev of existing) {
    if (!nextKeys.has(prev.key)) {
      await txPromise(store.delete(prev.key));
    }
  }
  db.close();
}

export async function saveEnrollmentWrappedDek(
  businessId: string,
  userId: string,
  wrappedDek: WrappedKeyRecord,
): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ENROLLMENTS, "readwrite");
  const store = tx.objectStore(STORE_ENROLLMENTS);
  const key = `${businessId}:${userId}`;
  const existing = (await txPromise(store.get(key))) as OfflinePinEnrollment | undefined;
  if (existing) {
    await txPromise(store.put({ ...existing, wrappedDek }));
  }
  db.close();
}

export async function listOfflineEnrollments(businessId: string): Promise<OfflinePinEnrollment[]> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ENROLLMENTS, "readonly");
  const idx = tx.objectStore(STORE_ENROLLMENTS).index("businessId");
  const list = (await txPromise(idx.getAll(businessId))) as OfflinePinEnrollment[];
  db.close();
  return list;
}

export async function getOfflineEnrollment(
  businessId: string,
  userId: string,
): Promise<OfflinePinEnrollment | null> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ENROLLMENTS, "readonly");
  const res = (await txPromise(tx.objectStore(STORE_ENROLLMENTS).get(`${businessId}:${userId}`))) as
    | OfflinePinEnrollment
    | undefined;
  db.close();
  return res ?? null;
}

export async function recordOfflinePinFailure(
  businessId: string,
  userId: string,
): Promise<{ attempts: number; remainingAttempts: number; lockedUntil: string | null }> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ENROLLMENTS, "readwrite");
  const store = tx.objectStore(STORE_ENROLLMENTS);
  const key = `${businessId}:${userId}`;
  const existing = (await txPromise(store.get(key))) as OfflinePinEnrollment | undefined;
  if (!existing) {
    db.close();
    return { attempts: 1, remainingAttempts: OFFLINE_PIN_MAX_ATTEMPTS - 1, lockedUntil: null };
  }
  const attempts = existing.failedAttempts + 1;
  const lockedUntil =
    attempts >= OFFLINE_PIN_MAX_ATTEMPTS ? new Date(Date.now() + OFFLINE_PIN_LOCKOUT_MS).toISOString() : null;
  await txPromise(store.put({ ...existing, failedAttempts: attempts, lockedUntil }));
  db.close();
  return {
    attempts,
    remainingAttempts: Math.max(0, OFFLINE_PIN_MAX_ATTEMPTS - attempts),
    lockedUntil,
  };
}

export async function clearOfflinePinFailures(businessId: string, userId: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ENROLLMENTS, "readwrite");
  const store = tx.objectStore(STORE_ENROLLMENTS);
  const key = `${businessId}:${userId}`;
  const existing = (await txPromise(store.get(key))) as OfflinePinEnrollment | undefined;
  if (existing && (existing.failedAttempts > 0 || existing.lockedUntil)) {
    await txPromise(store.put({ ...existing, failedAttempts: 0, lockedUntil: null }));
  }
  db.close();
}

export async function getTerminalLockState(businessId: string): Promise<TerminalLockState | null> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_TERMINAL, "readonly");
  const res = (await txPromise(tx.objectStore(STORE_TERMINAL).get(businessId))) as TerminalLockState | undefined;
  db.close();
  return res ?? null;
}

export async function setTerminalLockState(state: TerminalLockState): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_TERMINAL, "readwrite");
  await txPromise(tx.objectStore(STORE_TERMINAL).put(state));
  db.close();
}

export async function logOfflineSecurityEvent(event: OfflineSecurityEvent): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SECURITY_EVENTS, "readwrite");
  await txPromise(tx.objectStore(STORE_SECURITY_EVENTS).put(event));
  db.close();
}

export async function listOfflineSecurityEvents(businessId: string): Promise<OfflineSecurityEvent[]> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SECURITY_EVENTS, "readonly");
  const idx = tx.objectStore(STORE_SECURITY_EVENTS).index("businessId");
  const list = (await txPromise(idx.getAll(businessId))) as OfflineSecurityEvent[];
  db.close();
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
