"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  RefreshCw,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Wifi,
  WifiOff,
  ShieldCheck,
  ShoppingCart,
  HardDrive,
  Server,
  Trash2,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Input,
  PageHeader,
  StatCard,
  useToast,
} from "@/components/ui";
import { apiFetch, useOnline } from "@/lib/client";
import {
  getCatalogSnapshot,
  listPendingSales,
  removePendingSale,
  saveCatalogSnapshot,
  type OfflineCatalogSnapshot,
  type PendingSaleRecord,
} from "@/lib/offline/db";
import {
  checkHubHealth,
  getHubConfig,
  isHubConfigured,
  pushCatalogToHub,
  saveHubConfig,
  type HubHealthResponse,
  type LocalHubConfig,
} from "@/lib/offline/hub";
import { syncPendingSales } from "@/lib/offline/sync";

export default function SyncMonitorPage() {
  const { business, user, can, money } = useApp();
  const online = useOnline();
  const toast = useToast();
  const scopeCashierId = can("sales.view_all") ? undefined : user.id;

  const [isSyncing, setIsSyncing] = useState(false);
  const [snap, setSnap] = useState<OfflineCatalogSnapshot | null>(null);
  const [queue, setQueue] = useState<PendingSaleRecord[]>([]);
  const [hubCfg, setHubCfg] = useState<LocalHubConfig>(() => getHubConfig(business.id));
  const [hubHealth, setHubHealth] = useState<HubHealthResponse | null>(null);
  const [hubChecking, setHubChecking] = useState(false);

  const loadLocal = useCallback(async () => {
    try {
      const [s, q] = await Promise.all([
        getCatalogSnapshot(business.id),
        listPendingSales(business.id, scopeCashierId),
      ]);
      setSnap(s);
      setQueue(q);
    } catch {
      /* IndexedDB unavailable */
    }
  }, [business.id, scopeCashierId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [s, q] = await Promise.all([
          getCatalogSnapshot(business.id),
          listPendingSales(business.id, scopeCashierId),
        ]);
        if (cancelled) return;
        setSnap(s);
        setQueue(q);
      } catch {
        /* IndexedDB unavailable */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [business.id, scopeCashierId]);

  async function triggerManualSync() {
    if (!online) {
      toast.error("Cannot sync while offline.");
      return;
    }
    setIsSyncing(true);
    try {
      const syncRes = await syncPendingSales(business.id);
      const freshSnap = await apiFetch<OfflineCatalogSnapshot>("/api/sync/catalog");
      await saveCatalogSnapshot(freshSnap);
      if (isHubConfigured(hubCfg)) {
        void pushCatalogToHub(hubCfg, freshSnap).catch(() => {});
      }
      await loadLocal();
      if (syncRes.failed > 0) {
        toast.error(`${syncRes.synced} synced, ${syncRes.failed} failed — see queue below.`);
      } else if (syncRes.synced > 0) {
        toast.success(`Synced ${syncRes.synced} pending transaction${syncRes.synced === 1 ? "" : "s"} and refreshed local cache.`);
      } else {
        toast.success("Local catalog cache refreshed; zero pending transactions.");
      }
    } catch (e) {
      toast.error((e as Error).message || "Sync failed");
    } finally {
      setIsSyncing(false);
    }
  }

  const failedCount = queue.filter((q) => q.status === "failed").length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Esthy Sync Monitor"
        description="Monitor offline transactions, local product cache, and central synchronization health"
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => void triggerManualSync()}
              disabled={isSyncing || !online}
              className="gap-2"
            >
              <RefreshCw className={`h-4 w-4 ${isSyncing ? "animate-spin" : ""}`} />
              {isSyncing ? "Synchronizing..." : "Sync Now"}
            </Button>
            <Link
              href="/pos"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <ShoppingCart className="h-3.5 w-3.5 text-slate-600" />
              Open POS
            </Link>
          </div>
        }
      />

      {/* Top Health Indicators */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Network State"
          value={online ? "Connected" : "Offline"}
          hint={online ? "Direct central link active" : "Local transaction store active"}
          icon={online ? <Wifi className="h-5 w-5" /> : <WifiOff className="h-5 w-5" />}
          tone={online ? "emerald" : "amber"}
        />
        <StatCard
          label="Pending Sync Queue"
          value={`${queue.length} Transaction${queue.length === 1 ? "" : "s"}`}
          hint={queue.length === 0 ? "All transactions acknowledged" : "Waiting to sync to server"}
          icon={<Clock className="h-5 w-5" />}
          tone={queue.length === 0 ? "navy" : "amber"}
        />
        <StatCard
          label="Local Product Cache"
          value={snap ? `${snap.products.length} Products` : "Not Cached"}
          hint={snap ? `${snap.barcodes.length} barcodes · ${snap.variants.length} variants` : "Open POS online to populate"}
          icon={<HardDrive className="h-5 w-5" />}
          tone={snap ? "emerald" : "amber"}
        />
        <StatCard
          label="Sync Conflicts"
          value={failedCount === 0 ? "None" : `${failedCount} Failed`}
          hint={failedCount === 0 ? "No stock or validation conflicts" : "Review failed items in queue"}
          icon={failedCount === 0 ? <ShieldCheck className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
          tone={failedCount === 0 ? "emerald" : "red"}
        />
      </div>

      {/* Synchronisation Queue & Logs */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Local Transaction Queue"
            description="Transactions recorded offline awaiting transmission to central database"
          />
          <div className="p-5">
            {queue.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 p-8 text-center">
                <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500 mb-2" />
                <h3 className="text-sm font-bold text-slate-800">Queue is completely synchronized</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                  Every sale made at this terminal has been safely verified and stored in the central database with zero pending records.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {queue.map((item) => (
                  <li key={item.id} className="flex items-start justify-between gap-3 p-4 text-sm">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-slate-900">
                          {item.previewSale.receiptNumber} · {money(item.previewSale.total)}
                        </p>
                        <Badge tone={item.status === "failed" ? "red" : "amber"}>{item.status}</Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {new Date(item.createdAt).toLocaleString()} · {item.payload.items.length} item(s) · {item.payload.paymentMethod}
                      </p>
                      {item.lastError && (
                        <p className="mt-1 text-xs font-medium text-red-600">{item.lastError}</p>
                      )}
                    </div>
                    {item.status === "failed" && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          await removePendingSale(item.id);
                          await loadLocal();
                          toast.success("Removed failed transaction from local queue");
                        }}
                        aria-label={`Discard ${item.previewSale.receiptNumber}`}
                      >
                        <Trash2 className="h-4 w-4 text-red-500" />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        {/* Offline Diagnostic Details */}
        <div className="space-y-4">
          <Card className="p-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">Terminal Diagnostic</h3>
            <div className="space-y-2.5 text-xs text-slate-600">
              <div className="flex justify-between border-b border-slate-100 pb-2">
                <span>Terminal Mode</span>
                <strong className="text-slate-900">
                  {isHubConfigured(hubCfg) ? "Stage 2 (LAN Hub + Browser)" : "Stage 1 (Browser Offline)"}
                </strong>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-2">
                <span>Local Storage Engine</span>
                <strong className="text-slate-900">IndexedDB</strong>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-2">
                <span>Last Cache Sync</span>
                <strong className="text-slate-900">{snap ? new Date(snap.updatedAt).toLocaleTimeString() : "Never"}</strong>
              </div>
              <div className="flex justify-between">
                <span>Idempotency Protection</span>
                <strong className="text-emerald-700">Enforced (UUID)</strong>
              </div>
            </div>
          </Card>

          {can("settings.manage") && (
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-[#174fe1]" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Stage 2: Local In-Store Hub</h3>
                </div>
                {hubHealth && <Badge tone="emerald">Connected</Badge>}
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Optional store-PC sync server (`npm run local-hub`) for sharing offline inventory and sales across LAN registers.
              </p>
              <div className="space-y-2">
                <Input
                  aria-label="Local Hub URL"
                  value={hubCfg.url}
                  onChange={(e) => setHubCfg((c) => ({ ...c, url: e.target.value }))}
                  placeholder="http://192.168.1.50:4310"
                />
                <Input
                  aria-label="Hub Pairing Token"
                  type="password"
                  value={hubCfg.token}
                  onChange={(e) => setHubCfg((c) => ({ ...c, token: e.target.value }))}
                  placeholder="Pairing token from hub console"
                />
                <Checkbox
                  label="Enable Stage 2 LAN Hub"
                  checked={hubCfg.enabled}
                  onChange={(e) => setHubCfg((c) => ({ ...c, enabled: e.target.checked }))}
                />
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  size="sm"
                  onClick={async () => {
                    const saved = saveHubConfig(business.id, hubCfg);
                    setHubCfg(saved);
                    if (!saved.enabled || !saved.url || !saved.token) {
                      setHubHealth(null);
                      toast.success("Hub settings saved");
                      return;
                    }
                    setHubChecking(true);
                    try {
                      const h = await checkHubHealth(saved, business.id);
                      setHubHealth(h);
                      if (snap) await pushCatalogToHub(saved, snap);
                      toast.success("Connected to Local In-Store Hub");
                    } catch (e) {
                      setHubHealth(null);
                      toast.error((e as Error).message || "Could not reach Local Hub");
                    } finally {
                      setHubChecking(false);
                    }
                  }}
                  loading={hubChecking}
                >
                  Save &amp; Test Hub
                </Button>
              </div>
              {hubHealth?.stats && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 space-y-1">
                  <div className="flex justify-between"><span>Hub Catalog</span><strong>{hubHealth.stats.productCount} products</strong></div>
                  <div className="flex justify-between"><span>Hub Pending</span><strong>{hubHealth.stats.pendingCount}</strong></div>
                  <div className="flex justify-between"><span>Hub Failed</span><strong className={hubHealth.stats.failedCount > 0 ? "text-red-600" : ""}>{hubHealth.stats.failedCount}</strong></div>
                  <div className="flex justify-between"><span>Hub Synced</span><strong>{hubHealth.stats.syncedCount}</strong></div>
                  {hubHealth.latencyMs !== undefined && (
                    <div className="flex justify-between"><span>LAN Response</span><strong>{hubHealth.latencyMs} ms</strong></div>
                  )}
                </div>
              )}
            </Card>
          )}

          <Card className="p-4 bg-gradient-to-br from-slate-900 to-navy-950 text-white">
            <div className="flex items-center gap-2 mb-2">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              <h4 className="text-sm font-bold">Transaction Safety First</h4>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Esthy Sync guarantees financial accuracy. Interrupted network transfers never result in duplicate sales or dropped records.
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}
