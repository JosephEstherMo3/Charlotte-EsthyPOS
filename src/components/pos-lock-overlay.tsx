"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Delete,
  KeyRound,
  Lock,
  LogOut,
  ShieldAlert,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import { BrandLogo } from "@/components/brand";
import { Alert, Badge, Button, TextField, cn } from "@/components/ui";
import { apiFetch, useOnline } from "@/lib/client";
import { ROLE_LABELS, type Role } from "@/lib/permissions";
import {
  clearOfflineUserSession,
  countPendingSales,
  getOrCreateTerminalId,
  getTerminalLockState,
  listOfflineEnrollments,
  saveOfflineEnrollmentBundle,
  setTerminalLockState,
  type OfflinePinEnrollment,
  type TerminalLockState,
} from "@/lib/offline/db";
import {
  initializeShiftDekForPin,
  verifyOfflineAdminOverride,
  verifyOfflineSwitchCashier,
  verifyOfflineUnlock,
} from "@/lib/offline/lock";

interface TeamMemberPinInfo {
  userId: string;
  fullName: string;
  role: Role;
  hasPin: boolean;
}

interface OfflineBundleResponse {
  terminalId: string;
  posLockTimeoutMinutes: number;
  enrollments: {
    userId: string;
    fullName: string;
    email: string;
    role: string;
    offlineVerifier: string;
    lastSyncedAt: string;
  }[];
  team: TeamMemberPinInfo[];
}

export function useTerminalLock() {
  const app = useApp();
  const online = useOnline();
  const [locked, setLocked] = useState(false);
  const [lockedReason, setLockedReason] = useState<"manual" | "inactivity" | "switch" | null>(null);
  const [activeCashier, setActiveCashier] = useState({
    id: app.user.id,
    name: app.user.fullName,
    role: app.role as string,
  });
  const [teamList, setTeamList] = useState<TeamMemberPinInfo[]>([]);
  const [offlineEnrollments, setOfflineEnrollments] = useState<OfflinePinEnrollment[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const lastActivityRef = useRef<number>(0);
  const timeoutMinutes = app.settings.posLockTimeoutMinutes ?? 5;

  // Sync offline PIN enrollment bundle and local lock state on mount / online change
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [termState, enrollments, pending] = await Promise.all([
          getTerminalLockState(app.business.id),
          listOfflineEnrollments(app.business.id),
          countPendingSales(app.business.id),
        ]);
        if (cancelled) return;
        setOfflineEnrollments(enrollments);
        setPendingCount(pending);
        if (termState?.locked) {
          setLocked(true);
          setLockedReason(termState.lockedReason ?? "manual");
          if (termState.activeCashierId) {
            setActiveCashier({
              id: termState.activeCashierId,
              name: termState.activeCashierName,
              role: termState.activeCashierRole,
            });
          }
        }
      } catch {
        /* IndexedDB unavailable */
      }

      if (!online) return;
      try {
        const terminalId = getOrCreateTerminalId();
        const res = await apiFetch<OfflineBundleResponse>(
          `/api/pin/offline-bundle?terminalId=${encodeURIComponent(terminalId)}`,
        );
        if (cancelled) return;
        await saveOfflineEnrollmentBundle(app.business.id, res.enrollments);
        if (cancelled) return;
        setTeamList(res.team);
        setOfflineEnrollments(await listOfflineEnrollments(app.business.id));
      } catch {
        /* Network unavailable or session expired */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [app.business.id, online]);

  // Refresh pending count when locked
  useEffect(() => {
    if (!locked) return;
    countPendingSales(app.business.id).then(setPendingCount).catch(() => {});
  }, [app.business.id, locked]);

  const lockNow = useCallback(
    async (reason: "manual" | "inactivity" | "switch" = "manual") => {
      setLocked(true);
      setLockedReason(reason);
      try {
        const state: TerminalLockState = {
          businessId: app.business.id,
          terminalId: getOrCreateTerminalId(),
          locked: true,
          lockedAt: new Date().toISOString(),
          lockedByUserId: activeCashier.id,
          lockedReason: reason,
          activeCashierId: activeCashier.id,
          activeCashierName: activeCashier.name,
          activeCashierRole: activeCashier.role,
          timeoutMinutes,
          lastActivityAt: new Date(lastActivityRef.current).toISOString(),
        };
        await setTerminalLockState(state);
        setPendingCount(await countPendingSales(app.business.id));
      } catch {
        /* Keep UI locked even if IDB write fails */
      }
    },
    [activeCashier, app.business.id, timeoutMinutes],
  );

  const markUnlocked = useCallback(
    async (nextCashier?: { id: string; name: string; role: string }) => {
      const target = nextCashier ?? activeCashier;
      setActiveCashier(target);
      setLocked(false);
      setLockedReason(null);
      lastActivityRef.current = Date.now();
      try {
        await setTerminalLockState({
          businessId: app.business.id,
          terminalId: getOrCreateTerminalId(),
          locked: false,
          lockedAt: null,
          lockedByUserId: null,
          lockedReason: null,
          activeCashierId: target.id,
          activeCashierName: target.name,
          activeCashierRole: target.role,
          timeoutMinutes,
          lastActivityAt: new Date().toISOString(),
        });
      } catch {
        /* ignore */
      }
    },
    [activeCashier, app.business.id, timeoutMinutes],
  );

  // Automatic inactivity timer (default 5 minutes; 0 disables auto-lock)
  useEffect(() => {
    if (locked || timeoutMinutes <= 0) return;

    const timeoutMs = timeoutMinutes * 60_000;
    lastActivityRef.current = Date.now();

    const bump = () => {
      lastActivityRef.current = Date.now();
    };

    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "touchstart", "scroll"];
    for (const ev of events) {
      window.addEventListener(ev, bump, { passive: true });
    }

    const timer = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current >= timeoutMs) {
        void lockNow("inactivity");
      }
    }, 5_000);

    return () => {
      for (const ev of events) {
        window.removeEventListener(ev, bump);
      }
      window.clearInterval(timer);
    };
  }, [locked, lockNow, timeoutMinutes]);

  return {
    locked,
    lockedReason,
    activeCashier,
    teamList,
    offlineEnrollments,
    pendingCount,
    timeoutMinutes,
    lockNow,
    markUnlocked,
  };
}

interface PosLockOverlayProps {
  locked: boolean;
  lockedReason: "manual" | "inactivity" | "switch" | null;
  activeCashier: { id: string; name: string; role: string };
  teamList: TeamMemberPinInfo[];
  offlineEnrollments: OfflinePinEnrollment[];
  pendingCount: number;
  onUnlocked: (nextCashier?: { id: string; name: string; role: string }) => Promise<void>;
}

export function PosLockOverlay(props: PosLockOverlayProps) {
  if (!props.locked) return null;
  return <PosLockOverlayInner {...props} />;
}

function PosLockOverlayInner({
  lockedReason,
  activeCashier,
  teamList,
  offlineEnrollments,
  pendingCount,
  onUnlocked,
}: PosLockOverlayProps) {
  const app = useApp();
  const router = useRouter();
  const online = useOnline();
  const [tab, setTab] = useState<"unlock" | "switch" | "override">("unlock");
  const [pin, setPin] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const switchCandidates = useMemo(() => {
    if (online && teamList.length > 0) {
      return teamList.filter((m) => m.userId !== activeCashier.id && m.hasPin && m.role === "cashier");
    }
    return offlineEnrollments
      .filter((e) => e.userId !== activeCashier.id && e.role === "cashier")
      .map((e) => ({ userId: e.userId, fullName: e.fullName, role: e.role as Role, hasPin: true }));
  }, [activeCashier.id, offlineEnrollments, online, teamList]);

  const effectiveSelectedUserId = selectedUserId || switchCandidates[0]?.userId || "";

  function appendDigit(d: string) {
    if (pin.length >= 8 || busy) return;
    setErr("");
    setPin((prev) => prev + d);
  }

  function backspace() {
    if (busy) return;
    setErr("");
    setPin((prev) => prev.slice(0, -1));
  }

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!/^\d{4,8}$/.test(pin)) {
      setErr("Enter a 4 to 8 digit PIN.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      if (tab === "unlock") {
        if (online) {
          try {
            await apiFetch("/api/pin/verify", {
              method: "POST",
              body: { mode: "unlock", pin },
            });
            await initializeShiftDekForPin(app.business.id, activeCashier.id, pin).catch(() => {});
          } catch (apiErr) {
            // If network failed mid-request, fall back to offline enrollment check
            if (!navigator.onLine) {
              await verifyOfflineUnlock(app.business.id, activeCashier.id, pin);
            } else {
              throw apiErr;
            }
          }
        } else {
          await verifyOfflineUnlock(app.business.id, activeCashier.id, pin);
        }
        setPin("");
        await onUnlocked();
        return;
      }

      if (tab === "override") {
        if (!adminEmail.trim()) {
          setErr("Enter the store owner's email address.");
          return;
        }
        if (online && navigator.onLine) {
          await apiFetch("/api/pin/verify", {
            method: "POST",
            body: { mode: "override", email: adminEmail.trim(), pin },
          });
        } else {
          await verifyOfflineAdminOverride(app.business.id, adminEmail.trim(), pin);
        }
        setPin("");
        await onUnlocked();
        return;
      }

      // tab === "switch"
      if (!effectiveSelectedUserId) {
        setErr("Select a cashier to switch to.");
        return;
      }
      if (online && navigator.onLine) {
        const res = await apiFetch<{ ok: true; user: { id: string; fullName: string; role: string } }>(
          "/api/pin/verify",
          {
            method: "POST",
            body: { mode: "switch", userId: effectiveSelectedUserId, pin },
          },
        );
        await initializeShiftDekForPin(app.business.id, res.user.id, pin).catch(() => {});
        setPin("");
        await onUnlocked({ id: res.user.id, name: res.user.fullName, role: res.user.role });
        router.refresh();
      } else {
        const res = await verifyOfflineSwitchCashier(
          app.business.id,
          effectiveSelectedUserId,
          pin,
          activeCashier.role,
        );
        setPin("");
        await onUnlocked({ id: res.userId, name: res.fullName, role: res.role });
      }
    } catch (error) {
      setErr((error as Error).message || "Verification failed");
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  async function signOutCompletely() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* offline */
    }
    await clearOfflineUserSession(app.business.id).catch(() => {});
    window.location.href = "/login";
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="POS Terminal Locked"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[radial-gradient(ellipse_at_20%_15%,#16366d_0%,#0f1c3f_55%,#070d20_100%)] p-4 backdrop-blur-md"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-navy-900 text-amber-400">
              <Lock className="h-5 w-5" aria-hidden />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">{app.business.name}</p>
              <p className="text-xs text-slate-500">
                {lockedReason === "inactivity" ? "Locked automatically due to inactivity" : "Terminal locked"}
              </p>
            </div>
          </div>
          <Badge tone={online ? "emerald" : "gold"}>
            {online ? <Wifi className="mr-1 h-3 w-3" /> : <WifiOff className="mr-1 h-3 w-3" />}
            {online ? "Online" : "Offline"}
          </Badge>
        </div>

        <div className="mt-4 flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5 border border-slate-200/70">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Active Cashier
            </p>
            <p className="truncate text-sm font-semibold text-slate-900">{activeCashier.name}</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone="navy">{ROLE_LABELS[activeCashier.role as Role] ?? activeCashier.role}</Badge>
          </div>
        </div>

        {pendingCount > 0 && (
          <p className="mt-2.5 text-center text-xs text-slate-600">
            <span className="font-semibold text-amber-700">{pendingCount}</span> pending offline{" "}
            {pendingCount === 1 ? "sale" : "sales"} safely preserved in local queue.
          </p>
        )}

        {/* Mode tabs */}
        <div className="mt-4 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setTab("unlock");
              setErr("");
              setPin("");
            }}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition",
              tab === "unlock" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900",
            )}
          >
            <KeyRound className="h-3.5 w-3.5" /> Unlock
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("switch");
              setErr("");
              setPin("");
            }}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition",
              tab === "switch" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900",
            )}
          >
            <Users className="h-3.5 w-3.5" /> Switch
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("override");
              setErr("");
              setPin("");
            }}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition",
              tab === "override" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900",
            )}
          >
            <ShieldAlert className="h-3.5 w-3.5" /> Override
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {err && <Alert tone="error">{err}</Alert>}

          {tab === "switch" && (
            <div>
              {switchCandidates.length === 0 ? (
                <Alert tone="info">
                  No other cashiers with an active PIN are available{online ? "" : " on this offline terminal"}.
                </Alert>
              ) : (
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-700">Select Cashier</span>
                  <select
                    value={effectiveSelectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  >
                    {switchCandidates.map((c) => (
                      <option key={c.userId} value={c.userId}>
                        {c.fullName}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {tab === "override" && (
            <div className="space-y-2">
              <TextField
                label="Administrator Email"
                type="email"
                placeholder="owner@business.com"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                required
              />
              {!online && (
                <p className="flex items-start gap-1.5 text-[11px] text-amber-700">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Offline override only works if the store owner previously enrolled this terminal while online.
                </p>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {tab === "override" ? "Administrator PIN" : "Enter PIN (4–8 digits)"}
            </label>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              value={pin}
              onChange={(e) => {
                setErr("");
                setPin(e.target.value.replace(/\D/g, "").slice(0, 8));
              }}
              placeholder="••••"
              className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-4 text-center font-mono text-xl tracking-[0.45em] text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              autoFocus
            />
          </div>

          {/* Touch-friendly numeric keypad */}
          <div className="grid grid-cols-3 gap-2 pt-1">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9", "Clear", "0", "⌫"].map((key) => {
              if (key === "Clear") {
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPin("")}
                    disabled={busy}
                    className="h-11 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 hover:bg-slate-100 active:scale-[0.98]"
                  >
                    Clear
                  </button>
                );
              }
              if (key === "⌫") {
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={backspace}
                    aria-label="Backspace"
                    disabled={busy}
                    className="flex h-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 active:scale-[0.98]"
                  >
                    <Delete className="h-4 w-4" />
                  </button>
                );
              }
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => appendDigit(key)}
                  disabled={busy}
                  className="h-11 rounded-xl border border-slate-200 bg-white text-base font-semibold text-slate-900 shadow-xs hover:bg-slate-50 active:scale-[0.98]"
                >
                  {key}
                </button>
              );
            })}
          </div>

          <Button
            type="submit"
            loading={busy}
            disabled={pin.length < 4 || (tab === "switch" && switchCandidates.length === 0)}
            className="w-full"
          >
            <UserCheck className="h-4 w-4" />
            {tab === "unlock"
              ? "Unlock Terminal"
              : tab === "switch"
                ? "Switch Cashier"
                : "Verify Admin Override"}
          </Button>
        </form>

        <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
          <BrandLogo className="scale-75 origin-left opacity-70" />
          <button
            type="button"
            onClick={signOutCompletely}
            disabled={busy}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-red-600"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
