"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  FolderArchive,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import { Alert, Badge, Button, Card, CardHeader, Input, useToast } from "@/components/ui";
import { apiFetch } from "@/lib/client";
import type { StagedProductDraft } from "@/lib/services/product-intelligence";

interface ApproveResult {
  insertedCount: number;
  failedCount: number;
  inserted: { id: string; name: string }[];
  failures: { name: string; error: string }[];
}

export function ProductIntelligencePanel() {
  const { can } = useApp();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const [prompt, setPrompt] = useState("Generate 50 supermarket products across different categories");
  const [generating, setGenerating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState("");
  const [metaNote, setMetaNote] = useState("");
  const [staged, setStaged] = useState<StagedProductDraft[]>([]);
  const [approveResult, setApproveResult] = useState<ApproveResult | null>(null);

  const canManage = can("products.manage");

  async function handleGenerate(customPrompt?: string) {
    const text = (customPrompt ?? prompt).trim();
    if (!text || generating) return;
    setGenerating(true);
    setError("");
    setApproveResult(null);
    setMetaNote("");
    try {
      const res = await apiFetch<{ products: StagedProductDraft[]; source: string }>("/api/intelligence/products", {
        method: "POST",
        body: { prompt: text },
      });
      setStaged(res.products);
      setMetaNote(
        `Prepared ${res.products.length} staged product(s) (${res.source === "ai" ? "AI generated" : "Structured retail generator"}). Review and approve below before saving.`,
      );
      toast.success(`Generated ${res.products.length} products for review`);
    } catch (e) {
      const msg = (e as Error).message || "Failed to generate products.";
      setError(msg);
      toast.error(msg);
    } finally {
      setGenerating(false);
    }
  }

  async function handleFileUpload(file: File | undefined) {
    if (!file || uploading) return;
    setUploading(true);
    setError("");
    setApproveResult(null);
    setMetaNote("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/intelligence/products", {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || "Failed to process uploaded file.");
      }
      const out = data as {
        products: StagedProductDraft[];
        extractedFiles?: string[];
        matchedImages?: number;
        unmatchedImages?: string[];
      };
      setStaged(out.products);
      const parts = [`Extracted ${out.products.length} product(s) from ${file.name}.`];
      if (out.matchedImages) parts.push(`${out.matchedImages} image(s) matched.`);
      if (out.unmatchedImages && out.unmatchedImages.length > 0) {
        parts.push(`${out.unmatchedImages.length} unmatched image(s) skipped.`);
      }
      setMetaNote(parts.join(" "));
      toast.success(`Loaded ${out.products.length} product(s) for review`);
    } catch (e) {
      const msg = (e as Error).message || "Upload failed.";
      setError(msg);
      toast.error(msg);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function updateRow(tempId: string, patch: Partial<StagedProductDraft>) {
    setStaged((prev) =>
      prev.map((row) => {
        if (row.tempId !== tempId) return row;
        const next = { ...row, ...patch };
        // Re-evaluate basic validation after inline edit
        const issues: string[] = [];
        if (!next.name.trim()) issues.push("Product name is required.");
        if (!Number.isFinite(next.price) || next.price < 0) issues.push("Price must be >= 0.");
        const validationStatus =
          issues.length > 0
            ? "error"
            : next.isDuplicate
            ? "error"
            : next.imageMatchConfidence === "uncertain" || next.price === 0
            ? "warning"
            : "valid";
        if (next.isDuplicate) issues.push("Duplicate detected — edit name/SKU/barcode or remove.");
        if (next.imageMatchConfidence === "uncertain") issues.push("Uncertain image match — verify.");
        return { ...next, issues, validationStatus };
      }),
    );
  }

  function removeRow(tempId: string) {
    setStaged((prev) => prev.filter((r) => r.tempId !== tempId));
  }

  function rejectAll() {
    setStaged([]);
    setMetaNote("");
    setApproveResult(null);
    setError("");
    toast.info("Staged import discarded — no database changes were made.");
  }

  async function approveAndSave() {
    const ready = staged.filter((r) => r.validationStatus !== "error" && r.name.trim());
    if (ready.length === 0 || approving) return;
    setApproving(true);
    setError("");
    try {
      const res = await apiFetch<ApproveResult>("/api/intelligence/products/approve", {
        method: "POST",
        body: {
          items: ready.map((r) => ({
            name: r.name.trim(),
            category: r.category.trim() || null,
            sku: r.sku.trim() || null,
            barcode: r.barcode.trim() || null,
            price: Number(r.price) || 0,
            costPrice: r.costPrice !== null ? Number(r.costPrice) : null,
            stockQty: r.stockQty !== null ? Math.max(0, Math.round(Number(r.stockQty))) : null,
            description: r.description.trim() || null,
            imageUrl: r.imageUrl || null,
          })),
        },
      });
      setApproveResult(res);
      if (res.insertedCount > 0) {
        toast.success(`Saved ${res.insertedCount} product(s) to catalogue`);
        const failedNames = new Set(res.failures.map((f) => f.name.toLowerCase()));
        setStaged((prev) => prev.filter((r) => failedNames.has(r.name.trim().toLowerCase())));
      }
      if (res.failedCount > 0) {
        toast.error(`${res.failedCount} product(s) could not be saved`);
      }
    } catch (e) {
      const msg = (e as Error).message || "Failed to save approved products.";
      setError(msg);
      toast.error(msg);
    } finally {
      setApproving(false);
    }
  }

  const validCount = staged.filter((s) => s.validationStatus === "valid").length;
  const warnCount = staged.filter((s) => s.validationStatus === "warning").length;
  const errCount = staged.filter((s) => s.validationStatus === "error").length;
  const approvableCount = staged.filter((s) => s.validationStatus !== "error" && s.name.trim()).length;

  if (!canManage) {
    return (
      <Alert tone="warning">
        Esthy AI Product Intelligence requires product management permissions (Owner or Manager).
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Bulk AI Generation */}
        <Card>
          <CardHeader
            title="Bulk Product Generation"
            description="Generate structured retail products by instruction — nothing is saved until you approve."
          />
          <div className="space-y-3 p-5">
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder='e.g. "Generate 100 supermarket products across different categories"'
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#4380fa] focus:outline-none focus:ring-4 focus:ring-[#4380fa]/10"
            />
            <div className="flex flex-wrap items-center gap-2">
              {[
                "Generate 10 supermarket products",
                "Generate 50 supermarket products across different categories",
                "Generate 100 supermarket products across different categories",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setPrompt(preset);
                    void handleGenerate(preset);
                  }}
                  className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50"
                >
                  {preset.replace(" across different categories", "")}
                </button>
              ))}
            </div>
            <Button onClick={() => void handleGenerate()} loading={generating} disabled={!prompt.trim()}>
              <Sparkles className="h-4 w-4" aria-hidden />
              {generating ? "Generating…" : "Generate for Review"}
            </Button>
          </div>
        </Card>

        {/* Document & ZIP Upload */}
        <Card>
          <CardHeader
            title="Document & ZIP Import"
            description="Upload ZIP archives (with images + spreadsheets), CSV, XLSX, PDF, DOCX, TXT, or JSON."
          />
          <div className="space-y-4 p-5">
            <input
              ref={fileRef}
              type="file"
              accept=".zip,.csv,.xlsx,.pdf,.docx,.txt,.json"
              onChange={(e) => void handleFileUpload(e.target.files?.[0])}
              className="hidden"
              id="ai-product-upload"
            />
            <label
              htmlFor="ai-product-upload"
              className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 px-6 py-7 text-center transition-colors hover:border-[#174fe1] hover:bg-blue-50/40"
            >
              {uploading ? (
                <Loader2 className="mb-2 h-8 w-8 animate-spin text-[#174fe1]" />
              ) : (
                <FolderArchive className="mb-2 h-8 w-8 text-[#174fe1]" />
              )}
              <span className="text-sm font-semibold text-slate-900">
                {uploading ? "Extracting & matching products…" : "Click to upload ZIP, CSV, XLSX, PDF, DOCX, TXT, or JSON"}
              </span>
              <span className="mt-1 text-xs text-slate-500">
                ZIP archives automatically match product images by SKU, barcode, or filename (max 12 MB).
              </span>
            </label>
            <div className="flex flex-wrap gap-2 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1">
                <FileSpreadsheet className="h-3.5 w-3.5" /> CSV / XLSX / JSON
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1">
                <FolderArchive className="h-3.5 w-3.5" /> ZIP + Images
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1">
                <Upload className="h-3.5 w-3.5" /> PDF / DOCX / TXT
              </span>
            </div>
          </div>
        </Card>
      </div>

      {error && <Alert tone="error">{error}</Alert>}
      {metaNote && <Alert tone="info">{metaNote}</Alert>}

      {approveResult && (
        <Alert tone={approveResult.failedCount > 0 ? "warning" : "success"}>
          <div className="space-y-1">
            <p className="font-semibold">
              Import finished: {approveResult.insertedCount} product(s) saved, {approveResult.failedCount} failed.
            </p>
            {approveResult.failures.slice(0, 5).map((f, i) => (
              <p key={i} className="text-xs">
                • {f.name}: {f.error}
              </p>
            ))}
            {approveResult.insertedCount > 0 && (
              <Link href="/products" className="inline-block pt-1 text-xs font-bold underline">
                Open Products &amp; Inventory &rarr;
              </Link>
            )}
          </div>
        </Alert>
      )}

      {/* Bulk-Import Review & Approval Workspace */}
      {staged.length > 0 && (
        <Card>
          <CardHeader
            title={`Review & Approval Queue (${staged.length} items)`}
            description="Edit any field, fix duplicates or uncertain image matches, or reject before database insertion."
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="emerald">{validCount} Valid</Badge>
                {warnCount > 0 && <Badge tone="amber">{warnCount} Warnings</Badge>}
                {errCount > 0 && <Badge tone="red">{errCount} Duplicates/Errors</Badge>}
                <Button variant="secondary" size="sm" onClick={rejectAll} disabled={approving}>
                  Reject All
                </Button>
                <Button
                  size="sm"
                  onClick={() => void approveAndSave()}
                  loading={approving}
                  disabled={approvableCount === 0}
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                  Approve &amp; Save ({approvableCount})
                </Button>
              </div>
            }
          />

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Image</th>
                  <th className="px-3 py-2.5 min-w-[180px]">Product Name</th>
                  <th className="px-3 py-2.5 min-w-[130px]">Category</th>
                  <th className="px-3 py-2.5 min-w-[110px]">SKU</th>
                  <th className="px-3 py-2.5 min-w-[120px]">Barcode</th>
                  <th className="px-3 py-2.5 w-24">Price</th>
                  <th className="px-3 py-2.5 w-24">Cost</th>
                  <th className="px-3 py-2.5 w-20">Qty</th>
                  <th className="px-3 py-2.5 min-w-[160px]">Status</th>
                  <th className="px-3 py-2.5 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staged.map((row) => (
                  <tr key={row.tempId} className={row.validationStatus === "error" ? "bg-red-50/40" : ""}>
                    <td className="px-3 py-2">
                      <div className="flex flex-col items-center gap-1">
                        {row.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={row.imageUrl} alt="" className="h-10 w-10 rounded-lg border border-slate-200 object-cover" />
                        ) : (
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-400">
                            <ImageIcon className="h-4 w-4" />
                          </div>
                        )}
                        {row.imageMatchConfidence !== "none" && (
                          <span
                            className={`text-[10px] font-semibold ${
                              row.imageMatchConfidence === "uncertain" ? "text-amber-700" : "text-slate-500"
                            }`}
                          >
                            {row.imageMatchConfidence}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.name}
                        onChange={(e) => updateRow(row.tempId, { name: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.category}
                        onChange={(e) => updateRow(row.tempId, { category: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.sku}
                        onChange={(e) => updateRow(row.tempId, { sku: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.barcode}
                        onChange={(e) => updateRow(row.tempId, { barcode: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.price}
                        onChange={(e) => updateRow(row.tempId, { price: Number(e.target.value) })}
                        className="h-8 text-xs tabular"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.costPrice ?? ""}
                        onChange={(e) =>
                          updateRow(row.tempId, {
                            costPrice: e.target.value === "" ? null : Number(e.target.value),
                          })
                        }
                        placeholder="—"
                        className="h-8 text-xs tabular"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        type="number"
                        min="0"
                        step="1"
                        value={row.stockQty ?? ""}
                        onChange={(e) =>
                          updateRow(row.tempId, {
                            stockQty: e.target.value === "" ? null : parseInt(e.target.value, 10),
                          })
                        }
                        placeholder="0"
                        className="h-8 text-xs tabular"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <div className="space-y-1">
                        <Badge
                          tone={
                            row.validationStatus === "valid"
                              ? "emerald"
                              : row.validationStatus === "warning"
                              ? "amber"
                              : "red"
                          }
                        >
                          {row.validationStatus === "valid" && <CheckCircle2 className="h-3 w-3" />}
                          {row.validationStatus === "warning" && <AlertTriangle className="h-3 w-3" />}
                          {row.validationStatus === "error" && <XCircle className="h-3 w-3" />}
                          {row.isDuplicate ? "Duplicate" : row.validationStatus}
                        </Badge>
                        {row.issues.length > 0 && (
                          <p className="text-[11px] leading-snug text-slate-600">{row.issues.join(" ")}</p>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => removeRow(row.tempId)}
                        aria-label={`Remove ${row.name}`}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
