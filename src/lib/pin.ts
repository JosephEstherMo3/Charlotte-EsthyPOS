import { eq } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { memberships } from "@/db/schema";
import { hashPassword, verifyPassword } from "@/lib/password";

export const PIN_REGEX = /^\d{4,8}$/;
export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 5 * 60 * 1000;

export const pinField = z
  .string()
  .trim()
  .regex(PIN_REGEX, "PIN must be 4 to 8 digits");

export const terminalIdField = z
  .string()
  .trim()
  .min(8, "Invalid terminal ID")
  .max(128, "Invalid terminal ID")
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid terminal ID");

export const offlineVerifierField = z
  .string()
  .trim()
  .min(20)
  .max(300)
  .regex(/^pbkdf2:sha256:\d+:[A-Za-z0-9+/=_-]+:[A-Za-z0-9+/=_-]+$/, "Invalid offline verifier format");

export async function hashPin(pin: string): Promise<string> {
  return hashPassword(pin);
}

export async function verifyPin(pin: string, storedHash: string): Promise<boolean> {
  return verifyPassword(pin, storedHash);
}

type DbLike = Pick<typeof db, "update">;

export async function recordPinFailure(
  txOrDb: DbLike,
  membershipId: string,
  currentAttempts: number,
): Promise<{ attempts: number; remainingAttempts: number; lockedUntil: Date | null }> {
  const attempts = currentAttempts + 1;
  const lockedUntil = attempts >= MAX_PIN_ATTEMPTS ? new Date(Date.now() + PIN_LOCKOUT_MS) : null;
  await txOrDb
    .update(memberships)
    .set({
      pinFailedAttempts: attempts,
      pinLockedUntil: lockedUntil,
    })
    .where(eq(memberships.id, membershipId));
  return {
    attempts,
    remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - attempts),
    lockedUntil,
  };
}

export async function clearPinFailures(txOrDb: DbLike, membershipId: string): Promise<void> {
  await txOrDb
    .update(memberships)
    .set({
      pinFailedAttempts: 0,
      pinLockedUntil: null,
    })
    .where(eq(memberships.id, membershipId));
}
