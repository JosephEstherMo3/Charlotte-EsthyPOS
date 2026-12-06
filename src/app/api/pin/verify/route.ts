import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { memberships, users } from "@/db/schema";
import { clearRateLimit, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { createSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { clearPinFailures, pinField, recordPinFailure, verifyPin } from "@/lib/pin";

const verifySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("unlock"),
    pin: pinField,
  }),
  z.object({
    mode: z.literal("override"),
    email: z.string().trim().email("Enter administrator email"),
    pin: pinField,
  }),
  z.object({
    mode: z.literal("switch"),
    userId: z.string().uuid("Select a cashier"),
    pin: pinField,
  }),
]);

export const POST = route({}, async ({ req, auth }) => {
  const input = await readJson(req, verifySchema);

  if (input.mode === "unlock") {
    const rlKey = `pin:unlock:${auth.business.id}:${auth.user.id}`;
    rateLimit(rlKey, 10, 5 * 60 * 1000);

    const [m] = await db
      .select({
        id: memberships.id,
        pinHash: memberships.pinHash,
        pinFailedAttempts: memberships.pinFailedAttempts,
        pinLockedUntil: memberships.pinLockedUntil,
      })
      .from(memberships)
      .where(
        and(
          eq(memberships.businessId, auth.business.id),
          eq(memberships.userId, auth.user.id),
          eq(memberships.status, "active"),
        ),
      )
      .limit(1);

    if (!m || !m.pinHash) {
      throw new HttpError(400, "No PIN is configured for your account yet. Set one in Settings or ask an owner.");
    }

    if (m.pinLockedUntil && m.pinLockedUntil > new Date()) {
      const secs = Math.ceil((m.pinLockedUntil.getTime() - Date.now()) / 1000);
      throw new HttpError(423, `PIN locked due to too many failed attempts. Try again in ${secs}s.`);
    }

    const ok = await verifyPin(input.pin, m.pinHash);
    if (!ok) {
      const fail = await recordPinFailure(db, m.id, m.pinFailedAttempts);
      await audit(db, {
        businessId: auth.business.id,
        userId: auth.user.id,
        action: "pin.unlock_failed",
        entityType: "membership",
        entityId: m.id,
        metadata: { attempts: fail.attempts, locked: Boolean(fail.lockedUntil) },
      });
      throw new HttpError(
        fail.lockedUntil ? 423 : 401,
        fail.lockedUntil
          ? "Too many incorrect PIN attempts. Terminal unlock is locked for 5 minutes."
          : `Incorrect PIN (${fail.remainingAttempts} attempts remaining).`,
      );
    }

    await clearPinFailures(db, m.id);
    clearRateLimit(rlKey);
    await audit(db, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "pin.unlock_succeeded",
      entityType: "membership",
      entityId: m.id,
    });

    return { ok: true, mode: "unlock", userId: auth.user.id };
  }

  if (input.mode === "override") {
    const normalizedEmail = input.email.toLowerCase().trim();
    const rlKey = `pin:override:${auth.business.id}:${normalizedEmail}`;
    rateLimit(rlKey, 8, 5 * 60 * 1000);

    const [admin] = await db
      .select({
        membershipId: memberships.id,
        userId: users.id,
        fullName: users.fullName,
        role: memberships.role,
        status: memberships.status,
        pinHash: memberships.pinHash,
        pinFailedAttempts: memberships.pinFailedAttempts,
        pinLockedUntil: memberships.pinLockedUntil,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.businessId, auth.business.id),
          sql`lower(${users.email}) = ${normalizedEmail}`,
          eq(memberships.status, "active"),
        ),
      )
      .limit(1);

    if (!admin) {
      await audit(db, {
        businessId: auth.business.id,
        userId: auth.user.id,
        action: "pin.override_failed",
        entityType: "business",
        entityId: auth.business.id,
        metadata: { reason: "admin_not_found", email: normalizedEmail },
      });
      throw new HttpError(401, "Invalid administrator credentials.");
    }

    // Strictly enforce administrator role — ordinary cashiers (and managers without team.manage/settings.manage) are denied
    if (!can(admin.role, "team.manage") || !can(admin.role, "settings.manage")) {
      await audit(db, {
        businessId: auth.business.id,
        userId: auth.user.id,
        action: "pin.override_denied",
        entityType: "membership",
        entityId: admin.membershipId,
        metadata: { targetUserId: admin.userId, targetRole: admin.role },
      });
      throw new HttpError(403, "Administrator override requires an authorized store owner.");
    }

    if (!admin.pinHash) {
      await audit(db, {
        businessId: auth.business.id,
        userId: auth.user.id,
        action: "pin.override_failed",
        entityType: "membership",
        entityId: admin.membershipId,
        metadata: { reason: "pin_not_configured", adminUserId: admin.userId },
      });
      throw new HttpError(400, "Administrator does not have a PIN configured.");
    }

    if (admin.pinLockedUntil && admin.pinLockedUntil > new Date()) {
      const secs = Math.ceil((admin.pinLockedUntil.getTime() - Date.now()) / 1000);
      throw new HttpError(423, `Administrator PIN is temporarily locked. Try again in ${secs}s.`);
    }

    const ok = await verifyPin(input.pin, admin.pinHash);
    if (!ok) {
      const fail = await recordPinFailure(db, admin.membershipId, admin.pinFailedAttempts);
      await audit(db, {
        businessId: auth.business.id,
        userId: auth.user.id,
        action: "pin.override_failed",
        entityType: "membership",
        entityId: admin.membershipId,
        metadata: {
          adminUserId: admin.userId,
          attempts: fail.attempts,
          locked: Boolean(fail.lockedUntil),
        },
      });
      throw new HttpError(
        fail.lockedUntil ? 423 : 401,
        fail.lockedUntil
          ? "Too many incorrect administrator PIN attempts. Locked for 5 minutes."
          : `Incorrect administrator PIN (${fail.remainingAttempts} attempts remaining).`,
      );
    }

    await clearPinFailures(db, admin.membershipId);
    clearRateLimit(rlKey);
    await audit(db, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "pin.override_succeeded",
      entityType: "membership",
      entityId: admin.membershipId,
      metadata: {
        adminUserId: admin.userId,
        adminName: admin.fullName,
        unlockedUserId: auth.user.id,
      },
    });

    return {
      ok: true,
      mode: "override",
      admin: { userId: admin.userId, fullName: admin.fullName },
    };
  }

  // mode === "switch"
  const rlKey = `pin:switch:${auth.business.id}:${input.userId}`;
  rateLimit(rlKey, 10, 5 * 60 * 1000);

  const [target] = await db
    .select({
      membershipId: memberships.id,
      userId: users.id,
      fullName: users.fullName,
      email: users.email,
      role: memberships.role,
      status: memberships.status,
      pinHash: memberships.pinHash,
      pinFailedAttempts: memberships.pinFailedAttempts,
      pinLockedUntil: memberships.pinLockedUntil,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.businessId, auth.business.id),
        eq(memberships.userId, input.userId),
        eq(memberships.status, "active"),
      ),
    )
    .limit(1);

  if (!target || !target.pinHash) {
    throw new HttpError(400, "Selected team member does not have an active PIN.");
  }

  // Prevent switching into a higher-privileged owner/manager session via PIN alone unless already owner
  if (target.role !== "cashier" && auth.role !== "owner") {
    await audit(db, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "terminal.switch_denied",
      entityType: "membership",
      entityId: target.membershipId,
      metadata: { targetUserId: target.userId, targetRole: target.role },
    });
    throw new HttpError(403, "Switching to an administrator or manager account requires full email & password sign-in.");
  }

  if (target.pinLockedUntil && target.pinLockedUntil > new Date()) {
    const secs = Math.ceil((target.pinLockedUntil.getTime() - Date.now()) / 1000);
    throw new HttpError(423, `PIN locked due to too many failed attempts. Try again in ${secs}s.`);
  }

  const ok = await verifyPin(input.pin, target.pinHash);
  if (!ok) {
    const fail = await recordPinFailure(db, target.membershipId, target.pinFailedAttempts);
    await audit(db, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "terminal.switch_failed",
      entityType: "membership",
      entityId: target.membershipId,
      metadata: { targetUserId: target.userId, attempts: fail.attempts },
    });
    throw new HttpError(
      fail.lockedUntil ? 423 : 401,
      fail.lockedUntil
        ? "Too many incorrect PIN attempts. Account PIN locked for 5 minutes."
        : `Incorrect PIN (${fail.remainingAttempts} attempts remaining).`,
    );
  }

  await clearPinFailures(db, target.membershipId);
  clearRateLimit(rlKey);
  await createSession(target.userId);
  await audit(db, {
    businessId: auth.business.id,
    userId: target.userId,
    action: "terminal.cashier_switched",
    entityType: "membership",
    entityId: target.membershipId,
    metadata: {
      previousUserId: auth.user.id,
      newUserId: target.userId,
      newUserName: target.fullName,
      newRole: target.role,
    },
  });

  return {
    ok: true,
    mode: "switch",
    user: { id: target.userId, fullName: target.fullName, role: target.role },
  };
});
