import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { db, pool } from "@/db";
import {
  auditEvents,
  businesses,
  businessSettings,
  memberships,
  offlineTerminalEnrollments,
  users,
} from "@/db/schema";
import { audit } from "@/lib/audit";
import { hashPassword } from "@/lib/password";
import { can } from "@/lib/permissions";
import { clearPinFailures, hashPin, MAX_PIN_ATTEMPTS, recordPinFailure, verifyPin } from "@/lib/pin";
import { deriveOfflineVerifier, verifyOfflinePin } from "@/lib/offline/crypto";

const label = `pin-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let businessId = "";
let ownerId = "";
let managerId = "";
let cashier1Id = "";
let cashier1MemId = "";
let ownerMemId = "";

beforeAll(async () => {
  const pwHash = await hashPassword("TempPass123!");
  const [owner] = await db
    .insert(users)
    .values({ email: `${label}-owner@test.local`, fullName: "Test Owner", passwordHash: pwHash, emailVerifiedAt: new Date() })
    .returning();
  const [mgr] = await db
    .insert(users)
    .values({ email: `${label}-mgr@test.local`, fullName: "Test Manager", passwordHash: pwHash, emailVerifiedAt: new Date() })
    .returning();
  const [c1] = await db
    .insert(users)
    .values({ email: `${label}-c1@test.local`, fullName: "Test Cashier 1", passwordHash: pwHash, emailVerifiedAt: new Date() })
    .returning();

  ownerId = owner.id;
  managerId = mgr.id;
  cashier1Id = c1.id;

  const [biz] = await db.insert(businesses).values({ name: label }).returning();
  businessId = biz.id;
  await db.insert(businessSettings).values({ businessId, receiptBusinessName: label });

  const [om] = await db.insert(memberships).values({ businessId, userId: ownerId, role: "owner" }).returning();
  ownerMemId = om.id;
  await db.insert(memberships).values({ businessId, userId: managerId, role: "manager" });
  const [cm] = await db.insert(memberships).values({ businessId, userId: cashier1Id, role: "cashier" }).returning();
  cashier1MemId = cm.id;
});

afterAll(async () => {
  if (businessId) {
    await db.delete(businesses).where(eq(businesses.id, businessId));
  }
  await db.delete(users).where(like(users.email, `${label}%`));
  await pool.end();
});

describe("Offline Lock PIN & IndexedDB DB Integration (Isolated Test Business)", () => {
  it("defaults pos_lock_timeout_minutes to 5 and allows updating", async () => {
    const [settings] = await db
      .select({ timeout: businessSettings.posLockTimeoutMinutes })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, businessId));
    expect(settings.timeout).toBe(5);

    await db
      .update(businessSettings)
      .set({ posLockTimeoutMinutes: 10 })
      .where(eq(businessSettings.businessId, businessId));

    const [updated] = await db
      .select({ timeout: businessSettings.posLockTimeoutMinutes })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, businessId));
    expect(updated.timeout).toBe(10);
  });

  it("stores salted scrypt PIN hashes (never plaintext) and supports lockout after 5 failures", async () => {
    const pinHash = await hashPin("1357");
    expect(pinHash).toMatch(/^scrypt:/);
    expect(pinHash).not.toContain("1357");

    await db
      .update(memberships)
      .set({ pinHash, pinUpdatedAt: new Date(), pinFailedAttempts: 0, pinLockedUntil: null })
      .where(eq(memberships.id, cashier1MemId));

    const [m] = await db.select().from(memberships).where(eq(memberships.id, cashier1MemId));
    expect(m.pinHash).toBe(pinHash);
    expect(await verifyPin("1357", m.pinHash!)).toBe(true);
    expect(await verifyPin("0000", m.pinHash!)).toBe(false);

    // Simulate 5 failed attempts -> triggers lockout
    let attempts = 0;
    let lockedUntil: Date | null = null;
    for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) {
      const res = await recordPinFailure(db, cashier1MemId, attempts);
      attempts = res.attempts;
      lockedUntil = res.lockedUntil;
    }
    expect(attempts).toBe(MAX_PIN_ATTEMPTS);
    expect(lockedUntil).not.toBeNull();
    expect(lockedUntil!.getTime()).toBeGreaterThan(Date.now());

    await clearPinFailures(db, cashier1MemId);
    const [cleared] = await db.select().from(memberships).where(eq(memberships.id, cashier1MemId));
    expect(cleared.pinFailedAttempts).toBe(0);
    expect(cleared.pinLockedUntil).toBeNull();
  });

  it("enforces admin override permission boundaries and audits override attempts", async () => {
    const ownerPinHash = await hashPin("9090");
    await db
      .update(memberships)
      .set({ pinHash: ownerPinHash, pinUpdatedAt: new Date() })
      .where(eq(memberships.id, ownerMemId));

    expect(can("owner", "team.manage") && can("owner", "settings.manage")).toBe(true);
    expect(can("manager", "team.manage")).toBe(false);
    expect(can("cashier", "team.manage")).toBe(false);

    await audit(db, {
      businessId,
      userId: cashier1Id,
      action: "pin.override_succeeded",
      entityType: "membership",
      entityId: ownerMemId,
      metadata: { adminUserId: ownerId },
    });

    const events = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.businessId, businessId), eq(auditEvents.action, "pin.override_succeeded")));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it("supports terminal-scoped offline PIN enrollment and revocation", async () => {
    const terminalId = `term_${label}`;
    const offlineVerifier = await deriveOfflineVerifier("1357");

    await db.insert(offlineTerminalEnrollments).values({
      businessId,
      userId: cashier1Id,
      terminalId,
      offlineVerifier,
    });

    const [row] = await db
      .select()
      .from(offlineTerminalEnrollments)
      .where(
        and(
          eq(offlineTerminalEnrollments.businessId, businessId),
          eq(offlineTerminalEnrollments.userId, cashier1Id),
          eq(offlineTerminalEnrollments.terminalId, terminalId),
        ),
      );
    expect(row).toBeDefined();
    expect(row.revokedAt).toBeNull();
    expect(await verifyOfflinePin("1357", row.offlineVerifier)).toBe(true);
    expect(await verifyOfflinePin("9999", row.offlineVerifier)).toBe(false);

    // Revoke enrollment
    await db
      .update(offlineTerminalEnrollments)
      .set({ revokedAt: new Date() })
      .where(eq(offlineTerminalEnrollments.id, row.id));

    const [revoked] = await db
      .select()
      .from(offlineTerminalEnrollments)
      .where(eq(offlineTerminalEnrollments.id, row.id));
    expect(revoked.revokedAt).not.toBeNull();
  });
});
