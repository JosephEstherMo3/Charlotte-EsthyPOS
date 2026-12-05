"use client";

import { ApiError, apiFetch } from "@/lib/client";
import type { OfflineCatalogSnapshot, PendingSaleRecord } from "@/lib/offline/db";

export interface LocalHubConfig {
  enabled: boolean;
  url: string;
  token: string;
}

export interface HubHealthResponse {
  ok: boolean;
  mode: string;
  uptimeSec: number;
  latencyMs?: number;
  stats: {
    businessId: string;
    catalogUpdatedAt: string | null;
    productCount: number;
    pendingCount: number;
    failedCount: number;
    syncedCount: number;
  } | null;
}

export class HubRejectedError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const storageKey = (businessId: string) => `esthy_hub_config_${businessId}`;
const TERMINAL_ID_KEY = "esthy_terminal_id";

export function getTerminalId(): string {
  if (typeof window === "undefined") return "server";
  try {
    let id = localStorage.getItem(TERMINAL_ID_KEY);
    if (!id) {
      id = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `term-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(TERMINAL_ID_KEY, id);
    }
    return id;
  } catch {
    return "unknown-terminal";
  }
}

export function getHubConfig(businessId: string): LocalHubConfig {
  if (typeof window === "undefined") return { enabled: false, url: "", token: "" };
  try {
    const raw = localStorage.getItem(storageKey(businessId));
    if (!raw) return { enabled: false, url: "", token: "" };
    const parsed = JSON.parse(raw) as Partial<LocalHubConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      url: (parsed.url ?? "").trim().replace(/\/+$/, ""),
      token: (parsed.token ?? "").trim(),
    };
  } catch {
    return { enabled: false, url: "", token: "" };
  }
}

export function saveHubConfig(businessId: string, config: LocalHubConfig): LocalHubConfig {
  const clean: LocalHubConfig = {
    enabled: Boolean(config.enabled),
    url: config.url.trim().replace(/\/+$/, ""),
    token: config.token.trim(),
  };
  if (typeof window !== "undefined") {
    localStorage.setItem(storageKey(businessId), JSON.stringify(clean));
  }
  return clean;
}

export function isHubConfigured(cfg: LocalHubConfig): boolean {
  return Boolean(cfg.enabled && cfg.url && cfg.token);
}

async function hubFetch<T>(
  cfg: LocalHubConfig,
  path: string,
  opts?: { method?: string; body?: unknown; timeoutMs?: number },
): Promise<T> {
  const res = await fetch(`${cfg.url}${path}`, {
    method: opts?.method ?? "GET",
    headers: {
      "x-esthy-hub-token": cfg.token,
      "x-esthy-terminal-id": getTerminalId(),
      ...(opts?.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts?.timeoutMs ?? 3500),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { error?: string }).error || `Hub error (${res.status})`;
    if (res.status >= 400 && res.status < 500) {
      throw new HubRejectedError(msg, res.status);
    }
    throw new Error(msg);
  }
  return data as T;
}

export async function checkHubHealth(cfg: LocalHubConfig, businessId: string): Promise<HubHealthResponse> {
  const start = performance.now();
  const res = await hubFetch<HubHealthResponse>(cfg, `/health?businessId=${encodeURIComponent(businessId)}`, {
    timeoutMs: 2500,
  });
  return { ...res, latencyMs: Math.round(performance.now() - start) };
}

export async function pushCatalogToHub(
  cfg: LocalHubConfig,
  snapshot: OfflineCatalogSnapshot & { allowNegativeStock?: boolean },
): Promise<void> {
  if (!isHubConfigured(cfg)) return;
  await hubFetch(cfg, "/catalog", { method: "POST", body: snapshot });
}

export async function pullCatalogFromHub(cfg: LocalHubConfig, businessId: string): Promise<OfflineCatalogSnapshot | null> {
  if (!isHubConfigured(cfg)) return null;
  const res = await hubFetch<{ catalog: OfflineCatalogSnapshot }>(
    cfg,
    `/catalog?businessId=${encodeURIComponent(businessId)}`,
  );
  return res.catalog ?? null;
}

export async function enqueueSaleToHub(cfg: LocalHubConfig, record: PendingSaleRecord): Promise<{ duplicate: boolean }> {
  return hubFetch<{ duplicate: boolean }>(cfg, "/sales", { method: "POST", body: record });
}

export async function listHubSales(cfg: LocalHubConfig, businessId: string, cashierId?: string): Promise<PendingSaleRecord[]> {
  if (!isHubConfigured(cfg)) return [];
  const q = new URLSearchParams({ businessId });
  if (cashierId) q.set("cashierId", cashierId);
  const res = await hubFetch<{ sales: PendingSaleRecord[] }>(cfg, `/sales?${q.toString()}`);
  return res.sales ?? [];
}

export async function ackHubSale(
  cfg: LocalHubConfig,
  businessId: string,
  id: string,
  ok: boolean,
  error?: string,
): Promise<void> {
  await hubFetch(cfg, "/sales/ack", {
    method: "POST",
    body: { businessId, id, ok, error },
  });
}

export async function relayHubSalesToCloud(
  cfg: LocalHubConfig,
  businessId: string,
): Promise<{ synced: number; failed: number }> {
  if (!isHubConfigured(cfg)) return { synced: 0, failed: 0 };
  let synced = 0;
  let failed = 0;
  const pending = await listHubSales(cfg, businessId);
  for (const item of pending) {
    if (item.status === "failed") continue;
    try {
      await apiFetch("/api/sales", { method: "POST", body: item.payload });
      await ackHubSale(cfg, businessId, item.id, true);
      synced += 1;
    } catch (e) {
      const err = e as ApiError;
      if (err.status && err.status >= 400 && err.status < 500) {
        await ackHubSale(cfg, businessId, item.id, false, err.message || "Validation error during hub sync");
        failed += 1;
      }
      // 5xx or network error: leave pending on the LAN hub for next retry
    }
  }
  return { synced, failed };
}
