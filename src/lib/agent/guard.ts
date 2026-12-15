/**
 * In-memory API abuse & credit protection for the autonomous audit endpoint.
 *
 * Public demo deployments run on shared LLM credits, so we enforce:
 *   1. A per-IP sliding-window quota: max 15 audit runs per IP per hour.
 *   2. A per-invoice in-flight lock: concurrent duplicate audit triggers on the
 *      same invoice are rejected while a run is active (DB status AUDITING is
 *      also checked by the route as a second line of defense).
 *
 * State intentionally lives in-process (no external Redis dependency for the
 * SQLite-based demo) and is pinned to globalThis so Next.js dev HMR does not
 * reset counters between requests.
 */

export const AUDIT_RATE_LIMIT_MAX = 15;
export const AUDIT_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_TRACKED_BUCKETS = 2_000;

interface RateBucket {
  count: number;
  resetAt: number;
}

interface AuditGuardState {
  buckets: Map<string, RateBucket>;
  inFlight: Set<string>;
}

const globalForAuditGuard = globalThis as typeof globalThis & {
  __auditFlowGuard?: AuditGuardState;
};

const guardState: AuditGuardState =
  globalForAuditGuard.__auditFlowGuard ??
  (globalForAuditGuard.__auditFlowGuard = {
    buckets: new Map<string, RateBucket>(),
    inFlight: new Set<string>(),
  });

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

/** Best-effort client IP extraction behind Vercel / reverse proxies / local dev. */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  return "local";
}

/**
 * Atomically check and consume one audit run from the IP's hourly bucket.
 * Synchronous by design so concurrent requests cannot both slip past the check.
 */
export function consumeAuditRateLimit(ip: string, now: number = Date.now()): RateLimitResult {
  if (guardState.buckets.size > MAX_TRACKED_BUCKETS) {
    for (const [key, bucket] of guardState.buckets) {
      if (bucket.resetAt <= now) guardState.buckets.delete(key);
    }
  }

  let bucket = guardState.buckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + AUDIT_RATE_LIMIT_WINDOW_MS };
    guardState.buckets.set(ip, bucket);
  }

  if (bucket.count >= AUDIT_RATE_LIMIT_MAX) {
    return {
      allowed: false,
      limit: AUDIT_RATE_LIMIT_MAX,
      remaining: 0,
      resetAt: bucket.resetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  bucket.count += 1;
  return {
    allowed: true,
    limit: AUDIT_RATE_LIMIT_MAX,
    remaining: AUDIT_RATE_LIMIT_MAX - bucket.count,
    resetAt: bucket.resetAt,
    retryAfterSeconds: 0,
  };
}

/** Acquire the per-invoice audit lock. Returns false when a run is already active. */
export function acquireAuditLock(invoiceId: string): boolean {
  if (guardState.inFlight.has(invoiceId)) return false;
  guardState.inFlight.add(invoiceId);
  return true;
}

/** Release the per-invoice audit lock (always call from a finally block). */
export function releaseAuditLock(invoiceId: string): void {
  guardState.inFlight.delete(invoiceId);
}
