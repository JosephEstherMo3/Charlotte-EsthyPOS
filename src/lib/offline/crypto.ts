/**
 * Web Crypto helpers for offline PIN verification and AES-GCM encryption at rest.
 *
 * Security model & limitations:
 * - Offline PIN verifiers use PBKDF2-SHA-256 (120,000 iterations, random 16-byte salt).
 * - Sensitive offline payloads (pending sales, catalog/customer snapshots) can be encrypted
 *   with an AES-256-GCM Data Encryption Key (DEK) wrapped by a PIN-derived Key Encryption Key (KEK).
 * - Browser storage (IndexedDB / localStorage) cannot defend against an attacker with full local OS
 *   access or active browser DevTools inspection while a shift is unlocked in memory.
 */

export interface EncryptedEnvelope {
  v: 1;
  ivB64: string;
  ciphertextB64: string;
}

export interface WrappedKeyRecord {
  wrappedKeyB64: string;
  ivB64: string;
  saltB64: string;
  iterations: number;
}

const DEFAULT_ITERATIONS = 120_000;

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is not available in this environment.");
  }
  return subtle;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    const ab = new ArrayBuffer(buf.length);
    new Uint8Array(ab).set(buf);
    return new Uint8Array(ab);
  }
  const bin = atob(b64);
  const ab = new ArrayBuffer(bin.length);
  const out = new Uint8Array(ab);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const ab = new ArrayBuffer(length);
  const bytes = new Uint8Array(ab);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importPinKeyMaterial(pin: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return getSubtle().importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits", "deriveKey"]);
}

export async function deriveOfflineVerifier(
  pin: string,
  saltB64?: string,
  iterations = DEFAULT_ITERATIONS,
): Promise<string> {
  const salt = saltB64 ? fromBase64(saltB64) : randomBytes(16);
  const material = await importPinKeyMaterial(pin);
  const bits = await getSubtle().deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    256,
  );
  return `pbkdf2:sha256:${iterations}:${toBase64(salt)}:${toBase64(new Uint8Array(bits))}`;
}

export async function verifyOfflinePin(pin: string, storedVerifier: string): Promise<boolean> {
  const parts = storedVerifier.split(":");
  if (parts.length !== 5 || parts[0] !== "pbkdf2" || parts[1] !== "sha256") {
    return false;
  }
  const iterations = Number(parts[2]);
  const saltB64 = parts[3];
  const expectedB64 = parts[4];
  if (!Number.isFinite(iterations) || iterations < 10_000 || !saltB64 || !expectedB64) {
    return false;
  }
  const candidate = await deriveOfflineVerifier(pin, saltB64, iterations);
  const candidateHashB64 = candidate.split(":")[4] ?? "";
  return timingSafeEqualBytes(fromBase64(candidateHashB64), fromBase64(expectedB64));
}

export async function generateDataKey(): Promise<CryptoKey> {
  return getSubtle().generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

async function derivePinKek(pin: string, salt: Uint8Array<ArrayBuffer>, iterations = DEFAULT_ITERATIONS): Promise<CryptoKey> {
  const material = await importPinKeyMaterial(pin);
  return getSubtle().deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

export async function wrapDataKeyWithPin(dek: CryptoKey, pin: string): Promise<WrappedKeyRecord> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await derivePinKek(pin, salt, DEFAULT_ITERATIONS);
  const wrapped = await getSubtle().wrapKey("raw", dek, kek, { name: "AES-GCM", iv });
  return {
    wrappedKeyB64: toBase64(new Uint8Array(wrapped)),
    ivB64: toBase64(iv),
    saltB64: toBase64(salt),
    iterations: DEFAULT_ITERATIONS,
  };
}

export async function unwrapDataKeyWithPin(record: WrappedKeyRecord, pin: string): Promise<CryptoKey> {
  const salt = fromBase64(record.saltB64);
  const iv = fromBase64(record.ivB64);
  const wrapped = fromBase64(record.wrappedKeyB64);
  const kek = await derivePinKek(pin, salt, record.iterations);
  return getSubtle().unwrapKey(
    "raw",
    wrapped,
    kek,
    { name: "AES-GCM", iv },
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function encryptJsonWithKey<T>(dek: CryptoKey, data: T): Promise<EncryptedEnvelope> {
  const iv = randomBytes(12);
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = await getSubtle().encrypt({ name: "AES-GCM", iv }, dek, plaintext);
  return {
    v: 1,
    ivB64: toBase64(iv),
    ciphertextB64: toBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptJsonWithKey<T>(dek: CryptoKey, envelope: EncryptedEnvelope): Promise<T> {
  const iv = fromBase64(envelope.ivB64);
  const ciphertext = fromBase64(envelope.ciphertextB64);
  const plaintext = await getSubtle().decrypt({ name: "AES-GCM", iv }, dek, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}

// In-memory shift DEK cache (never written to localStorage; cleared on page reload or explicit sign-out)
const activeShiftDeks = new Map<string, CryptoKey>();

export function setActiveShiftDek(businessId: string, dek: CryptoKey): void {
  activeShiftDeks.set(businessId, dek);
}

export function getActiveShiftDek(businessId: string): CryptoKey | null {
  return activeShiftDeks.get(businessId) ?? null;
}

export function clearActiveShiftDek(businessId?: string): void {
  if (businessId) {
    activeShiftDeks.delete(businessId);
  } else {
    activeShiftDeks.clear();
  }
}
