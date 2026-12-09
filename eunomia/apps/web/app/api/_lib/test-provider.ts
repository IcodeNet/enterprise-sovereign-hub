import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny identity provider for tests only, listening on 127.0.0.1. It serves
 * discovery, its public keys and a token endpoint, and signs ID tokens with a
 * key made on the spot. It never talks to the internet.
 */
export type FakeProvider = {
  issuer: string;
  clientId: string;
  /** What each token request carried, in order. */
  tokenRequests: URLSearchParams[];
  /** Overrides for the next token answer (for example a long access token). */
  tokenOverrides: Record<string, unknown>;
  /** How the next refresh-token requests are answered: "ok" gives a new access token and a new refresh token, "refuse" answers invalid_grant (400), "down" answers 503. */
  refreshMode: "ok" | "refuse" | "down";
  /** Milliseconds each refresh answer is held back, so tests can overlap requests. */
  refreshDelayMs: number;
  /** The tokens sign-out asked the provider to revoke, in order. */
  revoked: string[];
  /** When true, the revocation address answers 500. */
  revokeFails: boolean;
  /** The only refresh token the provider accepts now (it rotates: each renewal makes a new one). Starts as the one given at sign-in. */
  currentRefresh: string;
  close(): Promise<void>;
};

const base64Url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

function signIdToken(
  privateKey: KeyObject,
  claims: Record<string, unknown>,
  keyId: string,
): string {
  const head = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: keyId }));
  const body = base64Url(JSON.stringify(claims));
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey);
  return `${head}.${body}.${base64Url(signature)}`;
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export async function startFakeProvider(
  options: {
    clientId?: string;
    clientSecret?: string;
    subject?: string;
    endSession?: boolean;
    /** Advertise a token revocation address (and record what it is asked to revoke). */
    revocation?: boolean;
    /** A `name` claim for the person in the ID token. */
    name?: string;
  } = {},
): Promise<FakeProvider> {
  const clientId = options.clientId ?? "eunomia-web";
  const subject = options.subject ?? "person-123";
  const keyId = "test-key-1";
  let refreshCount = 0;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: keyId,
    alg: "RS256",
    use: "sig",
  };
  const state: FakeProvider = {
    issuer: "",
    clientId,
    tokenRequests: [],
    tokenOverrides: {},
    currentRefresh: "refresh-token-xyz",
    revoked: [],
    revokeFails: false,
    refreshMode: "ok",
    refreshDelayMs: 0,
    close: async () => {},
  };

  const server: Server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const send = (status: number, payload: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (path === "/.well-known/openid-configuration") {
      return send(200, {
        issuer: state.issuer,
        authorization_endpoint: `${state.issuer}/authorize`,
        token_endpoint: `${state.issuer}/token`,
        jwks_uri: `${state.issuer}/jwks`,
        ...(options.revocation ? { revocation_endpoint: `${state.issuer}/revoke` } : {}),
        ...(options.endSession ? { end_session_endpoint: `${state.issuer}/logout` } : {}),
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (path === "/jwks") return send(200, { keys: [jwk] });
    if (path === "/revoke" && request.method === "POST") {
      const form = await readForm(request);
      state.revoked.push(form.get("token") ?? "");
      if (state.revokeFails) return send(500, { error: "server_error" });
      return send(200, {});
    }
    if (path === "/token" && request.method === "POST") {
      const form = await readForm(request);
      state.tokenRequests.push(form);
      if (form.get("grant_type") === "refresh_token") {
        if (state.refreshDelayMs) await new Promise((r) => setTimeout(r, state.refreshDelayMs));
        if (state.refreshMode === "down") return send(503, { error: "temporarily_unavailable" });
        if (state.refreshMode === "refuse" || form.get("refresh_token") !== state.currentRefresh) {
          return send(400, { error: "invalid_grant" });
        }
        refreshCount += 1;
        state.currentRefresh = `refresh-token-${refreshCount}`;
        return send(200, {
          access_token: `renewed-access-${refreshCount}`,
          refresh_token: state.currentRefresh,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      if (form.get("code") !== "good-code") return send(400, { error: "invalid_grant" });
      if (options.clientSecret && form.get("client_secret") !== options.clientSecret) {
        return send(401, { error: "invalid_client" });
      }
      const now = Math.floor(Date.now() / 1000);
      return send(200, {
        access_token: "access-token-abc",
        refresh_token: "refresh-token-xyz",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: signIdToken(
          privateKey,
          {
            iss: state.issuer,
            aud: clientId,
            sub: subject,
            iat: now,
            exp: now + 3600,
            ...(options.name ? { name: options.name } : {}),
          },
          keyId,
        ),
        ...state.tokenOverrides,
      });
    }
    return send(404, { error: "not found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return state;
}

/** Turns Set-Cookie answers into the Cookie header a browser would send back (expired ones are dropped). */
export function cookieHeaderFrom(setCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const line of setCookies) {
    const [pair, ...flags] = line.split("; ");
    const at = pair.indexOf("=");
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    if (flags.includes("Max-Age=0")) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}
