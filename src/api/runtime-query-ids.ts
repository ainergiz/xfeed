/**
 * Runtime query ID management for X GraphQL API
 * Adapted from bird reference implementation for xfeed
 *
 * X's GraphQL query IDs rotate frequently. This module:
 * 1. Caches discovered IDs to disk (~/.config/xfeed/query-ids-cache.json)
 * 2. Auto-discovers new IDs by scraping x.com client bundles
 * 3. Falls back to baked-in IDs if discovery fails
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_CACHE_FILENAME = "query-ids-cache.json";
const DEFAULT_TTL_MS: number = 24 * 60 * 60 * 1000;

const DISCOVERY_PAGES: string[] = [
  "https://x.com/?lang=en",
  "https://x.com/explore",
  "https://x.com/notifications",
  "https://x.com/settings/profile",
];

const BUNDLE_URL_REGEX =
  /https:\/\/abs\.twimg\.com\/(?:responsive-web\/client-web(?:-legacy)?|x-web\/x-web(?:\/assets)?)\/[\w.-]+\.js\b/g;
const MODULE_IMPORT = /\b(?:from|import)\s*["']\.\/(assets\/[\w-]+\.js)["']/g;
const QUERY_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_BUNDLES = 32;

// Legacy X exports and current Relay request descriptors. Keep paired
// fields within one object so adjacent operations never exchange IDs.
const OPERATION_PATTERNS = [
  {
    regex:
      /\bqueryId["']?\s*[:=]\s*["'`]([\w-]+)["'`][^{};]{0,512}?\boperationName["']?\s*[:=]\s*["'`](\w+)["'`]/g,
    operationGroup: 2,
    queryIdGroup: 1,
  },
  {
    regex:
      /\boperationName["']?\s*[:=]\s*["'`](\w+)["'`][^{};]{0,512}?\bqueryId["']?\s*[:=]\s*["'`]([\w-]+)["'`]/g,
    operationGroup: 1,
    queryIdGroup: 2,
  },
  {
    regex:
      /\bparams\s*:\s*\{\s*id\s*:\s*["'`]([\w-]+)["'`]\s*,\s*metadata\s*:\s*\{[^{}]{0,512}\}\s*,\s*name\s*:\s*["'`](\w+)["'`]\s*,\s*operationKind\s*:/g,
    operationGroup: 2,
    queryIdGroup: 1,
  },
] as const;

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
  Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

export interface RuntimeQueryIdSnapshot {
  fetchedAt: string;
  ttlMs: number;
  ids: Record<string, string>;
  discovery: {
    pages: string[];
    bundles: string[];
  };
}

export interface RuntimeQueryIdSnapshotInfo {
  snapshot: RuntimeQueryIdSnapshot;
  cachePath: string;
  ageMs: number;
  isFresh: boolean;
}

export interface RuntimeQueryIdsOptions {
  cachePath?: string;
  ttlMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RuntimeQueryIdStore {
  cachePath: string;
  ttlMs: number;
  getSnapshotInfo: () => Promise<RuntimeQueryIdSnapshotInfo | null>;
  getQueryId: (operationName: string) => Promise<string | null>;
  refresh: (
    operationNames: string[],
    opts?: { force?: boolean }
  ) => Promise<RuntimeQueryIdSnapshotInfo | null>;
  clearMemory: () => void;
}

async function fetchText(
  fetchImpl: typeof fetch,
  url: string
): Promise<string> {
  const response = await fetchImpl(url, {
    headers: HEADERS,
    credentials: "omit",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `HTTP ${response.status} for ${url}: ${body.slice(0, 120)}`
    );
  }
  return response.text();
}

function resolveDefaultCachePath(): string {
  const override = process.env.XFEED_QUERY_IDS_CACHE;
  if (override && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  return path.join(homedir(), ".config", "xfeed", DEFAULT_CACHE_FILENAME);
}

function parseSnapshot(raw: unknown): RuntimeQueryIdSnapshot | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const fetchedAt =
    typeof record.fetchedAt === "string" ? record.fetchedAt : null;
  const ttlMs =
    typeof record.ttlMs === "number" && Number.isFinite(record.ttlMs)
      ? record.ttlMs
      : null;
  const ids =
    record.ids && typeof record.ids === "object"
      ? (record.ids as Record<string, unknown>)
      : null;
  const discovery =
    record.discovery && typeof record.discovery === "object"
      ? (record.discovery as Record<string, unknown>)
      : null;

  if (!fetchedAt || !ttlMs || !ids || !discovery) {
    return null;
  }
  const pages = Array.isArray(discovery.pages) ? discovery.pages : null;
  const bundles = Array.isArray(discovery.bundles) ? discovery.bundles : null;
  if (!pages || !bundles) {
    return null;
  }

  const normalizedIds: Record<string, string> = {};
  for (const [key, value] of Object.entries(ids)) {
    if (typeof value === "string" && QUERY_ID_REGEX.test(value.trim())) {
      normalizedIds[key] = value.trim();
    }
  }

  return {
    fetchedAt,
    ttlMs,
    ids: normalizedIds,
    discovery: {
      pages: pages.filter((p) => typeof p === "string") as string[],
      bundles: bundles.filter((b) => typeof b === "string") as string[],
    },
  };
}

async function readSnapshotFromDisk(
  cachePath: string
): Promise<RuntimeQueryIdSnapshot | null> {
  try {
    const raw = await readFile(cachePath, "utf8");
    return parseSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function writeSnapshotToDisk(
  cachePath: string,
  snapshot: RuntimeQueryIdSnapshot
): Promise<void> {
  await mkdir(path.dirname(cachePath), { recursive: true });
  const temporary = `${cachePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(
      temporary,
      `${JSON.stringify(snapshot, null, 2)}\n`,
      "utf8"
    );
    await rename(temporary, cachePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function discoverBundles(fetchImpl: typeof fetch): Promise<string[]> {
  const bundles = new Set<string>();
  for (const page of DISCOVERY_PAGES) {
    try {
      const html = await fetchText(fetchImpl, page);
      for (const match of html.matchAll(BUNDLE_URL_REGEX)) {
        bundles.add(match[0]);
        if (bundles.size >= MAX_BUNDLES) return [...bundles];
      }
      // The current public shell shares one entry module across routes.
      if (
        html.includes("https://abs.twimg.com/x-web/x-web/entry-client-") &&
        bundles.size
      )
        break;
    } catch {
      // ignore discovery page failures; other pages often work
    }
  }
  const discovered = [...bundles];
  if (discovered.length === 0) {
    throw new Error(
      "No client bundles discovered; x.com layout may have changed."
    );
  }
  return discovered;
}

function extractOperations(
  bundleContents: string,
  bundleLabel: string,
  targets: Set<string>,
  discovered: Map<string, { queryId: string; bundle: string }>
): void {
  for (const pattern of OPERATION_PATTERNS) {
    pattern.regex.lastIndex = 0;
    for (;;) {
      const match = pattern.regex.exec(bundleContents);
      if (match === null) {
        break;
      }
      const operationName = match[pattern.operationGroup];
      const queryId = match[pattern.queryIdGroup];
      if (!operationName || !queryId) {
        continue;
      }
      if (!targets.has(operationName)) {
        continue;
      }
      if (!QUERY_ID_REGEX.test(queryId)) {
        continue;
      }
      if (discovered.has(operationName)) {
        continue;
      }
      discovered.set(operationName, { queryId, bundle: bundleLabel });
      if (discovered.size === targets.size) {
        return;
      }
    }
  }
}

async function fetchAndExtract(
  fetchImpl: typeof fetch,
  bundleUrls: string[],
  targets: Set<string>
): Promise<Map<string, { queryId: string; bundle: string }>> {
  const discovered = new Map<string, { queryId: string; bundle: string }>();
  const CONCURRENCY = 6;

  for (let i = 0; i < bundleUrls.length; ) {
    const chunk = bundleUrls.slice(i, i + CONCURRENCY);
    i += chunk.length;
    await Promise.all(
      chunk.map(async (url) => {
        if (discovered.size === targets.size) {
          return;
        }
        const label = url.split("/").at(-1) ?? url;
        try {
          const js = await fetchText(fetchImpl, url);
          extractOperations(js, label, targets, discovered);
          // Follow only static, direct imports from the entry module. Do not
          // execute page code or recursively crawl lazy chunks.
          if (
            url.startsWith("https://abs.twimg.com/x-web/x-web/entry-client-")
          ) {
            for (const match of js.matchAll(MODULE_IMPORT)) {
              if (bundleUrls.length >= MAX_BUNDLES) break;
              const dependency = new URL(match[1]!, url).href;
              if (!bundleUrls.includes(dependency)) bundleUrls.push(dependency);
            }
          }
        } catch {
          // ignore failed bundles
        }
      })
    );
    if (discovered.size === targets.size) {
      break;
    }
  }

  return discovered;
}

export function createRuntimeQueryIdStore(
  options: RuntimeQueryIdsOptions = {}
): RuntimeQueryIdStore {
  const fetchImpl = options.fetchImpl ?? fetch;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const cachePath = options.cachePath
    ? path.resolve(options.cachePath)
    : resolveDefaultCachePath();

  let memorySnapshot: RuntimeQueryIdSnapshot | null = null;
  let loadOnce: Promise<RuntimeQueryIdSnapshot | null> | null = null;
  let refreshInFlight: Promise<RuntimeQueryIdSnapshotInfo | null> | null = null;

  const loadSnapshot = async (): Promise<RuntimeQueryIdSnapshot | null> => {
    if (memorySnapshot) {
      return memorySnapshot;
    }
    if (!loadOnce) {
      loadOnce = (async () => {
        const fromDisk = await readSnapshotFromDisk(cachePath);
        memorySnapshot = fromDisk;
        return fromDisk;
      })();
    }
    return loadOnce;
  };

  const getSnapshotInfo =
    async (): Promise<RuntimeQueryIdSnapshotInfo | null> => {
      const snapshot = await loadSnapshot();
      if (!snapshot) {
        return null;
      }
      const fetchedAtMs = new Date(snapshot.fetchedAt).getTime();
      const ageMs = Number.isFinite(fetchedAtMs)
        ? Math.max(0, Date.now() - fetchedAtMs)
        : Number.POSITIVE_INFINITY;
      const effectiveTtl = Number.isFinite(snapshot.ttlMs)
        ? snapshot.ttlMs
        : ttlMs;
      const isFresh = ageMs <= effectiveTtl;
      return { snapshot, cachePath, ageMs, isFresh };
    };

  const getQueryId = async (operationName: string): Promise<string | null> => {
    const info = await getSnapshotInfo();
    if (!info) {
      return null;
    }
    return info.snapshot.ids[operationName] ?? null;
  };

  const refresh = async (
    operationNames: string[],
    opts: { force?: boolean } = {}
  ): Promise<RuntimeQueryIdSnapshotInfo | null> => {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      const current = await getSnapshotInfo();
      if (!opts.force && current?.isFresh) {
        return current;
      }

      const targets = new Set(operationNames);
      const bundleUrls = await discoverBundles(fetchImpl);
      const discovered = await fetchAndExtract(fetchImpl, bundleUrls, targets);
      if (discovered.size === 0) {
        return current ?? null;
      }

      // A partial response must not discard still-working operations.
      const ids: Record<string, string> = { ...current?.snapshot.ids };
      for (const name of operationNames) {
        const entry = discovered.get(name);
        if (entry?.queryId) {
          ids[name] = entry.queryId;
        }
      }

      const snapshot: RuntimeQueryIdSnapshot = {
        fetchedAt: new Date().toISOString(),
        ttlMs,
        ids,
        discovery: {
          pages: [...DISCOVERY_PAGES],
          bundles: bundleUrls.map((url) => url.split("/").at(-1) ?? url),
        },
      };

      memorySnapshot = snapshot;
      // Read-only homes should still benefit for the rest of the session.
      await writeSnapshotToDisk(cachePath, snapshot).catch(() => {});

      return getSnapshotInfo();
    })().finally(() => {
      refreshInFlight = null;
    });

    return refreshInFlight;
  };

  return {
    cachePath,
    ttlMs,
    getSnapshotInfo,
    getQueryId,
    refresh,
    clearMemory() {
      memorySnapshot = null;
      loadOnce = null;
    },
  };
}

export const runtimeQueryIds = createRuntimeQueryIdStore();
