import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * The web app's sign-in session, kept in encrypted cookies (decision 0003,
 * step 2). Nothing is stored on the server: the browser holds the cookie but
 * cannot read it (it is encrypted) and scripts on the page cannot touch it
 * (`HttpOnly`). Only this file knows how a value is sealed and opened.
 */

/** Version tag written in front of every sealed value, so the way keys are made can change later (for example to rotate the secret) while old cookies are still told apart. */
const SEAL_VERSION = "v1";
/** AES-256-GCM: encryption that also detects any change to the value. */
const CIPHER = "aes-256-gcm";
/** 12-byte random starting value (IV), new for every write: the size AES-GCM is designed for. */
const IV_BYTES = 12;
/** 16-byte authentication tag that proves the value was not changed. */
const TAG_BYTES = 16;
/** Fixed salt for deriving the key from the secret setting. It does not need to be secret. */
const KEY_SALT = "eunomia-web-session";
/** Browsers keep at least 4,096 bytes per cookie, name and flags included; 3,800 leaves room for those. */
export const COOKIE_CHUNK_BYTES = 3_800;
/**
 * Most cookie pieces read back for one session. 8 pieces of 3,800 bytes is
 * about 30 KB, far more than any real token set needs, and keeps a hostile or
 * broken browser from making the web server join and decrypt an endless
 * number of pieces. Pieces past this are ignored (and removed when the session
 * is next written or cleared).
 */
export const MAX_COOKIE_PIECES = 8;
/** The shortest session secret accepted: 32 bytes, the size of an AES-256 key. */
export const MIN_SESSION_SECRET_BYTES = 32;

/** What the session cookie carries. The access token is what the API checks. */
export type Session = {
  accessToken: string;
  /** Used to get a new access token before the old one stops working (see renewal.ts). */
  refreshToken?: string;
  /** When the access token stops working, in seconds since 1 January 1970 (Unix time). */
  expiresAt: number;
  /** Who signed in: the provider's `sub` ("subject") value for the person. */
  subject: string;
  /** When the person signed in, in Unix seconds. Renewal keeps it, so the session cannot be renewed for ever: see EUNOMIA_WEB_SESSION_MAX_HOURS. */
  signedInAt: number;
  /** The person's name for the screen (from the provider's name, preferred_username or email claim); never a token. */
  name?: string;
};

/** True when the session is older than the longest a sign-in may last, however much the provider would still renew. */
export function sessionLifetimeEnded(
  session: Session,
  maxSeconds: number,
  now: number = Date.now() / 1000,
): boolean {
  return now >= session.signedInAt + maxSeconds;
}

export const SESSION_COOKIE = "eunomia_session";
export const SIGN_IN_COOKIE = "eunomia_signin";
/** How long the cookie that carries the sign-in round trip lives: 10 minutes, enough to type a password, short enough to stay tidy. */
export const SIGN_IN_COOKIE_MAX_AGE_SECONDS = 600;

function deriveKey(secret: string, purpose: string): Buffer {
  // The purpose is part of the key, so a sign-in cookie can never be accepted as a session cookie.
  return Buffer.from(hkdfSync("sha256", secret, KEY_SALT, `${SEAL_VERSION} ${purpose}`, 32));
}

/** Encrypts and signs `payload`. Result: "v1." then url-safe text, so it is safe in a cookie. */
export function seal(payload: unknown, secret: string, purpose: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, deriveKey(secret, purpose), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(`${SEAL_VERSION}:${purpose}`));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEAL_VERSION}.${Buffer.concat([iv, tag, encrypted]).toString("base64url")}`;
}

/** Opens a sealed value. Null for anything that is not exactly what `seal` made with this secret and purpose. */
export function unseal<T>(sealed: string, secret: string, purpose: string): T | null {
  try {
    const prefix = `${SEAL_VERSION}.`;
    if (!sealed.startsWith(prefix)) return null;
    const raw = Buffer.from(sealed.slice(prefix.length), "base64url");
    if (raw.length < IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv(
      CIPHER,
      deriveKey(secret, purpose),
      raw.subarray(0, IV_BYTES),
      { authTagLength: TAG_BYTES },
    );
    decipher.setAAD(Buffer.from(`${SEAL_VERSION}:${purpose}`));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const plain = Buffer.concat([
      decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** The cookies the browser sent, by name. The first one wins if a name repeats. */
export function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    if (name && !cookies.has(name)) cookies.set(name, part.slice(at + 1).trim());
  }
  return cookies;
}

/**
 * True for plain-http local development, the one case where `Secure` cookies
 * would never be stored. Decided from the configured callback address when
 * there is one, not from the request: behind an https proxy the request can
 * look like plain http to localhost even though the browser uses https.
 */
function isLocalPlainHttp(request: Request): boolean {
  const configured = process.env.EUNOMIA_WEB_OIDC_REDIRECT_URI?.trim();
  const url = new URL(configured && URL.canParse(configured) ? configured : request.url);
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
  );
}

function setCookieHeader(
  request: Request,
  name: string,
  value: string,
  maxAgeSeconds?: number,
): string {
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (!isLocalPlainHttp(request)) parts.push("Secure");
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${maxAgeSeconds}`);
  return parts.join("; ");
}

const expireCookie = (request: Request, name: string) => setCookieHeader(request, name, "", 0);

function chunkName(index: number): string {
  return `${SESSION_COOKIE}.${index}`;
}

/** Names of every session cookie the browser sent: the single one and any numbered pieces. */
function sentSessionCookieNames(cookies: Map<string, string>): string[] {
  const names: string[] = [];
  for (const name of cookies.keys()) {
    if (name === SESSION_COOKIE || /^eunomia_session\.\d+$/.test(name)) names.push(name);
  }
  return names;
}

/** Puts the pieces back together: the single cookie, or `.0`, `.1`, ... until one is missing. */
function readSealedSession(cookies: Map<string, string>): string | null {
  const single = cookies.get(SESSION_COOKIE);
  if (single) return single;
  let joined = "";
  for (let index = 0; index < MAX_COOKIE_PIECES && cookies.has(chunkName(index)); index += 1) {
    joined += cookies.get(chunkName(index));
  }
  return joined === "" ? null : joined;
}

/** A session read from the cookie. `sealedWithPreviousSecret` is true when only the old secret opened it, so the caller can write it again with the current one. */
export type StoredSession = { session: Session; sealedWithPreviousSecret: boolean };

/**
 * The session in this request's cookies, whether or not its access token has
 * expired (renewal needs the expired ones). Null when there is none, it was
 * changed, or neither secret opens it. `previousSecret` is only ever used to
 * read: a session is always written with the current secret.
 */
export function readStoredSession(
  request: Request,
  secret: string,
  previousSecret?: string,
): StoredSession | null {
  const sealed = readSealedSession(parseCookies(request.headers.get("cookie")));
  if (!sealed) return null;
  let session = unseal<Session>(sealed, secret, SESSION_COOKIE);
  let sealedWithPreviousSecret = false;
  if (!session && previousSecret) {
    session = unseal<Session>(sealed, previousSecret, SESSION_COOKIE);
    sealedWithPreviousSecret = session !== null;
  }
  if (
    !session ||
    typeof session.accessToken !== "string" ||
    typeof session.subject !== "string" ||
    typeof session.expiresAt !== "number" ||
    typeof session.signedInAt !== "number" ||
    (session.name !== undefined && typeof session.name !== "string") ||
    (session.refreshToken !== undefined && typeof session.refreshToken !== "string")
  ) {
    return null;
  }
  return { session, sealedWithPreviousSecret };
}

/** The signed-in session in this request, or null when there is none, it was changed, it was made with another secret, or the access token has expired. Renewal of an expired one happens in upstream-auth.ts. */
export function readSession(
  request: Request,
  secret: string,
  now: number = Date.now() / 1000,
  previousSecret?: string,
): Session | null {
  const stored = readStoredSession(request, secret, previousSecret);
  if (!stored || now >= stored.session.expiresAt) return null;
  return stored.session;
}

/** `Set-Cookie` values that store the session (split into pieces when large) and remove any leftover pieces from an earlier, larger session. */
export function sessionCookieHeaders(request: Request, session: Session, secret: string): string[] {
  const sealed = seal(session, secret, SESSION_COOKIE);
  const written = new Set<string>();
  const headers: string[] = [];
  if (sealed.length <= COOKIE_CHUNK_BYTES) {
    written.add(SESSION_COOKIE);
    headers.push(setCookieHeader(request, SESSION_COOKIE, sealed));
  } else {
    if (Math.ceil(sealed.length / COOKIE_CHUNK_BYTES) > MAX_COOKIE_PIECES) {
      // Better to fail than to store a session that could not be read back.
      throw new Error("the session is too large to store in cookies");
    }
    for (let index = 0; index * COOKIE_CHUNK_BYTES < sealed.length; index += 1) {
      const name = chunkName(index);
      written.add(name);
      headers.push(
        setCookieHeader(
          request,
          name,
          sealed.slice(index * COOKIE_CHUNK_BYTES, (index + 1) * COOKIE_CHUNK_BYTES),
        ),
      );
    }
  }
  for (const name of sentSessionCookieNames(parseCookies(request.headers.get("cookie")))) {
    if (!written.has(name)) headers.push(expireCookie(request, name));
  }
  return headers;
}

/** `Set-Cookie` values that remove the session (every piece the browser sent). */
export function clearSessionCookieHeaders(request: Request): string[] {
  const names = new Set([
    SESSION_COOKIE,
    ...sentSessionCookieNames(parseCookies(request.headers.get("cookie"))),
  ]);
  return [...names].map((name) => expireCookie(request, name));
}

/** What the short-lived sign-in cookie carries between leaving for the provider and coming back. */
export type SignInRoundTrip = {
  /** The PKCE secret: sent to the provider only when swapping the code for tokens. */
  codeVerifier: string;
  /** Random value the provider must send back unchanged; stops a forged callback. */
  state: string;
  /** Where to send the person after signing in: a path on this site. */
  returnTo: string;
};

export function signInCookieHeader(
  request: Request,
  roundTrip: SignInRoundTrip,
  secret: string,
): string {
  return setCookieHeader(
    request,
    SIGN_IN_COOKIE,
    seal(roundTrip, secret, SIGN_IN_COOKIE),
    SIGN_IN_COOKIE_MAX_AGE_SECONDS,
  );
}

export function readSignInRoundTrip(request: Request, secret: string): SignInRoundTrip | null {
  const sealed = parseCookies(request.headers.get("cookie")).get(SIGN_IN_COOKIE);
  if (!sealed) return null;
  const value = unseal<SignInRoundTrip>(sealed, secret, SIGN_IN_COOKIE);
  if (
    !value ||
    typeof value.codeVerifier !== "string" ||
    typeof value.state !== "string" ||
    typeof value.returnTo !== "string"
  ) {
    return null;
  }
  return value;
}

export function clearSignInCookieHeader(request: Request): string {
  return expireCookie(request, SIGN_IN_COOKIE);
}
