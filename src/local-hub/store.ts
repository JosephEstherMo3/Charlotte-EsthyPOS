import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OfflineCatalogSnapshot, PendingSaleRecord } from "@/lib/offline/db";

export interface HubSaleRecord extends PendingSaleRecord {
  hubStatus: "pending" | "failed" | "synced";
  terminalId?: string | null;
  syncedAt?: string | null;
}

interface BusinessHubState {
  businessId: string;
  catalog: (OfflineCatalogSnapshot & { allowNegativeStock?: boolean }) | null;
  sales: HubSaleRecord[];
  syncedCount: number;
  revokedTerminals: string[];
}

export class HubConflictError extends Error {
  status = 409;
  constructor(message: string) {
    super(message);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeBusinessId(businessId: string): string {
  if (!UUID_RE.test(businessId)) {
    throw new Error("Invalid businessId");
  }
  return businessId.toLowerCase();
}

export class LocalHubStore {
  private readonly dir: string;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(dataDir = path.join(process.cwd(), ".esthy-local-hub")) {
    this.dir = dataDir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** Serialises mutations per business so concurrent terminal requests cannot overwrite each other. */
  private async withLock<T>(businessId: string, fn: () => T | Promise<T>): Promise<T> {
    const key = safeBusinessId(businessId);
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    this.locks.set(key, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === next) {
        this.locks.delete(key);
      }
    }
  }

  private filePath(businessId: string): string {
    return path.join(this.dir, `${safeBusinessId(businessId)}.json`);
  }

  private readState(businessId: string): BusinessHubState {
    const file = this.filePath(businessId);
    if (!fs.existsSync(file)) {
      return { businessId: safeBusinessId(businessId), catalog: null, sales: [], syncedCount: 0, revokedTerminals: [] };
    }
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw) as BusinessHubState;
    parsed.revokedTerminals = parsed.revokedTerminals ?? [];
    return parsed;
  }

  private writeState(state: BusinessHubState): void {
    const file = this.filePath(state.businessId);
    const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmp, file);
  }

  getCatalog(businessId: string): (OfflineCatalogSnapshot & { allowNegativeStock?: boolean }) | null {
    return this.readState(businessId).catalog;
  }

  saveCatalog(snapshot: OfflineCatalogSnapshot & { allowNegativeStock?: boolean }): Promise<{ updatedAt: string; products: number }> {
    return this.withLock(snapshot.businessId, () => {
      const state = this.readState(snapshot.businessId);
      state.catalog = snapshot;
      this.writeState(state);
      return { updatedAt: snapshot.updatedAt, products: snapshot.products.length };
    });
  }

  isTerminalRevoked(businessId: string, terminalId: string | undefined): boolean {
    if (!terminalId || !UUID_RE.test(businessId)) return false;
    return this.readState(businessId).revokedTerminals.includes(terminalId);
  }

  revokeTerminal(businessId: string, terminalId: string): Promise<void> {
    return this.withLock(businessId, () => {
      const state = this.readState(businessId);
      if (!state.revokedTerminals.includes(terminalId)) {
        state.revokedTerminals.push(terminalId);
        this.writeState(state);
      }
    });
  }

  enqueueSale(
    record: PendingSaleRecord,
    opts?: { terminalId?: string | null; allowNegativeStock?: boolean },
  ): Promise<{ record: HubSaleRecord; duplicate: boolean }> {
    return this.withLock(record.businessId, () => {
      const state = this.readState(record.businessId);
      const existing = state.sales.find((s) => s.id === record.id);
      if (existing) {
        return { record: existing, duplicate: true };
      }

      const allowNeg = opts?.allowNegativeStock ?? state.catalog?.allowNegativeStock ?? false;

      // Validate stock atomically before mutating state
      if (state.catalog && !allowNeg) {
        for (const it of record.payload.items) {
          if (it.variantId) {
            const v = state.catalog.variants.find((x) => x.id === it.variantId);
            if (v && v.stockQty < it.quantity) {
              throw new HubConflictError(`Not enough stock on local hub for variant "${v.name}"`);
            }
          } else {
            const p = state.catalog.products.find((x) => x.id === it.productId);
            const needed = it.quantity * Math.max(1, it.unitCount ?? 1);
            if (p && p.stockQty < needed) {
              throw new HubConflictError(`Not enough stock on local hub for "${p.name}"`);
            }
          }
        }
      }

      const hubRecord: HubSaleRecord = {
        ...record,
        status: "pending",
        hubStatus: "pending",
        terminalId: opts?.terminalId ?? null,
        syncedAt: null,
      };
      state.sales.push(hubRecord);

      if (state.catalog) {
        for (const it of record.payload.items) {
          if (it.variantId) {
            const v = state.catalog.variants.find((x) => x.id === it.variantId);
            if (v) v.stockQty -= it.quantity;
          } else {
            const p = state.catalog.products.find((x) => x.id === it.productId);
            if (p) p.stockQty -= it.quantity * Math.max(1, it.unitCount ?? 1);
          }
        }
      }

      this.writeState(state);
      return { record: hubRecord, duplicate: false };
    });
  }

  listSales(businessId: string, opts?: { cashierId?: string; includeSynced?: boolean }): HubSaleRecord[] {
    const state = this.readState(businessId);
    return state.sales
      .filter((s) => (opts?.includeSynced ? true : s.hubStatus !== "synced"))
      .filter((s) => (opts?.cashierId ? s.cashierId === opts.cashierId : true))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  ackSale(businessId: string, saleId: string): Promise<boolean> {
    return this.withLock(businessId, () => {
      const state = this.readState(businessId);
      const item = state.sales.find((s) => s.id === saleId);
      if (!item) return false;
      if (item.hubStatus !== "synced") {
        item.hubStatus = "synced";
        item.syncedAt = new Date().toISOString();
        item.lastError = null;
        state.syncedCount += 1;
        const synced = state.sales.filter((s) => s.hubStatus === "synced");
        if (synced.length > 100) {
          const dropIds = new Set(synced.slice(0, synced.length - 100).map((s) => s.id));
          state.sales = state.sales.filter((s) => !dropIds.has(s.id));
        }
        this.writeState(state);
      }
      return true;
    });
  }

  failSale(businessId: string, saleId: string, error: string): Promise<boolean> {
    return this.withLock(businessId, () => {
      const state = this.readState(businessId);
      const item = state.sales.find((s) => s.id === saleId);
      if (!item || item.hubStatus === "synced") return false;
      item.status = "failed";
      item.hubStatus = "failed";
      item.attempts += 1;
      item.lastError = error;
      this.writeState(state);
      return true;
    });
  }

  getStats(businessId: string) {
    const state = this.readState(businessId);
    const pendingCount = state.sales.filter((s) => s.hubStatus === "pending").length;
    const failedCount = state.sales.filter((s) => s.hubStatus === "failed").length;
    return {
      businessId: state.businessId,
      catalogUpdatedAt: state.catalog?.updatedAt ?? null,
      productCount: state.catalog?.products.length ?? 0,
      pendingCount,
      failedCount,
      syncedCount: state.syncedCount,
    };
  }
}
