import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { memberships, offlineTerminalEnrollments, users } from "@/db/schema";
import { HttpError, readJson, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { hashPin, pinField } from "@/lib/pin";

const assignPinSchema = z
  .object({
    pin: pinField,
    confirmPin: pinField,
  })
  .refine((d) => d.pin === d.confirmPin, {
    message: "PINs do not match",
    path: ["confirmPin"],
  });

/**
 * Allows an authorized owner (team.manage) to assign or reset a team member's POS PIN.
 * Managers and cashiers cannot call this endpoint.
 */
export const POST = route({ permission: "team.manage" }, async ({ req, auth, params }) => {
  const input = await readJson(req, assignPinSchema);
  const membershipId = params.id;
  if (!membershipId) throw new HttpError(400, "Member ID is required");

  const [target] = await db
    .select({
      id: memberships.id,
      userId: memberships.userId,
      role: memberships.role,
      status: memberships.status,
      fullName: users.fullName,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.id, membershipId), eq(memberships.businessId, auth.business.id)))
    .limit(1);

  if (!target) throw new HttpError(404, "Team member not found");
  if (target.status !== "active") {
    throw new HttpError(400, "Cannot assign a PIN to a disabled team member.");
  }

  const pinHash = await hashPin(input.pin);
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(memberships)
      .set({
        pinHash,
        pinUpdatedAt: now,
        pinFailedAttempts: 0,
        pinLockedUntil: null,
      })
      .where(eq(memberships.id, target.id));

    await tx
      .update(offlineTerminalEnrollments)
      .set({ revokedAt: now })
      .where(
        and(
          eq(offlineTerminalEnrollments.businessId, auth.business.id),
          eq(offlineTerminalEnrollments.userId, target.userId),
        ),
      );

    await audit(tx, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "pin.admin_assigned",
      entityType: "membership",
      entityId: target.id,
      metadata: {
        targetUserId: target.userId,
        targetName: target.fullName,
        targetRole: target.role,
      },
    });
  });

  return { ok: true, pinUpdatedAt: now.toISOString() };
});

/**
 * Allows an authorized owner (team.manage) to revoke a team member's POS PIN and offline terminal enrollments.
 */
export const DELETE = route({ permission: "team.manage" }, async ({ auth, params }) => {
  const membershipId = params.id;
  if (!membershipId) throw new HttpError(400, "Member ID is required");

  const [target] = await db
    .select({
      id: memberships.id,
      userId: memberships.userId,
      role: memberships.role,
      fullName: users.fullName,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.id, membershipId), eq(memberships.businessId, auth.business.id)))
    .limit(1);

  if (!target) throw new HttpError(404, "Team member not found");

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(memberships)
      .set({
        pinHash: null,
        pinUpdatedAt: null,
        pinFailedAttempts: 0,
        pinLockedUntil: null,
      })
      .where(eq(memberships.id, target.id));

    await tx
      .update(offlineTerminalEnrollments)
      .set({ revokedAt: now })
      .where(
        and(
          eq(offlineTerminalEnrollments.businessId, auth.business.id),
          eq(offlineTerminalEnrollments.userId, target.userId),
        ),
      );

    await audit(tx, {
      businessId: auth.business.id,
      userId: auth.user.id,
      action: "pin.admin_revoked",
      entityType: "membership",
      entityId: target.id,
      metadata: {
        targetUserId: target.userId,
        targetName: target.fullName,
        targetRole: target.role,
      },
    });
  });

  return { ok: true };
});
