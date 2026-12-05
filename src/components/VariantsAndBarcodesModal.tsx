"use client";

import { useState, type FormEvent } from "react";
import { Layers, Plus, ScanBarcode, Tag, Trash2 } from "lucide-react";
import { useApp } from "@/components/app-context";
import { Alert, Badge, Button, Modal, SelectField, Skeleton, TextField, useToast } from "@/components/ui";
import { ApiError, apiFetch, useApi } from "@/lib/client";

interface Variant {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  price: string;
  costPrice: string | null;
  stockQty: number;
  unitConversionFactor: number;
  isActive: boolean;
}

interface BarcodeRecord {
  id: string;
  productId: string;
  variantId: string | null;
  barcode: string;
  type: "manufacturer" | "shop_generated" | "replacement" | "carton";
  isPrimary: boolean;
  unitCount: number;
  notes: string | null;
}

interface AliasRecord {
  id: string;
  productId: string;
  aliasName: string;
}

interface Props {
  product: { id: string; name: string; price: string };
  canManage: boolean;
  canSeeCost: boolean;
  onClose: () => void;
}

export function VariantsAndBarcodesModal({ product, canManage, canSeeCost, onClose }: Props) {
  const app = useApp();
  const toast = useToast();

  const variantsApi = useApi<{ variants: Variant[] }>(`/api/variants?productId=${product.id}`);
  const barcodesApi = useApi<{ barcodes: BarcodeRecord[] }>(`/api/barcodes?productId=${product.id}`);
  const aliasesApi = useApi<{ aliases: AliasRecord[] }>(`/api/aliases?productId=${product.id}`);

  const [aName, setAName] = useState("");
  const [aBusy, setABusy] = useState(false);
  const [aErr, setAErr] = useState("");

  const [vName, setVName] = useState("");
  const [vSku, setVSku] = useState("");
  const [vPrice, setVPrice] = useState(product.price);
  const [vCost, setVCost] = useState("0");
  const [vStock, setVStock] = useState("0");
  const [vBusy, setVBusy] = useState(false);
  const [vErr, setVErr] = useState("");

  const [bCode, setBCode] = useState("");
  const [bType, setBType] = useState<BarcodeRecord["type"]>("manufacturer");
  const [bVariantId, setBVariantId] = useState("");
  const [bUnitCount, setBUnitCount] = useState("1");
  const [bBusy, setBBusy] = useState(false);
  const [bErr, setBErr] = useState("");

  const variants = variantsApi.data?.variants ?? [];
  const barcodes = barcodesApi.data?.barcodes ?? [];
  const aliases = aliasesApi.data?.aliases ?? [];
  const variantNameById = new Map(variants.map((v) => [v.id, v.name]));

  async function createVariant(e: FormEvent) {
    e.preventDefault();
    if (!vName.trim()) {
      setVErr("Variant name is required.");
      return;
    }
    setVBusy(true);
    setVErr("");
    try {
      await apiFetch("/api/variants", {
        method: "POST",
        body: {
          productId: product.id,
          name: vName.trim(),
          sku: vSku.trim() || null,
          price: Number(vPrice) || 0,
          costPrice: canSeeCost ? Number(vCost) || 0 : 0,
          stockQty: Math.max(0, Math.floor(Number(vStock) || 0)),
        },
      });
      setVName("");
      setVSku("");
      setVStock("0");
      variantsApi.reload();
      toast.success("Variant added");
    } catch (err) {
      setVErr((err as ApiError).message);
    } finally {
      setVBusy(false);
    }
  }

  async function deleteVariant(id: string) {
    try {
      await apiFetch(`/api/variants?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      variantsApi.reload();
      barcodesApi.reload();
      toast.success("Variant removed");
    } catch (err) {
      toast.error((err as ApiError).message);
    }
  }

  async function createBarcode(e: FormEvent) {
    e.preventDefault();
    if (!bCode.trim()) {
      setBErr("Barcode value is required.");
      return;
    }
    setBBusy(true);
    setBErr("");
    try {
      await apiFetch("/api/barcodes", {
        method: "POST",
        body: {
          productId: product.id,
          variantId: bVariantId || null,
          barcode: bCode.trim(),
          type: bType,
          unitCount: Math.max(1, Math.floor(Number(bUnitCount) || 1)),
        },
      });
      setBCode("");
      setBUnitCount("1");
      barcodesApi.reload();
      toast.success("Barcode registered");
    } catch (err) {
      setBErr((err as ApiError).message);
    } finally {
      setBBusy(false);
    }
  }

  async function deleteBarcode(id: string) {
    try {
      await apiFetch(`/api/barcodes?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      barcodesApi.reload();
      toast.success("Barcode removed");
    } catch (err) {
      toast.error((err as ApiError).message);
    }
  }

  function generateShopBarcode() {
    const rand = Math.floor(100000 + Math.random() * 900000);
    setBCode(`EST-${rand}`);
    setBType("shop_generated");
  }

  async function createAlias(e: FormEvent) {
    e.preventDefault();
    if (!aName.trim()) {
      setAErr("Alias name is required.");
      return;
    }
    setABusy(true);
    setAErr("");
    try {
      await apiFetch("/api/aliases", {
        method: "POST",
        body: { productId: product.id, aliasName: aName.trim() },
      });
      setAName("");
      aliasesApi.reload();
      toast.success("Alias added");
    } catch (err) {
      setAErr((err as ApiError).message);
    } finally {
      setABusy(false);
    }
  }

  async function deleteAlias(id: string) {
    try {
      await apiFetch(`/api/aliases?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      aliasesApi.reload();
      toast.success("Alias removed");
    } catch (err) {
      toast.error((err as ApiError).message);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Variants & Barcodes — ${product.name}`}
      size="lg"
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      <div className="space-y-6">
        {/* Variants */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-navy-700" aria-hidden />
            <h3 className="text-sm font-semibold text-slate-900">Product Variants</h3>
            <Badge tone="navy">{variants.length}</Badge>
          </div>

          {!variantsApi.data ? (
            <Skeleton className="h-16" />
          ) : variants.length === 0 ? (
            <p className="text-xs text-slate-500">No variants configured. Add sizes, packs, or flavours below.</p>
          ) : (
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {variants.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">{v.name}</p>
                    <p className="text-xs text-slate-500">
                      {v.sku ? `SKU: ${v.sku} · ` : ""}
                      {app.money(v.price)} · Stock: {v.stockQty}
                    </p>
                  </div>
                  {canManage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteVariant(v.id)}
                      aria-label={`Delete variant ${v.name}`}
                    >
                      <Trash2 className="h-4 w-4 text-red-500" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          {canManage && (
            <form onSubmit={createVariant} className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-5">
              {vErr && <div className="sm:col-span-5"><Alert tone="error">{vErr}</Alert></div>}
              <TextField className="sm:col-span-2" label="Variant name" placeholder="e.g. 500ml / Pack of 6" value={vName} onChange={(e) => setVName(e.target.value)} />
              <TextField label="SKU" placeholder="Optional" value={vSku} onChange={(e) => setVSku(e.target.value)} />
              <TextField label="Price" type="number" min="0" step="0.01" value={vPrice} onChange={(e) => setVPrice(e.target.value)} />
              <TextField label="Stock" type="number" min="0" step="1" value={vStock} onChange={(e) => setVStock(e.target.value)} />
              {canSeeCost && (
                <TextField label="Cost price" type="number" min="0" step="0.01" value={vCost} onChange={(e) => setVCost(e.target.value)} />
              )}
              <div className="sm:col-span-5 flex justify-end">
                <Button type="submit" size="sm" loading={vBusy}>
                  <Plus className="h-4 w-4" /> Add variant
                </Button>
              </div>
            </form>
          )}
        </section>

        {/* Barcodes */}
        <section className="space-y-3 border-t border-slate-200 pt-5">
          <div className="flex items-center gap-2">
            <ScanBarcode className="h-4 w-4 text-navy-700" aria-hidden />
            <h3 className="text-sm font-semibold text-slate-900">Registered Barcodes</h3>
            <Badge tone="navy">{barcodes.length}</Badge>
          </div>

          {!barcodesApi.data ? (
            <Skeleton className="h-16" />
          ) : barcodes.length === 0 ? (
            <p className="text-xs text-slate-500">No extra barcodes registered yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {barcodes.map((b) => (
                <div key={b.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-medium text-slate-900">{b.barcode}</p>
                    <p className="text-xs text-slate-500">
                      {b.type.replace("_", " ")}
                      {b.variantId ? ` · Variant: ${variantNameById.get(b.variantId) ?? "Linked"}` : " · Base product"}
                      {b.unitCount > 1 ? ` · ${b.unitCount} units` : ""}
                    </p>
                  </div>
                  {canManage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteBarcode(b.id)}
                      aria-label={`Remove barcode ${b.barcode}`}
                    >
                      <Trash2 className="h-4 w-4 text-red-500" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          {canManage && (
            <form onSubmit={createBarcode} className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-4">
              {bErr && <div className="sm:col-span-4"><Alert tone="error">{bErr}</Alert></div>}
              <TextField className="sm:col-span-2" label="Barcode" placeholder="Scan or type barcode" value={bCode} onChange={(e) => setBCode(e.target.value)} />
              <SelectField label="Type" value={bType} onChange={(e) => setBType(e.target.value as BarcodeRecord["type"])}>
                <option value="manufacturer">Manufacturer</option>
                <option value="shop_generated">Shop generated</option>
                <option value="replacement">Replacement</option>
                <option value="carton">Carton</option>
              </SelectField>
              <SelectField label="Variant (optional)" value={bVariantId} onChange={(e) => setBVariantId(e.target.value)}>
                <option value="">Base product</option>
                {variants.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </SelectField>
              <TextField label="Units per scan" type="number" min="1" step="1" value={bUnitCount} onChange={(e) => setBUnitCount(e.target.value)} />
              <div className="sm:col-span-3 flex items-end justify-end gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={generateShopBarcode}>
                  Generate shop barcode
                </Button>
                <Button type="submit" size="sm" loading={bBusy}>
                  <Plus className="h-4 w-4" /> Register barcode
                </Button>
              </div>
            </form>
          )}
        </section>

        {/* Aliases */}
        <section className="space-y-3 border-t border-slate-200 pt-5">
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4 text-navy-700" aria-hidden />
            <h3 className="text-sm font-semibold text-slate-900">Alternative Names (Aliases)</h3>
            <Badge tone="navy">{aliases.length}</Badge>
          </div>

          {!aliasesApi.data ? (
            <Skeleton className="h-12" />
          ) : aliases.length === 0 ? (
            <p className="text-xs text-slate-500">No alternative names registered. Cashiers can search by any alias added here.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {aliases.map((a) => (
                <span
                  key={a.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-800"
                >
                  {a.aliasName}
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => deleteAlias(a.id)}
                      aria-label={`Remove alias ${a.aliasName}`}
                      className="text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          {canManage && (
            <form onSubmit={createAlias} className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:flex-row sm:items-end">
              {aErr && <div className="w-full"><Alert tone="error">{aErr}</Alert></div>}
              <TextField className="flex-1" label="New alias name" placeholder="e.g. Eva Water 500" value={aName} onChange={(e) => setAName(e.target.value)} />
              <Button type="submit" size="sm" loading={aBusy}>
                <Plus className="h-4 w-4" /> Add alias
              </Button>
            </form>
          )}
        </section>
      </div>
    </Modal>
  );
}
