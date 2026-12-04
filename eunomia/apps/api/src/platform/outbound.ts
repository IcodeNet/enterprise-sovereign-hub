/**
 * Calls to a platform's own systems (docs/platform-tools.md, "Outbound
 * safety"). Our server makes the request, so a wrong or hostile address
 * could make it call something on our own network (the cloud's metadata
 * address, the database, Langfuse) and hand the answer back as a tool
 * result: server-side request forgery. So:
 *
 * - only the hosts the platform registered, over HTTPS, certificates checked;
 * - every address a name resolves to is checked against the blocked ranges
 *   below before connecting, and the socket connects to the address that was
 *   checked, so a second DNS answer cannot swap it;
 * - no redirects; 2 s to connect, 5 s in all, 256 KB at most, JSON only.
 *
 * Built on node:https, node:dns and node:net's BlockList: no new dependency.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Addresses a platform tool may never reach. 169.254/16 holds the cloud
 * metadata address; ::ffff:a.b.c.d (an IPv4 address written as IPv6) is
 * caught by the IPv4 ranges (Node 26, checked 2026-11-15).
 */
const BLOCKED = (() => {
  const list = new BlockList();
  for (const [net, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ] as const) {
    list.addSubnet(net, prefix, "ipv4");
  }
  for (const [net, prefix] of [
    ["::", 128],
    ["::1", 128],
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8],
    ["64:ff9b::", 96],
  ] as const) {
    list.addSubnet(net, prefix, "ipv6");
  }
  return list;
})();

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

export class OutboundError extends Error {
  public constructor(
    /** Why, in words safe to log: never the body, never a secret. */
    message: string,
    public readonly reason:
      | "blocked_address"
      | "not_allowed"
      | "timeout"
      | "status"
      | "redirect"
      | "too_large"
      | "not_json"
      | "network",
    public readonly status?: number,
  ) {
    super(message);
    this.name = "OutboundError";
  }
}

/** Resolves the name ourselves and refuses it if any address is blocked. */
export const checkedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses: LookupAddress[]) => {
    const done = callback as (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void;
    if (error) return done(error, "", 4);
    const blocked = addresses.find((a) => isBlockedAddress(a.address));
    if (!addresses.length || blocked) {
      const refused = Object.assign(
        new OutboundError(`${hostname} resolves to a blocked address`, "blocked_address"),
        { code: "EBLOCKED" },
      );
      return done(refused, "", 4);
    }
    if (options.all) return done(null, addresses);
    return done(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`, the scheme our webhooks and alerts use. */
export function signBody(secret: string, body: string, nowMs: number = Date.now()): string {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest("hex")}`;
}

/**
 * Checks a signature from signBody, in constant time, and refuses one older
 * (or newer) than the tolerance, so a captured request cannot be replayed
 * later. What a platform runs on its side; our tests' fictional platform too.
 */
export function verifySignedBody(
  header: string,
  body: string,
  secret: string,
  options: { nowMs?: number; toleranceSeconds?: number } = {},
): boolean {
  const [tsPair, sigPair] = header.split(",", 2);
  const t = tsPair?.startsWith("t=") ? Number(tsPair.slice(2)) : Number.NaN;
  const received = sigPair?.startsWith("v1=") ? sigPair.slice(3) : null;
  if (!Number.isInteger(t) || !received || !/^[0-9a-f]+$/i.test(received)) return false;
  const now = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (Math.abs(now - t) > (options.toleranceSeconds ?? 300)) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest();
  const given = Buffer.from(received, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface OutboundLimits {
  connectMs: number;
  totalMs: number;
  maxBytes: number;
}

export const DEFAULT_LIMITS: OutboundLimits = {
  connectMs: 2_000,
  totalMs: 5_000,
  maxBytes: 256 * 1024,
};

export interface SignedPost {
  url: URL;
  body: unknown;
  secret: string;
  /**
   * Local development and tests only: connect to this loopback address over
   * plain HTTP instead of resolving the host. The caller allows it only
   * outside production (tool-bindings.ts).
   */
  local?: { address: string; port: number };
  signal?: AbortSignal;
  limits?: OutboundLimits;
}

/** One signed JSON POST; resolves with the parsed JSON of a 200, rejects with OutboundError otherwise. */
export function signedPost(input: SignedPost): Promise<unknown> {
  const limits = input.limits ?? DEFAULT_LIMITS;
  const body = JSON.stringify(input.body);
  const { url } = input;
  return new Promise((resolve, reject) => {
    if (!input.local && url.protocol !== "https:") {
      reject(new OutboundError("only https is allowed", "not_allowed"));
      return;
    }
    if (!input.local && isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) {
      const literal = url.hostname.replace(/^\[|\]$/g, "");
      if (isBlockedAddress(literal)) {
        reject(new OutboundError(`${literal} is a blocked address`, "blocked_address"));
        return;
      }
    }
    const signal = AbortSignal.any([
      AbortSignal.timeout(limits.totalMs),
      ...(input.signal ? [input.signal] : []),
    ]);
    const headers = {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      accept: "application/json",
      "user-agent": "eunomia-platform-tools/1",
      "eunomia-signature": signBody(input.secret, body),
    };
    const options: RequestOptions = input.local
      ? {
          method: "POST",
          host: input.local.address,
          port: input.local.port,
          path: `${url.pathname}${url.search}`,
          headers: { ...headers, host: url.host },
          signal,
        }
      : {
          method: "POST",
          host: url.hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          headers,
          lookup: checkedLookup,
          signal,
          // Certificates are always checked; no setting turns this off.
          ...({ rejectUnauthorized: true, servername: url.hostname } as object),
        };
    const req = (input.local ? httpRequest : httpsRequest)(options, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        reject(new OutboundError(`redirect ${status} not followed`, "redirect", status));
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new OutboundError(`status ${status}`, "status", status));
        return;
      }
      if (!/^application\/json\b/i.test(res.headers["content-type"] ?? "")) {
        res.resume();
        reject(new OutboundError("the answer is not JSON", "not_json"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > limits.maxBytes) {
          req.destroy();
          reject(new OutboundError(`the answer is over ${limits.maxBytes} bytes`, "too_large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          reject(new OutboundError("the answer is not valid JSON", "not_json"));
        }
      });
      res.on("error", () => reject(new OutboundError("the answer was cut off", "network")));
    });
    // No bytes for connectMs while connecting (or later): give up.
    req.setTimeout(limits.connectMs, () => {
      req.destroy(new OutboundError(`no answer within ${limits.connectMs} ms`, "timeout"));
    });
    req.on("error", (error: Error) => {
      if (error instanceof OutboundError) return reject(error);
      if ((error as { code?: string }).code === "EBLOCKED") return reject(error);
      if (signal.aborted) {
        return reject(new OutboundError(`no answer within ${limits.totalMs} ms`, "timeout"));
      }
      reject(
        new OutboundError(`network: ${(error as { code?: string }).code ?? "error"}`, "network"),
      );
    });
    req.end(body);
  });
}
