import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const CIPHER_PREFIX = "v1";
const AES_ALGO = "aes-256-gcm";
const IV_BYTES = 12;

declare global {
  var __localnaEphemeralEncryptionKey: Buffer | undefined;
  var __localnaEphemeralKeyWarned: boolean | undefined;
}

function deriveScryptKey(
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/**
 * Hashes a plaintext password with Node's built-in `scrypt` and a 16-byte random salt.
 * Stored format: `scrypt$<N>$<r>$<p>$<saltHex>$<hashHex>`
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await deriveScryptKey(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });

  return [
    "scrypt",
    String(SCRYPT_N),
    String(SCRYPT_R),
    String(SCRYPT_P),
    salt.toString("hex"),
    derived.toString("hex"),
  ].join("$");
}

/**
 * Verifies a plaintext password against a stored `scrypt$...` hash using constant-time comparison.
 */
export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  if (!storedHash || typeof storedHash !== "string") {
    return false;
  }

  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }

  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  const saltHex = parts[4];
  const hashHex = parts[5];

  if (
    !Number.isFinite(N) ||
    !Number.isFinite(r) ||
    !Number.isFinite(p) ||
    N < 1024 ||
    r < 1 ||
    p < 1 ||
    !saltHex ||
    !hashHex
  ) {
    return false;
  }

  try {
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    if (salt.length < 8 || expected.length < 16) {
      return false;
    }

    const derived = await deriveScryptKey(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });

    if (derived.length !== expected.length) {
      return false;
    }

    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Generates an RFC 7636 PKCE verifier (64 URL-safe chars) and S256 challenge.
 */
export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
} {
  const codeVerifier = randomBytes(48).toString("base64url");
  const codeChallenge = sha256Base64Url(codeVerifier);
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

function resolveAesKey(keyMaterialOverride?: string): Buffer {
  const rawMaterial =
    keyMaterialOverride !== undefined
      ? keyMaterialOverride.trim()
      : process.env.SESSION_ENCRYPTION_KEY?.trim() ?? "";

  if (rawMaterial.length > 0) {
    return createHash("sha256").update(rawMaterial, "utf8").digest();
  }

  if (!globalThis.__localnaEphemeralEncryptionKey) {
    globalThis.__localnaEphemeralEncryptionKey = randomBytes(32);
    if (!globalThis.__localnaEphemeralKeyWarned) {
      globalThis.__localnaEphemeralKeyWarned = true;
      console.warn(
        "[loc.al] SESSION_ENCRYPTION_KEY is not set; using an ephemeral in-memory key. " +
          "Set SESSION_ENCRYPTION_KEY (32+ random bytes) in production so encrypted Are.na tokens survive restarts."
      );
    }
  }

  return globalThis.__localnaEphemeralEncryptionKey;
}

/**
 * Encrypts a secret (such as a user's Are.na OAuth token or PAT) using AES-256-GCM.
 * Format: `v1:<ivBase64Url>:<authTagBase64Url>:<ciphertextBase64Url>`
 */
export function encryptSecret(
  plaintext: string,
  keyMaterialOverride?: string
): string {
  const key = resolveAesKey(keyMaterialOverride);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES_ALGO, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    CIPHER_PREFIX,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

/**
 * Decrypts a `v1:...` AES-256-GCM secret payload. Throws if tampered or wrong key.
 */
export function decryptSecret(
  ciphertext: string,
  keyMaterialOverride?: string
): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new Error("Invalid encrypted secret format.");
  }

  const key = resolveAesKey(keyMaterialOverride);
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const payload = Buffer.from(parts[3], "base64url");

  if (iv.length !== IV_BYTES || tag.length !== 16) {
    throw new Error("Malformed encrypted secret envelope.");
  }

  const decipher = createDecipheriv(AES_ALGO, key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([
    decipher.update(payload),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}
