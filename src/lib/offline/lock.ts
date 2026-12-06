"use client";

import {
  clearOfflinePinFailures,
  getOfflineEnrollment,
  listOfflineEnrollments,
  logOfflineSecurityEvent,
  recordOfflinePinFailure,
  saveEnrollmentWrappedDek,
} from "@/lib/offline/db";
import {
  generateDataKey,
  getActiveShiftDek,
  setActiveShiftDek,
  unwrapDataKeyWithPin,
  verifyOfflinePin,
  wrapDataKeyWithPin,
} from "@/lib/offline/crypto";

export interface OfflineUnlockResult {
  ok: true;
  userId: string;
  fullName: string;
  role: string;
}

async function ensureAndUnlockShiftDek(businessId: string, userId: string, pin: string, wrappedDek?: Parameters<typeof unwrapDataKeyWithPin>[0] | null): Promise<void> {
  if (wrappedDek) {
    try {
      const dek = await unwrapDataKeyWithPin(wrappedDek, pin);
      setActiveShiftDek(businessId, dek);
      return;
    } catch {
      /* Fallback to re-keying if wrapped key was from an older PIN */
    }
  }
  const existing = getActiveShiftDek(businessId) ?? (await generateDataKey());
  setActiveShiftDek(businessId, existing);
  const newlyWrapped = await wrapDataKeyWithPin(existing, pin);
  await saveEnrollmentWrappedDek(businessId, userId, newlyWrapped);
}

export async function verifyOfflineUnlock(
  businessId: string,
  userId: string,
  pin: string,
): Promise<OfflineUnlockResult> {
  const enrollment = await getOfflineEnrollment(businessId, userId);
  if (!enrollment) {
    throw new Error("This terminal is not enrolled for offline PIN unlock for your account. Connect to the internet to sign in.");
  }

  if (enrollment.lockedUntil && Date.parse(enrollment.lockedUntil) > Date.now()) {
    const secs = Math.ceil((Date.parse(enrollment.lockedUntil) - Date.now()) / 1000);
    throw new Error(`Offline PIN locked due to repeated failed attempts. Try again in ${secs}s.`);
  }

  const ok = await verifyOfflinePin(pin, enrollment.offlineVerifier);
  if (!ok) {
    const fail = await recordOfflinePinFailure(businessId, userId);
    await logOfflineSecurityEvent({
      id: globalThis.crypto.randomUUID(),
      businessId,
      userId,
      action: "pin.offline_unlock_failed",
      metadata: { attempts: fail.attempts, locked: Boolean(fail.lockedUntil) },
      createdAt: new Date().toISOString(),
    });
    throw new Error(
      fail.lockedUntil
        ? "Too many incorrect PIN attempts. Offline unlock locked for 5 minutes."
        : `Incorrect PIN (${fail.remainingAttempts} attempts remaining).`,
    );
  }

  await clearOfflinePinFailures(businessId, userId);
  await ensureAndUnlockShiftDek(businessId, userId, pin, enrollment.wrappedDek);
  await logOfflineSecurityEvent({
    id: globalThis.crypto.randomUUID(),
    businessId,
    userId,
    action: "pin.offline_unlock_succeeded",
    createdAt: new Date().toISOString(),
  });

  return {
    ok: true,
    userId: enrollment.userId,
    fullName: enrollment.fullName,
    role: enrollment.role,
  };
}

export async function verifyOfflineAdminOverride(
  businessId: string,
  adminEmail: string,
  pin: string,
): Promise<OfflineUnlockResult> {
  const normalized = adminEmail.toLowerCase().trim();
  const enrollments = await listOfflineEnrollments(businessId);
  const admin = enrollments.find((e) => e.email.toLowerCase() === normalized);

  if (!admin) {
    await logOfflineSecurityEvent({
      id: globalThis.crypto.randomUUID(),
      businessId,
      userId: null,
      action: "pin.offline_override_failed",
      metadata: { reason: "not_enrolled_on_terminal", email: normalized },
      createdAt: new Date().toISOString(),
    });
    throw new Error("No enrolled administrator found on this terminal for that email.");
  }

  if (admin.role !== "owner") {
    await logOfflineSecurityEvent({
      id: globalThis.crypto.randomUUID(),
      businessId,
      userId: admin.userId,
      action: "pin.offline_override_denied",
      metadata: { role: admin.role },
      createdAt: new Date().toISOString(),
    });
    throw new Error("Administrator override requires an enrolled store owner.");
  }

  if (admin.lockedUntil && Date.parse(admin.lockedUntil) > Date.now()) {
    const secs = Math.ceil((Date.parse(admin.lockedUntil) - Date.now()) / 1000);
    throw new Error(`Administrator offline PIN is locked. Try again in ${secs}s.`);
  }

  const ok = await verifyOfflinePin(pin, admin.offlineVerifier);
  if (!ok) {
    const fail = await recordOfflinePinFailure(businessId, admin.userId);
    await logOfflineSecurityEvent({
      id: globalThis.crypto.randomUUID(),
      businessId,
      userId: admin.userId,
      action: "pin.offline_override_failed",
      metadata: { attempts: fail.attempts, locked: Boolean(fail.lockedUntil) },
      createdAt: new Date().toISOString(),
    });
    throw new Error(
      fail.lockedUntil
        ? "Too many incorrect administrator PIN attempts. Locked for 5 minutes."
        : `Incorrect administrator PIN (${fail.remainingAttempts} attempts remaining).`,
    );
  }

  await clearOfflinePinFailures(businessId, admin.userId);
  await ensureAndUnlockShiftDek(businessId, admin.userId, pin, admin.wrappedDek);
  await logOfflineSecurityEvent({
    id: globalThis.crypto.randomUUID(),
    businessId,
    userId: admin.userId,
    action: "pin.offline_override_succeeded",
    createdAt: new Date().toISOString(),
  });

  return {
    ok: true,
    userId: admin.userId,
    fullName: admin.fullName,
    role: admin.role,
  };
}

export async function verifyOfflineSwitchCashier(
  businessId: string,
  targetUserId: string,
  pin: string,
  currentRole: string,
): Promise<OfflineUnlockResult> {
  const enrollment = await getOfflineEnrollment(businessId, targetUserId);
  if (!enrollment) {
    throw new Error("Selected cashier is not enrolled on this terminal for offline switching.");
  }

  if (enrollment.role !== "cashier" && currentRole !== "owner") {
    throw new Error("Offline switching to an administrator or manager requires online sign-in.");
  }

  if (enrollment.lockedUntil && Date.parse(enrollment.lockedUntil) > Date.now()) {
    const secs = Math.ceil((Date.parse(enrollment.lockedUntil) - Date.now()) / 1000);
    throw new Error(`Cashier PIN is locked. Try again in ${secs}s.`);
  }

  const ok = await verifyOfflinePin(pin, enrollment.offlineVerifier);
  if (!ok) {
    const fail = await recordOfflinePinFailure(businessId, targetUserId);
    await logOfflineSecurityEvent({
      id: globalThis.crypto.randomUUID(),
      businessId,
      userId: targetUserId,
      action: "terminal.offline_switch_failed",
      metadata: { attempts: fail.attempts },
      createdAt: new Date().toISOString(),
    });
    throw new Error(
      fail.lockedUntil
        ? "Too many incorrect PIN attempts. Locked for 5 minutes."
        : `Incorrect PIN (${fail.remainingAttempts} attempts remaining).`,
    );
  }

  await clearOfflinePinFailures(businessId, targetUserId);
  await ensureAndUnlockShiftDek(businessId, targetUserId, pin, enrollment.wrappedDek);
  await logOfflineSecurityEvent({
    id: globalThis.crypto.randomUUID(),
    businessId,
    userId: targetUserId,
    action: "terminal.offline_cashier_switched",
    createdAt: new Date().toISOString(),
  });

  return {
    ok: true,
    userId: enrollment.userId,
    fullName: enrollment.fullName,
    role: enrollment.role,
  };
}

export async function initializeShiftDekForPin(
  businessId: string,
  userId: string,
  pin: string,
): Promise<void> {
  const existing = getActiveShiftDek(businessId) ?? (await generateDataKey());
  setActiveShiftDek(businessId, existing);
  const wrapped = await wrapDataKeyWithPin(existing, pin);
  await saveEnrollmentWrappedDek(businessId, userId, wrapped);
}
