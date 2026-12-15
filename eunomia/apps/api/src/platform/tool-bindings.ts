/**
 * Where a platform's record tools read from: `clients/<id>/tools.json`
 * (docs/platform-tools.md). The domain names the tools; this file only
 * binds each to an endpoint on a host the platform registered, and names the
 * secret requests are signed with. The secret's value lives in the
 * deployment's environment, never in the repository, a log, a trace or the
 * installation panel.
 *
 * A file that fails its check binds nothing (fail closed): record questions
 * go to the FAQ as if no system were connected, and the panel lists why.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isIP } from "node:net";
import { CLIENTS_DIR, installationId, shownPath } from "../dev/labels.js";
import { domainPack, installationSettings, type DomainPack } from "../domain/domain-pack.js";
import { recordSpecErrors, recordTools, type RecordSource } from "../domain/records.js";
import { writeSpecErrors, writeSpecs } from "../domain/writes.js";
import { platformSavingsData, savingsStore, type SavingsStore } from "@eunomia/tools";
import { signedPost, type OutboundLimits } from "./outbound.js";

const ROOT = resolve(import.meta.dirname, "../../../..");
const SECRET_NAME = /^[A-Z][A-Z0-9_]{2,63}$/;
const HOST_NAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A signing secret shorter than this is guessable. */
const MIN_SECRET_LENGTH = 32;
/** Local development only: `host=127.0.0.1:8790,other.example=127.0.0.1:8791`. */
export const LOCAL_HOSTS_ENV = "EUNOMIA_TOOLS_LOCAL_HOSTS";

interface ToolsFile {
  version?: number;
  secret?: string;
  hosts?: string[];
  tools?: Record<string, { url?: string; undoable?: unknown }>;
}

export interface ToolBinding {
  tool: string;
  url: URL;
  /** Set only by the local-development setting: a loopback address over plain HTTP. */
  local?: { address: string; port: number };
  /** A write only: the platform can undo it once made (default false, so the card warns). */
  undoable?: boolean;
}

export interface ToolBindings {
  /** The file, from the repository root; null: the platform has none (nothing bound). */
  file: string | null;
  passed: boolean;
  errors: string[];
  /** Bound record tools; empty unless passed. */
  bindings: Map<string, ToolBinding>;
  /** Bound data reads (savings' accounts and products); empty unless passed. */
  reads: Map<string, ToolBinding>;
  /** Bound writes (giving notice); empty unless passed. */
  writes: Map<string, ToolBinding>;
  /** The secret's name (never its value). */
  secretName: string | null;
  /** Hosts redirected to loopback by the local-development setting (the panel shows them in red). */
  localHosts: string[];
}

function parseLocalHosts(value: string | undefined): {
  map: Map<string, { address: string; port: number }>;
  errors: string[];
} {
  const map = new Map<string, { address: string; port: number }>();
  const errors: string[] = [];
  for (const entry of (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const match = /^([a-z0-9.-]+)=(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\]):(\d{1,5})$/.exec(entry);
    if (!match) {
      errors.push(`${LOCAL_HOSTS_ENV}: "${entry}" is not host=<loopback address>:<port>`);
      continue;
    }
    map.set(match[1]!, {
      address: match[2]!.replace(/^\[|\]$/g, ""),
      port: Number(match[3]),
    });
  }
  return { map, errors };
}

export function loadToolBindings(
  pack: DomainPack,
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): ToolBindings {
  const path = join(clientsDir, installationId(env), "tools.json");
  const file = shownPath(path, ROOT, env) || path;
  const none: ToolBindings = {
    file: null,
    passed: false,
    errors: [],
    bindings: new Map(),
    reads: new Map(),
    writes: new Map(),
    secretName: null,
    localHosts: [],
  };
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return none;
  }
  const fail = (errors: string[], secretName: string | null = null): ToolBindings => ({
    ...none,
    file,
    errors,
    secretName,
  });
  let parsed: ToolsFile;
  try {
    parsed = JSON.parse(raw) as ToolsFile;
  } catch {
    return fail(["not valid JSON"]);
  }

  const errors: string[] = [...recordSpecErrors(pack), ...writeSpecErrors(pack)];
  if (parsed.version !== 1) errors.push("version must be 1");
  const secretName = typeof parsed.secret === "string" ? parsed.secret : null;
  if (!secretName || !SECRET_NAME.test(secretName)) {
    errors.push("secret must name an environment setting (capitals, digits, underscores)");
  } else if ((env[secretName] ?? "").length < MIN_SECRET_LENGTH) {
    errors.push(`${secretName} is not set, or shorter than ${MIN_SECRET_LENGTH} characters`);
  }
  const hosts = Array.isArray(parsed.hosts) ? parsed.hosts : [];
  if (hosts.length === 0) errors.push("hosts must list the platform's own hosts");
  for (const host of hosts) {
    if (typeof host !== "string" || !HOST_NAME.test(host) || isIP(host) !== 0) {
      errors.push(
        `hosts: ${JSON.stringify(host)} is not a host name (no addresses, ports or paths)`,
      );
    }
  }

  const local = parseLocalHosts(env[LOCAL_HOSTS_ENV]);
  errors.push(...local.errors);
  if (local.map.size > 0 && env.NODE_ENV === "production") {
    errors.push(`${LOCAL_HOSTS_ENV} is for local development and cannot be set in production`);
  }

  const known: Record<string, unknown> = { ...recordTools(pack) };
  const reads = pack.dataReads?.reads ?? [];
  for (const read of reads) known[read] = true;
  const writes = Object.keys(writeSpecs(pack));
  for (const write of writes) known[write] = true;
  const bindings = new Map<string, ToolBinding>();
  for (const [tool, binding] of Object.entries(parsed.tools ?? {})) {
    if (tool.startsWith("_")) continue;
    if (!(tool in known)) {
      errors.push(`${tool}: not a record tool, data read or write of the ${pack.domain} domain`);
      continue;
    }
    let url: URL;
    try {
      url = new URL(binding?.url ?? "");
    } catch {
      errors.push(`${tool}: url is not a URL`);
      continue;
    }
    if (url.protocol !== "https:") errors.push(`${tool}: url must be https`);
    if (url.username || url.password) errors.push(`${tool}: url must not carry a user or password`);
    if (url.hash) errors.push(`${tool}: url must not carry a fragment`);
    if (!hosts.includes(url.hostname)) errors.push(`${tool}: ${url.hostname} is not in hosts`);
    const isWrite = writes.includes(tool);
    if (binding?.undoable !== undefined && (!isWrite || typeof binding.undoable !== "boolean")) {
      errors.push(`${tool}: undoable is for a write only, and is true or false`);
    }
    const loopback = local.map.get(url.hostname);
    bindings.set(tool, {
      tool,
      url,
      ...(loopback ? { local: loopback } : {}),
      ...(isWrite ? { undoable: binding?.undoable === true } : {}),
    });
  }

  // A domain's data reads go together: accounts without products could not be named.
  const boundReads = reads.filter((read) => bindings.has(read));
  if (boundReads.length > 0 && boundReads.length < reads.length) {
    errors.push(
      `${reads.filter((read) => !bindings.has(read)).join(", ")} must be bound with ${boundReads.join(", ")}`,
    );
  }

  /**
   * A write's card shows the customer's accounts: in a domain whose data a
   * platform sends, they must be the platform's own, never the sample data,
   * or a customer could confirm notice on an account they do not hold.
   */
  const boundWrites = writes.filter((write) => bindings.has(write));
  if (boundWrites.length > 0 && reads.length > 0 && boundReads.length < reads.length) {
    errors.push(
      `${boundWrites.join(", ")}: a write needs ${reads.join(", ")} bound too, so its card shows the platform's own accounts`,
    );
  }

  if (errors.length > 0) return fail(errors, secretName);
  const isRead = (tool: string) => reads.includes(tool);
  const isWrite = (tool: string) => writes.includes(tool);
  return {
    file,
    passed: true,
    errors: [],
    bindings: new Map([...bindings].filter(([tool]) => !isRead(tool) && !isWrite(tool))),
    reads: new Map([...bindings].filter(([tool]) => isRead(tool))),
    writes: new Map([...bindings].filter(([tool]) => isWrite(tool))),
    secretName,
    localHosts: [...local.map.keys()].filter((host) => hosts.includes(host)),
  };
}

/** The platform's record tools as the turn reads them; null: nothing bound. */
export function platformRecordSource(
  loaded: ToolBindings,
  env: NodeJS.ProcessEnv = process.env,
  limits?: OutboundLimits,
): RecordSource | null {
  if (!loaded.passed || loaded.bindings.size === 0 || !loaded.secretName) return null;
  const secretName = loaded.secretName;
  return {
    bound: (tool) => loaded.bindings.has(tool),
    read: async (tool, customerId, signal) => {
      const binding = loaded.bindings.get(tool);
      const secret = env[secretName];
      if (!binding || !secret) throw new Error(`${tool} is not bound`);
      const data = await signedPost({
        url: binding.url,
        body: { tool, customer_id: customerId },
        secret,
        ...(binding.local ? { local: binding.local } : {}),
        ...(signal ? { signal } : {}),
        ...(limits ? { limits } : {}),
      });
      return { data, origin: binding.url.host };
    },
  };
}

/**
 * The savings tools' data from the platform's own system (fix 6): one
 * turn's store, read on the first tool call that needs it and then shared
 * by the turn's other calls. Both reads are signed for the customer the
 * turn names; the replies are checked (`platformSavingsData`), so a reply
 * that fails makes the tool fail closed, never answer from half the facts.
 * Null: the platform binds no data reads, and the tools read the sample data.
 */
export function platformSavingsSource(
  loaded: ToolBindings,
  env: NodeJS.ProcessEnv = process.env,
  limits?: OutboundLimits,
): ((customerId: string, signal?: AbortSignal) => () => Promise<SavingsStore>) | null {
  const accounts = loaded.reads.get("listAccounts");
  const products = loaded.reads.get("listProducts");
  if (!loaded.passed || !accounts || !products || !loaded.secretName) return null;
  const secretName = loaded.secretName;
  const read = (binding: ToolBinding, customerId: string, signal?: AbortSignal) => {
    const secret = env[secretName];
    if (!secret) throw new Error(`${binding.tool} is not bound`);
    return signedPost({
      url: binding.url,
      body: { tool: binding.tool, customer_id: customerId },
      secret,
      ...(binding.local ? { local: binding.local } : {}),
      ...(signal ? { signal } : {}),
      ...(limits ? { limits } : {}),
    });
  };
  return (customerId, signal) => {
    let store: Promise<SavingsStore> | null = null;
    return () => {
      store ??= Promise.all([
        read(accounts, customerId, signal),
        read(products, customerId, signal),
      ]).then(([accountsReply, productsReply]) =>
        savingsStore(
          platformSavingsData(customerId, {
            accounts: accountsReply,
            products: productsReply,
          }),
        ),
      );
      return store;
    };
  };
}

/**
 * The platform's data reads for one customer, by tool, each one signed POST
 * for that customer (councils: the resident's recent collections, which a
 * missed-bin card offers). Null: the platform binds no data reads. Its
 * answers are checked by whoever reads them (writes/kinds.ts).
 */
export function platformDataReads(
  loaded: ToolBindings,
  env: NodeJS.ProcessEnv = process.env,
  limits?: OutboundLimits,
): ((customerId: string, signal?: AbortSignal) => (tool: string) => Promise<unknown>) | null {
  if (!loaded.passed || loaded.reads.size === 0 || !loaded.secretName) return null;
  const secretName = loaded.secretName;
  return (customerId, signal) => async (tool) => {
    const binding = loaded.reads.get(tool);
    const secret = env[secretName];
    if (!binding || !secret) throw new Error(`${tool} is not bound`);
    return signedPost({
      url: binding.url,
      body: { tool, customer_id: customerId },
      secret,
      ...(binding.local ? { local: binding.local } : {}),
      ...(signal ? { signal } : {}),
      ...(limits ? { limits } : {}),
    });
  };
}

/** Where the platform's writes go: one signed request per confirmation, never retried by us. */
export interface WriteSink {
  bound(write: string): boolean;
  /** Whether the platform can undo the write once made; false: the card says it cannot. */
  undoable(write: string): boolean;
  send(
    write: string,
    request: {
      customerId: string;
      /** The body's field for the customer's choice (writes/kinds.ts); default "account_id". */
      optionField?: string;
      /** The id of what the customer chose: an account, or a collection. */
      accountId: string;
      idempotencyKey: string;
      /** The part chosen, in pence; absent: the whole. */
      amountMinorUnits?: number;
    },
    signal?: AbortSignal,
  ): Promise<{ data: unknown; origin: string }>;
}

/**
 * The platform's writes (docs/platform-tools.md, Writes), signed like every
 * read. The body names the customer (from the sign-in, never the message),
 * what the customer chose on the card, by the write's own field (giving
 * notice: account_id; a missed bin: collection_id), the part of it when they chose
 * one (amount_minor_units, pence; absent: the whole), and the idempotency
 * key: the write's own id, the same on every retry, so the platform makes
 * the change once however often it is asked. Null: no write is bound.
 */
export function platformWriteSink(
  loaded: ToolBindings,
  env: NodeJS.ProcessEnv = process.env,
  limits?: OutboundLimits,
): WriteSink | null {
  if (!loaded.passed || loaded.writes.size === 0 || !loaded.secretName) return null;
  const secretName = loaded.secretName;
  return {
    bound: (write) => loaded.writes.has(write),
    undoable: (write) => loaded.writes.get(write)?.undoable === true,
    send: async (write, request, signal) => {
      const binding = loaded.writes.get(write);
      const secret = env[secretName];
      if (!binding || !secret) throw new Error(`${write} is not bound`);
      const data = await signedPost({
        url: binding.url,
        body: {
          tool: write,
          customer_id: request.customerId,
          [request.optionField ?? "account_id"]: request.accountId,
          idempotency_key: request.idempotencyKey,
          ...(request.amountMinorUnits !== undefined
            ? { amount_minor_units: request.amountMinorUnits }
            : {}),
        },
        secret,
        ...(binding.local ? { local: binding.local } : {}),
        ...(signal ? { signal } : {}),
        ...(limits ? { limits } : {}),
      });
      return { data, origin: binding.url.host };
    },
  };
}

/**
 * This installation's bindings, read once per process from its tools.json (a
 * change is a release, like any installation change). Every reader shares
 * them: a customer turn and an approved spread must read the same platform's
 * data, never one the platform and the other the sample data.
 */
let cachedBindings: {
  records: RecordSource | null;
  savings: ReturnType<typeof platformSavingsSource>;
  reads: ReturnType<typeof platformDataReads>;
  writes: WriteSink | null;
} | null = null;
export function installationToolBindings(
  pack: DomainPack = domainPack(installationSettings().domain),
) {
  if (!cachedBindings) {
    const loaded = loadToolBindings(pack);
    cachedBindings = {
      records: platformRecordSource(loaded),
      savings: platformSavingsSource(loaded),
      reads: platformDataReads(loaded),
      writes: platformWriteSink(loaded),
    };
  }
  return cachedBindings;
}
