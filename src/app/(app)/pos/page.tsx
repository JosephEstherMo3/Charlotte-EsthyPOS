"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Banknote,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  Gift,
  Laptop,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Shirt,
  Smartphone,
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
import { Alert, Badge, Button, cn, EmptyState, ErrorState, Input, Modal, PageLoader, Select, TextField, useToast } from "@/components/ui";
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
import {
  enqueueSaleToHub,
  getHubConfig,
  HubRejectedError,
  isHubConfigured,
  pullCatalogFromHub,
  pushCatalogToHub,
} from "@/lib/offline/hub";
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
  imageUrl?: string | null;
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
type PayTab = "cash" | "card" | "transfer" | "mobile";
type Calc = { t: Totals; error?: undefined } | { t?: undefined; error: string };

const PAY_TABS: { id: PayTab; method: Method; label: string; icon: typeof Banknote }[] = [
  { id: "cash", method: "cash", label: "Cash", icon: Banknote },
  { id: "card", method: "card", label: "Card", icon: CreditCard },
  { id: "transfer", method: "transfer", label: "Bank Transfer", icon: Landmark },
  { id: "mobile", method: "transfer", label: "Mobile Money", icon: Smartphone },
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
  const [payTab, setPayTab] = useState<PayTab>("cash");
  const [tendered, setTendered] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [hasDraft, setHasDraft] = useState(false);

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
        listPendingSales(app.business.id, app.user.id),
      ]);
      if (snap) setOfflineSnap(snap);
      setPendingSales(queue);
    } catch {
      /* IndexedDB unavailable */
    }
  }, [app.business.id, app.user.id]);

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
      const hubCfg = getHubConfig(app.business.id);
      if (isHubConfigured(hubCfg)) {
        void pushCatalogToHub(hubCfg, { ...snap, allowNegativeStock: settings.allowNegativeStock }).catch(() => {});
      }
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
          listPendingSales(app.business.id, app.user.id),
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

  const draftStorageKey = `esthy_pos_draft_${app.business.id}_${app.user.id}`;

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        setHasDraft(Boolean(localStorage.getItem(draftStorageKey)));
      } catch {
        /* ignore storage errors */
      }
    });
    return () => {
      active = false;
    };
  }, [draftStorageKey]);

  function saveDraft() {
    if (cart.length === 0) return;
    try {
      localStorage.setItem(
        draftStorageKey,
        JSON.stringify({
          cart,
          customerId,
          discountType,
          discountValue,
          payTab,
          method,
          savedAt: new Date().toISOString(),
        }),
      );
      setHasDraft(true);
      toast.success("Sale saved as draft");
    } catch {
      toast.error("Could not save draft locally");
    }
  }

  function loadDraft() {
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        cart?: CartLine[];
        customerId?: string;
        discountType?: DiscountType;
        discountValue?: string;
        payTab?: PayTab;
        method?: Method;
      };
      if (Array.isArray(parsed.cart) && parsed.cart.length > 0) {
        setCart(parsed.cart);
        setCustomerId(parsed.customerId ?? "");
        setDiscountType(parsed.discountType ?? "none");
        setDiscountValue(parsed.discountValue ?? "");
        if (parsed.payTab) setPayTab(parsed.payTab);
        if (parsed.method) setMethod(parsed.method);
        toast.success("Resumed saved draft");
      }
    } catch {
      toast.error("Saved draft could not be loaded");
    }
  }

  function clearDraft() {
    try {
      localStorage.removeItem(draftStorageKey);
      setHasDraft(false);
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (!online) {
      const hubCfg = getHubConfig(app.business.id);
      if (isHubConfigured(hubCfg)) {
        void pullCatalogFromHub(hubCfg, app.business.id)
          .then((hubSnap) => {
            if (hubSnap) {
              setOfflineSnap(hubSnap);
              void saveCatalogSnapshot(hubSnap);
            }
          })
          .catch(() => {});
      }
      return;
    }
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

  function addLine(item: { productId: string; variantId?: string; unitCount?: number; name: string; sku: string | null; imageUrl?: string | null; price: number; stock: number }) {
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
      imageUrl: p.imageUrl,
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
      const matchedProduct = list.find((p) => p.id === prod.id);
      addLine({
        productId: prod.id,
        variantId: variant?.id,
        unitCount: uc,
        name,
        sku: variant?.sku ?? prod.sku,
        imageUrl: matchedProduct?.imageUrl ?? null,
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
      const offlineRecord: PendingSaleRecord = {
        id: idempotencyKey,
        businessId: app.business.id,
        cashierId: app.user.id,
        createdAt: new Date().toISOString(),
        payload: { ...payload, isOfflineSync: true, idempotencyKey },
        previewSale: offlineSale,
        status: "pending",
        attempts: 0,
        lastError: null,
      };
      const hubCfg = getHubConfig(app.business.id);
      let savedToHub = false;
      if (isHubConfigured(hubCfg)) {
        try {
          await enqueueSaleToHub(hubCfg, offlineRecord);
          savedToHub = true;
        } catch (hubErr) {
          if (hubErr instanceof HubRejectedError) {
            throw hubErr;
          }
          /* Fall back to browser IndexedDB if LAN hub is unreachable */
        }
      }
      if (!savedToHub) {
        await enqueueOfflineSale(offlineRecord);
      }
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
      setPayTab("cash");
      setMethod("cash");
      clearDraft();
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
      setPayTab("cash");
      setMethod("cash");
      clearDraft();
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
    <div className="flex h-full flex-col bg-white">
      {/* Current Sale Header */}
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[#e8edf5] bg-white/95 px-4 py-3.5 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[#0b1430] text-amber-400">
            <ShoppingCart className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="text-sm font-bold tracking-[-0.015em] text-[#0f172a]">Current Sale</h2>
            <p className="text-[11px] text-[#64748b]">
              {itemCount === 0 ? "No items added" : `${itemCount} item${itemCount === 1 ? "" : "s"} in cart`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {hasDraft && cart.length === 0 && (
            <Button variant="secondary" size="sm" onClick={loadDraft}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Resume draft
            </Button>
          )}
          {cart.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setCart([])}>
              Clear
            </Button>
          )}
          <button
            type="button"
            aria-label="Close cart"
            onClick={() => setCartOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Cart Items */}
      <div className="flex-1 overflow-y-auto">
        {cart.length === 0 ? (
          <div className="flex min-h-[320px] flex-col items-center justify-center p-8 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-[#e8edf5] bg-[#f8faff] text-[#0b1430] shadow-xs">
              <ShoppingCart className="h-7 w-7 text-[#16366d]" aria-hidden />
            </div>
            <h3 className="text-base font-bold text-[#0f172a]">Cart is empty</h3>
            <p className="mt-1 max-w-[220px] text-xs leading-relaxed text-[#64748b]">
              Select a product from the catalogue or scan a barcode to start a sale.
            </p>
            {hasDraft && (
              <Button variant="secondary" size="sm" className="mt-4" onClick={loadDraft}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Resume saved draft
              </Button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-[#eef3f9]">
            {cart.map((l) => {
              const uc = l.unitCount ?? 1;
              const lineKey = `${l.productId}:${l.variantId ?? ""}:${uc}`;
              return (
                <li key={lineKey} className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-[#f8faff]/70">
                  {/* Product thumbnail */}
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[9px] border border-[#e8edf5] bg-[#f8faff]">
                    {l.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="text-sm font-bold text-[#53617a]" aria-hidden>
                        {l.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </div>

                  {/* Name, unit price, controls */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#0f172a]">{l.name}</p>
                        <p className="tabular text-xs text-[#64748b]">{app.money(l.price)} each</p>
                      </div>
                      <p className="tabular shrink-0 text-sm font-bold text-[#0b1430]">
                        {app.money((toCents(l.price) * l.qty) / 100)}
                      </p>
                    </div>

                    <div className="mt-2 flex items-center justify-between">
                      <div className="inline-flex items-center rounded-[9px] border border-[#dfe6f0] bg-white">
                        <button
                          type="button"
                          aria-label={`Decrease ${l.name}`}
                          onClick={() => setQty(l.productId, l.qty - 1, l.variantId, uc)}
                          className="flex h-8 w-8 items-center justify-center text-[#53617a] hover:bg-[#f8faff] hover:text-[#0f172a]"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <input
                          aria-label={`Quantity of ${l.name}`}
                          inputMode="numeric"
                          value={l.qty}
                          onChange={(e) => setQty(l.productId, parseInt(e.target.value, 10), l.variantId, uc)}
                          className="tabular h-8 w-11 border-x border-[#dfe6f0] text-center text-xs font-semibold text-[#0f172a] focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`Increase ${l.name}`}
                          onClick={() => setQty(l.productId, l.qty + 1, l.variantId, uc)}
                          className="flex h-8 w-8 items-center justify-center text-[#53617a] hover:bg-[#f8faff] hover:text-[#0f172a]"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${l.name}`}
                        onClick={() =>
                          setCart((p) =>
                            p.filter(
                              (x) =>
                                !(
                                  x.productId === l.productId &&
                                  (x.variantId ?? null) === (l.variantId ?? null) &&
                                  (x.unitCount ?? 1) === uc
                                ),
                            ),
                          )
                        }
                        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Checkout Controls */}
      {cart.length > 0 && (
        <div className="space-y-4 border-t border-[#e8edf5] bg-[#f8faff]/80 p-4">
          {/* Customer Selection */}
          <div className="flex gap-2">
            <Select aria-label="Customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="flex-1">
              <option value="">Walk-in customer (optional)</option>
              {customersList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.phone ? ` · ${c.phone}` : ""}
                </option>
              ))}
            </Select>
            {app.can("customers.manage") && (
              <Button variant="secondary" aria-label="Add customer" onClick={() => setCustModal(true)}>
                <UserPlus className="h-4 w-4" />
              </Button>
            )}
          </div>

          {/* Discount */}
          <div className="grid grid-cols-2 gap-2">
            <Select
              aria-label="Discount type"
              value={discountType}
              onChange={(e) => {
                setDiscountType(e.target.value as DiscountType);
                setDiscountValue("");
              }}
            >
              <option value="none">No discount</option>
              <option value="percent">Discount %</option>
              <option value="fixed">Discount amount</option>
            </Select>
            <Input
              aria-label="Discount value"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              disabled={discountType === "none"}
              value={discountValue}
              onChange={(e) => setDiscountValue(e.target.value)}
              placeholder={discountType === "percent" ? "0 %" : "0.00"}
            />
          </div>
          {calc.error && <Alert tone="error">{calc.error}</Alert>}

          {/* Totals Summary */}
          <dl className="tabular space-y-1.5 rounded-[12px] border border-[#e8edf5] bg-white p-3.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-[#64748b]">Subtotal</dt>
              <dd className="font-medium text-[#0f172a]">{calc.t ? app.money(calc.t.subtotalCents / 100) : "—"}</dd>
            </div>
            {calc.t && calc.t.discountCents > 0 && (
              <div className="flex justify-between text-emerald-700">
                <dt>Discount</dt>
                <dd className="font-medium">−{app.money(calc.t.discountCents / 100)}</dd>
              </div>
            )}
            {Number(settings.taxRate) > 0 && calc.t && (
              <div className="flex justify-between">
                <dt className="text-[#64748b]">
                  {settings.taxName} ({Number(settings.taxRate)}%{settings.taxInclusive ? " incl." : ""})
                </dt>
                <dd className="font-medium text-[#0f172a]">{app.money(calc.t.taxCents / 100)}</dd>
              </div>
            )}
            <div className="flex items-baseline justify-between border-t border-[#e8edf5] pt-2 text-base font-bold text-[#0b1430]">
              <dt>Grand Total</dt>
              <dd className="text-lg">{calc.t ? app.money(calc.t.totalCents / 100) : "—"}</dd>
            </div>
          </dl>

          {/* Payment Method */}
          <fieldset>
            <div className="mb-2 flex items-center justify-between">
              <legend className="text-xs font-semibold uppercase tracking-wider text-[#53617a]">Payment method</legend>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[#16366d]">
                <input
                  type="checkbox"
                  checked={splitMode}
                  onChange={(e) => {
                    setSplitMode(e.target.checked);
                    setSplitPayments([]);
                    setSplitAmount("");
                  }}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-[#0b1430]"
                />
                Split payment
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2">
              {PAY_TABS.map((tab) => {
                const active = payTab === tab.id;
                return (
                  <label
                    key={tab.id}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-[9px] border px-3 py-2.5 text-xs font-semibold transition-all has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#4380fa]",
                      active
                        ? "border-[#0b1430] bg-[#0b1430] text-white shadow-xs"
                        : "border-[#dfe6f0] bg-white text-[#27334b] hover:bg-[#f8faff]",
                    )}
                  >
                    <input
                      type="radio"
                      name="method"
                      value={tab.id}
                      checked={active}
                      onChange={() => {
                        setPayTab(tab.id);
                        setMethod(tab.method);
                        if (tab.id === "mobile" && !["OPay", "PalmPay", "Moniepoint", "Kuda Bank"].includes(transferChannel)) {
                          setTransferChannel("OPay");
                        } else if (tab.id === "transfer" && ["OPay", "PalmPay"].includes(transferChannel)) {
                          setTransferChannel("GTBank");
                        }
                      }}
                      className="sr-only"
                    />
                    <tab.icon className={cn("h-4 w-4 shrink-0", active ? "text-amber-400" : "text-[#53617a]")} aria-hidden />
                    <span className="truncate">{tab.label}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {splitMode && (
            <div className="space-y-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 text-xs">
              <div className="flex items-center justify-between font-medium">
                <span className="text-slate-700">Paid: {app.money(splitPaidCents / 100)}</span>
                <span className={splitRemainingCents > 0 ? "font-semibold text-amber-700" : "font-semibold text-emerald-700"}>
                  {splitRemainingCents > 0 ? `Remaining: ${app.money(splitRemainingCents / 100)}` : "Fully covered"}
                </span>
              </div>
              {splitPayments.length > 0 && (
                <ul className="divide-y divide-indigo-100 rounded-lg border border-indigo-100 bg-white">
                  {splitPayments.map((sp, idx) => (
                    <li key={idx} className="flex items-center justify-between px-2.5 py-1.5">
                      <span className="font-medium capitalize text-slate-800">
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
              <div className="flex items-end gap-2">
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
              <div className="flex flex-wrap gap-1.5">
                {quick.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setTendered((q / 100).toFixed(2))}
                    className="tabular rounded-full border border-[#dfe6f0] bg-white px-3 py-1 text-xs font-medium text-[#27334b] hover:bg-[#eef3f9]"
                  >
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
                <span className="flex items-center gap-1.5 text-xs font-bold text-blue-950">
                  {payTab === "mobile" ? <Smartphone className="h-4 w-4 text-[#0c4a9e]" /> : <Landmark className="h-4 w-4 text-[#0c4a9e]" />}
                  {payTab === "mobile" ? "Mobile Money (OPay / PalmPay)" : "Validated Bank Transfer"}
                </span>
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-800">Secure Verification</span>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Select Bank / Mobile Money Channel</label>
                <Select value={transferChannel} onChange={(e) => setTransferChannel(e.target.value)} className="w-full text-xs">
                  {TRANSFER_CHANNELS.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.label}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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

              <label className="flex cursor-pointer select-none items-start gap-2.5 pt-1">
                <input
                  type="checkbox"
                  checked={transferVerified}
                  onChange={(e) => setTransferVerified(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="text-xs leading-tight text-slate-700">
                  <strong className="text-emerald-800">I have confirmed the credit alert</strong> in the store&apos;s account.
                </span>
              </label>
            </div>
          )}

          {method === "card" && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                  <CreditCard className="h-4 w-4 text-[#0c4a9e]" /> Card / POS Machine Payment
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">Terminal Verification</span>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">POS Machine / Card Channel</label>
                <Select value={cardChannel} onChange={(e) => setCardChannel(e.target.value)} className="w-full text-xs">
                  {CARD_CHANNELS.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.label}
                    </option>
                  ))}
                </Select>
              </div>

              <TextField
                label="POS Terminal Slip Reference / RRN (optional)"
                value={cardRef}
                onChange={(e) => setCardRef(e.target.value)}
                placeholder="Approval code or RRN from slip (e.g. 00049281)"
              />

              <label className="flex cursor-pointer select-none items-start gap-2.5 pt-1">
                <input
                  type="checkbox"
                  checked={cardVerified}
                  onChange={(e) => setCardVerified(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="text-xs leading-tight text-slate-700">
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

          {/* Clearly Differentiated Checkout Actions: Save Draft & Complete Sale */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[auto_1fr]">
            <Button type="button" variant="secondary" size="lg" onClick={saveDraft} className="whitespace-nowrap">
              <Bookmark className="h-4 w-4 text-[#16366d]" aria-hidden />
              Save Draft
            </Button>
            <Button
              type="button"
              size="lg"
              className="w-full bg-[#0b1430] text-white shadow-md hover:bg-[#16366d] ring-1 ring-amber-400/30"
              disabled={!canCharge}
              onClick={() => {
                setSubmitError("");
                setConfirmOpen(true);
              }}
            >
              {splitMode
                ? splitRemainingCents > 0
                  ? `Add ${app.money(splitRemainingCents / 100)} more`
                  : `Complete Sale · ${calc.t ? app.money(calc.t.totalCents / 100) : ""}`
                : method === "transfer" && !transferVerified
                ? "Verify transfer to complete"
                : method === "card" && !cardVerified
                ? "Confirm card to complete"
                : method === "cash" && tenderedCents !== null && tenderedCents < totalCents
                ? `Short by ${app.money((totalCents - tenderedCents) / 100)}`
                : `Complete Sale · ${calc.t ? app.money(calc.t.totalCents / 100) : ""}`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div>
      {/* Compact New Sale Header */}
      <div className="mb-5 flex flex-col gap-3 rounded-[16px] border border-[#e8edf5] bg-white px-5 py-4 shadow-[0_8px_28px_rgba(28,53,96,0.04)] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[radial-gradient(ellipse_at_20%_20%,#16366d_0%,#0b1430_100%)] text-amber-400 shadow-sm ring-1 ring-amber-400/25">
            <ShoppingCart className="h-5 w-5" aria-hidden />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold tracking-[-0.025em] text-[#0f172a] sm:text-2xl">New Sale</h1>
              <span className="hidden rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800 ring-1 ring-amber-400/30 sm:inline-flex">
                POS Register
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#64748b] sm:text-sm">
              Search or scan products, build the cart, and take payment.
            </p>
          </div>
        </div>

        {/* Online / Offline Synchronization Indicator */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div
            className={cn(
              "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 font-semibold",
              online
                ? "border-[#e8edf5] bg-[#f8faff] text-[#27334b]"
                : "border-amber-300 bg-amber-50 text-amber-800",
            )}
          >
            {online ? (
              <>
                <span className="h-2 w-2 rounded-full bg-[#24be9a] shadow-[0_0_0_3px_rgba(36,190,154,0.16)]" />
                <Wifi className="h-3.5 w-3.5 text-[#24be9a]" aria-hidden />
                <span>Online</span>
              </>
            ) : (
              <>
                <WifiOff className="h-3.5 w-3.5 text-amber-700" aria-hidden />
                <span>Offline mode</span>
              </>
            )}
            {offlineSnap && (
              <span className="hidden font-normal text-[#64748b] md:inline">
                · {offlineSnap.products.length} cached
              </span>
            )}
          </div>

          {pendingSales.length > 0 && (
            <button
              type="button"
              onClick={() => setPendingModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-200"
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
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_410px]">
          <section aria-label="Products" className="min-w-0">
            {/* Search & Camera Barcode Scan */}
            <div className="mb-4 flex flex-col gap-2.5 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8490a5]" aria-hidden />
                <input
                  ref={searchRef}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={onSearchKey}
                  aria-label="Search products by name, SKU or barcode"
                  placeholder="Search name, SKU, alias or scan barcode…"
                  className="h-11 w-full rounded-[10px] border border-[#dfe6f0] bg-white pl-10 pr-3 text-sm text-[#0f172a] shadow-xs placeholder:text-[#a3adbd] transition-all focus:border-[#4380fa] focus:outline-none focus:ring-4 focus:ring-[#4380fa]/10"
                  autoFocus
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setScannerOpen(true)}
                className="h-11 shrink-0 gap-2 border-[#dfe6f0] bg-white px-4 text-[#0b1430]"
              >
                <ScanBarcode className="h-4 w-4 text-[#174fe1]" aria-hidden />
                Camera scan
              </Button>
            </div>

            {/* Category Filters */}
            {categoriesList.length > 0 && (
              <div className="mb-4 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Categories">
                {[{ id: "", name: "All" }, ...categoriesList].map((c) => {
                  const active = category === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCategory(c.id)}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-all",
                        active
                          ? "border-[#0b1430] bg-[#0b1430] text-white shadow-xs ring-1 ring-amber-400/25"
                          : "border-[#dfe6f0] bg-white text-[#53617a] hover:border-[#c9d4e4] hover:text-[#0f172a]",
                      )}
                    >
                      {c.id !== "" && getCategoryIcon(c.name)}
                      <span>{c.name}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {list.length === 0 ? (
              <div className="rounded-[16px] border border-dashed border-[#dfe6f0] bg-white">
                <EmptyState
                  icon={<Package className="h-6 w-6" />}
                  title="No products yet"
                  description="Add products to your catalogue before making a sale."
                  action={
                    app.can("products.manage") ? (
                      <Link href="/products" className="inline-flex h-10 items-center rounded-[9px] bg-[#0b1430] px-4 text-sm font-semibold text-white">
                        Add products
                      </Link>
                    ) : undefined
                  }
                />
              </div>
            ) : filtered.length === 0 ? (
              <div className="rounded-[16px] border border-[#e8edf5] bg-white">
                <EmptyState icon={<Search className="h-6 w-6" />} title="No matching products" description="Try a different search or category." />
              </div>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {filtered.map((p) => {
                  const out = !allowNeg && p.stockQty <= 0;
                  const inCart = cart.find((l) => l.productId === p.id)?.qty ?? 0;
                  return (
                    <li key={p.id} className="h-full">
                      <div
                        className={cn(
                          "group relative flex h-full flex-col overflow-hidden rounded-[14px] border bg-white transition-all duration-150 hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(28,53,96,0.08)]",
                          inCart > 0 ? "border-[#174fe1] ring-1 ring-[#174fe1]/40" : "border-[#e8edf5]",
                          out && "opacity-65",
                        )}
                      >
                        <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-[#f8faff]">
                          {p.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.imageUrl} alt={p.name} className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]" loading="lazy" />
                          ) : (
                            <span className="text-3xl font-bold text-[#c5d2ee]" aria-hidden>
                              {p.name.slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          {inCart > 0 && (
                            <span className="absolute right-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-[#0b1430] px-1.5 text-[11px] font-bold text-amber-400 shadow-sm ring-1 ring-amber-400/30">
                              {inCart}
                            </span>
                          )}
                          <span
                            className={cn(
                              "absolute left-2 bottom-2 rounded-full px-2 py-0.5 text-[10px] font-semibold backdrop-blur-xs",
                              out
                                ? "bg-red-50/95 text-red-700 ring-1 ring-red-200"
                                : p.isLow
                                ? "bg-amber-50/95 text-amber-800 ring-1 ring-amber-200"
                                : "bg-white/90 text-[#53617a] ring-1 ring-[#e8edf5]",
                            )}
                          >
                            {out ? "Out of stock" : `${p.stockQty} left`}
                          </span>
                        </div>

                        <div className="flex flex-1 flex-col gap-2 p-3">
                          <div className="min-h-[2.4rem]">
                            <p className="line-clamp-2 text-sm font-semibold leading-snug text-[#0f172a]">{p.name}</p>
                          </div>
                          <p className="tabular text-base font-bold text-[#0b1430]">{app.money(p.price)}</p>
                          <Button
                            type="button"
                            size="sm"
                            variant={inCart > 0 ? "primary" : "secondary"}
                            disabled={out}
                            onClick={() => add(p)}
                            className={cn(
                              "mt-auto w-full",
                              inCart === 0 && "border-[#dfe6f0] text-[#0b1430] hover:border-[#0b1430] hover:bg-[#0b1430] hover:text-white",
                            )}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden />
                            {out ? "Unavailable" : inCart > 0 ? "Add another" : "Add to Cart"}
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <aside aria-label="Cart" className={cn("fixed inset-0 z-40 overflow-y-auto bg-white lg:sticky lg:top-20 lg:z-auto lg:block lg:max-h-[calc(100dvh-6rem)] lg:overflow-hidden lg:rounded-[16px] lg:border lg:border-[#e8edf5] lg:shadow-[0_12px_36px_rgba(28,53,96,0.06)]", cartOpen ? "block" : "hidden")}>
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
                  {item.status === "failed" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={async () => {
                        await removePendingSale(item.id);
                        await refreshOfflineState();
                        toast.success("Removed failed offline sale");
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
      </Modal>
    </div>
  );
}
