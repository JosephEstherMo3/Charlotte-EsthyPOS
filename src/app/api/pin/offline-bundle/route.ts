import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { memberships, offlineTerminalEnrollments, users } from "@/db/schema";
import { HttpError, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { offlineVerifierField, pinField, terminalIdField, verifyPin } from "@/lib/pin";

/**
 * Returns active, non-revoked offline terminal PIN enrollments for this business and terminalId.
 * Never returns plaintext PINs or server scrypt hashes — only client-derived PBKDF2 verifiers.
 */
export const GET = route({}, async ({ req, auth }) => {
  const url = new URL(req.url);
  const terminalIdParsed = terminalIdField.safeParse(url.searchParams.get("terminalId") ?? "");
  if (!terminalIdParsed.success) {
    throw new HttpError(400, "Valid terminalId is required");
  }
  const terminalId = terminalIdParsed.data;

  const rows = await db
    .select({
      userId: offlineTerminalEnrollments.userId,
      fullName: users.fullName,
      email: users.email,
      role: memberships.role,
      offlineVerifier: offlineTerminalEnrollments.offlineVerifier,
      lastSyncedAt: offlineTerminalEnrollments.lastSyncedAt,
    })
    .from(offlineTerminalEnrollments)
    .innerJoin(users, eq(users.id, offlineTerminalEnrollments.userId))
    .innerJoin(
      memberships,
      and(
        eq(memberships.businessId, offlineTerminalEnrollments.businessId),
        eq(memberships.userId, offlineTerminalEnrollments.userId),
        eq(memberships.status, "active"),
      ),
    )
    .where(
      and(
        eq(offlineTerminalEnrollments.businessId, auth.business.id),
        eq(offlineTerminalEnrollments.terminalId, terminalId),
        isNull(offlineTerminalEnrollments.revokedAt),
      ),
    );

  // Also list active team members (id, name, role, hasPin) so the lock screen can populate Switch Cashier
  const team = await db
    .select({
      userId: users.id,
      fullName: users.fullName,
      role: memberships.role,
      pinHash: memberships.pinHash,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.businessId, auth.business.id), eq(memberships.status, "active")));

  return {
    terminalId,
    posLockTimeoutMinutes: auth.settings.posLockTimeoutMinutes,
    enrollments: rows.map((r) => ({
      userId: r.userId,
      fullName: r.fullName,
      email: r.email,
      role: r.role,
      offlineVerifier: r.offlineVerifier,
      lastSyncedAt: r.lastSyncedAt.toISOString(),
    })),
    team: team.map((t) => ({
      userId: t.userId,
      fullName: t.fullName,
      role: t.role,
      hasPin: Boolean(t.pinHash),
    })),
  };
});

const enrollSchema = z.object({
  terminalId: terminalIdField,
  pin: pinField,
  offlineVerifier: offlineVerifierField,
});

/**
 * Enrolls this browser terminal for offline unlock / offline override after verifying the user's real PIN.
 */
export const POST = route({}, async ({ req, auth }) => {
  const input = await readJson(req, enrollSchema);

  const [m] = await db
    .select({
      id: memberships.id,
      pinHash: memberships.pinHash,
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
    throw new HttpError(400, "Set your POS PIN before enrolling this terminal for offline unlock.");
  }
  if (m.pinLockedUntil && m.pinLockedUntil > new Date()) {
    throw new HttpError(423, "PIN is temporarily locked.");
  }

  const ok = await verifyPin(input.pin, m.pinHash);
  if (!ok) {
    throw new HttpError(401, "Incorrect PIN. Cannot enroll terminal for offline unlock.");
  }

  const now = new Date();
  await db.transaction(async (tx) => {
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

    await audit(tx, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "terminal.offline_pin_enrolled",
      entityType: "membership",
      entityId: m.id,
      metadata: { terminalId: input.terminalId, role: auth.role },
    });
  });

  return { ok: true, terminalId: input.terminalId, enrolledAt: now.toISOString() };
});

const revokeSchema = z.object({
  terminalId: terminalIdField,
});

export const DELETE = route({}, async ({ req, auth }) => {
  const input = await readJson(req, revokeSchema);
  const now = new Date();
  await db
    .update(offlineTerminalEnrollments)
    .set({ revokedAt: now })
    .where(
      and(
        eq(offlineTerminalEnrollments.businessId, auth.business.id),
        eq(offlineTerminalEnrollments.userId, auth.user.id),
        eq(offlineTerminalEnrollments.terminalId, input.terminalId),
      ),
    );
  await audit(db, {
    businessId: auth.business.id,
    userId: auth.user.id,
    action: "terminal.offline_pin_revoked",
    entityType: "business",
    entityId: auth.business.id,
    metadata: { terminalId: input.terminalId },
  });
  return { ok: true };
});
