import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { memberships, offlineTerminalEnrollments, users } from "@/db/schema";
import { clearRateLimit, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { verifyPassword } from "@/lib/password";
import {
  clearPinFailures,
  hashPin,
  offlineVerifierField,
  pinField,
  recordPinFailure,
  terminalIdField,
  verifyPin,
} from "@/lib/pin";

export const GET = route({}, async ({ auth }) => {
  const [m] = await db
    .select({
      pinHash: memberships.pinHash,
      pinUpdatedAt: memberships.pinUpdatedAt,
      pinFailedAttempts: memberships.pinFailedAttempts,
      pinLockedUntil: memberships.pinLockedUntil,
    })
    .from(memberships)
    .where(and(eq(memberships.businessId, auth.business.id), eq(memberships.userId, auth.user.id)))
    .limit(1);

  if (!m) throw new HttpError(404, "Membership not found");
  const lockedUntil = m.pinLockedUntil && m.pinLockedUntil > new Date() ? m.pinLockedUntil.toISOString() : null;

  return {
    hasPin: Boolean(m.pinHash),
    pinUpdatedAt: m.pinUpdatedAt?.toISOString() ?? null,
    posLockTimeoutMinutes: auth.settings.posLockTimeoutMinutes,
    failedAttempts: m.pinFailedAttempts,
    lockedUntil,
  };
});

const updateOwnPinSchema = z
  .object({
    pin: pinField,
    confirmPin: pinField,
    currentPassword: z.string().min(1).max(200).optional(),
    currentPin: pinField.optional(),
    terminalId: terminalIdField.optional(),
    offlineVerifier: offlineVerifierField.optional(),
  })
  .refine((d) => d.pin === d.confirmPin, {
    message: "PINs do not match",
    path: ["confirmPin"],
  });

export const POST = route({}, async ({ req, auth }) => {
  const input = await readJson(req, updateOwnPinSchema);
  const rlKey = `pin:self:${auth.business.id}:${auth.user.id}`;
  rateLimit(rlKey, 10, 5 * 60 * 1000);

  const [row] = await db
    .select({
      membershipId: memberships.id,
      pinHash: memberships.pinHash,
      pinFailedAttempts: memberships.pinFailedAttempts,
      pinLockedUntil: memberships.pinLockedUntil,
      passwordHash: users.passwordHash,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.businessId, auth.business.id), eq(memberships.userId, auth.user.id)))
    .limit(1);

  if (!row) throw new HttpError(404, "Membership not found");

  if (row.pinLockedUntil && row.pinLockedUntil > new Date()) {
    const secs = Math.ceil((row.pinLockedUntil.getTime() - Date.now()) / 1000);
    throw new HttpError(423, `PIN is temporarily locked. Try again in ${secs}s.`);
  }

  let verified = false;
  if (input.currentPassword) {
    verified = await verifyPassword(input.currentPassword, row.passwordHash);
    if (!verified) {
      throw new HttpError(401, "Current password is incorrect.", { currentPassword: "Incorrect password" });
    }
  } else if (row.pinHash && input.currentPin) {
    verified = await verifyPin(input.currentPin, row.pinHash);
    if (!verified) {
      const fail = await recordPinFailure(db, row.membershipId, row.pinFailedAttempts);
      await audit(db, {
        businessId: auth.business.id,
        userId: auth.user.id,
        action: "pin.self_update_failed",
        entityType: "membership",
        entityId: row.membershipId,
        metadata: { attempts: fail.attempts, locked: Boolean(fail.lockedUntil) },
      });
      throw new HttpError(
        fail.lockedUntil ? 423 : 401,
        fail.lockedUntil
          ? "Too many incorrect PIN attempts. PIN is locked for 5 minutes."
          : `Current PIN is incorrect (${fail.remainingAttempts} attempts remaining).`,
        { currentPin: "Incorrect PIN" },
      );
    }
  } else {
    throw new HttpError(
      400,
      row.pinHash
        ? "Enter your current PIN or account password to change your PIN."
        : "Enter your account password to set a PIN.",
    );
  }

  const newPinHash = await hashPin(input.pin);
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(memberships)
      .set({
        pinHash: newPinHash,
        pinUpdatedAt: now,
        pinFailedAttempts: 0,
        pinLockedUntil: null,
      })
      .where(eq(memberships.id, row.membershipId));

    // Revoke any old offline enrollments for this user unless refreshing this terminal
    await tx
      .update(offlineTerminalEnrollments)
      .set({ revokedAt: now })
      .where(
        and(
          eq(offlineTerminalEnrollments.businessId, auth.business.id),
          eq(offlineTerminalEnrollments.userId, auth.user.id),
        ),
      );

    if (input.terminalId && input.offlineVerifier) {
      await tx
        .insert(offlineTerminalEnrollments)
        .values({
          businessId: auth.business.id,
          userId: auth.user.id,
          terminalId: input.terminalId,
          offlineVerifier: input.offlineVerifier,
          revokedAt: null,
          lastSyncedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            offlineTerminalEnrollments.businessId,
            offlineTerminalEnrollments.userId,
            offlineTerminalEnrollments.terminalId,
          ],
          set: {
            offlineVerifier: input.offlineVerifier,
            revokedAt: null,
            lastSyncedAt: now,
          },
        });
    }

    await audit(tx, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: row.pinHash ? "pin.self_updated" : "pin.self_set",
      entityType: "membership",
      entityId: row.membershipId,
      metadata: { enrolledOfflineTerminal: Boolean(input.terminalId && input.offlineVerifier) },
    });
  });

  await clearPinFailures(db, row.membershipId);
  clearRateLimit(rlKey);

  return { ok: true, pinUpdatedAt: now.toISOString() };
});
