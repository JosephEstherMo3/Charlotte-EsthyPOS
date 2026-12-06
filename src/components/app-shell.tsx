"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BarChart3,
  ChevronDown,
  Store,
  Bell,
  ChevronRight,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MoreHorizontal,
  Package,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Users,
  WifiOff,
  X,
  Sparkles,
  RefreshCw,
} from "lucide-react";
import { Attribution, BrandLogo, BrandSidebarLogo } from "@/components/brand";
import { useApp } from "@/components/app-context";
import { PosLockOverlay, useTerminalLock } from "@/components/pos-lock-overlay";
import { cn } from "@/components/ui";
import { apiFetch, useApi, useOnline } from "@/lib/client";
import { clearEmbeddedSession } from "@/lib/embedded-session";
import { clearOfflineUserSession } from "@/lib/offline/db";
import { navForRole, ROLE_LABELS, type NavItem } from "@/lib/permissions";
import { FloatingAIAssistant } from "@/components/floating-ai-assistant";

const ICONS = {
  dashboard: LayoutDashboard,
  pos: ShoppingCart,
  receipts: Receipt,
  products: Package,
  customers: Users,
  reports: BarChart3,
  intelligence: Sparkles,
  sync: RefreshCw,
  team: ShieldCheck,
  settings: Settings,
} as const;

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(href + "/");
}

function SideNav({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main navigation" className="flex flex-col gap-1">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm font-medium transition-all",
              active
                ? "bg-[linear-gradient(105deg,rgba(23,79,225,0.45),rgba(19,123,232,0.32))] text-white font-semibold ring-1 ring-[#45d8ea]/30 shadow-xs"
                : "text-[#aab7d2] hover:bg-white/[0.06] hover:text-white",
            )}
          >
            <Icon className={cn("h-[18px] w-[18px]", active ? "text-[#38d1df]" : "text-[#7797d2] group-hover:text-white")} aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

function SidebarBody({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const { business, user, role } = useApp();
  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Subtle concentric ring accent matching login brand-panel */}
      <div
        aria-hidden
        className="pointer-events-none absolute -right-40 bottom-10 h-72 w-72 rounded-full border border-[#4c83d8]/15 shadow-[0_0_0_32px_rgba(76,131,216,0.04)]"
      />
      <div className="relative z-10 px-5 py-5">
        <Link href="/dashboard" onClick={onNavigate} className="flex items-center gap-3">
          <img src="/logo-badge.png" alt="Esthy-POS badge" className="h-[34px] w-10 object-contain" />
          <div>
            <strong className="block text-base font-bold tracking-[-0.03em] text-white">
              Esthy-POS
              <span className="ml-1 text-[10px] font-bold text-[#38d1df]">OS</span>
            </strong>
            <small className="mt-0.5 block text-[11px] text-[#aab7d2]">Intelligent Retail System</small>
          </div>
        </Link>
      </div>
      <div className="relative z-10 mx-4 mb-4 rounded-[10px] border border-[#4c83d8]/25 bg-white/[0.04] px-3 py-2.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#7797d2]">Active Business</p>
        <p className="mt-0.5 truncate text-sm font-semibold text-white">{business.name}</p>
      </div>
      <div className="relative z-10 flex-1 overflow-y-auto px-3">
        <SideNav items={items} onNavigate={onNavigate} />
      </div>
      <div className="relative z-10 border-t border-white/10 px-5 py-4">
        <p className="truncate text-sm font-semibold text-white">{user.fullName}</p>
        <p className="text-xs text-[#aab7d2]">{ROLE_LABELS[role]}</p>
      </div>
    </div>
  );
}

function useClickOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

function Notifications() {
  const { can } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));
  const { data } = useApi<{ lowStock: { count: number; items: { id: string; name: string; stockQty: number }[] } }>(can("products.view") ? "/api/notifications" : null);
  const count = data?.lowStock.count ?? 0;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications${count ? `, ${count} low stock alerts` : ""}`}
        aria-expanded={open}
        className="relative rounded-xl p-2.5 text-slate-600 hover:bg-slate-100 transition-colors"
      >
        <Bell className="h-5 w-5" />
        {count > 0 && <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white">{count > 9 ? "9+" : count}</span>}
      </button>
      {open && (
        <div className="ce-fade-in absolute right-0 z-40 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
          <p className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Low stock alerts</p>
          {count === 0 ? (
            <p className="px-2 py-4 text-sm text-slate-500">All products are sufficiently stocked.</p>
          ) : (
            <ul>
              {data?.lowStock.items.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 text-sm">
                  <span className="truncate text-slate-800">{i.name}</span>
                  <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">{i.stockQty} left</span>
                </li>
              ))}
            </ul>
          )}
          {count > 0 && (
            <Link href="/products?filter=low" onClick={() => setOpen(false)} className="mt-1 block rounded-lg px-2 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50">
              View all in inventory →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const { user, business, role } = useApp();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));
  const initials = user.fullName.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();

  async function signOut() {
    setBusy(true);
    try {
      await apiFetch("/api/auth/logout", { method: "POST", body: {} });
    } finally {
      await clearOfflineUserSession(business.id).catch(() => {});
      clearEmbeddedSession();
      window.location.replace("/login");
    }
  }

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Account menu" className="flex items-center gap-2.5 rounded-[10px] p-1.5 pr-2.5 hover:bg-[#eef3f9]/80 transition-colors">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[linear-gradient(105deg,#174fe1,#137be8)] text-xs font-bold text-white shadow-sm ring-2 ring-white">{initials}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-32 truncate text-sm font-semibold text-slate-900">{user.fullName}</span>
          <span className="block text-xs text-slate-500">{ROLE_LABELS[role]}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden />
      </button>
      {open && (
        <div className="ce-fade-in absolute right-0 z-40 mt-2 w-60 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
          <div className="border-b border-slate-100 px-2 pb-2">
            <p className="truncate text-sm font-semibold text-slate-900">{user.fullName}</p>
            <p className="truncate text-xs text-slate-500">{user.email}</p>
          </div>
          <Link href="/settings" onClick={() => setOpen(false)} className="mt-1 flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-slate-700 hover:bg-slate-100">
            <Settings className="h-4 w-4" /> Account & settings
          </Link>
          <button type="button" onClick={signOut} disabled={busy} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-60">
            <LogOut className="h-4 w-4" /> {busy ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
    </div>
  );
}

function Breadcrumbs({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  const root = items.find((i) => i.href === "/" + parts[0]);
  return (
    <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1 text-xs text-slate-500">
      <Link href="/dashboard" className="hover:text-slate-800">Esthy-POS</Link>
      <ChevronRight className="h-3 w-3" aria-hidden />
      {parts.length > 1 ? (
        <>
          <Link href={"/" + parts[0]} className="hover:text-slate-800">{root?.label ?? parts[0]}</Link>
          <ChevronRight className="h-3 w-3" aria-hidden />
          <span aria-current="page" className="font-semibold text-slate-700">Details</span>
        </>
      ) : (
        <span aria-current="page" className="font-semibold text-slate-700">{root?.label ?? parts[0]}</span>
      )}
    </nav>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { role } = useApp();
  const items = navForRole(role);
  const pathname = usePathname();
  const router = useRouter();
  const online = useOnline();
  const [drawer, setDrawer] = useState(false);
  const [q, setQ] = useState("");
  const closeBtn = useRef<HTMLButtonElement>(null);
  const termLock = useTerminalLock();

  useEffect(() => {
    if (!drawer) return;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer]);

  const primary = ["/dashboard", "/pos", "/sales", "/products"].map((h) => items.find((i) => i.href === h)).filter(Boolean) as NavItem[];

  return (
    <div className="min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 bg-[radial-gradient(ellipse_at_14%_20%,#16366d_0%,#111d41_50%,#0b1430_100%)] lg:block">
        <SidebarBody items={items} />
      </aside>

      {/* Mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="absolute inset-0 bg-[#0b1430]/65 backdrop-blur-[2px]" onClick={() => setDrawer(false)} />
          <div className="ce-fade-in absolute inset-y-0 left-0 w-72 max-w-[85%] bg-[radial-gradient(ellipse_at_14%_20%,#16366d_0%,#111d41_50%,#0b1430_100%)] shadow-2xl">
            <button ref={closeBtn} type="button" onClick={() => setDrawer(false)} aria-label="Close menu" className="absolute right-3 top-4 z-20 rounded-lg p-1.5 text-[#aab7d2] hover:bg-white/10 hover:text-white">
              <X className="h-5 w-5" />
            </button>
            <SidebarBody items={items} onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-[#e8edf5] bg-white/90 px-4 backdrop-blur sm:px-6">
          <button type="button" onClick={() => setDrawer(true)} aria-label="Open menu" className="rounded-[9px] p-2 text-[#53617a] hover:bg-[#eef3f9] lg:hidden">
            <Menu className="h-5 w-5" />
          </button>
          <form
            role="search"
            className="relative max-w-md flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              router.push(`/sales?q=${encodeURIComponent(q.trim())}`);
              setQ("");
            }}
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8490a5]" aria-hidden />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search receipts or customers"
              placeholder="Search receipts or customers…"
              className="h-10 w-full rounded-[9px] border border-[#dfe6f0] bg-[#f8faff] pl-9 pr-3 text-sm text-[#0f172a] placeholder:text-[#a3adbd] transition-all focus:border-[#4380fa] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#4380fa]/10"
            />
          </form>
          <div className="ml-auto flex items-center gap-2">
            {/* Sync Status Header Pill */}
            <Link
              href="/sync"
              className={cn(
                "flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                online
                  ? "bg-white text-[#53617a] hover:bg-[#f8faff] ring-1 ring-[#e8edf5]"
                  : "bg-amber-50 text-amber-800 hover:bg-amber-100 ring-1 ring-amber-600/20"
              )}
              title={online ? "Central cloud synchronization active" : "Offline mode active — local queue ready"}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", online ? "bg-[#24be9a] shadow-[0_0_0_4px_rgba(36,190,154,0.14)]" : "bg-amber-500")} />
              <span className="hidden sm:inline">{online ? "Esthy Sync: Online" : "Esthy Sync: Offline"}</span>
              <span className="sm:hidden">{online ? "Synced" : "Offline"}</span>
            </Link>

            <button
              type="button"
              onClick={() => void termLock.lockNow("manual")}
              title={`Lock POS terminal (Auto-locks after ${termLock.timeoutMinutes > 0 ? `${termLock.timeoutMinutes} min` : "manual only"})`}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#dfe6f0] bg-white px-3 py-1.5 text-xs font-semibold text-[#1e293b] shadow-2xs transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-900"
            >
              <Lock className="h-3.5 w-3.5 text-amber-600" aria-hidden />
              <span className="hidden sm:inline">Lock POS</span>
            </button>

            <Notifications />
            <UserMenu />
          </div>
        </header>

        {!online && (
          <div role="alert" className="flex items-center justify-between gap-2 bg-gradient-to-r from-amber-500 to-amber-600 px-4 py-2 text-xs font-semibold text-white shadow-sm">
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
              <span>Working in Esthy Sync offline mode — local sales and transactions are safely recorded and will synchronize when connection returns.</span>
            </div>
            <Link href="/sync" className="rounded bg-black/20 px-2 py-0.5 text-[11px] underline hover:bg-black/30 shrink-0">
              Sync Monitor →
            </Link>
          </div>
        )}

        <main
          aria-hidden={termLock.locked || undefined}
          className={cn(
            "relative mx-auto min-w-0 max-w-[1400px] overflow-x-clip px-4 pb-28 pt-5 sm:px-6 lg:pb-10",
            termLock.locked && "pointer-events-none select-none blur-sm",
          )}
          key={pathname.split("/")[1]}
        >
          <Breadcrumbs items={items} />
          <div className="ce-fade-in">{children}</div>
          <footer className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t border-[#e8edf5] pt-5 text-[11px] text-[#8490a5]">
            <span className="font-bold tracking-[0.1em] text-[#53617a]">ESTHY-POS OS</span>
            <span className="italic text-[#929db0]">Created during internship at Hamplus Hub</span>
          </footer>
        </main>
      </div>

      {/* Floating AI Assistant Drawer */}
      <FloatingAIAssistant />

      {/* Terminal Lock Screen Overlay */}
      <PosLockOverlay
        locked={termLock.locked}
        lockedReason={termLock.lockedReason}
        activeCashier={termLock.activeCashier}
        teamList={termLock.teamList}
        offlineEnrollments={termLock.offlineEnrollments}
        pendingCount={termLock.pendingCount}
        onUnlocked={termLock.markUnlocked}
      />

      {/* Mobile bottom navigation */}
      <nav aria-label="Quick navigation" className="fixed inset-x-0 bottom-0 z-30 border-t border-[#e8edf5] bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)] lg:hidden">
        <ul className="mx-auto flex max-w-lg items-stretch justify-around">
          {primary.map((item) => {
            const Icon = ICONS[item.icon];
            const active = isActive(pathname, item.href);
            return (
              <li key={item.href} className="flex-1">
                <Link href={item.href} aria-current={active ? "page" : undefined} className={cn("flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium", active ? "text-[#174fe1] font-semibold" : "text-[#64748b]")}>
                  <Icon className="h-5 w-5" aria-hidden />
                  {item.label.split(" ")[0]}
                </Link>
              </li>
            );
          })}
          <li className="flex-1">
            <button type="button" onClick={() => setDrawer(true)} className="flex w-full flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-slate-500">
              <MoreHorizontal className="h-5 w-5" aria-hidden />
              More
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}
