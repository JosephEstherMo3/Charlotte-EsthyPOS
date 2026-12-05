"use client";

import { ApiError, apiFetch } from "@/lib/client";
import { listPendingSales, removePendingSale, updatePendingSale } from "@/lib/offline/db";
import { getHubConfig, isHubConfigured, relayHubSalesToCloud } from "@/lib/offline/hub";

export interface SyncResult {
  synced: number;
  failed: number;
  remaining: number;
}

let activeSync: Promise<SyncResult> | null = null;

/**
 * Synchronises all pending offline sales for a business sequentially.
 * Uses each sale's original idempotencyKey so retries never create duplicates.
 * When Stage 2 LAN Hub is configured, also relays any pending hub sales to the cloud.
 */
export function syncPendingSales(businessId: string): Promise<SyncResult> {
  if (activeSync) return activeSync;
  activeSync = (async () => {
    const queue = await listPendingSales(businessId);
    let synced = 0;
    let failed = 0;

    for (const item of queue) {
      if (item.status === "syncing") continue;
      await updatePendingSale(item.id, { status: "syncing", lastError: null });
      try {
        await apiFetch("/api/sales", {
          method: "POST",
          body: item.payload,
        });
        await removePendingSale(item.id);
        synced += 1;
      } catch (e) {
        const err = e as ApiError;
        // 4xx validation/stock conflict -> mark failed for manual review
        if (err.status && err.status >= 400 && err.status < 500) {
          await updatePendingSale(item.id, {
            status: "failed",
            attempts: item.attempts + 1,
            lastError: err.message || "Validation error during sync",
          });
          failed += 1;
        } else {
          // Network or 5xx error -> keep pending for next retry
          await updatePendingSale(item.id, {
            status: "pending",
            attempts: item.attempts + 1,
            lastError: err.message || "Network unavailable",
          });
        }
      }
    }

    const hubCfg = getHubConfig(businessId);
    if (isHubConfigured(hubCfg)) {
      try {
        const hubRes = await relayHubSalesToCloud(hubCfg, businessId);
        synced += hubRes.synced;
        failed += hubRes.failed;
      } catch {
        /* LAN hub unreachable */
      }
    }

    const remaining = (await listPendingSales(businessId)).length;
    return { synced, failed, remaining };
  })().finally(() => {
    activeSync = null;
  });

  return activeSync;
}
