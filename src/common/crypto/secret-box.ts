import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';

const V1 = 'v1';
const V2 = 'v2';

// scrypt work factors for the v2 envelope. N=16384, r=8, p=1: Node's default,
// roughly 100ms per derive on commodity hardware — paid once per
// encrypt/decrypt, which is fine for config-write and startup-decrypt paths.
const SCRYPT = { N: 16384, r: 8, p: 1 } as const;

// SECURITY (Sentinel review, round 2):
// v1 derived its AES key as a single unsalted sha256 of EQCE_SECRETS_KEY.
// That is safe ONLY for high-entropy RANDOM secrets (32+ chars, enforced in
// env.schema) and never for a human passphrase: a leaked ciphertext is
// offline-guessable at ~1 sha256 + 1 AES-GCM per candidate, so a dictionary
// secret falls in hours. v2 closes that hole: scrypt with a per-ciphertext
// random salt makes each stored secret expensive to attack independently,
// and salts can never collide between ciphertexts. New writes use v2;
// v1 values remain decryptable (the old KDF) so existing rows keep working
// until they are rewritten. Rotating EQCE_SECRETS_KEY still invalidates
// every stored secret, in both versions.
const legacyV1Key = (secret: string): Buffer => createHash('sha256').update(secret).digest();
const v2Key = (secret: string, salt: Buffer): Buffer => scryptSync(secret, salt, 32, SCRYPT);

/**
 * Encrypts with AES-256-GCM under a scrypt-derived key. The result is
 * "v2.<salt>.<iv>.<tag>.<ciphertext>" (base64url parts), safe to store.
 * Legacy "v1.<iv>.<tag>.<ciphertext>" values written by earlier versions are
 * still decryptable via {@link decryptSecret}.
 */
export function encryptSecret(plain: string, secret: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', v2Key(secret, salt), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [V2, salt, iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/**
 * Reverses {@link encryptSecret}, including legacy v1 envelopes. Throws when
 * the key is wrong or the value was changed.
 */
export function decryptSecret(stored: string, secret: string): string {
  const [version, ...rest] = stored.split('.');
  if (version === V1) {
    const [iv, tag, data] = rest;
    if (!iv || !tag || !data) throw new Error('Unrecognised secret format');
    const decipher = createDecipheriv('aes-256-gcm', legacyV1Key(secret), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }
  if (version === V2) {
    const [salt, iv, tag, data] = rest;
    if (!salt || !iv || !tag || !data) throw new Error('Unrecognised secret format');
    const decipher = createDecipheriv('aes-256-gcm', v2Key(secret, Buffer.from(salt, 'base64url')), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }
  throw new Error('Unrecognised secret format');
}
