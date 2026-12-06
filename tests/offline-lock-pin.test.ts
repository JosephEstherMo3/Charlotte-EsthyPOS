import { describe, expect, it } from "vitest";
import { can } from "@/lib/permissions";
import { hashPin, MAX_PIN_ATTEMPTS, offlineVerifierField, PIN_LOCKOUT_MS, PIN_REGEX, terminalIdField, verifyPin } from "@/lib/pin";
import {
  decryptJsonWithKey,
  deriveOfflineVerifier,
  encryptJsonWithKey,
  generateDataKey,
  unwrapDataKeyWithPin,
  verifyOfflinePin,
  wrapDataKeyWithPin,
} from "@/lib/offline/crypto";

describe("Offline Lock PIN & Web Crypto Protection", () => {
  it("hashes PINs with salted scrypt and never stores plaintext", async () => {
    const hash1 = await hashPin("4829");
    const hash2 = await hashPin("4829");
    expect(hash1).toMatch(/^scrypt:[0-9a-f]+:[0-9a-f]+$/);
    expect(hash1).not.toBe(hash2);
    expect(hash1).not.toContain("4829");
    expect(await verifyPin("4829", hash1)).toBe(true);
    expect(await verifyPin("0000", hash1)).toBe(false);
  });

  it("enforces PIN format and lockout constants", () => {
    expect(PIN_REGEX.test("1234")).toBe(true);
    expect(PIN_REGEX.test("12345678")).toBe(true);
    expect(PIN_REGEX.test("123")).toBe(false);
    expect(PIN_REGEX.test("12ab")).toBe(false);
    expect(MAX_PIN_ATTEMPTS).toBe(5);
    expect(PIN_LOCKOUT_MS).toBe(5 * 60 * 1000);
    expect(terminalIdField.safeParse("term_abc12345").success).toBe(true);
    expect(terminalIdField.safeParse("bad id!").success).toBe(false);
  });

  it("derives and verifies PBKDF2-SHA-256 offline verifiers", async () => {
    const v1 = await deriveOfflineVerifier("7391");
    const v2 = await deriveOfflineVerifier("7391");
    expect(v1).toMatch(/^pbkdf2:sha256:120000:/);
    expect(v1).not.toBe(v2);
    expect(v1).not.toContain("7391");
    expect(offlineVerifierField.safeParse(v1).success).toBe(true);
    expect(await verifyOfflinePin("7391", v1)).toBe(true);
    expect(await verifyOfflinePin("7392", v1)).toBe(false);
  });

  it("wraps DEK with PIN-derived KEK and encrypts/decrypts offline sale records", async () => {
    const dek = await generateDataKey();
    const wrapped = await wrapDataKeyWithPin(dek, "2580");
    expect(wrapped.wrappedKeyB64).toBeTruthy();

    // Wrong PIN cannot unwrap DEK
    await expect(unwrapDataKeyWithPin(wrapped, "9999")).rejects.toThrow();

    // Correct PIN unwraps DEK and decrypts sensitive sale payload
    const unwrappedDek = await unwrapDataKeyWithPin(wrapped, "2580");
    const salePayload = {
      idempotencyKey: "sale-uuid-123",
      total: 42.5,
      customerName: "Test Customer",
      items: [{ productId: "p1", quantity: 2 }],
    };
    const envelope = await encryptJsonWithKey(dek, salePayload);
    expect(envelope.v).toBe(1);
    expect(envelope.ciphertextB64).not.toContain("Test Customer");

    const decrypted = await decryptJsonWithKey<typeof salePayload>(unwrappedDek, envelope);
    expect(decrypted).toEqual(salePayload);

    // Tampered ciphertext fails AES-GCM authentication
    const tampered = { ...envelope, ciphertextB64: "AAAA" + envelope.ciphertextB64.slice(4) };
    await expect(decryptJsonWithKey(unwrappedDek, tampered)).rejects.toThrow();
  });

  it("preserves strict role permissions (never expands manager or cashier)", () => {
    expect(can("owner", "team.manage")).toBe(true);
    expect(can("owner", "settings.manage")).toBe(true);
    expect(can("manager", "team.manage")).toBe(false);
    expect(can("manager", "settings.manage")).toBe(false);
    expect(can("cashier", "team.manage")).toBe(false);
    expect(can("cashier", "settings.manage")).toBe(false);
    expect(can("cashier", "pos.sell")).toBe(true);
  });
});
