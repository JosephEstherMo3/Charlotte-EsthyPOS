"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Sparkles,
  TrendingUp,
  AlertTriangle,
  Package,
  Calendar,
  ShieldCheck,
  BrainCircuit,
  Lightbulb,
  Send,
  Bot,
  User,
  Zap,
  ScanBarcode,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import { ProductIntelligencePanel } from "@/components/product-intelligence-panel";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  StatCard,
} from "@/components/ui";
import { apiFetch, useApi } from "@/lib/client";

type IntelligenceTab = "ask" | "products" | "predict" | "watch" | "brief" | "action";

interface IntelligenceOverview {
  today: string;
  todaySummary: { transactions: number; net: number; gross: number; refunds: number };
  periodSummary: { transactions: number; net: number; gross: number; refunds: number };
  topProducts: { productId: string | null; name: string; units: number; revenue: number }[];
  lowStock: { count: number; items: { id: string; name: string; stockQty: number; threshold: number }[] };
  predictions: {
    productId: string;
    name: string;
    sku: string | null;
    stockQty: number;
    sold14d: number;
    dailyVelocity: number;
    daysUntilStockout: number | null;
    recommendedReorderQty: number;
  }[];
  unknownBarcodes: { barcode: string; scanCount: number; lastScannedAt: string }[];
}

export default function IntelligencePage() {
  const { business, money } = useApp();
  const [activeTab, setActiveTab] = useState<IntelligenceTab>("ask");
  const [query, setQuery] = useState("");
  const [asking, setAsking] = useState(false);

  const intel = useApi<IntelligenceOverview>("/api/intelligence");

  const [chatLog, setChatLog] = useState<{ id: string; sender: "user" | "esthy"; text: string; time: string }[]>([
    {
      id: "1",
      sender: "esthy",
      text: `Welcome to Esthy Intelligence for ${business.name}. Every answer is computed directly from your live sales, inventory, and barcode scan records.`,
      time: "Now",
    },
  ]);

  async function handleSend(promptText?: string) {
    const q = (promptText || query).trim();
    if (!q || asking) return;

    setChatLog((prev) => [
      ...prev,
      { id: "u_" + Date.now(), sender: "user", text: q, time: "Just now" },
    ]);
    if (!promptText) setQuery("");
    setAsking(true);

    try {
      const history = chatLog.slice(-10).map((m) => ({ sender: m.sender, text: m.text }));
      const res = await apiFetch<{ answer: string }>("/api/intelligence", {
        method: "POST",
        body: { question: q, history },
      });
      setChatLog((prev) => [
        ...prev,
        { id: "b_" + Date.now(), sender: "esthy", text: res.answer, time: "Just now" },
      ]);
    } catch (e) {
      setChatLog((prev) => [
        ...prev,
        { id: "e_" + Date.now(), sender: "esthy", text: (e as Error).message || "Unable to analyze data right now.", time: "Just now" },
      ]);
    } finally {
      setAsking(false);
    }
  }

  const data = intel.data;
  const stockoutRiskCount = data?.predictions.filter((p) => p.daysUntilStockout !== null && p.daysUntilStockout <= 7).length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Esthy Intelligence"
        description="Unified retail AI engine: forecasting, operational monitoring, and decision assistance"
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="emerald">Verified SQL Grounding</Badge>
            <Link href="/pos" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50">
              <Zap className="h-3.5 w-3.5 text-blue-600" />
              Point of Sale
            </Link>
          </div>
        }
      />

      {/* Module Navigation Tabs */}
      <div className="border-b border-slate-200">
        <nav className="flex space-x-4 overflow-x-auto pb-1" aria-label="Intelligence sections">
          {[
            { id: "ask", label: "Ask Esthy", icon: Bot },
            { id: "products", label: "Product Intelligence", icon: Sparkles },
            { id: "predict", label: "Esthy Predict", icon: TrendingUp },
            { id: "watch", label: "Esthy Watch", icon: ShieldCheck },
            { id: "brief", label: "Daily Brief", icon: Calendar },
            { id: "action", label: "Action Centre", icon: Lightbulb },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as IntelligenceTab)}
                className={`flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-semibold transition-colors whitespace-nowrap ${
                  isActive
                    ? "border-indigo-600 text-indigo-700"
                    : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                }`}
              >
                <Icon className={`h-4 w-4 ${isActive ? "text-indigo-600" : "text-slate-400"}`} />
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      {intel.error && !data && <ErrorState message={intel.error} onRetry={intel.reload} />}

      {/* TAB 1: ASK ESTHY */}
      {activeTab === "ask" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2 flex flex-col h-[520px]">
            <CardHeader
              title="Conversational Business Intelligence"
              description="Ask questions about your revenue, sales velocity, or inventory"
            />
            <div className="flex-1 overflow-y-auto p-4 space-y-3.5 bg-slate-50/50">
              {chatLog.map((m) => (
                <div
                  key={m.id}
                  className={`flex gap-3 max-w-[85%] ${
                    m.sender === "user" ? "ml-auto flex-row-reverse" : "mr-auto"
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                      m.sender === "user"
                        ? "bg-navy-900 text-white"
                        : "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                    }`}
                  >
                    {m.sender === "user" ? <User className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                  </div>
                  <div
                    className={`rounded-2xl p-3 text-xs leading-relaxed shadow-xs ${
                      m.sender === "user"
                        ? "bg-navy-900 text-white rounded-tr-none"
                        : "bg-white text-slate-800 rounded-tl-none border border-slate-200"
                    }`}
                  >
                    <p>{m.text}</p>
                    <span className={`mt-1 block text-[10px] ${m.sender === "user" ? "text-slate-300" : "text-slate-400"}`}>
                      {m.time}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="border-t border-slate-200 p-3 bg-white flex items-end gap-2"
            >
              <textarea
                rows={2}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Ask about sales, stock alerts, or paste long product instructions (Shift+Enter for newline)..."
                className="flex-1 resize-none rounded-xl border border-slate-300 px-3.5 py-2 text-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
              />
              <Button type="submit" variant="primary" className="h-10" disabled={!query.trim() || asking} loading={asking}>
                <Send className="h-4 w-4 mr-1.5" />
                Ask
              </Button>
            </form>
          </Card>

          <div className="space-y-4">
            <Card className="p-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">Quick Prompts</h3>
              <div className="space-y-2">
                {[
                  "Which products are running low in stock?",
                  "What are my best-performing products?",
                  "How much did we sell today?",
                  "Are there any unknown barcode scans?",
                ].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void handleSend(prompt)}
                    className="w-full text-left rounded-xl border border-slate-200 bg-white p-2.5 text-xs font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/60 transition-colors"
                  >
                    &ldquo;{prompt}&rdquo;
                  </button>
                ))}
              </div>
            </Card>

            <Card className="p-4 bg-gradient-to-br from-indigo-900 to-navy-950 text-white">
              <div className="flex items-center gap-2 mb-2">
                <BrainCircuit className="h-5 w-5 text-indigo-400" />
                <h4 className="text-sm font-bold">Verifiable Data Guarantee</h4>
              </div>
              <p className="text-xs text-blue-100/90 leading-relaxed">
                Esthy-POS never invents financial figures. All calculations come from certified database aggregates with full role-based scoping.
              </p>
            </Card>
          </div>
        </div>
      )}

      {/* TAB 2: ESTHY AI PRODUCT INTELLIGENCE */}
      {activeTab === "products" && <ProductIntelligencePanel />}

      {/* TAB 2: ESTHY PREDICT */}
      {activeTab === "predict" && (
        !data ? <Skeleton className="h-64" /> : (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <StatCard label="Tracked Active SKUs" value={`${data.predictions.length}`} hint="With sales in last 14 days" icon={<TrendingUp className="h-5 w-5" />} tone="emerald" />
              <StatCard label="Stockout Risk (≤7d)" value={`${stockoutRiskCount} Items`} hint="Based on 14-day run-rate" icon={<AlertTriangle className="h-5 w-5" />} tone={stockoutRiskCount > 0 ? "amber" : "emerald"} />
              <StatCard label="Low-Stock Alerts" value={`${data.lowStock.count} Items`} hint="At or below threshold" icon={<Package className="h-5 w-5" />} tone="navy" />
            </div>

            <Card>
              <CardHeader
                title="Inventory Stockout Risk & Reorder Forecast"
                description="14-day sales velocity projections from completed sales"
              />
              <div className="p-5">
                {data.predictions.length === 0 ? (
                  <EmptyState icon={<TrendingUp className="h-6 w-6" />} title="No 14-day sales velocity yet" description="Complete sales at the POS to generate stockout forecasts." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase">
                          <th className="pb-3">Product Name</th>
                          <th className="pb-3">Current Stock</th>
                          <th className="pb-3">14d Sold</th>
                          <th className="pb-3">Daily Run-Rate</th>
                          <th className="pb-3">Days of Supply</th>
                          <th className="pb-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {data.predictions.map((p) => {
                          const risk = p.daysUntilStockout !== null && p.daysUntilStockout <= 7;
                          return (
                            <tr key={p.productId}>
                              <td className="py-3 font-semibold text-slate-800">{p.name}</td>
                              <td className="py-3 tabular">{p.stockQty}</td>
                              <td className="py-3 tabular">{p.sold14d}</td>
                              <td className="py-3 tabular">{p.dailyVelocity}/day</td>
                              <td className={`py-3 font-medium tabular ${risk ? "text-amber-600" : "text-emerald-600"}`}>
                                {p.daysUntilStockout === null ? "—" : `~${p.daysUntilStockout} days`}
                              </td>
                              <td className="py-3">
                                <Badge tone={risk ? "amber" : "emerald"}>{risk ? "Reorder Soon" : "Healthy"}</Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Card>
          </div>
        )
      )}

      {/* TAB 3: ESTHY WATCH */}
      {activeTab === "watch" && (
        !data ? <Skeleton className="h-64" /> : (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <StatCard label="Unknown Barcode Scans" value={`${data.unknownBarcodes.length}`} hint="Unmatched scans needing review" icon={<ScanBarcode className="h-5 w-5" />} tone={data.unknownBarcodes.length > 0 ? "amber" : "emerald"} />
              <StatCard label="Low-Stock Products" value={`${data.lowStock.count}`} hint="Products needing restock" icon={<AlertTriangle className="h-5 w-5" />} tone={data.lowStock.count > 0 ? "amber" : "emerald"} />
            </div>

            <Card>
              <CardHeader
                title="Unknown Barcode Scan Review"
                description="Barcodes scanned at POS that did not match any registered product"
              />
              <div className="p-5">
                {data.unknownBarcodes.length === 0 ? (
                  <EmptyState icon={<ScanBarcode className="h-6 w-6" />} title="No unknown barcode scans" description="All scanned barcodes have matched registered products." />
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {data.unknownBarcodes.map((u) => (
                      <li key={u.barcode} className="flex items-center justify-between gap-3 p-3.5 text-sm">
                        <div>
                          <p className="font-mono font-semibold text-slate-900">{u.barcode}</p>
                          <p className="text-xs text-slate-500">
                            Scanned {u.scanCount} time{u.scanCount === 1 ? "" : "s"} · Last: {new Date(u.lastScannedAt).toLocaleString()}
                          </p>
                        </div>
                        <Link href="/products" className="inline-flex h-8 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800 hover:bg-slate-50">
                          Assign in Products
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          </div>
        )
      )}

      {/* TAB 4: DAILY BRIEF */}
      {activeTab === "brief" && (
        !data ? <Skeleton className="h-64" /> : (
          <Card>
            <CardHeader
              title="Esthy Daily Brief"
              description={`Live summary for ${data.today}`}
            />
            <div className="p-5 space-y-4 max-w-3xl">
              <div className="rounded-2xl border border-indigo-100 bg-indigo-50/50 p-5">
                <div className="flex items-center gap-2 text-indigo-900 font-bold text-sm mb-2">
                  <Sparkles className="h-4 w-4 text-indigo-600" />
                  Executive Summary — {business.name}
                </div>
                <p className="text-xs text-indigo-950/90 leading-relaxed mb-4">
                  Today you have recorded <strong>{data.todaySummary.transactions}</strong> completed sale(s) totaling{" "}
                  <strong>{money(data.todaySummary.net)}</strong>. Over the last 14 days, net sales are{" "}
                  <strong>{money(data.periodSummary.net)}</strong> across {data.periodSummary.transactions} sale(s).
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-left">
                  <div className="bg-white p-2.5 rounded-xl border border-indigo-100 shadow-2xs">
                    <span className="text-[10px] text-slate-500 uppercase tracking-wider block">Today Sales</span>
                    <strong className="text-xs text-slate-800">{money(data.todaySummary.net)}</strong>
                  </div>
                  <div className="bg-white p-2.5 rounded-xl border border-indigo-100 shadow-2xs">
                    <span className="text-[10px] text-slate-500 uppercase tracking-wider block">14d Revenue</span>
                    <strong className="text-xs text-emerald-700">{money(data.periodSummary.net)}</strong>
                  </div>
                  <div className="bg-white p-2.5 rounded-xl border border-indigo-100 shadow-2xs">
                    <span className="text-[10px] text-slate-500 uppercase tracking-wider block">Top Product</span>
                    <strong className="text-xs text-slate-800 truncate block">{data.topProducts[0]?.name ?? "—"}</strong>
                  </div>
                  <div className="bg-white p-2.5 rounded-xl border border-indigo-100 shadow-2xs">
                    <span className="text-[10px] text-slate-500 uppercase tracking-wider block">Low Stock</span>
                    <strong className="text-xs text-amber-700">{data.lowStock.count} items</strong>
                  </div>
                </div>
              </div>
            </div>
          </Card>
        )
      )}

      {/* TAB 5: ACTION CENTRE */}
      {activeTab === "action" && (
        !data ? <Skeleton className="h-64" /> : (
          <Card>
            <CardHeader
              title="Esthy Action Centre"
              description="Data-driven proposals requiring authorized human confirmation"
            />
            <div className="p-5 space-y-4">
              {data.predictions.filter((p) => p.recommendedReorderQty > 0).length === 0 && data.unknownBarcodes.length === 0 ? (
                <EmptyState icon={<Lightbulb className="h-6 w-6" />} title="No pending actions" description="Stock levels and barcode mappings look healthy." />
              ) : (
                <>
                  {data.predictions
                    .filter((p) => p.recommendedReorderQty > 0)
                    .slice(0, 5)
                    .map((p) => (
                      <div key={p.productId} className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                        <div className="flex items-start gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                            <Package className="h-5 w-5" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="text-sm font-bold text-slate-800">Restock Proposal: {p.name}</h4>
                              <Badge tone="amber">+{p.recommendedReorderQty} units</Badge>
                            </div>
                            <p className="text-xs text-slate-500 mt-1">
                              Current stock: {p.stockQty} · 14d velocity: {p.dailyVelocity}/day
                              {p.daysUntilStockout !== null ? ` (~${p.daysUntilStockout} days left)` : ""}.
                            </p>
                          </div>
                        </div>
                        <Link href="/products" className="inline-flex h-8 items-center rounded-lg bg-navy-900 px-3 text-xs font-medium text-white hover:bg-navy-800 shrink-0">
                          Adjust Stock
                        </Link>
                      </div>
                    ))}
                </>
              )}
            </div>
          </Card>
        )
      )}
    </div>
  );
}
