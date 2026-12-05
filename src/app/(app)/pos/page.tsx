"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Banknote,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  Gift,
  Laptop,
  LayoutGrid,
  RefreshCw,
  ScanBarcode,
  Shirt,
  Sparkles,
  Store,
  Landmark,
  Minus,
  Package,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  UserPlus,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import { ReceiptActions, ReceiptView } from "@/components/receipt";
import { Alert, Badge, Button, cn, EmptyState, ErrorState, Input, Modal, PageHeader, PageLoader, Select, TextField, useToast } from "@/components/ui";
import { ApiError, apiFetch, uid, useApi, useOnline } from "@/lib/client";
import { calculateTotals, fromCents, toCents, type DiscountType, type Totals } from "@/lib/money";
import {
  decrementOfflineStock,
  enqueueOfflineSale,
  getCatalogSnapshot,
  getValidOfflineSession,
  grantOfflineSession,
  listPendingSales,
  lookupOfflineBarcode,
  removePendingSale,
  saveCatalogSnapshot,
  type OfflineCatalogSnapshot,
  type OfflinePaymentComponent,
  type PendingSaleRecord,
} from "@/lib/offline/db";
import { syncPendingSales } from "@/lib/offline/sync";
import type { BusinessInfo, SaleDetail } from "@/lib/receipt";

interface P {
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
interface ProductsRes {
  products: P[];
  categories: { id: string; name: string }[];
}
interface CartLine {
  productId: string;
  variantId?: string;
  unitCount?: number;
  name: string;
  sku: string | null;
  price: number;
  qty: number;
  stock: number;
}
interface SaleRes {
  sale: SaleDetail;
  business: BusinessInfo;
  duplicate: boolean;
}
interface BarcodeLookupRes {
  barcodeId: string | null;
  code: string;
  type: string;
  unitCount: number;
  product: { id: string; name: string; sku: string | null; price: string; stockQty: number };
  variant: {
    id: string;
    name: string;
    sku: string | null;
    price: string;
    stockQty: number;
    unitConversionFactor: number;
  } | null;
}
type Method = "cash" | "transfer" | "card";
type Calc = { t: Totals; error?: undefined } | { t?: undefined; error: string };

const METHODS: { id: Method; label: string; icon: typeof Banknote }[] = [
  { id: "cash", label: "Cash", icon: Banknote },
  { id: "transfer", label: "Transfer", icon: Landmark },
  { id: "card", label: "Card", icon: CreditCard },
];

export const TRANSFER_CHANNELS = [
  { id: "OPay", label: "OPay Transfer", tag: "OPay" },
  { id: "PalmPay", label: "PalmPay Transfer", tag: "PalmPay" },
  { id: "Moniepoint", label: "Moniepoint", tag: "Moniepoint" },
  { id: "Kuda Bank", label: "Kuda Bank", tag: "Kuda" },
  { id: "GTBank", label: "GTBank Transfer", tag: "GTB" },
  { id: "Zenith Bank", label: "Zenith Bank", tag: "Zenith" },
  { id: "Access Bank", label: "Access Bank", tag: "Access" },
  { id: "First Bank", label: "First Bank", tag: "FirstBank" },
  { id: "UBA", label: "United Bank for Africa (UBA)", tag: "UBA" },
  { id: "Other Bank", label: "Other Commercial Bank", tag: "Bank" },
];

export const CARD_CHANNELS = [
  { id: "POS Terminal", label: "POS Machine / Terminal Slip" },
  { id: "Moniepoint POS", label: "Moniepoint POS Terminal" },
  { id: "OPay POS", label: "OPay Smart POS" },
  { id: "Online Card", label: "Online Card Payment" },
];

function roundUp(n: number, step: number) {
  return Math.ceil(n / step) * step;
}


function getCategoryIcon(name: string) {
  const n = name.toLowerCase();
  if (n.includes("cosmetic") || n.includes("beauty") || n.includes("skin") || n.includes("hair")) {
    return <Sparkles className="h-3.5 w-3.5 text-pink-500" aria-hidden />;
  }
  if (n.includes("electronic") || n.includes("tech") || n.includes("phone")) {
    return <Laptop className="h-3.5 w-3.5 text-blue-500" aria-hidden />;
  }
  if (n.includes("fashion") || n.includes("cloth") || n.includes("wear")) {
    return <Shirt className="h-3.5 w-3.5 text-indigo-500" aria-hidden />;
  }
  if (n.includes("gift") || n.includes("set")) {
    return <Gift className="h-3.5 w-3.5 text-amber-500" aria-hidden />;
  }
  return <Store className="h-3.5 w-3.5 text-sky-500" aria-hidden />;
}

export default function PosPage() {
  const app = useApp();
  const toast = useToast();
  const online = useOnline();
  const { settings } = app;
  const products = useApi<ProductsRes>("/api/products?status=active");
  const customers = useApi<{ customers: { id: string; name: string; phone: string | null }[] }>("/api/customers");
  const businessInfo = useApi<{ business: BusinessInfo }>("/api/business");

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discountType, setDiscountType] = useState<DiscountType>("none");
  const [discountValue, setDiscountValue] = useState("");
  const [method, setMethod] = useState<Method>("cash");
  const [tendered, setTendered] = useState("");
  const [customerId, setCustomerId] = useState("");

  // Validated Payment states (Bank Transfer / OPay / PalmPay / Card)
  const [transferChannel, setTransferChannel] = useState("OPay");
  const [transferRef, setTransferRef] = useState("");
  const [senderName, setSenderName] = useState("");
  const [transferVerified, setTransferVerified] = useState(false);

  const [cardChannel, setCardChannel] = useState("POS Terminal");
  const [cardRef, setCardRef] = useState("");
  const [cardVerified, setCardVerified] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [completed, setCompleted] = useState<SaleRes | null>(null);
  const [custModal, setCustModal] = useState(false);
  const [newCust, setNewCust] = useState({ name: "", phone: "" });
  const [custBusy, setCustBusy] = useState(false);
  const [custErr, setCustErr] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [offlineSnap, setOfflineSnap] = useState<OfflineCatalogSnapshot | null>(null);
  const [pendingSales, setPendingSales] = useState<PendingSaleRecord[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [pendingModalOpen, setPendingModalOpen] = useState(false);
  const [splitMode, setSplitMode] = useState(false);
  const [splitPayments, setSplitPayments] = useState<OfflinePaymentComponent[]>([]);
  const [splitAmount, setSplitAmount] = useState("");

  const submittingRef = useRef(false);
  const keyRef = useRef<{ key: string; sig: string }>({ key: "", sig: "" });
  const searchRef = useRef<HTMLInputElement>(null);

  const refreshOfflineState = useCallback(async () => {
    try {
      const [snap, queue] = await Promise.all([
        getCatalogSnapshot(app.business.id),
        listPendingSales(app.business.id),
      ]);
      if (snap) setOfflineSnap(snap);
      setPendingSales(queue);
    } catch {
      /* IndexedDB unavailable */
    }
  }, [app.business.id]);

  const refreshCatalogCache = useCallback(async () => {
    if (!online) return;
    try {
      const snap = await apiFetch<OfflineCatalogSnapshot>("/api/sync/catalog");
      await saveCatalogSnapshot(snap);
      await grantOfflineSession({
        businessId: app.business.id,
        userId: app.user.id,
        role: app.role,
      });
      setOfflineSnap(snap);
    } catch {
      /* ignore background cache failure */
    }
  }, [online, app.business.id, app.user.id, app.role]);

  const runSync = useCallback(async () => {
    if (!online || syncing) return;
    setSyncing(true);
    try {
      const res = await syncPendingSales(app.business.id);
      await refreshOfflineState();
      if (res.synced > 0) {
        products.reload();
        void refreshCatalogCache();
        toast.success(`Synced ${res.synced} offline sale${res.synced === 1 ? "" : "s"}`);
      }
      if (res.failed > 0) {
        toast.error(`${res.failed} offline sale${res.failed === 1 ? "" : "s"} need attention`);
      }
    } finally {
      setSyncing(false);
    }
  }, [online, syncing, app.business.id, refreshOfflineState, products, refreshCatalogCache, toast]);

  useEffect(() => {
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    let cancelled = false;
    void (async () => {
      try {
        const [snap, queue] = await Promise.all([
          getCatalogSnapshot(app.business.id),
          listPendingSales(app.business.id),
        ]);
        if (cancelled) return;
        if (snap) setOfflineSnap(snap);
        setPendingSales(queue);
      } catch {
        /* IndexedDB unavailable */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [app.business.id]);

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    void (async () => {
      await refreshCatalogCache();
      if (!cancelled) await runSync();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const allowNeg = settings.allowNegativeStock;
  const list = useMemo(() => products.data?.products ?? offlineSnap?.products ?? [], [products.data, offlineSnap]);
  const aliasesList = useMemo(() => offlineSnap?.aliases ?? [], [offlineSnap]);
  const categoriesList = useMemo(() => products.data?.categories ?? offlineSnap?.categories ?? [], [products.data, offlineSnap]);
  const customersList = useMemo(() => customers.data?.customers ?? offlineSnap?.customers ?? [], [customers.data, offlineSnap]);
  const resolvedBusiness = businessInfo.data?.business ?? offlineSnap?.business ?? null;

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return list.filter((p) => {
      if (category && p.categoryId !== category) return false;
      if (!s) return true;
      if (
        p.name.toLowerCase().includes(s) ||
        (p.sku ?? "").toLowerCase().includes(s) ||
        (p.barcode ?? "").toLowerCase().includes(s)
      ) {
        return true;
      }
      return aliasesList.some((a) => a.productId === p.id && a.aliasName.toLowerCase().includes(s));
    });
  }, [list, aliasesList, search, category]);

  const calc: Calc = useMemo(() => {
    try {
      return {
        t: calculateTotals({
          lines: cart.map((l) => ({ unitPriceCents: toCents(l.price), quantity: l.qty })),
          discountType,
          discountValue: Number(discountValue) || 0,
          taxRatePercent: Number(settings.taxRate),
          taxInclusive: settings.taxInclusive,
        }),
      };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [cart, discountType, discountValue, settings.taxRate, settings.taxInclusive]);

  const totalCents = calc.t?.totalCents ?? 0;
  const tenderedCents = tendered === "" ? null : toCents(tendered);
  const changeCents = tenderedCents !== null ? tenderedCents - totalCents : 0;
  const itemCount = cart.reduce((s, l) => s + l.qty, 0);
  const splitPaidCents = splitPayments.reduce((s, p) => s + toCents(p.amount), 0);
  const splitRemainingCents = Math.max(0, totalCents - splitPaidCents);
  const cashOk = method !== "cash" || (tenderedCents !== null && tenderedCents >= totalCents);
  const transferOk = method !== "transfer" || transferVerified;
  const cardOk = method !== "card" || cardVerified;
  const splitOk = splitPayments.length > 0 && splitPaidCents >= totalCents;
  const canCharge = cart.length > 0 && !!calc.t && totalCents > 0 && (splitMode ? splitOk : cashOk && transferOk && cardOk);

  function addSplitComponent() {
    const amt = Number(splitAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error("Enter a valid payment amount");
      return;
    }
    if (method === "transfer" && !transferVerified) {
      toast.error("Confirm transfer alert before adding transfer payment");
      return;
    }
    if (method === "card" && !cardVerified) {
      toast.error("Confirm card approval before adding card payment");
      return;
    }
    setSplitPayments((prev) => [
      ...prev,
      {
        method,
        amount: Math.round(amt * 100) / 100,
        provider: method === "transfer" ? transferChannel : method === "card" ? cardChannel : "Cash",
        reference: method === "transfer" ? (transferRef.trim() || null) : method === "card" ? (cardRef.trim() || null) : null,
        senderName: method === "transfer" ? (senderName.trim() || null) : null,
        verified: method === "cash" ? true : method === "transfer" ? transferVerified : cardVerified,
      },
    ]);
    setSplitAmount("");
  }

  function addLine(item: { productId: string; variantId?: string; unitCount?: number; name: string; sku: string | null; price: number; stock: number }) {
    const uc = Math.max(1, item.unitCount ?? 1);
    const match = (l: CartLine) =>
      l.productId === item.productId &&
      (l.variantId ?? null) === (item.variantId ?? null) &&
      (l.unitCount ?? 1) === uc;
    const existing = cart.find(match);
    const next = (existing?.qty ?? 0) + 1;
    const neededStock = item.variantId ? next : next * uc;
    if (!allowNeg && neededStock > item.stock) {
      toast.error(item.stock <= 0 ? `"${item.name}" is out of stock` : `Only ${item.stock} unit(s) of "${item.name}" in stock`);
      return;
    }
    setCart((prev) =>
      existing
        ? prev.map((l) => (match(l) ? { ...l, qty: next } : l))
        : [...prev, { ...item, unitCount: uc, qty: 1 }],
    );
  }

  function add(p: P) {
    addLine({
      productId: p.id,
      unitCount: 1,
      name: p.name,
      sku: p.sku,
      price: Number(p.price),
      stock: p.stockQty,
    });
  }

  function setQty(productId: string, qty: number, variantId?: string, unitCount = 1) {
    const match = (l: CartLine) =>
      l.productId === productId &&
      (l.variantId ?? null) === (variantId ?? null) &&
      (l.unitCount ?? 1) === unitCount;
    const line = cart.find(match);
    if (!line) return;
    if (!Number.isFinite(qty) || qty <= 0) return setCart((prev) => prev.filter((l) => !match(l)));
    const maxPacks = line.variantId ? line.stock : Math.floor(line.stock / Math.max(1, line.unitCount ?? 1));
    if (!allowNeg && qty > maxPacks) {
      toast.error(`Only ${maxPacks} available for "${line.name}"`);
      qty = Math.max(1, maxPacks);
    }
    setCart((prev) => prev.map((l) => (match(l) ? { ...l, qty: Math.floor(qty) } : l)));
  }

  async function lookupBarcode(code: string) {
    const trimmed = code.trim();
    if (!trimmed || scanBusy) return;
    setScanBusy(true);
    const applyFound = (
      prod: { id: string; name: string; sku: string | null; price: string; stockQty: number },
      variant: { id: string; name: string; sku: string | null; price: string; stockQty: number } | null,
      unitCount: number,
      suffix = "",
    ) => {
      const uc = variant ? 1 : Math.max(1, unitCount || 1);
      const basePrice = Number(variant?.price ?? prod.price);
      const price = variant ? basePrice : basePrice * uc;
      const name = variant
        ? `${prod.name} — ${variant.name}`
        : uc > 1
          ? `${prod.name} (Carton ×${uc})`
          : prod.name;
      addLine({
        productId: prod.id,
        variantId: variant?.id,
        unitCount: uc,
        name,
        sku: variant?.sku ?? prod.sku,
        price,
        stock: variant?.stockQty ?? prod.stockQty,
      });
      setSearch("");
      setScannerOpen(false);
      toast.success(`Added ${name}${suffix}`);
    };
    try {
      if (online) {
        const res = await apiFetch<BarcodeLookupRes>(`/api/barcodes?code=${encodeURIComponent(trimmed)}`);
        applyFound(res.product, res.variant, res.unitCount);
        return;
      }
      const off = await lookupOfflineBarcode(app.business.id, trimmed);
      if (!off) {
        toast.error(`Unknown barcode "${trimmed}" in offline cache — search manually`);
        setSearch(trimmed);
        return;
      }
      applyFound(off.product, off.variant, off.unitCount, " (offline)");
    } catch (e) {
      const err = e as ApiError;
      if (!err.status) {
        const off = await lookupOfflineBarcode(app.business.id, trimmed);
        if (off) {
          applyFound(off.product, off.variant, off.unitCount, " (offline)");
          return;
        }
      }
      if (err.status === 404) {
        toast.error(`Unknown barcode "${trimmed}" — search manually to select product`);
        setSearch(trimmed);
      } else {
        toast.error(err.message || "Barcode lookup failed");
      }
    } finally {
      setScanBusy(false);
    }
  }

  async function onSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const raw = search.trim();
    if (!raw) return;
    const s = raw.toLowerCase();
    const exact = list.find((p) => (p.sku ?? "").toLowerCase() === s || (p.barcode ?? "").toLowerCase() === s);
    if (exact) {
      add(exact);
      setSearch("");
      return;
    }
    if (filtered.length === 1) {
      add(filtered[0]);
      setSearch("");
      return;
    }
    await lookupBarcode(raw);
  }

  const previewSale: SaleDetail | null = useMemo(() => {
    if (!calc.t) return null;
    const cust = customersList.find((c) => c.id === customerId);
    return {
      id: "preview",
      receiptNumber: "Assigned on save",
      status: "completed",
      createdAt: new Date().toISOString(),
      currency: settings.currency,
      subtotal: fromCents(calc.t.subtotalCents),
      discountType,
      discountValue: String(Number(discountValue) || 0),
      discountAmount: fromCents(calc.t.discountCents),
      taxRate: settings.taxRate,
      taxInclusive: settings.taxInclusive,
      taxAmount: fromCents(calc.t.taxCents),
      total: fromCents(calc.t.totalCents),
      amountPaid: method === "cash" && tenderedCents !== null ? fromCents(tenderedCents) : fromCents(calc.t.totalCents),
      changeDue: method === "cash" && tenderedCents !== null ? fromCents(Math.max(0, tenderedCents - calc.t.totalCents)) : "0.00",
      paymentMethod: method,
      paymentProvider: method === "transfer" ? transferChannel : method === "card" ? cardChannel : "Cash",
      paymentReference: method === "transfer" ? (transferRef.trim() || null) : method === "card" ? (cardRef.trim() || null) : null,
      senderName: method === "transfer" ? (senderName.trim() || null) : null,
      refundedAmount: "0.00",
      note: null,
      cashierName: app.user.fullName,
      customer: cust ? { id: cust.id, name: cust.name, phone: cust.phone, email: null } : null,
      items: cart.map((l) => ({ id: l.productId, productId: l.productId, name: l.name, sku: l.sku, quantity: l.qty, unitPrice: l.price.toFixed(2), lineTotal: fromCents(toCents(l.price) * l.qty), refundedQuantity: 0 })),
      refunds: [],
    };
  }, [calc, cart, customerId, customersList, discountType, discountValue, method, settings, tenderedCents, app.user.fullName, transferChannel, transferRef, senderName, cardChannel, cardRef]);

  async function submit() {
    if (submittingRef.current || !canCharge) return; // blocks double-clicks / duplicate submissions
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    const provider = method === "transfer" ? transferChannel : method === "card" ? cardChannel : "Cash";
    const ref = method === "transfer" ? (transferRef.trim() || null) : method === "card" ? (cardRef.trim() || null) : null;
    const sender = method === "transfer" ? (senderName.trim() || null) : null;

    const payload = {
      items: cart.map((l) => ({
        productId: l.productId,
        variantId: l.variantId ?? null,
        unitCount: l.unitCount ?? 1,
        offlineUnitPrice: l.price,
        quantity: l.qty,
      })),
      discountType,
      discountValue: discountType === "none" ? 0 : Number(discountValue) || 0,
      paymentMethod: splitMode && splitPayments.length > 0 ? splitPayments[0].method : method,
      paymentProvider: splitMode ? `Split (${splitPayments.length})` : provider,
      paymentReference: ref,
      senderName: sender,
      amountTendered: !splitMode && method === "cash" ? Number(tendered) : null,
      payments: splitMode ? splitPayments : undefined,
      customerId: customerId || null,
    };
    // Same payload → same idempotency key, so a retry after a network failure can never create a second sale.
    const sig = JSON.stringify(payload);
    if (keyRef.current.sig !== sig || !keyRef.current.key) keyRef.current = { key: uid(), sig };

    const completeOffline = async () => {
      if (!previewSale) {
        throw new Error("Unable to prepare offline receipt.");
      }
      const validGrant = await getValidOfflineSession(app.business.id, app.user.id);
      if (!validGrant) {
        throw new Error("Offline shift session expired or not granted — reconnect to sign in again.");
      }
      const idempotencyKey = keyRef.current.key;
      const offlineReceiptNo = `OFF-${idempotencyKey.slice(0, 6).toUpperCase()}`;
      const offlineSale: SaleDetail = { ...previewSale, receiptNumber: offlineReceiptNo };
      const biz: BusinessInfo = resolvedBusiness ?? {
        name: app.business.name,
        receiptName: app.business.name,
        address: null,
        phone: null,
        email: null,
        logoUrl: null,
        footer: "Saved offline — pending sync",
        receiptWidth: settings.receiptWidth,
        currency: settings.currency,
        locale: settings.locale,
        timezone: settings.timezone,
        taxName: settings.taxName,
      };
      await enqueueOfflineSale({
        id: idempotencyKey,
        businessId: app.business.id,
        createdAt: new Date().toISOString(),
        payload: { ...payload, isOfflineSync: true, idempotencyKey },
        previewSale: offlineSale,
        status: "pending",
        attempts: 0,
        lastError: null,
      });
      await decrementOfflineStock(app.business.id, payload.items);
      await refreshOfflineState();

      setCompleted({ sale: offlineSale, business: biz, duplicate: false });
      setConfirmOpen(false);
      setCartOpen(false);
      setCart([]);
      setSplitMode(false);
      setSplitPayments([]);
      setSplitAmount("");
      setDiscountType("none");
      setDiscountValue("");
      setTendered("");
      setCustomerId("");
      setTransferRef("");
      setSenderName("");
      setTransferVerified(false);
      setCardRef("");
      setCardVerified(false);
      keyRef.current = { key: "", sig: "" };
      toast.success(`Sale ${offlineReceiptNo} saved offline — will sync automatically when online`);
    };

    try {
      if (!online) {
        await completeOffline();
        return;
      }
      const res = await apiFetch<SaleRes>("/api/sales", { method: "POST", body: { ...payload, idempotencyKey: keyRef.current.key } });
      // Only clear the cart after the sale is saved.
      setCompleted(res);
      setConfirmOpen(false);
      setCartOpen(false);
      setCart([]);
      setDiscountType("none");
      setDiscountValue("");
      setTendered("");
      setCustomerId("");
      setTransferRef("");
      setSenderName("");
      setTransferVerified(false);
      setCardRef("");
      setCardVerified(false);
      keyRef.current = { key: "", sig: "" };
      products.reload();
      void refreshCatalogCache();
      toast.success(res.duplicate ? "This sale was already recorded." : `Sale ${res.sale.receiptNumber} completed`);
    } catch (e) {
      const err = e as ApiError;
      if (!err.status) {
        try {
          await completeOffline();
          return;
        } catch (offErr) {
          const msg = (offErr as Error).message;
          setSubmitError(msg);
          toast.error(msg);
          return;
        }
      }
      const msg = err.message;
      setSubmitError(msg);
      toast.error(msg);
      if (err.status === 409 || err.status === 422) products.reload();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function addCustomer() {
    setCustBusy(true);
    setCustErr("");
    try {
      const c = await apiFetch<{ id: string }>("/api/customers", { method: "POST", body: { name: newCust.name, phone: newCust.phone } });
      customers.reload();
      setCustomerId(c.id);
      setCustModal(false);
      setNewCust({ name: "", phone: "" });
      toast.success("Customer added");
    } catch (e) {
      setCustErr((e as Error).message);
    } finally {
      setCustBusy(false);
    }
  }

  const quick = useMemo(() => {
    if (totalCents <= 0) return [];
    const set = new Set<number>([totalCents]);
    for (const step of [1000, 5000, 10000, 50000]) set.add(roundUp(totalCents, step));
    return [...set].sort((a, b) => a - b).slice(0, 4);
  }, [totalCents]);

  const cartPanel = (
    <div>
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white px-4 py-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <ShoppingCart className="h-5 w-5 text-navy-700" aria-hidden /> Current sale
          {itemCount > 0 && <Badge tone="navy">{itemCount} item{itemCount === 1 ? "" : "s"}</Badge>}
        </h2>
        <div className="flex items-center gap-1">
          {cart.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setCart([])}>Clear</Button>
          )}
          <button type="button" aria-label="Close cart" onClick={() => setCartOpen(false)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div>
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center min-h-[380px]">
          <div className="relative mb-4 flex h-24 w-24 items-center justify-center rounded-full bg-blue-50 text-[#0c4a9e] ring-8 ring-blue-50/50">
            <span className="absolute -top-1 -right-1 text-amber-400 text-lg select-none">✨</span>
            <span className="absolute bottom-1 -left-1 text-amber-400 text-sm select-none">✨</span>
            <ShoppingCart className="h-10 w-10 text-[#0c4a9e]" aria-hidden />
          </div>
          <h3 className="text-lg font-extrabold text-slate-900">Cart is empty</h3>
          <p className="mt-1 text-xs text-slate-500 max-w-[210px] leading-relaxed">
            Tap a product or scan a barcode to start a sale.
          </p>
        </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {cart.map((l) => {
              const uc = l.unitCount ?? 1;
              const lineKey = `${l.productId}:${l.variantId ?? ""}:${uc}`;
              return (
              <li key={lineKey} className="px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900">{l.name}</p>
                    <p className="tabular text-xs text-slate-500">{app.money(l.price)} each</p>
                  </div>
                  <p className="tabular text-sm font-semibold text-slate-900">{app.money((toCents(l.price) * l.qty) / 100)}</p>
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <div className="inline-flex items-center rounded-lg border border-slate-300">
                    <button type="button" aria-label={`Decrease ${l.name}`} onClick={() => setQty(l.productId, l.qty - 1, l.variantId, uc)} className="flex h-9 w-9 items-center justify-center text-slate-700 hover:bg-slate-50">
                      <Minus className="h-4 w-4" />
                    </button>
                    <input
                      aria-label={`Quantity of ${l.name}`}
                      inputMode="numeric"
                      value={l.qty}
                      onChange={(e) => setQty(l.productId, parseInt(e.target.value, 10), l.variantId, uc)}
                      className="tabular h-9 w-12 border-x border-slate-300 text-center text-sm focus:outline-none"
                    />
                    <button type="button" aria-label={`Increase ${l.name}`} onClick={() => setQty(l.productId, l.qty + 1, l.variantId, uc)} className="flex h-9 w-9 items-center justify-center text-slate-700 hover:bg-slate-50">
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  <button type="button" aria-label={`Remove ${l.name}`} onClick={() => setCart((p) => p.filter((x) => !(x.productId === l.productId && (x.variantId ?? null) === (l.variantId ?? null) && (x.unitCount ?? 1) === uc)))} className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </div>

      {cart.length > 0 && (
        <div className="space-y-4 border-t border-slate-200 bg-slate-50/60 p-4">
          <div className="flex gap-2">
            <Select aria-label="Customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="flex-1">
              <option value="">Walk-in customer</option>
              {customersList.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ""}</option>
              ))}
            </Select>
            {app.can("customers.manage") && (
              <Button variant="secondary" aria-label="Add customer" onClick={() => setCustModal(true)}><UserPlus className="h-4 w-4" /></Button>
            )}
          </div>

          <div className="grid grid-cols-[1fr_1fr] gap-2">
            <Select aria-label="Discount type" value={discountType} onChange={(e) => { setDiscountType(e.target.value as DiscountType); setDiscountValue(""); }}>
              <option value="none">No discount</option>
              <option value="percent">Discount %</option>
              <option value="fixed">Discount amount</option>
            </Select>
            <Input aria-label="Discount value" type="number" min="0" step="0.01" inputMode="decimal" disabled={discountType === "none"} value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} placeholder={discountType === "percent" ? "0 %" : "0.00"} />
          </div>
          {calc.error && <Alert tone="error">{calc.error}</Alert>}

          <dl className="tabular space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-slate-600">Subtotal</dt><dd>{calc.t ? app.money(calc.t.subtotalCents / 100) : "—"}</dd></div>
            {calc.t && calc.t.discountCents > 0 && <div className="flex justify-between text-emerald-700"><dt>Discount</dt><dd>−{app.money(calc.t.discountCents / 100)}</dd></div>}
            {Number(settings.taxRate) > 0 && calc.t && (
              <div className="flex justify-between"><dt className="text-slate-600">{settings.taxName} ({Number(settings.taxRate)}%{settings.taxInclusive ? " incl." : ""})</dt><dd>{app.money(calc.t.taxCents / 100)}</dd></div>
            )}
            <div className="flex justify-between border-t border-slate-300 pt-2 text-lg font-semibold text-slate-900"><dt>Total</dt><dd>{calc.t ? app.money(calc.t.totalCents / 100) : "—"}</dd></div>
          </dl>

          <fieldset>
            <div className="mb-1.5 flex items-center justify-between">
              <legend className="text-sm font-medium text-slate-700">Payment method</legend>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-navy-700">
                <input
                  type="checkbox"
                  checked={splitMode}
                  onChange={(e) => {
                    setSplitMode(e.target.checked);
                    setSplitPayments([]);
                    setSplitAmount("");
                  }}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-navy-900"
                />
                Split payment
              </label>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {METHODS.map((m) => (
                <label key={m.id} className={cn("flex cursor-pointer flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-xs font-medium transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-600", method === m.id ? "border-emerald-600 bg-emerald-50 text-emerald-800" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50")}>
                  <input type="radio" name="method" value={m.id} checked={method === m.id} onChange={() => setMethod(m.id)} className="sr-only" />
                  <m.icon className="h-5 w-5" aria-hidden /> {m.label}
                </label>
              ))}
            </div>
          </fieldset>

          {splitMode && (
            <div className="space-y-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 text-xs">
              <div className="flex items-center justify-between font-medium">
                <span className="text-slate-700">Paid: {app.money(splitPaidCents / 100)}</span>
                <span className={splitRemainingCents > 0 ? "text-amber-700 font-semibold" : "text-emerald-700 font-semibold"}>
                  {splitRemainingCents > 0 ? `Remaining: ${app.money(splitRemainingCents / 100)}` : "Fully covered"}
                </span>
              </div>
              {splitPayments.length > 0 && (
                <ul className="divide-y divide-indigo-100 rounded-lg border border-indigo-100 bg-white">
                  {splitPayments.map((sp, idx) => (
                    <li key={idx} className="flex items-center justify-between px-2.5 py-1.5">
                      <span className="capitalize font-medium text-slate-800">
                        {sp.method} {sp.provider && sp.provider !== "Cash" ? `(${sp.provider})` : ""} · {app.money(sp.amount)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSplitPayments((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-red-500 hover:text-red-700"
                        aria-label="Remove payment component"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-2 items-end">
                <TextField
                  className="flex-1"
                  label={`Add ${method} amount`}
                  type="number"
                  min="0"
                  step="0.01"
                  value={splitAmount}
                  onChange={(e) => setSplitAmount(e.target.value)}
                  placeholder={(splitRemainingCents / 100).toFixed(2)}
                />
                <Button type="button" size="sm" variant="secondary" onClick={() => setSplitAmount((splitRemainingCents / 100).toFixed(2))}>
                  Fill
                </Button>
                <Button type="button" size="sm" onClick={addSplitComponent}>
                  Add
                </Button>
              </div>
            </div>
          )}

          {!splitMode && method === "cash" && (
            <div className="space-y-2">
              <TextField label="Amount received" type="number" min="0" step="0.01" inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value)} placeholder="0.00" />
              <div className="flex flex-wrap gap-2">
                {quick.map((q) => (
                  <button key={q} type="button" onClick={() => setTendered((q / 100).toFixed(2))} className="tabular rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100">
                    {q === totalCents ? "Exact" : app.money(q / 100)}
                  </button>
                ))}
              </div>
              {tenderedCents !== null && (
                <p className={cn("tabular text-sm font-semibold", changeCents >= 0 ? "text-emerald-700" : "text-red-600")} role="status">
                  {changeCents >= 0 ? `Change due: ${app.money(changeCents / 100)}` : `Short by ${app.money(-changeCents / 100)}`}
                </p>
              )}
            </div>
          )}

          {method === "transfer" && (
            <div className="space-y-3 rounded-xl border border-blue-200/90 bg-blue-50/50 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-blue-950 flex items-center gap-1.5">
                  <Landmark className="h-4 w-4 text-[#0c4a9e]" /> Validated Bank / OPay Transfer
                </span>
                <span className="text-[10px] font-semibold bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full">Secure Verification</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Select Bank / Fintech Channel</label>
                <Select value={transferChannel} onChange={(e) => setTransferChannel(e.target.value)} className="w-full text-xs">
                  {TRANSFER_CHANNELS.map((ch) => (
                    <option key={ch.id} value={ch.id}>{ch.label}</option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <TextField
                  label="Session ID / Reference (optional)"
                  value={transferRef}
                  onChange={(e) => setTransferRef(e.target.value)}
                  placeholder="e.g. 240319082910..."
                  hint="From credit alert"
                />
                <TextField
                  label="Sender Account Name (optional)"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  placeholder="Customer name on alert"
                />
              </div>

              <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={transferVerified}
                  onChange={(e) => setTransferVerified(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="text-xs text-slate-700 leading-tight">
                  <strong className="text-emerald-800">I have confirmed the credit alert</strong> in the store&apos;s bank/OPay account.
                </span>
              </label>
            </div>
          )}

          {method === "card" && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <CreditCard className="h-4 w-4 text-[#0c4a9e]" /> Card / POS Machine Payment
                </span>
                <span className="text-[10px] font-semibold bg-slate-200 text-slate-800 px-2 py-0.5 rounded-full">Terminal Verification</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">POS Machine / Card Channel</label>
                <Select value={cardChannel} onChange={(e) => setCardChannel(e.target.value)} className="w-full text-xs">
                  {CARD_CHANNELS.map((ch) => (
                    <option key={ch.id} value={ch.id}>{ch.label}</option>
                  ))}
                </Select>
              </div>

              <TextField
                label="POS Terminal Slip Reference / RRN (optional)"
                value={cardRef}
                onChange={(e) => setCardRef(e.target.value)}
                placeholder="Approval code or RRN from slip (e.g. 00049281)"
              />

              <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cardVerified}
                  onChange={(e) => setCardVerified(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="text-xs text-slate-700 leading-tight">
                  <strong className="text-emerald-800">Card payment approved</strong> on POS terminal.
                </span>
              </label>
            </div>
          )}

          {!online && (
            <Alert tone="warning">
              Offline mode active — sales will be saved locally and synced automatically when reconnected.
            </Alert>
          )}
          <Button
            variant="accent"
            size="lg"
            className="w-full"
            disabled={!canCharge}
            onClick={() => { setSubmitError(""); setConfirmOpen(true); }}
          >
            {splitMode
              ? splitRemainingCents > 0
                ? `Add ${app.money(splitRemainingCents / 100)} more to charge`
                : `Review & charge ${calc.t ? app.money(calc.t.totalCents / 100) : ""}`
              : method === "transfer" && !transferVerified
              ? "Verify transfer alert to charge"
              : method === "card" && !cardVerified
              ? "Confirm card approval to charge"
              : method === "cash" && tenderedCents !== null && tenderedCents < totalCents
              ? `Tendered short by ${app.money((totalCents - tenderedCents) / 100)}`
              : `Review & charge ${calc.t ? app.money(calc.t.totalCents / 100) : ""}`}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div>
      {/* Hero Banner from mockup */}
      <div className="relative mb-6 overflow-hidden rounded-2xl bg-gradient-to-r from-[#061d4b] via-[#093d8b] to-[#125ebd] p-6 sm:p-7 text-white shadow-md">
        {/* Golden flowing ribbon curves in SVG */}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox="0 0 800 120" fill="none">
          <path d="M-50 110 C 200 120, 350 20, 600 50 C 750 70, 850 10, 950 0" stroke="url(#gold-glow)" strokeWidth="8" opacity="0.4" />
          <path d="M-20 115 C 220 110, 380 30, 620 55 C 740 70, 840 20, 920 10" stroke="url(#gold-solid)" strokeWidth="3" />
          <defs>
            <linearGradient id="gold-solid" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#f59e0b" />
              <stop offset="50%" stopColor="#fbbf24" />
              <stop offset="100%" stopColor="#f59e0b" />
            </linearGradient>
            <linearGradient id="gold-glow" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#d97706" />
              <stop offset="100%" stopColor="#fde68a" />
            </linearGradient>
          </defs>
        </svg>

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-amber-400/20 text-amber-400 ring-1 ring-amber-400/40 backdrop-blur-sm shadow-inner">
              <ShoppingCart className="h-7 w-7" aria-hidden />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">New Sale</h1>
              <p className="mt-0.5 text-xs sm:text-sm text-blue-100/90 font-medium">
                Search or scan products, build the cart, and take payment.
              </p>
            </div>
          </div>

          {/* Right portrait from mockup */}
          <div className="hidden md:block relative h-20 w-52 shrink-0 overflow-hidden rounded-xl">
            <img
              src="/banner-person.png"
              alt="Charlotte Esthy Manager"
              className="h-full w-full object-cover object-right"
            />
            <div className="absolute inset-y-0 left-0 w-12 bg-gradient-to-r from-[#125ebd] to-transparent pointer-events-none" />
          </div>
        </div>
      </div>
      {/* Esthy Sync status bar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs shadow-sm">
        <div className="flex items-center gap-2">
          {online ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
              <Wifi className="h-3.5 w-3.5" aria-hidden /> Online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-700">
              <WifiOff className="h-3.5 w-3.5" aria-hidden /> Offline mode (using local cache)
            </span>
          )}
          {offlineSnap && (
            <span className="text-slate-500">
              · Cached {offlineSnap.products.length} products, {offlineSnap.barcodes.length} barcodes
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {pendingSales.length > 0 && (
            <button
              type="button"
              onClick={() => setPendingModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 font-semibold text-amber-800 hover:bg-amber-200"
            >
              {pendingSales.length} pending sync
            </button>
          )}
          {online && pendingSales.length > 0 && (
            <Button type="button" variant="secondary" size="sm" onClick={() => void runSync()} loading={syncing}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Sync now
            </Button>
          )}
        </div>
      </div>

      {products.error && !products.data && !offlineSnap ? (
        <ErrorState message={products.error} onRetry={products.reload} />
      ) : !products.data && !offlineSnap ? (
        <PageLoader label="Loading products…" />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
          <section aria-label="Products" className="min-w-0">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
                <input
                  ref={searchRef}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={onSearchKey}
                  aria-label="Search products by name, SKU or barcode"
                  placeholder="Search name, SKU or scan barcode…"
                  className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm shadow-sm placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  autoFocus
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setScannerOpen(true)}
                className="h-11 shrink-0 gap-2"
              >
                <ScanBarcode className="h-4 w-4" aria-hidden />
                Camera scan
              </Button>
            </div>
            {categoriesList.length > 0 && (
              <div className="mb-4 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Categories">
                {[{ id: "", name: "All" }, ...categoriesList].map((c) => (
                  <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)} className={cn("shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors", category === c.id ? "border-navy-900 bg-navy-900 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50")}>
                    {c.name}
                  </button>
                ))}
              </div>
            )}

            {list.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white">
                <EmptyState icon={<Package className="h-6 w-6" />} title="No products yet" description="Add products to your catalogue before making a sale." action={app.can("products.manage") ? <Link href="/products" className="inline-flex h-10 items-center rounded-lg bg-navy-900 px-4 text-sm font-medium text-white">Add products</Link> : undefined} />
              </div>
            ) : filtered.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white"><EmptyState icon={<Search className="h-6 w-6" />} title="No matching products" description="Try a different search or category." /></div>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {filtered.map((p) => {
                  const out = !allowNeg && p.stockQty <= 0;
                  const inCart = cart.find((l) => l.productId === p.id)?.qty ?? 0;
                  return (
                    <li key={p.id}>
                      <button type="button" disabled={out} onClick={() => add(p)} className={cn("group relative flex h-full w-full flex-col overflow-hidden rounded-xl border bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:translate-y-0", inCart ? "border-emerald-500 ring-1 ring-emerald-500" : "border-slate-200")}>
                        <div className="flex aspect-[4/3] w-full items-center justify-center bg-navy-50">
                          {p.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.imageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                          ) : (
                            <span className="text-3xl font-semibold text-navy-300" aria-hidden>{p.name.slice(0, 1).toUpperCase()}</span>
                          )}
                        </div>
                        {inCart > 0 && <span className="absolute right-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-xs font-bold text-white">{inCart}</span>}
                        <div className="flex flex-1 flex-col gap-1 p-3">
                          <p className="line-clamp-2 text-sm font-medium leading-snug text-slate-900">{p.name}</p>
                          <p className="tabular mt-auto text-sm font-semibold text-navy-900">{app.money(p.price)}</p>
                          <p className={cn("text-xs", out ? "font-medium text-red-600" : p.isLow ? "font-medium text-amber-700" : "text-slate-500")}>
                            {out ? "Out of stock" : `${p.stockQty} in stock${p.isLow ? " · low" : ""}`}
                          </p>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <aside aria-label="Cart" className={cn("fixed inset-0 z-40 overflow-y-auto bg-white lg:sticky lg:top-20 lg:z-auto lg:block lg:max-h-[calc(100dvh-6rem)] lg:rounded-2xl lg:border lg:border-slate-200/90 lg:shadow-sm", cartOpen ? "block" : "hidden")}>
            {cartPanel}
          </aside>
        </div>
      )}

      {cart.length > 0 && !cartOpen && (
        <div className="fixed inset-x-3 bottom-[4.5rem] z-30 lg:hidden">
          <button type="button" onClick={() => setCartOpen(true)} className="flex w-full items-center justify-between rounded-xl bg-navy-900 px-4 py-3.5 text-white shadow-xl">
            <span className="flex items-center gap-2 text-sm font-medium"><ShoppingCart className="h-5 w-5" /> {itemCount} item{itemCount === 1 ? "" : "s"}</span>
            <span className="tabular text-base font-semibold">{calc.t ? app.money(calc.t.totalCents / 100) : ""} →</span>
          </button>
        </div>
      )}

      {/* Confirmation */}
      <Modal
        open={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Confirm sale"
        description="Please review the details. The sale is saved when you confirm."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOpen(false)} disabled={submitting}>Back</Button>
            <Button variant="accent" onClick={submit} loading={submitting} disabled={!canCharge}>{submitting ? "Saving…" : "Confirm & complete sale"}</Button>
          </>
        }
      >
        {calc.t && (
          <div className="space-y-4">
            {submitError && <Alert tone="error">{submitError}</Alert>}
            <dl className="tabular space-y-1.5 text-sm">
              <div className="flex justify-between"><dt className="text-slate-600">Items</dt><dd>{itemCount}</dd></div>
              <div className="flex justify-between">
                <dt className="text-slate-600">Payment</dt>
                <dd className="capitalize font-semibold text-slate-900">
                  {method} {method === "transfer" ? `(${transferChannel})` : method === "card" ? `(${cardChannel})` : ""}
                </dd>
              </div>
              {method === "transfer" && transferRef && (
                <div className="flex justify-between"><dt className="text-slate-600">Session ID / Ref</dt><dd className="font-mono text-xs">{transferRef}</dd></div>
              )}
              {method === "transfer" && senderName && (
                <div className="flex justify-between"><dt className="text-slate-600">Sender Account</dt><dd className="font-medium text-slate-900">{senderName}</dd></div>
              )}
              {method === "card" && cardRef && (
                <div className="flex justify-between"><dt className="text-slate-600">POS Slip Ref</dt><dd className="font-mono text-xs">{cardRef}</dd></div>
              )}
              {method === "cash" && tenderedCents !== null && (
                <>
                  <div className="flex justify-between"><dt className="text-slate-600">Cash received</dt><dd>{app.money(tenderedCents / 100)}</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-600">Change due</dt><dd className="font-semibold text-emerald-700">{app.money(Math.max(0, changeCents) / 100)}</dd></div>
                </>
              )}
              <div className="flex justify-between border-t border-slate-200 pt-2 text-xl font-semibold text-slate-900"><dt>Total</dt><dd>{app.money(calc.t.totalCents / 100)}</dd></div>
            </dl>
            <button type="button" onClick={() => setShowPreview((s) => !s)} aria-expanded={showPreview} className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Live receipt preview <ChevronDown className={cn("h-4 w-4 transition-transform", showPreview && "rotate-180")} />
            </button>
            {showPreview && previewSale && resolvedBusiness && (
              <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200 bg-slate-100 p-3">
                <div className="shadow"><ReceiptView sale={previewSale} business={resolvedBusiness} preview /></div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Success */}
      <Modal
        open={!!completed}
        onClose={() => setCompleted(null)}
        title="Sale complete"
        footer={<Button variant="accent" onClick={() => { setCompleted(null); searchRef.current?.focus(); }}>Start new sale</Button>}
      >
        {completed && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl bg-emerald-50 p-4">
              <CheckCircle2 className="h-9 w-9 shrink-0 text-emerald-600" aria-hidden />
              <div>
                <p className="font-semibold text-emerald-900">Receipt {completed.sale.receiptNumber}</p>
                <p className="tabular text-sm text-emerald-800">
                  Total {app.money(completed.sale.total)}
                  {Number(completed.sale.changeDue) > 0 && <> · Change due <strong>{app.money(completed.sale.changeDue)}</strong></>}
                </p>
              </div>
            </div>
            {completed.duplicate && <Alert tone="info">This request was already processed — no duplicate sale was created.</Alert>}
            <ReceiptActions sale={completed.sale} business={completed.business} />
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100 p-3">
              <div className="shadow"><ReceiptView sale={completed.sale} business={completed.business} /></div>
            </div>
          </div>
        )}
      </Modal>

      {/* Quick-add customer */}
      <Modal
        open={custModal}
        onClose={() => setCustModal(false)}
        title="Add customer"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCustModal(false)}>Cancel</Button>
            <Button onClick={addCustomer} loading={custBusy} disabled={!newCust.name.trim()}>Save customer</Button>
          </>
        }
      >
        <div className="space-y-4">
          {custErr && <Alert tone="error">{custErr}</Alert>}
          <TextField label="Name" value={newCust.name} onChange={(e) => setNewCust((c) => ({ ...c, name: e.target.value }))} required autoFocus />
          <TextField label="Phone (optional)" type="tel" value={newCust.phone} onChange={(e) => setNewCust((c) => ({ ...c, phone: e.target.value }))} />
        </div>
      </Modal>

      {/* Camera barcode scanner */}
      <Modal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        title="Scan product barcode"
        size="sm"
        footer={<Button variant="secondary" onClick={() => setScannerOpen(false)}>Close</Button>}
      >
        <div className="space-y-3">
          <p className="text-xs text-slate-600">Point the camera at a manufacturer or shop-generated barcode.</p>
          <BarcodeScanner
            disabled={!scannerOpen}
            onDetected={(code) => {
              void lookupBarcode(code);
            }}
          />
        </div>
      </Modal>

      {/* Pending offline sales queue */}
      <Modal
        open={pendingModalOpen}
        onClose={() => setPendingModalOpen(false)}
        title="Pending Offline Sales"
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPendingModalOpen(false)}>Close</Button>
            {online && pendingSales.length > 0 && (
              <Button onClick={() => void runSync()} loading={syncing}>
                <RefreshCw className="h-4 w-4" aria-hidden /> Sync all
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-3">
          {pendingSales.length === 0 ? (
            <p className="text-sm text-slate-600">All offline sales have been synchronised.</p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {pendingSales.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 p-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">
                      {item.previewSale.receiptNumber} · {app.money(item.previewSale.total)}
                    </p>
                    <p className="text-xs text-slate-500">
                      {new Date(item.createdAt).toLocaleString()} · {item.payload.paymentMethod} · Status:{" "}
                      <span className={item.status === "failed" ? "font-semibold text-red-600" : "font-medium text-amber-700"}>
                        {item.status}
                      </span>
                    </p>
                    {item.lastError && <p className="mt-1 text-xs text-red-600">{item.lastError}</p>}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      await removePendingSale(item.id);
                      await refreshOfflineState();
                      toast.success("Removed pending offline sale");
                    }}
                    aria-label={`Discard ${item.previewSale.receiptNumber}`}
                  >
                    <Trash2 className="h-4 w-4 text-red-500" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>
    </div>
  );
}
