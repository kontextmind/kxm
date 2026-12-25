import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { userConfigDirectory } from "./config.ts";

export const QUOTA_SNAPSHOT_SCHEMA = "kxmd.quota-snapshot.v1" as const;

export type QuotaObservationState = "known" | "stale" | "unknown" | "error";

export interface ProviderQuotaObservation {
  provider: string;
  accountRef: string;
  poolRef: string;
  source: string;
  observedAt: string;
  expiresAt: string;
  state: QuotaObservationState;
  remainingUsd?: number | null | undefined;
  reserveUsd?: number | null | undefined;
  utilizationPercent?: number | null | undefined;
  resetsAt?: string | null | undefined;
  belowReserve: boolean;
}

export interface QuotaSnapshotFile {
  schema: typeof QUOTA_SNAPSHOT_SCHEMA;
  updatedAt?: string;
  observations: Array<Record<string, unknown>>;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Load sanitized provider quota and allowance observations from disk without
 * scraping raw harness credentials. Expired entries degrade to `state: "stale"`
 * with `belowReserve: false` so stale data never fabricates headroom or
 * triggers unverified route switches.
 */
export function loadQuotaSnapshot(options: {
  snapshotPath?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  userConfigDir?: string | undefined;
  projectRoot?: string | undefined;
  now?: number | undefined;
} = {}): ProviderQuotaObservation[] {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const candidates: string[] = [];
  if (options.snapshotPath) candidates.push(options.snapshotPath);
  const envPath = env.KXMD_QUOTA_SNAPSHOT_PATH?.trim();
  if (envPath) candidates.push(envPath);
  if (options.projectRoot) candidates.push(join(options.projectRoot, ".kxmd", "state", "quota-snapshot.json"));
  try {
    candidates.push(join(userConfigDirectory(options.userConfigDir ?? env.KXMD_USER_CONFIG_DIR), "quota-snapshot.json"));
  } catch {
    // ignore missing home dir
  }

  const filePath = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!filePath) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const doc = parsed as Partial<QuotaSnapshotFile>;
  if (doc.schema !== QUOTA_SNAPSHOT_SCHEMA || !Array.isArray(doc.observations)) return [];

  const observations: ProviderQuotaObservation[] = [];
  for (const raw of doc.observations) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const provider = typeof raw.provider === "string" ? raw.provider.trim().toLowerCase() : "";
    if (!provider) continue;
    const accountRef = typeof raw.accountRef === "string" ? raw.accountRef.trim() : "default";
    const poolRef = typeof raw.poolRef === "string" ? raw.poolRef.trim() : "default";
    const source = typeof raw.source === "string" ? raw.source.trim() : "snapshot";
    const observedAt = typeof raw.observedAt === "string" ? raw.observedAt : "";
    const expiresAt = typeof raw.expiresAt === "string" ? raw.expiresAt : "";
    const rawState = raw.state;
    let state: QuotaObservationState = rawState === "known" || rawState === "stale" || rawState === "unknown" || rawState === "error"
      ? rawState
      : "unknown";
    const expiryMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
    if (Number.isFinite(expiryMs) && expiryMs <= now) {
      state = "stale";
    }
    const remainingUsd = asFiniteNumber(raw.remainingUsd);
    const reserveUsd = asFiniteNumber(raw.reserveUsd);
    const utilizationPercent = asFiniteNumber(raw.utilizationPercent);
    const resetsAt = typeof raw.resetsAt === "string" ? raw.resetsAt : null;
    const computedBelow = raw.belowReserve === true
      || (remainingUsd !== null && reserveUsd !== null && remainingUsd < reserveUsd);
    observations.push({
      provider,
      accountRef,
      poolRef,
      source,
      observedAt,
      expiresAt,
      state,
      remainingUsd,
      reserveUsd,
      utilizationPercent,
      resetsAt,
      belowReserve: state === "known" ? computedBelow : false,
    });
  }
  return observations;
}

/**
 * True only when a fresh (`state === "known"`) observation indicates the
 * provider's remaining allowance or quota is below its configured reserve.
 */
export function isProviderBelowReserve(
  observations: readonly ProviderQuotaObservation[],
  provider: string,
): boolean {
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return false;
  return observations.some((obs) => (
    obs.state === "known"
    && obs.provider === normalized
    && (obs.belowReserve || (obs.remainingUsd != null && obs.reserveUsd != null && obs.remainingUsd < obs.reserveUsd))
  ));
}
