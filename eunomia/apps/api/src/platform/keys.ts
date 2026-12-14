/**
 * Platform keys: how a platform's server signs in to the public API
 * (docs/public-api.md). The secret is long and random and is shown once;
 * only its SHA-256 hash is stored, because a slow password hash adds nothing
 * to a secret that cannot be guessed. A key belongs to the instance it was
 * made on: each client has its own.
 *
 * A key also belongs to one partner: the organisation whose server holds it
 * (docs/public-api.md, "Partner isolation"). Every conversation made with a
 * key is recorded under that partner, and only keys of the same partner can
 * reach it. Several keys of one partner (a rotation, or a test key beside
 * a live one) share its conversations.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

/**
 * A partner id as typed on the command line: trimmed, lower case, 1 to 64
 * letters, digits or hyphens (a short, plain name that is safe in logs and
 * commands; nothing else is allowed). "legacy" is the one name kept for old data and is
 * refused unless the caller says so on purpose. Returns the id, or the reason
 * in plain words.
 */
export function parsePartnerId(
  raw: string,
  options: { allowLegacy?: boolean } = {},
): { ok: true; partnerId: string } | { ok: false; reason: string } {
  const partnerId = raw.trim().toLowerCase();
  if (!/^[a-z0-9-]{1,64}$/.test(partnerId)) {
    return {
      ok: false,
      reason:
        "The partner id must be 1 to 64 letters, digits or hyphens, for example brookfield-council.",
    };
  }
  if (partnerId === LEGACY_PARTNER_ID && options.allowLegacy !== true) {
    return {
      ok: false,
      reason: `"${LEGACY_PARTNER_ID}" is the name for keys and conversations made before partners existed. Pick the partner's own id, or add --join-legacy to make a key that joins the old data on purpose.`,
    };
  }
  return { ok: true, partnerId };
}

/** Every scope a platform key can have: which public API routes it may call. */
export const KEY_SCOPES = ["runtime", "config"] as const;

export type KeyScope = (typeof KEY_SCOPES)[number];

/**
 * The partner of every key, and every conversation, made before partners
 * existed. Those all served the one partner the installation had then, so they
 * keep reaching each other and behave as before; a key made for a new partner
 * cannot reach them.
 */
export const LEGACY_PARTNER_ID = "legacy";

export interface PlatformKey {
  keyId: string;
  name: string;
  scope: KeyScope;
  /** The partner this key acts for; see LEGACY_PARTNER_ID for keys made before partners existed. */
  partnerId: string;
  secretHash: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface PlatformKeyStore {
  insert(key: PlatformKey): Promise<void>;
  findByHash(secretHash: string): Promise<PlatformKey | null>;
  find(keyId: string): Promise<PlatformKey | null>;
  list(): Promise<PlatformKey[]>;
  /** False when there is no such key. */
  revoke(keyId: string, at: string): Promise<boolean>;
  setExpiry(keyId: string, at: string): Promise<boolean>;
  touch(keyId: string, at: string): Promise<void>;
}

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** A new key; the secret exists only in this return value and is never stored. */
export function newPlatformKey(input: {
  name: string;
  scope: KeyScope;
  now: string;
  expiresAt?: string | null;
  /** Required: a new key always names its partner (never silently "legacy"). */
  partnerId: string;
}): { key: PlatformKey; secret: string } {
  const secret = `eu_pk_${randomBytes(32).toString("base64url")}`;
  return {
    secret,
    key: {
      keyId: randomUUID(),
      name: input.name,
      scope: input.scope,
      partnerId: input.partnerId,
      secretHash: hashSecret(secret),
      createdAt: input.now,
      expiresAt: input.expiresAt ?? null,
      revokedAt: null,
      lastUsedAt: null,
    },
  };
}

export function keyIsLive(key: PlatformKey, nowMs: number): boolean {
  return key.revokedAt === null && (key.expiresAt === null || Date.parse(key.expiresAt) > nowMs);
}

/** A rotation's new key takes over at once; the old one keeps working for the overlap only. */
export async function rotateKey(
  store: PlatformKeyStore,
  keyId: string,
  options: { now: Date; overlapHours: number },
): Promise<{ key: PlatformKey; secret: string } | null> {
  const old = await store.find(keyId);
  if (!old || old.revokedAt !== null) return null;
  const next = newPlatformKey({
    name: old.name,
    scope: old.scope,
    partnerId: old.partnerId,
    now: options.now.toISOString(),
    expiresAt: old.expiresAt,
  });
  await store.insert(next.key);
  const ends = new Date(options.now.getTime() + options.overlapHours * 3_600_000);
  await store.setExpiry(keyId, ends.toISOString());
  return next;
}

/** Tests, and nowhere else: a key must survive a restart. */
export class MemoryPlatformKeyStore implements PlatformKeyStore {
  private readonly keys = new Map<string, PlatformKey>();

  public async insert(key: PlatformKey): Promise<void> {
    this.keys.set(key.keyId, { ...key });
  }

  public async findByHash(secretHash: string): Promise<PlatformKey | null> {
    return [...this.keys.values()].find((key) => key.secretHash === secretHash) ?? null;
  }

  public async find(keyId: string): Promise<PlatformKey | null> {
    return this.keys.get(keyId) ?? null;
  }

  public async list(): Promise<PlatformKey[]> {
    return [...this.keys.values()];
  }

  public async revoke(keyId: string, at: string): Promise<boolean> {
    const key = this.keys.get(keyId);
    if (!key) return false;
    key.revokedAt ??= at;
    return true;
  }

  public async setExpiry(keyId: string, at: string): Promise<boolean> {
    const key = this.keys.get(keyId);
    if (!key) return false;
    key.expiresAt = at;
    return true;
  }

  public async touch(keyId: string, at: string): Promise<void> {
    const key = this.keys.get(keyId);
    if (key) key.lastUsedAt = at;
  }
}
