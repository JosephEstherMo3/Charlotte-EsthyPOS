"use client";

import Link from "next/link";
import { useState } from "react";
import {
  AlertTriangle,
  DollarSign,
  Package,
  Receipt,
  ShoppingCart,
  TrendingUp,
  Sparkles,
  RefreshCw,
  ShieldCheck,
  Users,
  ArrowRight,
  Zap,
  CheckCircle2,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import { BucketToggle, TrendChart, type Bucket, type SeriesPoint, type Summary } from "@/components/charts";
import { defaultRange, RangePicker, type DateRange } from "@/components/range-picker";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, Skeleton, StatCard } from "@/components/ui";
import { qs, useApi, useOnline } from "@/lib/client";
import { STATUS_LABELS } from "@/lib/receipt";

interface Dash {
  range: { from: string; to: string; bucket: Bucket; today: string };
  today: Summary;
  summary: Summary;
  series: SeriesPoint[];
  topProducts: { productId: string | null; name: string; units: number; revenue: number }[];
  recent: { id: string; receiptNumber: string; createdAt: string; total: string; status: string; paymentMethod: string; cashierName: string | null; customerName: string | null }[];
  lowStock: { count: number; items: { id: string; name: string; stockQty: number; threshold: number }[] };
  hasSales: boolean;
  scope: "own" | "business";
}

export default function DashboardPage() {
  const app = useApp();
  const online = useOnline();
  const [range, setRange] = useState<DateRange>(() => defaultRange(app.settings.timezone, 7));
  const [bucket, setBucket] = useState<Bucket>("day");
  const { data, error, loading, reload } = useApi<Dash>(`/api/dashboard${qs({ from: range.from, to: range.to, bucket })}`);

  if (error && !data) return <ErrorState message={error} onRetry={reload} />;

  const own = data?.scope === "own" || app.role === "cashier";
  const isCashier = app.role === "cashier";
  const isManager = app.role === "manager";
  const isOwner = app.role === "owner";

  return (
    <div className="space-y-6">
      <PageHeader
        title={isCashier ? "Cashier Register Hub" : isManager ? "Store Operations Hub" : "Executive Dashboard"}
        description={
          isCashier
            ? `Active shift for ${app.user.fullName} at ${app.business.name}`
            : isManager
            ? `Daily operations, inventory health and shift logs for ${app.business.name}`
            : `Comprehensive financial performance and business intelligence for ${app.business.name}`
        }
        actions={
          <div className="flex items-center gap-2">
            {!isCashier && <RangePicker value={range} onChange={setRange} />}
            <Link
              href="/pos"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 transition-colors"
            >
              <ShoppingCart className="h-4 w-4" />
              New Sale
            </Link>
          </div>
        }
      />

      {/* ROLE-SPECIFIC HERO BANNER */}
      {isCashier && (
        <div className="rounded-2xl bg-gradient-to-r from-navy-900 via-blue-900 to-indigo-900 p-6 text-white shadow-lg">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-xs font-semibold text-emerald-400 ring-1 ring-emerald-500/30 mb-2">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Register Active & Ready
              </div>
              <h2 className="text-xl font-bold tracking-tight">Ready for checkout, {app.user.fullName.split(" ")[0]}?</h2>
              <p className="mt-1 text-xs text-blue-200/90 max-w-md">
                Fast barcode scanning, instant search, cash/card/transfer recording, and offline sync protection are active.
              </p>
            </div>
            <Link
              href="/pos"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-6 text-sm font-bold text-navy-950 shadow-md hover:bg-emerald-400 transition-all shrink-0"
            >
              <Zap className="h-4 w-4 fill-current" />
              Open POS Checkout
            </Link>
          </div>
        </div>
      )}

      {isManager && (
        <div className="rounded-2xl border border-blue-200 bg-gradient-to-r from-blue-50/80 to-indigo-50/50 p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-blue-700" />
                <h3 className="text-sm font-bold text-slate-900">Manager Shift Control</h3>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Monitor stock levels, review staff shift settlements, and execute approved restock adjustments.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Link href="/products?filter=low" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                Low Stock ({data?.lowStock.count ?? 0})
              </Link>
              <Link href="/intelligence" className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                <Sparkles className="h-3.5 w-3.5" />
                AI Alerts
              </Link>
            </div>
          </div>
        </div>
      )}

      {isOwner && (
        <div className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-950 via-navy-900 to-slate-900 p-5 text-white shadow-md">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-tr from-indigo-500 to-emerald-400 text-white shadow-xs">
                <Sparkles className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold">Esthy Daily Brief — Executive Summary</h3>
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-400">LIVE</span>
                </div>
                <p className="text-xs text-blue-100/80 mt-1 max-w-xl">
                  Retail operations are performing steadily. Use Esthy Intelligence to model future sales velocity, restock proposals, and customer retention.
                </p>
              </div>
            </div>
            <Link
              href="/intelligence"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors shrink-0"
            >
              Open AI Workspace <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      )}

      {!data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label={isCashier ? "Your sales today" : "Today's revenue"}
              value={app.money(data.today.net)}
              hint="Net of refunds"
              icon={<DollarSign className="h-5 w-5" />}
              tone="emerald"
            />
            <StatCard
              label={isCashier ? "Your transactions" : "Transactions today"}
              value={data.today.transactions}
              hint={data.today.refundCount > 0 ? `${data.today.refundCount} refund${data.today.refundCount === 1 ? "" : "s"} today` : "Completed sales"}
              icon={<Receipt className="h-5 w-5" />}
            />
            <StatCard
              label="Average transaction"
              value={app.money(data.today.average)}
              hint="Today"
              icon={<TrendingUp className="h-5 w-5" />}
            />
            <Link href="/products?filter=low" className="block rounded-2xl focus-visible:outline-offset-4">
              <StatCard
                label="Low-stock products"
                value={data.lowStock.count}
                hint={data.lowStock.count > 0 ? "Needs restocking" : "All stocked"}
                icon={<AlertTriangle className="h-5 w-5" />}
                tone={data.lowStock.count > 0 ? "amber" : "navy"}
              />
            </Link>
          </div>

          {!data.hasSales ? (
            <Card className="mt-6">
              <EmptyState
                icon={<ShoppingCart className="h-6 w-6" />}
                title="No sales recorded yet"
                description="Your dashboard will fill with real revenue, best sellers and trends as soon as you complete your first sale."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {app.can("pos.sell") && (
                      <Link href="/pos" className="inline-flex h-10 items-center rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 shadow-sm transition-all">
                        Make your first sale
                      </Link>
                    )}
                    {app.can("products.manage") && (
                      <Link href="/products" className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50">
                        Add products
                      </Link>
                    )}
                  </div>
                }
              />
            </Card>
          ) : (
            <>
              {/* Hide extensive trend charts from cashier to keep checkout focused */}
              {!isCashier && (
                <Card className="mt-6">
                  <CardHeader title="Revenue trend" description={`${range.from} → ${range.to}`} action={<BucketToggle value={bucket} onChange={setBucket} />} />
                  <div className="grid gap-4 p-5 lg:grid-cols-[1fr_220px]">
                    <TrendChart data={data.series} metric="net" bucket={bucket} />
                    <dl className="tabular grid grid-cols-2 gap-3 text-sm lg:grid-cols-1 lg:content-start">
                      {[
                        ["Net revenue", app.money(data.summary.net)],
                        ["Gross sales", app.money(data.summary.gross)],
                        ["Refunds", app.money(data.summary.refunds)],
                        ["Transactions", String(data.summary.transactions)],
                        ["Average sale", app.money(data.summary.average)],
                        ["Discounts given", app.money(data.summary.discounts)],
                      ].map(([k, v]) => (
                        <div key={k} className="rounded-xl bg-slate-50 px-3.5 py-2.5 border border-slate-100">
                          <dt className="text-xs text-slate-500 font-medium">{k}</dt>
                          <dd className="font-bold text-slate-900 mt-0.5">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </Card>
              )}

              <div className="mt-6 grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Best-selling products" description="By units sold in the selected range" />
                  {data.topProducts.length === 0 ? (
                    <EmptyState title="No product sales in this range" />
                  ) : (
                    <ol className="divide-y divide-slate-100">
                      {data.topProducts.map((p, i) => (
                        <li key={`${p.productId}-${p.name}`} className="flex items-center gap-3 px-5 py-3">
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-navy-50 text-xs font-semibold text-navy-700">{i + 1}</span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{p.name}</span>
                          <span className="tabular text-sm text-slate-500">{p.units} sold</span>
                          <span className="tabular w-24 text-right text-sm font-semibold text-slate-900">{app.money(p.revenue)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </Card>

                <Card>
                  <CardHeader
                    title={isCashier ? "Your recent sales" : "Recent transactions"}
                    action={<Link href="/sales" className="text-sm font-semibold text-indigo-700 hover:text-indigo-900 transition-colors">View all →</Link>}
                  />
                  <ul className="divide-y divide-slate-100">
                    {data.recent.map((s) => (
                      <li key={s.id}>
                        <Link href={`/sales/${s.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50 transition-colors">
                          <div className="min-w-0 flex-1">
                            <p className="tabular text-sm font-semibold text-slate-900">{s.receiptNumber}</p>
                            <p className="truncate text-xs text-slate-500">{app.dateTime(s.createdAt)}{s.customerName ? ` · ${s.customerName}` : ""}</p>
                          </div>
                          {s.status !== "completed" && <Badge tone={s.status === "partially_refunded" ? "amber" : "red"}>{STATUS_LABELS[s.status]}</Badge>}
                          <span className="tabular text-sm font-bold text-slate-900">{app.money(s.total)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>
            </>
          )}

          {data.lowStock.count > 0 && (
            <Card className="mt-6">
              <CardHeader
                title="Low stock alerts"
                description="Products at or below their alert threshold"
                action={<Link href="/products?filter=low" className="text-sm font-semibold text-indigo-700 hover:text-indigo-900 transition-colors">Manage inventory →</Link>}
              />
              <ul className="divide-y divide-slate-100">
                {data.lowStock.items.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 px-5 py-3">
                    <Package className="h-4 w-4 text-amber-600" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{p.name}</span>
                    <Badge tone={p.stockQty <= 0 ? "red" : "amber"}>{p.stockQty <= 0 ? "Out of stock" : `${p.stockQty} left`}</Badge>
                    <span className="hidden text-xs text-slate-500 sm:inline">alert threshold: {p.threshold}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
