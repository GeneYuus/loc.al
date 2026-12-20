/**
 * Deterministic recency-skewed Discovery ranker.
 * Pure client- and server-safe math module (zero Node/DB imports).
 *
 * Score formula:
 *   score = recencyDecay * connectionBoost * noveltyFactor * seededJitter
 *
 * - Recency Decay: exp(-ln(2) / halfLifeDays * ageDays)
 * - Connection Boost: 1 + ln(1 + connectionsCount) * 0.35
 * - Novelty Factor: strong cooldown penalty if shown within 24–72h + gentle fatigue per view
 * - Seeded Jitter: Mulberry32 PRNG keyed by FNV-1a(seed, itemId) in [0.55, 1.45]
 */

export interface DiscoveryRankCandidate {
  id: string;
  publishedAt: Date | string;
  connectionsCount: number;
  lastShownAt: Date | string | null;
  seenCount: number;
}

export interface DiscoveryRankOptions {
  seed: number;
  halfLifeDays?: number;
  now?: Date;
  /**
   * Session snapshot timestamp (Date or epoch ms). When provided, impressions
   * recorded at or after this timestamp (during the current scroll session)
   * do not penalize items on subsequent paginated cursor requests.
   */
  sessionStartedAt?: Date | number | null;
  /**
   * "ranked" (default): deterministic recency-skewed seeded shuffle.
   * "recent": strictly monotonic newest-first by publishedAt (tie-break by id).
   */
  sort?: "ranked" | "recent";
}

export interface RankedDiscoveryResult<T extends DiscoveryRankCandidate> {
  item: T;
  score: number;
  recencyDecay: number;
  connectionBoost: number;
  noveltyFactor: number;
  jitter: number;
}

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;
const LN_2 = Math.LN2;

export function generateDiscoverySeed(): number {
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}

export function normalizeHalfLifeDays(raw?: number | null): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 14;
  return Math.max(3, Math.min(90, Math.round(raw)));
}

function toTimestampMs(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Exponential half-life recency decay:
 *   ageDays = 0 -> 1.0
 *   ageDays = halfLifeDays -> 0.5
 *   Includes a small floor (0.04) so deep-archive treasures can still surface via jitter.
 */
export function computeRecencyDecay(
  publishedAt: Date | string,
  halfLifeDays: number,
  nowMs: number
): number {
  const pubMs = toTimestampMs(publishedAt) ?? nowMs;
  const ageDays = Math.max(0, (nowMs - pubMs) / MS_PER_DAY);
  const safeHalfLife = normalizeHalfLifeDays(halfLifeDays);
  const decay = Math.exp((-LN_2 / safeHalfLife) * ageDays);
  return Math.max(0.04, decay);
}

/**
 * Logarithmic boost for well-connected blocks without creating runaway popularity bias.
 */
export function computeConnectionBoost(connectionsCount: number): number {
  const safeCount = Math.max(0, Math.floor(connectionsCount || 0));
  return 1 + Math.log(1 + safeCount) * 0.35;
}

/**
 * Demotes items shown in the last 24–72 hours so refreshes feel fresh.
 * - Shown < 24h ago: sharp cooldown (0.12 -> 0.35)
 * - Shown 24h..72h ago: linear recovery (0.35 -> 0.85)
 * - Shown > 72h ago or never shown: 1.0 base
 * Multiplied by a gentle fatigue factor for repeated impressions.
 */
export function computeNoveltyFactor(
  lastShownAt: Date | string | null,
  seenCount: number,
  nowMs: number
): number {
  const shownMs = toTimestampMs(lastShownAt);
  let cooldown = 1;

  if (shownMs !== null) {
    const hoursSinceShown = Math.max(0, (nowMs - shownMs) / MS_PER_HOUR);
    if (hoursSinceShown < 24) {
      cooldown = 0.12 + (hoursSinceShown / 24) * 0.23;
    } else if (hoursSinceShown < 72) {
      cooldown = 0.35 + ((hoursSinceShown - 24) / 48) * 0.5;
    } else {
      cooldown = 0.92;
    }
  }

  const safeSeen = Math.max(0, Math.floor(seenCount || 0));
  const seenFatigue = 1 / (1 + safeSeen * 0.12);
  return Math.max(0.05, cooldown * seenFatigue);
}

/**
 * FNV-1a 32-bit hash mixed with Mulberry32 to produce a deterministic float in [0.55, 1.45]
 * for any (seed, itemId) pair.
 */
export function computeSeededJitter(seed: number, itemId: string): number {
  let hash = 2166136261 ^ (Math.trunc(seed) >>> 0);
  for (let i = 0; i < itemId.length; i++) {
    hash ^= itemId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // One step of Mulberry32
  let t = (hash + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const unit = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return 0.55 + unit * 0.9;
}

export function scoreDiscoveryCandidate<T extends DiscoveryRankCandidate>(
  candidate: T,
  options: DiscoveryRankOptions
): RankedDiscoveryResult<T> {
  const sessionStartMs = toTimestampMs(options.sessionStartedAt);
  const nowMs =
    (options.now ? options.now.getTime() : null) ??
    sessionStartMs ??
    Date.now();
  const halfLifeDays = normalizeHalfLifeDays(options.halfLifeDays);
  const recencyDecay = computeRecencyDecay(
    candidate.publishedAt,
    halfLifeDays,
    nowMs
  );
  const connectionBoost = computeConnectionBoost(candidate.connectionsCount);

  // Ignore impressions logged during the active scroll session so pagination stays invariant
  const shownMs = toTimestampMs(candidate.lastShownAt);
  const shownDuringSession =
    sessionStartMs !== null && shownMs !== null && shownMs >= sessionStartMs;
  const effectiveLastShownAt = shownDuringSession ? null : candidate.lastShownAt;
  const effectiveSeenCount = shownDuringSession
    ? Math.max(0, Math.floor(candidate.seenCount || 0) - 1)
    : candidate.seenCount;

  const noveltyFactor = computeNoveltyFactor(
    effectiveLastShownAt,
    effectiveSeenCount,
    nowMs
  );
  const jitter = computeSeededJitter(options.seed, candidate.id);
  const score = recencyDecay * connectionBoost * noveltyFactor * jitter;

  return {
    item: candidate,
    score,
    recencyDecay,
    connectionBoost,
    noveltyFactor,
    jitter,
  };
}

export function rankDiscoveryCandidates<T extends DiscoveryRankCandidate>(
  candidates: readonly T[],
  options: DiscoveryRankOptions
): RankedDiscoveryResult<T>[] {
  const scored = candidates.map((candidate) =>
    scoreDiscoveryCandidate(candidate, options)
  );
  if (options.sort === "recent") {
    scored.sort((a, b) => {
      const aMs = toTimestampMs(a.item.publishedAt) ?? 0;
      const bMs = toTimestampMs(b.item.publishedAt) ?? 0;
      if (bMs !== aMs) return bMs - aMs;
      return a.item.id.localeCompare(b.item.id);
    });
    return scored;
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.item.id.localeCompare(b.item.id);
  });
  return scored;
}

export function paginateRankedCandidates<T>(
  ranked: readonly T[],
  cursor: number,
  limit: number
): {
  items: T[];
  cursor: number;
  nextCursor: number | null;
  hasMore: boolean;
  totalPoolCount: number;
} {
  const safeCursor = Math.max(0, Math.floor(cursor || 0));
  const safeLimit = Math.max(1, Math.min(60, Math.floor(limit || 24)));
  const items = ranked.slice(safeCursor, safeCursor + safeLimit);
  const nextOffset = safeCursor + items.length;
  const hasMore = nextOffset < ranked.length;

  return {
    items,
    cursor: safeCursor,
    nextCursor: hasMore ? nextOffset : null,
    hasMore,
    totalPoolCount: ranked.length,
  };
}
