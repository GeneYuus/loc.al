import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { slugifyTitle } from "@/lib/db-bootstrap";
import {
  sanitizeExactArenaUsername,
  validateHttpsAvatarUrl,
} from "@/lib/arena-identity";
import {
  isLikelySyncStampedTimestamp,
  parseArenaTimestamp,
  resolveCanonicalBlockTimestamps,
  resolveCanonicalChannelTimestamps,
  resolveCanonicalConnectionTime,
} from "@/lib/arena-timestamps";
import {
  computeBlockOwnershipAndCapabilities,
  DEFAULT_USER_PREFERENCES,
} from "@/lib/auth-policy";
import { inferCanonicalBlockClassification } from "@/lib/block-media";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import {
  DEMO_MAX_BLOCKS,
  DEMO_MAX_CHANNELS,
  DEMO_MAX_COMMENTS_PER_BLOCK,
  getDemoBaseDir,
  getDemoStorePath,
} from "@/lib/demo-mode";
import { groupFeedEntries, type RawFeedConnectionRow } from "@/lib/feed-grouping";
import {
  generateDiscoverySeed,
  normalizeHalfLifeDays,
  paginateRankedCandidates,
  rankDiscoveryCandidates,
  type DiscoveryRankCandidate,
} from "@/lib/feed-ranker";
import {
  generateBlurDataUrlFromMediaPath,
  reclaimUnreferencedMediaFiles,
  storeMediaBuffer,
} from "@/lib/storage";
import {
  CANONICAL_POSITION_ORDER_VERSION,
  mapArenaPositionToLocalPosition,
} from "@/lib/sync-dedupe";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  ArenaSocialRelation,
  BlockConnectionBacklink,
  BlockDetail,
  BlockListSortMode,
  BlockOrigin,
  BlockSummary,
  BlockType,
  BridgeInspectResponse,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  BridgeSyncMode,
  ChannelApiSortField,
  ChannelDetail,
  ChannelListSortMode,
  ChannelSummary,
  CommentWithAuthor,
  ConnectionWithBlock,
  DiscoveryCacheStatsResponse,
  DiscoveryFeedItem,
  DiscoveryFeedResponse,
  DiscoveryItemSource,
  DiscoveryScope,
  EphemeralDiscoverySource,
  FeedResponse,
  LinkedChannelSummary,
  LocalBlockImportStatus,
  LocalChannelImportStatus,
  LocalGroupImportStatus,
  MirroredGroupSummary,
  OwnershipRepairResult,
  ProfileApiSortMode,
  ProfileResponse,
  SearchCommentResult,
  SearchOriginFilter,
  SearchResponse,
  SearchTypeFilter,
  SearchUserResult,
  SortDirection,
  SyncState,
  UserPreferencesSummary,
  UserSummary,
} from "@/lib/types";

interface DemoUserRecord {
  id: string;
  username: string;
  fullName: string | null;
  avatarPath: string | null;
  bio?: string | null;
  isLocalOwner: boolean;
  role: "admin" | "member";
  arenaUserId?: number | null;
  createdAt: string;
}

interface DemoChannelRecord {
  id: string;
  ownerId: string;
  ownerUsername?: string | null;
  ownerFullName?: string | null;
  ownerArenaUserId?: number | null;
  slug: string;
  title: string;
  descriptionMd: string | null;
  visibility: ChannelVisibility;
  arenaChannelId?: number | null;
  arenaSlug?: string | null;
  bridgeSyncMode?: BridgeSyncMode;
  positionOrderVersion?: number;
  lastSyncedAt?: string | null;
  localAddedAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface DemoBlockRecord {
  id: string;
  authorId: string;
  authorUsername?: string | null;
  authorFullName?: string | null;
  arenaAuthorId?: number | null;
  type: BlockType;
  origin: BlockOrigin;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  embedHtml: string | null;
  altText: string | null;
  localFilePath: string | null;
  thumbFilePath: string | null;
  blurDataUrl?: string | null;
  smallImageUrl?: string | null;
  squareImageUrl?: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  width: number | null;
  height: number | null;
  linkedChannelId: string | null;
  arenaBlockId?: number | null;
  arenaSourceUrl?: string | null;
  syncState?: SyncState;
  repairVersion?: number;
  webEnrichAttemptedAt?: string | null;
  discoveryLastShownAt: string | null;
  discoverySeenCount: number;
  localAddedAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface DemoConnectionRecord {
  id: string;
  channelId: string;
  blockId: string;
  connectedById: string;
  position: number;
  isPinned: boolean;
  localAddedAt?: string;
  connectedAt: string;
}

interface DemoCommentRecord {
  id: string;
  blockId: string;
  authorId: string;
  bodyMd: string;
  createdAt: string;
}

interface DemoDiscoveryRecord {
  id: string;
  source: EphemeralDiscoverySource;
  arenaBlockId: number | null;
  type: BlockType;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  authorName: string | null;
  authorSlug: string | null;
  thumbPath: string | null;
  remoteThumbUrl: string | null;
  blurDataUrl?: string | null;
  width?: number | null;
  height?: number | null;
  thumbSizeBytes: number;
  connectionsCount: number;
  publishedAt: string;
  lastShownAt: string | null;
  seenCount: number;
}

export interface DemoSocialConnectionRecord {
  relation: ArenaSocialRelation;
  targetType: "User" | "Channel" | "Group";
  arenaEntityId: number;
  slug: string;
  name: string;
  avatarUrl: string | null;
  bioPlain: string | null;
  channelCount: number;
  followerCount: number;
  followingCount: number;
  blockCount: number;
  memberCount: number;
  visibility: ChannelVisibility | null;
  ownerSlug: string | null;
  ownerName: string | null;
  arenaUrl: string;
  syncedAt: string;
}

interface DemoChannelCollaboratorRecord {
  channelId: string;
  userId: string;
  canAddBlocks: boolean;
}

export interface DemoMirroredGroupRecord {
  id: string;
  arenaGroupId: number;
  slug: string;
  name: string;
  descriptionMd: string | null;
  avatarPath: string | null;
  ownerSlug: string | null;
  ownerName: string | null;
  memberCount: number;
  channelCount: number;
  bridgeSyncMode: "pull_mirror" | "none";
  channelIds: string[];
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface DemoStoreData {
  version: 1;
  user: DemoUserRecord;
  remoteUsers?: DemoUserRecord[];
  preferences: UserPreferencesSummary;
  channels: DemoChannelRecord[];
  collaborators?: DemoChannelCollaboratorRecord[];
  blocks: DemoBlockRecord[];
  connections: DemoConnectionRecord[];
  comments: DemoCommentRecord[];
  discoveryItems: DemoDiscoveryRecord[];
  dismissedFollowedArenaChannelIds?: number[];
  socialConnections?: DemoSocialConnectionRecord[];
  socialGraphSyncedAt?: string | null;
  mirroredGroups?: DemoMirroredGroupRecord[];
}

export const DEMO_OWNER_ID = "00000000-0000-4000-8000-000000000001";

const globalForDemo = globalThis as unknown as {
  __localDemoStoreCache?: { storePath: string; data: DemoStoreData };
  __localDemoInitPromise?: Promise<DemoStoreData> | null;
  __localDemoWriteQueue?: Promise<void>;
};

function makeSpecimenSvg(options: {
  label: string;
  code: string;
  bg: string;
  fg: string;
  accent: string;
  variant: "grid" | "card" | "type" | "waves" | "colonnade" | "link" | "media";
}): string {
  const { label, code, bg, fg, accent, variant } = options;
  let artwork = "";

  if (variant === "grid") {
    artwork = `
      <rect x="96" y="96" width="608" height="608" fill="none" stroke="${fg}" stroke-width="2"/>
      <line x1="298" y1="96" x2="298" y2="704" stroke="${fg}" stroke-width="1.5"/>
      <line x1="502" y1="96" x2="502" y2="704" stroke="${fg}" stroke-width="1.5"/>
      <line x1="96" y1="298" x2="704" y2="298" stroke="${fg}" stroke-width="1.5"/>
      <line x1="96" y1="502" x2="704" y2="502" stroke="${fg}" stroke-width="1.5"/>
      <rect x="96" y="96" width="202" height="202" fill="${fg}"/>
      <rect x="298" y="298" width="204" height="204" fill="${accent}"/>
      <rect x="502" y="502" width="202" height="202" fill="${fg}" fill-opacity="0.12"/>
      <circle cx="603" cy="197" r="56" fill="none" stroke="${fg}" stroke-width="2"/>
    `;
  } else if (variant === "card") {
    artwork = `
      <rect x="88" y="136" width="624" height="528" fill="#ffffff" stroke="${fg}" stroke-width="2"/>
      <line x1="88" y1="216" x2="712" y2="216" stroke="${fg}" stroke-width="1.5"/>
      <line x1="88" y1="286" x2="712" y2="286" stroke="${fg}" stroke-width="1" stroke-opacity="0.3"/>
      <line x1="88" y1="356" x2="712" y2="356" stroke="${fg}" stroke-width="1" stroke-opacity="0.3"/>
      <line x1="88" y1="426" x2="712" y2="426" stroke="${fg}" stroke-width="1" stroke-opacity="0.3"/>
      <line x1="88" y1="496" x2="712" y2="496" stroke="${fg}" stroke-width="1" stroke-opacity="0.3"/>
      <line x1="88" y1="566" x2="712" y2="566" stroke="${fg}" stroke-width="1" stroke-opacity="0.3"/>
      <line x1="214" y1="136" x2="214" y2="664" stroke="${accent}" stroke-width="2"/>
      <circle cx="151" cy="176" r="14" fill="${accent}"/>
      <rect x="244" y="246" width="290" height="14" fill="${fg}"/>
      <rect x="244" y="316" width="410" height="10" fill="${fg}" fill-opacity="0.45"/>
      <rect x="244" y="386" width="356" height="10" fill="${fg}" fill-opacity="0.45"/>
      <rect x="244" y="456" width="220" height="10" fill="${fg}" fill-opacity="0.35"/>
    `;
  } else if (variant === "type") {
    artwork = `
      <line x1="80" y1="180" x2="720" y2="180" stroke="${accent}" stroke-width="1.5" stroke-dasharray="6 6"/>
      <line x1="80" y1="530" x2="720" y2="530" stroke="${fg}" stroke-width="2"/>
      <line x1="80" y1="600" x2="720" y2="600" stroke="${fg}" stroke-width="1" stroke-opacity="0.35"/>
      <text x="108" y="530" font-family="Helvetica, Arial, sans-serif" font-size="356" font-weight="700" letter-spacing="-14" fill="${fg}">Aa</text>
      <rect x="576" y="180" width="144" height="350" fill="none" stroke="${fg}" stroke-width="1.5"/>
      <line x1="576" y1="355" x2="720" y2="355" stroke="${fg}" stroke-width="1.5"/>
    `;
  } else if (variant === "waves") {
    artwork = `
      <circle cx="400" cy="400" r="280" fill="none" stroke="${fg}" stroke-width="1.5"/>
      <circle cx="400" cy="400" r="224" fill="none" stroke="${fg}" stroke-width="1.5" stroke-opacity="0.8"/>
      <circle cx="400" cy="400" r="168" fill="none" stroke="${accent}" stroke-width="2"/>
      <circle cx="400" cy="400" r="112" fill="none" stroke="${fg}" stroke-width="1.5" stroke-opacity="0.65"/>
      <circle cx="400" cy="400" r="56" fill="${fg}"/>
      <line x1="80" y1="400" x2="720" y2="400" stroke="${fg}" stroke-width="1" stroke-opacity="0.4"/>
      <line x1="400" y1="80" x2="400" y2="720" stroke="${fg}" stroke-width="1" stroke-opacity="0.4"/>
    `;
  } else if (variant === "colonnade") {
    artwork = `
      <rect x="88" y="128" width="624" height="54" fill="${fg}"/>
      <rect x="88" y="618" width="624" height="54" fill="${fg}"/>
      <rect x="116" y="182" width="64" height="436" fill="${fg}" fill-opacity="0.9"/>
      <rect x="242" y="182" width="64" height="436" fill="${fg}" fill-opacity="0.72"/>
      <rect x="368" y="182" width="64" height="436" fill="${accent}"/>
      <rect x="494" y="182" width="64" height="436" fill="${fg}" fill-opacity="0.54"/>
      <rect x="620" y="182" width="64" height="436" fill="${fg}" fill-opacity="0.36"/>
    `;
  } else if (variant === "media") {
    artwork = `
      <rect x="88" y="160" width="624" height="416" fill="${fg}"/>
      <polygon points="356,296 356,440 482,368" fill="${bg}"/>
      <line x1="88" y1="628" x2="712" y2="628" stroke="${fg}" stroke-width="2"/>
      <rect x="88" y="618" width="240" height="20" fill="${accent}"/>
    `;
  } else {
    artwork = `
      <rect x="96" y="120" width="608" height="520" fill="#ffffff" stroke="${fg}" stroke-width="2"/>
      <rect x="96" y="120" width="608" height="44" fill="${fg}"/>
      <circle cx="124" cy="142" r="6" fill="${bg}"/>
      <circle cx="148" cy="142" r="6" fill="${bg}" fill-opacity="0.6"/>
      <circle cx="172" cy="142" r="6" fill="${bg}" fill-opacity="0.3"/>
      <rect x="136" y="216" width="320" height="24" fill="${fg}"/>
      <rect x="136" y="264" width="510" height="12" fill="${fg}" fill-opacity="0.35"/>
      <rect x="136" y="294" width="470" height="12" fill="${fg}" fill-opacity="0.35"/>
      <rect x="136" y="352" width="220" height="216" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="2"/>
      <rect x="386" y="352" width="268" height="100" fill="${fg}" fill-opacity="0.1"/>
      <rect x="386" y="468" width="268" height="100" fill="${fg}" fill-opacity="0.06"/>
    `;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" width="800" height="800">
  <rect width="800" height="800" fill="${bg}"/>
  ${artwork}
  <text x="88" y="756" font-family="monospace" font-size="22" fill="${fg}" fill-opacity="0.72">${code}</text>
  <text x="712" y="756" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="22" font-weight="600" fill="${fg}">${label}</text>
</svg>`;
}

async function writeStoreAtomically(storePath: string, data: DemoStoreData): Promise<void> {
  await fs.mkdir(path.dirname(storePath), { recursive: true });
  const tempPath = `${storePath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  const serialized = JSON.stringify(data, null, 2);
  try {
    await fs.writeFile(tempPath, serialized, "utf8");
    await fs.rename(tempPath, storePath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

async function persistDemoStore(data: DemoStoreData): Promise<void> {
  const storePath = getDemoStorePath();
  globalForDemo.__localDemoStoreCache = { storePath, data };

  const previous = globalForDemo.__localDemoWriteQueue ?? Promise.resolve();
  const nextWrite = previous
    .catch(() => undefined)
    .then(() => writeStoreAtomically(storePath, data));
  globalForDemo.__localDemoWriteQueue = nextWrite;
  await nextWrite;
}

async function createSeedDemoStore(): Promise<DemoStoreData> {
  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

  // Store lightweight SVG & Markdown archival specimens in the demo media directory
  const [
    imgGrid,
    imgCard,
    imgType,
    imgWaves,
    imgColonnade,
    imgLinkArena,
    imgLinkLocalFirst,
    imgMediaPreview,
    attachmentDoc,
  ] = await Promise.all([
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "MONOLITH GRID 01",
          code: "SPEC-001 · 3×3",
          bg: "#F6F5F1",
          fg: "#181818",
          accent: "#2BA425",
          variant: "grid",
        }),
        "utf8"
      ),
      { originalFilename: "monolith-grid-01.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "INDEX CARD NO. 42",
          code: "CAT-042 · ARCHIVE",
          bg: "#EFECE4",
          fg: "#202020",
          accent: "#D94E2A",
          variant: "card",
        }),
        "utf8"
      ),
      { originalFilename: "index-card-42.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "SWISS PROPORTION",
          code: "TYPE-018 · GROTESK",
          bg: "#FAFAFA",
          fg: "#141414",
          accent: "#2563EB",
          variant: "type",
        }),
        "utf8"
      ),
      { originalFilename: "swiss-proportion.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "ACOUSTIC HORIZON",
          code: "FREQ-009 · CONC",
          bg: "#F3F4F2",
          fg: "#1B1B1B",
          accent: "#2BA425",
          variant: "waves",
        }),
        "utf8"
      ),
      { originalFilename: "acoustic-horizon.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "PAVILION ELEVATION",
          code: "ARCH-104 · CONCRETE",
          bg: "#EAE8E2",
          fg: "#191919",
          accent: "#B45309",
          variant: "colonnade",
        }),
        "utf8"
      ),
      { originalFilename: "pavilion-elevation.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "ARE.NA · VISUAL INDEX",
          code: "REF-WEB · 01",
          bg: "#F7F7F5",
          fg: "#171717",
          accent: "#2BA425",
          variant: "link",
        }),
        "utf8"
      ),
      { originalFilename: "link-arena-about.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "LOCAL-FIRST ESSAY",
          code: "REF-WEB · 02",
          bg: "#F4F5F7",
          fg: "#18181B",
          accent: "#0F766E",
          variant: "link",
        }),
        "utf8"
      ),
      { originalFilename: "link-local-first.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        makeSpecimenSvg({
          label: "AMBIENT STUDY 04",
          code: "MEDIA · 04:12",
          bg: "#F2F1EE",
          fg: "#161616",
          accent: "#2BA425",
          variant: "media",
        }),
        "utf8"
      ),
      { originalFilename: "ambient-study-04.svg" }
    ),
    storeMediaBuffer(
      Buffer.from(
        [
          "# Archival Grid Field Manual (Demo Specimen)",
          "",
          "- Grid module: 1:1 square cards, 1px hairline borders, generous paper margins.",
          "- Storage model: SHA-256 content-addressed files under `sha256/<prefix>/<hash>.<ext>`.",
          "- Preview fallback: Stored automatically in `.loc-al-demo/media` until `MEDIA_ROOT` is mounted in Docker.",
          "",
          "## Recommended Channel Taxonomy",
          "1. Open channels for living visual research.",
          "2. Closed channels for finished monographs and references.",
          "3. Nested channels-inside-channels to connect parallel threads.",
          "",
        ].join("\n"),
        "utf8"
      ),
      { originalFilename: "archival-grid-field-manual.md" }
    ),
  ]);

  const chGridsId = "10000000-0000-4000-8000-000000000001";
  const chPrintedId = "10000000-0000-4000-8000-000000000002";
  const chAmbientId = "10000000-0000-4000-8000-000000000003";
  const chQuietToolsId = "10000000-0000-4000-8000-000000000004";

  const channels: DemoChannelRecord[] = [
    {
      id: chGridsId,
      ownerId: DEMO_OWNER_ID,
      slug: "brutalist-archival-grids",
      title: "Brutalist & Archival Grids",
      descriptionMd:
        "Concrete proportions, Swiss baseline grids, and quiet typographic architecture. (Preview demo channel)",
      visibility: "open",
      createdAt: hoursAgo(96),
      updatedAt: hoursAgo(1),
    },
    {
      id: chPrintedId,
      ownerId: DEMO_OWNER_ID,
      slug: "printed-matter-specimens",
      title: "Printed Matter & Type Specimens",
      descriptionMd:
        "Catalog cards, colophons, layout measurements, and archival print production notes.",
      visibility: "closed",
      createdAt: hoursAgo(72),
      updatedAt: hoursAgo(3),
    },
    {
      id: chAmbientId,
      ownerId: DEMO_OWNER_ID,
      slug: "ambient-systems-reading",
      title: "Ambient Systems & Reading Room",
      descriptionMd:
        "Essays, field notes, and calm tools for self-hosted visual research.",
      visibility: "open",
      createdAt: hoursAgo(48),
      updatedAt: hoursAgo(2),
    },
    {
      id: chQuietToolsId,
      ownerId: DEMO_OWNER_ID,
      slug: "quiet-tools-index",
      title: "Quiet Tools Index",
      descriptionMd:
        "Nested sub-channel linked inside Brutalist & Archival Grids to demonstrate channels-inside-channels.",
      visibility: "open",
      createdAt: hoursAgo(36),
      updatedAt: hoursAgo(4),
    },
  ];

  const b1 = "20000000-0000-4000-8000-000000000001";
  const b2 = "20000000-0000-4000-8000-000000000002";
  const b3 = "20000000-0000-4000-8000-000000000003";
  const b4 = "20000000-0000-4000-8000-000000000004";
  const b5 = "20000000-0000-4000-8000-000000000005";
  const b6 = "20000000-0000-4000-8000-000000000006";
  const b7 = "20000000-0000-4000-8000-000000000007";
  const b8 = "20000000-0000-4000-8000-000000000008";
  const b9 = "20000000-0000-4000-8000-000000000009";
  const b10 = "20000000-0000-4000-8000-000000000010";
  const b11 = "20000000-0000-4000-8000-000000000011";
  const b12 = "20000000-0000-4000-8000-000000000012";
  const b13 = "20000000-0000-4000-8000-000000000013";

  const blocks: DemoBlockRecord[] = [
    {
      id: b1,
      authorId: DEMO_OWNER_ID,
      type: "Image",
      origin: "local",
      title: "Monolith Grid Study 01",
      descriptionMd:
        "Three-by-three modular proportion study stored in the local content-addressed demo directory.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: "Monolith Grid Study 01 architectural grid specimen",
      localFilePath: imgGrid.localFilePath,
      thumbFilePath: imgGrid.thumbFilePath,
      blurDataUrl: imgGrid.blurDataUrl,
      mimeType: imgGrid.mimeType,
      fileSizeBytes: imgGrid.fileSizeBytes,
      width: imgGrid.width,
      height: imgGrid.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(12),
      updatedAt: hoursAgo(12),
    },
    {
      id: b2,
      authorId: DEMO_OWNER_ID,
      type: "Image",
      origin: "local",
      title: "Modular Index Card No. 42",
      descriptionMd:
        "Ruled library index card layout with red margin axis and catalog numbering.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: "Modular Index Card No. 42 specimen",
      localFilePath: imgCard.localFilePath,
      thumbFilePath: imgCard.thumbFilePath,
      blurDataUrl: imgCard.blurDataUrl,
      mimeType: imgCard.mimeType,
      fileSizeBytes: imgCard.fileSizeBytes,
      width: imgCard.width,
      height: imgCard.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(14),
      updatedAt: hoursAgo(14),
    },
    {
      id: b3,
      authorId: DEMO_OWNER_ID,
      type: "Image",
      origin: "local",
      title: "Typographic Proportion Specimen",
      descriptionMd:
        "Cap-height, baseline, and geometric proportion study inspired by mid-century Swiss type books.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: "Swiss typographic proportion specimen Aa",
      localFilePath: imgType.localFilePath,
      thumbFilePath: imgType.thumbFilePath,
      blurDataUrl: imgType.blurDataUrl,
      mimeType: imgType.mimeType,
      fileSizeBytes: imgType.fileSizeBytes,
      width: imgType.width,
      height: imgType.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(16),
      updatedAt: hoursAgo(16),
    },
    {
      id: b4,
      authorId: DEMO_OWNER_ID,
      type: "Image",
      origin: "local",
      title: "Acoustic Horizon Diagram",
      descriptionMd:
        "Concentric harmonic rings mapped onto orthogonal archival crosshairs.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: "Acoustic Horizon concentric circle diagram",
      localFilePath: imgWaves.localFilePath,
      thumbFilePath: imgWaves.thumbFilePath,
      blurDataUrl: imgWaves.blurDataUrl,
      mimeType: imgWaves.mimeType,
      fileSizeBytes: imgWaves.fileSizeBytes,
      width: imgWaves.width,
      height: imgWaves.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(18),
      updatedAt: hoursAgo(18),
    },
    {
      id: b5,
      authorId: DEMO_OWNER_ID,
      type: "Image",
      origin: "local",
      title: "Pavilion Elevation Study",
      descriptionMd:
        "Shadow rhythm across five structural concrete piers in late afternoon light.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: "Pavilion colonnade elevation drawing",
      localFilePath: imgColonnade.localFilePath,
      thumbFilePath: imgColonnade.thumbFilePath,
      blurDataUrl: imgColonnade.blurDataUrl,
      mimeType: imgColonnade.mimeType,
      fileSizeBytes: imgColonnade.fileSizeBytes,
      width: imgColonnade.width,
      height: imgColonnade.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(22),
      updatedAt: hoursAgo(22),
    },
    {
      id: b6,
      authorId: DEMO_OWNER_ID,
      type: "Text",
      origin: "local",
      title: "On Quiet Archiving",
      descriptionMd: "Working principle for visual research collections.",
      contentMd:
        "A good archive stays quiet until you ask it a question.\n\nInstead of chasing feeds, connect one image, one sentence, and one reference into a channel. Meaning emerges from proximity—two fragments placed side by side on a clean grid.",
      sourceUrl: null,
      embedHtml: null,
      altText: null,
      localFilePath: null,
      thumbFilePath: null,
      mimeType: "text/markdown",
      fileSizeBytes: null,
      width: null,
      height: null,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(9),
      updatedAt: hoursAgo(9),
    },
    {
      id: b7,
      authorId: DEMO_OWNER_ID,
      type: "Text",
      origin: "local",
      title: "Colophon & Paper Notes",
      descriptionMd: "Print specification reference.",
      contentMd:
        "Paper: 120gsm uncoated natural white.\nRules: 0.5pt hairline dividers, zero drop shadows.\nMargins: asymmetric inner gutter for marginalia and backlinks.",
      sourceUrl: null,
      embedHtml: null,
      altText: null,
      localFilePath: null,
      thumbFilePath: null,
      mimeType: "text/markdown",
      fileSizeBytes: null,
      width: null,
      height: null,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(20),
      updatedAt: hoursAgo(20),
    },
    {
      id: b8,
      authorId: DEMO_OWNER_ID,
      type: "Text",
      origin: "local",
      title: "Local-First Vault Principles",
      descriptionMd: "How loc.al stores media once Docker volumes are attached.",
      contentMd:
        "1. Every uploaded or mirrored asset is hashed with SHA-256 and stored immutably on disk.\n2. Preview mode uses `.loc-al-demo/` automatically so you can browse and test before pointing Docker at your real `/data/media` directory.\n3. Once PostgreSQL and `MEDIA_ROOT` are configured in Docker Compose, the real vault takes over seamlessly.",
      sourceUrl: null,
      embedHtml: null,
      altText: null,
      localFilePath: null,
      thumbFilePath: null,
      mimeType: "text/markdown",
      fileSizeBytes: null,
      width: null,
      height: null,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(5),
      updatedAt: hoursAgo(5),
    },
    {
      id: b9,
      authorId: DEMO_OWNER_ID,
      type: "Link",
      origin: "local",
      title: "Are.na — Connected Research & Visual Indexing",
      descriptionMd:
        "Reference model for calm, ad-free collaborative channels and blocks.",
      contentMd: null,
      sourceUrl: "https://www.are.na/about",
      embedHtml: null,
      altText: "Preview card for Are.na about page",
      localFilePath: imgLinkArena.localFilePath,
      thumbFilePath: imgLinkArena.thumbFilePath,
      blurDataUrl: imgLinkArena.blurDataUrl,
      mimeType: imgLinkArena.mimeType,
      fileSizeBytes: imgLinkArena.fileSizeBytes,
      width: imgLinkArena.width,
      height: imgLinkArena.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(11),
      updatedAt: hoursAgo(11),
    },
    {
      id: b10,
      authorId: DEMO_OWNER_ID,
      type: "Link",
      origin: "local",
      title: "Local-First Software: You Own Your Data",
      descriptionMd:
        "Ink & Switch essay on durable user-owned data and resilient offline tools.",
      contentMd: null,
      sourceUrl: "https://www.inkandswitch.com/local-first/",
      embedHtml: null,
      altText: "Preview card for Local-First Software essay",
      localFilePath: imgLinkLocalFirst.localFilePath,
      thumbFilePath: imgLinkLocalFirst.thumbFilePath,
      blurDataUrl: imgLinkLocalFirst.blurDataUrl,
      mimeType: imgLinkLocalFirst.mimeType,
      fileSizeBytes: imgLinkLocalFirst.fileSizeBytes,
      width: imgLinkLocalFirst.width,
      height: imgLinkLocalFirst.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(15),
      updatedAt: hoursAgo(15),
    },
    {
      id: b11,
      authorId: DEMO_OWNER_ID,
      type: "Attachment",
      origin: "local",
      title: "archival-grid-field-manual.md",
      descriptionMd:
        "Downloadable Markdown field manual served straight from the demo media directory.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: null,
      localFilePath: attachmentDoc.localFilePath,
      thumbFilePath: null,
      mimeType: attachmentDoc.mimeType,
      fileSizeBytes: attachmentDoc.fileSizeBytes,
      width: null,
      height: null,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(10),
      updatedAt: hoursAgo(10),
    },
    {
      id: b12,
      authorId: DEMO_OWNER_ID,
      type: "Media",
      origin: "local",
      title: "Ambient Grid Study 04 (Media Block)",
      descriptionMd:
        "Media / embed block preview demonstrating non-blocking local poster frames in preview mode.",
      contentMd: null,
      sourceUrl: "https://vimeo.com/channels/staffpicks",
      embedHtml: null,
      altText: "Ambient Study 04 media poster frame",
      localFilePath: imgMediaPreview.localFilePath,
      thumbFilePath: imgMediaPreview.thumbFilePath,
      blurDataUrl: imgMediaPreview.blurDataUrl,
      mimeType: imgMediaPreview.mimeType,
      fileSizeBytes: imgMediaPreview.fileSizeBytes,
      width: imgMediaPreview.width,
      height: imgMediaPreview.height,
      linkedChannelId: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(7),
      updatedAt: hoursAgo(7),
    },
    {
      id: b13,
      authorId: DEMO_OWNER_ID,
      type: "Channel",
      origin: "local",
      title: "Quiet Tools Index",
      descriptionMd: "Nested channel block pointing to Quiet Tools Index.",
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      altText: null,
      localFilePath: null,
      thumbFilePath: null,
      mimeType: null,
      fileSizeBytes: null,
      width: null,
      height: null,
      linkedChannelId: chQuietToolsId,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: hoursAgo(6),
      updatedAt: hoursAgo(6),
    },
  ];

  const connections: DemoConnectionRecord[] = [
    // Brutalist & Archival Grids
    {
      id: "30000000-0000-4000-8000-000000000001",
      channelId: chGridsId,
      blockId: b1,
      connectedById: DEMO_OWNER_ID,
      position: 0,
      isPinned: true,
      connectedAt: hoursAgo(1),
    },
    {
      id: "30000000-0000-4000-8000-000000000002",
      channelId: chGridsId,
      blockId: b5,
      connectedById: DEMO_OWNER_ID,
      position: 1,
      isPinned: false,
      connectedAt: hoursAgo(1.2),
    },
    {
      id: "30000000-0000-4000-8000-000000000003",
      channelId: chGridsId,
      blockId: b2,
      connectedById: DEMO_OWNER_ID,
      position: 2,
      isPinned: false,
      connectedAt: hoursAgo(1.4),
    },
    {
      id: "30000000-0000-4000-8000-000000000004",
      channelId: chGridsId,
      blockId: b6,
      connectedById: DEMO_OWNER_ID,
      position: 3,
      isPinned: false,
      connectedAt: hoursAgo(1.6),
    },
    {
      id: "30000000-0000-4000-8000-000000000005",
      channelId: chGridsId,
      blockId: b13,
      connectedById: DEMO_OWNER_ID,
      position: 4,
      isPinned: false,
      connectedAt: hoursAgo(1.8),
    },
    {
      id: "30000000-0000-4000-8000-000000000006",
      channelId: chGridsId,
      blockId: b3,
      connectedById: DEMO_OWNER_ID,
      position: 5,
      isPinned: false,
      connectedAt: hoursAgo(2),
    },

    // Printed Matter & Type Specimens
    {
      id: "30000000-0000-4000-8000-000000000007",
      channelId: chPrintedId,
      blockId: b3,
      connectedById: DEMO_OWNER_ID,
      position: 0,
      isPinned: true,
      connectedAt: hoursAgo(3),
    },
    {
      id: "30000000-0000-4000-8000-000000000008",
      channelId: chPrintedId,
      blockId: b2,
      connectedById: DEMO_OWNER_ID,
      position: 1,
      isPinned: false,
      connectedAt: hoursAgo(3.2),
    },
    {
      id: "30000000-0000-4000-8000-000000000009",
      channelId: chPrintedId,
      blockId: b11,
      connectedById: DEMO_OWNER_ID,
      position: 2,
      isPinned: false,
      connectedAt: hoursAgo(3.4),
    },
    {
      id: "30000000-0000-4000-8000-000000000010",
      channelId: chPrintedId,
      blockId: b7,
      connectedById: DEMO_OWNER_ID,
      position: 3,
      isPinned: false,
      connectedAt: hoursAgo(3.6),
    },

    // Ambient Systems & Reading Room
    {
      id: "30000000-0000-4000-8000-000000000011",
      channelId: chAmbientId,
      blockId: b8,
      connectedById: DEMO_OWNER_ID,
      position: 0,
      isPinned: false,
      connectedAt: hoursAgo(2.1),
    },
    {
      id: "30000000-0000-4000-8000-000000000012",
      channelId: chAmbientId,
      blockId: b12,
      connectedById: DEMO_OWNER_ID,
      position: 1,
      isPinned: false,
      connectedAt: hoursAgo(2.3),
    },
    {
      id: "30000000-0000-4000-8000-000000000013",
      channelId: chAmbientId,
      blockId: b10,
      connectedById: DEMO_OWNER_ID,
      position: 2,
      isPinned: false,
      connectedAt: hoursAgo(2.5),
    },
    {
      id: "30000000-0000-4000-8000-000000000014",
      channelId: chAmbientId,
      blockId: b4,
      connectedById: DEMO_OWNER_ID,
      position: 3,
      isPinned: false,
      connectedAt: hoursAgo(2.7),
    },

    // Quiet Tools Index (nested channel)
    {
      id: "30000000-0000-4000-8000-000000000015",
      channelId: chQuietToolsId,
      blockId: b9,
      connectedById: DEMO_OWNER_ID,
      position: 0,
      isPinned: false,
      connectedAt: hoursAgo(4),
    },
    {
      id: "30000000-0000-4000-8000-000000000016",
      channelId: chQuietToolsId,
      blockId: b8,
      connectedById: DEMO_OWNER_ID,
      position: 1,
      isPinned: false,
      connectedAt: hoursAgo(4.2),
    },
    {
      id: "30000000-0000-4000-8000-000000000017",
      channelId: chQuietToolsId,
      blockId: b10,
      connectedById: DEMO_OWNER_ID,
      position: 2,
      isPinned: false,
      connectedAt: hoursAgo(4.4),
    },
  ];

  const comments: DemoCommentRecord[] = [
    {
      id: "40000000-0000-4000-8000-000000000001",
      blockId: b1,
      authorId: DEMO_OWNER_ID,
      bodyMd:
        "Good reference for balanced 3×3 square proportions with a single accent square.",
      createdAt: hoursAgo(0.8),
    },
    {
      id: "40000000-0000-4000-8000-000000000002",
      blockId: b3,
      authorId: DEMO_OWNER_ID,
      bodyMd:
        "Connected to both Brutalist & Archival Grids and Printed Matter to compare type rhythm against concrete elevation ratios.",
      createdAt: hoursAgo(2.2),
    },
    {
      id: "40000000-0000-4000-8000-000000000003",
      blockId: b8,
      authorId: DEMO_OWNER_ID,
      bodyMd:
        "Preview mode writes here in `.loc-al-demo/`. Once Docker `MEDIA_ROOT` and PostgreSQL are configured, real storage takes over automatically.",
      createdAt: hoursAgo(1.5),
    },
  ];

  const discoveryItems: DemoDiscoveryRecord[] = [
    {
      id: "50000000-0000-4000-8000-000000000001",
      source: "arena_view_cache",
      arenaBlockId: 990001,
      type: "Image",
      title: "Catalog Grid Study — Ephemeral Preview",
      descriptionMd:
        "Sample cached discovery card. Connect it to any channel to promote it into your demo archive.",
      contentMd: null,
      sourceUrl: "https://www.are.na/",
      authorName: "Studio Index",
      authorSlug: "studio-index",
      thumbPath: imgCard.localFilePath,
      remoteThumbUrl: null,
      blurDataUrl: imgCard.blurDataUrl,
      width: imgCard.width,
      height: imgCard.height,
      thumbSizeBytes: imgCard.fileSizeBytes,
      connectionsCount: 14,
      publishedAt: hoursAgo(6),
      lastShownAt: null,
      seenCount: 0,
    },
    {
      id: "50000000-0000-4000-8000-000000000002",
      source: "local_folder",
      arenaBlockId: null,
      type: "Image",
      title: "Harmonic Field Study (Local Watch Preview)",
      descriptionMd:
        "Sample local-folder discovery entry ready to be filed into a channel.",
      contentMd: null,
      sourceUrl: null,
      authorName: "Local Archivist",
      authorSlug: "local",
      thumbPath: imgWaves.localFilePath,
      remoteThumbUrl: null,
      blurDataUrl: imgWaves.blurDataUrl,
      width: imgWaves.width,
      height: imgWaves.height,
      thumbSizeBytes: imgWaves.fileSizeBytes,
      connectionsCount: 2,
      publishedAt: hoursAgo(18),
      lastShownAt: null,
      seenCount: 0,
    },
    {
      id: "50000000-0000-4000-8000-000000000003",
      source: "arena_view_cache",
      arenaBlockId: 990003,
      type: "Text",
      title: "Note on Hypertext Gardens",
      descriptionMd: "Ephemeral discovery note",
      contentMd:
        "Personal research spaces should feel closer to a studio table than a broadcast stream: calm edges, visible connections, and room to rearrange.",
      sourceUrl: null,
      authorName: "Archival Reader",
      authorSlug: "archival-reader",
      thumbPath: null,
      remoteThumbUrl: null,
      thumbSizeBytes: 0,
      connectionsCount: 9,
      publishedAt: hoursAgo(26),
      lastShownAt: null,
      seenCount: 0,
    },
  ];

  const data: DemoStoreData = {
    version: 1,
    user: {
      id: DEMO_OWNER_ID,
      username: "local",
      fullName: "Local Archivist",
      avatarPath: null,
      isLocalOwner: true,
      role: "admin",
      createdAt: hoursAgo(120),
    },
    remoteUsers: [],
    preferences: { ...DEFAULT_USER_PREFERENCES },
    channels,
    blocks,
    connections,
    comments,
    discoveryItems,
  };

  await persistDemoStore(data);
  return data;
}

function resolveDemoUserById(
  store: DemoStoreData,
  userId: string
): DemoUserRecord {
  if (userId === store.user.id) {
    return store.user;
  }
  const remote = (store.remoteUsers ?? []).find((u) => u.id === userId);
  return remote ?? store.user;
}

function getDemoConnectedIdentity(): {
  myArenaUserId: number | null;
  myArenaSlug: string | null;
} {
  const conn = getDemoArenaConnectionSummary();
  return {
    myArenaUserId: conn?.arenaUserId ?? null,
    myArenaSlug: conn?.arenaUsername?.trim() || null,
  };
}

function isOwnerMatchInDemo(
  store: DemoStoreData,
  identity: {
    arenaUserId?: number | null;
    slug?: string | null;
  },
  ownerCtx: { myArenaUserId?: number | null; myArenaSlug?: string | null }
): boolean {
  if (
    identity.arenaUserId !== null &&
    identity.arenaUserId !== undefined &&
    ownerCtx.myArenaUserId !== null &&
    ownerCtx.myArenaUserId !== undefined
  ) {
    return identity.arenaUserId === ownerCtx.myArenaUserId;
  }

  const normalizedSlug = identity.slug?.trim().toLowerCase() || "";
  if (!normalizedSlug) {
    return false;
  }

  if (
    ownerCtx.myArenaSlug &&
    normalizedSlug === ownerCtx.myArenaSlug.trim().toLowerCase()
  ) {
    return true;
  }

  if (
    !ownerCtx.myArenaSlug &&
    ownerCtx.myArenaUserId === null &&
    normalizedSlug === store.user.username.toLowerCase()
  ) {
    return true;
  }

  return false;
}

function ensureDemoExternalPlaceholderUser(
  store: DemoStoreData
): { user: DemoUserRecord; created: boolean } {
  if (!store.remoteUsers) {
    store.remoteUsers = [];
  }
  const existing = store.remoteUsers.find(
    (u) => u.username.toLowerCase() === "arena-external"
  );
  if (existing) {
    return { user: existing, created: false };
  }
  const placeholder: DemoUserRecord = {
    id: randomUUID(),
    username: "arena-external",
    fullName: "Are.na Contributor",
    avatarPath: null,
    isLocalOwner: false,
    role: "member",
    arenaUserId: null,
    createdAt: new Date().toISOString(),
  };
  store.remoteUsers.push(placeholder);
  return { user: placeholder, created: true };
}

export function upsertDemoRemoteUser(
  store: DemoStoreData,
  input: {
    arenaUserId?: number | null;
    slug?: string | null;
    name?: string | null;
    myArenaUserId?: number | null;
    myArenaSlug?: string | null;
    fallbackRemoteUser?: DemoUserRecord | null;
    forceExternal?: boolean;
  }
): { user: DemoUserRecord; created: boolean } {
  const fallbackCtx = getDemoConnectedIdentity();
  const ownerCtx = {
    myArenaUserId: input.myArenaUserId ?? fallbackCtx.myArenaUserId,
    myArenaSlug: input.myArenaSlug ?? fallbackCtx.myArenaSlug,
  };

  if (
    !input.forceExternal &&
    isOwnerMatchInDemo(
      store,
      { arenaUserId: input.arenaUserId, slug: input.slug },
      ownerCtx
    )
  ) {
    return { user: store.user, created: false };
  }

  if (!store.remoteUsers) {
    store.remoteUsers = [];
  }

  if (input.arenaUserId !== null && input.arenaUserId !== undefined) {
    const existingById = store.remoteUsers.find(
      (u) => u.arenaUserId === input.arenaUserId
    );
    if (existingById) {
      if (input.name && !existingById.fullName) {
        existingById.fullName = input.name;
      }
      return { user: existingById, created: false };
    }
  }

  const rawHandle =
    input.slug?.trim() ||
    input.name?.trim() ||
    (input.arenaUserId !== null && input.arenaUserId !== undefined
      ? `arena-${input.arenaUserId}`
      : "");

  if (!rawHandle) {
    if (
      input.fallbackRemoteUser &&
      input.fallbackRemoteUser.id !== store.user.id
    ) {
      return { user: input.fallbackRemoteUser, created: false };
    }
    return ensureDemoExternalPlaceholderUser(store);
  }

  const baseUsername = slugifyTitle(rawHandle);

  const existingBySlug = store.remoteUsers.find(
    (u) => u.username.toLowerCase() === baseUsername.toLowerCase()
  );
  if (existingBySlug) {
    if (
      input.arenaUserId !== null &&
      input.arenaUserId !== undefined &&
      !existingBySlug.arenaUserId
    ) {
      existingBySlug.arenaUserId = input.arenaUserId;
    }
    if (input.name && !existingBySlug.fullName) {
      existingBySlug.fullName = input.name;
    }
    return { user: existingBySlug, created: false };
  }

  const collidesWithOwner =
    baseUsername.toLowerCase() === store.user.username.toLowerCase();
  const safeUsername = collidesWithOwner
    ? `${baseUsername}-arena-${input.arenaUserId ?? Date.now().toString(36)}`
    : baseUsername;

  const createdUser: DemoUserRecord = {
    id: randomUUID(),
    username: safeUsername,
    fullName: input.name?.trim() || input.slug?.trim() || null,
    avatarPath: null,
    isLocalOwner: false,
    role: "member",
    arenaUserId: input.arenaUserId ?? null,
    createdAt: new Date().toISOString(),
  };

  store.remoteUsers.push(createdUser);
  return { user: createdUser, created: true };
}

function runDemoOwnershipRepairOnStore(
  store: DemoStoreData
): OwnershipRepairResult {
  if (!store.remoteUsers) {
    store.remoteUsers = [];
  }
  const ownerCtx = getDemoConnectedIdentity();
  let channelsRepaired = 0;
  let blocksRepaired = 0;
  let remoteUsersCreated = 0;

  // 1. Repair misattributed Are.na channels
  for (const ch of store.channels) {
    if (!ch.arenaChannelId || ch.ownerId !== store.user.id) continue;
    if (!ch.ownerUsername && !ch.ownerArenaUserId) continue;

    if (
      !isOwnerMatchInDemo(
        store,
        { arenaUserId: ch.ownerArenaUserId, slug: ch.ownerUsername },
        ownerCtx
      )
    ) {
      const { user: remote, created } = upsertDemoRemoteUser(store, {
        arenaUserId: ch.ownerArenaUserId,
        slug: ch.ownerUsername,
        name: ch.ownerFullName,
        myArenaUserId: ownerCtx.myArenaUserId,
        myArenaSlug: ownerCtx.myArenaSlug,
      });
      if (created) remoteUsersCreated += 1;
      if (remote.id !== ch.ownerId) {
        ch.ownerId = remote.id;
        ch.ownerUsername = remote.username;
        ch.ownerFullName = remote.fullName;
        ch.bridgeSyncMode = "pull_mirror";
        channelsRepaired += 1;
      }
    }
  }

  // 2. Repair misattributed Are.na blocks
  for (const block of store.blocks) {
    const isArenaBlock =
      block.origin === "arena_bridged" || Boolean(block.arenaBlockId);
    if (!isArenaBlock || block.authorId !== store.user.id) continue;

    if (!block.authorUsername && !block.arenaAuthorId) {
      const parentChannelIds = store.connections
        .filter((c) => c.blockId === block.id)
        .map((c) => c.channelId);
      const parentChannels = store.channels.filter((ch) =>
        parentChannelIds.includes(ch.id)
      );
      if (
        parentChannels.length > 0 &&
        parentChannels.every((ch) => ch.ownerId !== store.user.id)
      ) {
        const extChannel = parentChannels[0];
        block.authorId = extChannel.ownerId;
        block.authorUsername = extChannel.ownerUsername ?? "arena-external";
        block.authorFullName = extChannel.ownerFullName ?? null;
        blocksRepaired += 1;
      }
      continue;
    }

    if (
      !isOwnerMatchInDemo(
        store,
        { arenaUserId: block.arenaAuthorId, slug: block.authorUsername },
        ownerCtx
      )
    ) {
      const { user: remote, created } = upsertDemoRemoteUser(store, {
        arenaUserId: block.arenaAuthorId,
        slug: block.authorUsername,
        name: block.authorFullName,
        myArenaUserId: ownerCtx.myArenaUserId,
        myArenaSlug: ownerCtx.myArenaSlug,
      });
      if (created) remoteUsersCreated += 1;
      if (remote.id !== block.authorId) {
        block.authorId = remote.id;
        block.authorUsername = remote.username;
        block.authorFullName = remote.fullName;
        blocksRepaired += 1;
      }
    }
  }

  return { channelsRepaired, blocksRepaired, remoteUsersCreated };
}

export async function repairDemoSyncedOwnership(): Promise<OwnershipRepairResult> {
  const store = await ensureDemoStoreLoaded();
  const result = runDemoOwnershipRepairOnStore(store);
  if (
    result.channelsRepaired > 0 ||
    result.blocksRepaired > 0 ||
    result.remoteUsersCreated > 0
  ) {
    await persistDemoStore(store);
  }
  return result;
}

export async function ensureDemoStoreLoaded(): Promise<DemoStoreData> {
  const storePath = getDemoStorePath();

  if (
    globalForDemo.__localDemoStoreCache &&
    globalForDemo.__localDemoStoreCache.storePath === storePath
  ) {
    return globalForDemo.__localDemoStoreCache.data;
  }

  if (globalForDemo.__localDemoInitPromise) {
    return globalForDemo.__localDemoInitPromise;
  }

  const initPromise = (async () => {
    try {
      const raw = await fs.readFile(storePath, "utf8");
      const parsed = JSON.parse(raw) as DemoStoreData;
      if (
        parsed &&
        parsed.version === 1 &&
        parsed.user &&
        Array.isArray(parsed.channels) &&
        Array.isArray(parsed.blocks) &&
        Array.isArray(parsed.connections)
      ) {
        parsed.remoteUsers = Array.isArray(parsed.remoteUsers)
          ? parsed.remoteUsers
          : [];
        parsed.comments = Array.isArray(parsed.comments) ? parsed.comments : [];
        parsed.discoveryItems = Array.isArray(parsed.discoveryItems)
          ? parsed.discoveryItems
          : [];
        parsed.socialConnections = Array.isArray(parsed.socialConnections)
          ? parsed.socialConnections
          : [];
        parsed.preferences = {
          ...DEFAULT_USER_PREFERENCES,
          ...(parsed.preferences ?? {}),
        };
        const repair = runDemoOwnershipRepairOnStore(parsed);
        let positionChannelsRepaired = 0;
        for (const ch of parsed.channels) {
          if (
            typeof ch.arenaChannelId === "number" &&
            (ch.positionOrderVersion ?? 1) < CANONICAL_POSITION_ORDER_VERSION
          ) {
            for (const conn of parsed.connections) {
              if (conn.channelId === ch.id && conn.position > 0) {
                conn.position = -conn.position;
              }
            }
            ch.positionOrderVersion = CANONICAL_POSITION_ORDER_VERSION;
            positionChannelsRepaired += 1;
          }
        }
        globalForDemo.__localDemoStoreCache = { storePath, data: parsed };
        if (
          repair.channelsRepaired > 0 ||
          repair.blocksRepaired > 0 ||
          repair.remoteUsersCreated > 0 ||
          positionChannelsRepaired > 0
        ) {
          await persistDemoStore(parsed);
        }
        return parsed;
      }
    } catch {
      // Missing or invalid store.json -> seed fresh demo directory
    }

    return createSeedDemoStore();
  })().finally(() => {
    globalForDemo.__localDemoInitPromise = null;
  });

  globalForDemo.__localDemoInitPromise = initPromise;
  return initPromise;
}

export function resetDemoStoreCacheForTests(): void {
  globalForDemo.__localDemoStoreCache = undefined;
  globalForDemo.__localDemoInitPromise = null;
}

function toUserSummary(user: DemoUserRecord): UserSummary {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    avatarPath: user.avatarPath,
    bio: user.bio ?? null,
    isLocalOwner: user.isLocalOwner,
    role: user.role,
    lastLoginAt: null,
  };
}

function buildLinkedChannelSummary(
  store: DemoStoreData,
  channelId: string | null
): LinkedChannelSummary | null {
  if (!channelId) return null;
  const channel = store.channels.find((c) => c.id === channelId);
  if (!channel) return null;
  const owner = resolveDemoUserById(store, channel.ownerId);
  const blockCount = store.connections.filter(
    (c) => c.channelId === channel.id
  ).length;
  return {
    id: channel.id,
    slug: channel.slug,
    title: channel.title,
    visibility: channel.visibility,
    ownerUsername: channel.ownerUsername || owner.username,
    blockCount,
  };
}

function toBlockSummary(
  store: DemoStoreData,
  block: DemoBlockRecord
): BlockSummary {
  const author = resolveDemoUserById(store, block.authorId);
  const connectionCount = store.connections.filter(
    (c) => c.blockId === block.id
  ).length;
  const commentCount = store.comments.filter(
    (c) => c.blockId === block.id
  ).length;
  const caps = computeBlockOwnershipAndCapabilities({
    authorId: block.authorId,
    origin: block.origin,
    arenaBlockId: block.arenaBlockId ?? null,
    blockType: block.type,
    viewerId: store.user.id,
  });

  return {
    id: block.id,
    authorId: block.authorId,
    authorUsername: block.authorUsername || author.username,
    authorFullName: block.authorFullName ?? author.fullName,
    type: block.type,
    origin: block.origin,
    title: block.title,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    sourceUrl: block.sourceUrl,
    embedHtml: block.embedHtml,
    altText: block.altText,
    localFilePath: block.localFilePath,
    thumbFilePath: block.thumbFilePath,
    blurDataUrl: block.blurDataUrl ?? null,
    smallImageUrl: block.smallImageUrl ?? null,
    squareImageUrl: block.squareImageUrl ?? null,
    mimeType: block.mimeType,
    fileSizeBytes: block.fileSizeBytes,
    width: block.width,
    height: block.height,
    linkedChannelId: block.linkedChannelId,
    linkedChannel: buildLinkedChannelSummary(store, block.linkedChannelId),
    arenaBlockId: block.arenaBlockId ?? null,
    arenaSourceUrl: block.arenaSourceUrl ?? null,
    remoteChannels: [],
    syncState: block.syncState ?? (block.arenaBlockId ? "synced" : "local_only"),
    localVerifiedSha256: null,
    onlinePrunedAt: null,
    protectFromPrune: false,
    localAddedAt: block.localAddedAt ?? block.createdAt,
    createdAt: block.createdAt,
    updatedAt: block.updatedAt,
    connectionCount,
    commentCount,
    ownership: caps.ownership,
    canEdit: caps.canEdit,
    canDelete: caps.canDelete,
    canShield: caps.canShield,
    canPushToArena: caps.canPushToArena,
  };
}

function toChannelSummary(
  store: DemoStoreData,
  channel: DemoChannelRecord,
  includePreviews = false
): ChannelSummary {
  const owner = resolveDemoUserById(store, channel.ownerId);
  const channelConns = store.connections
    .filter((c) => c.channelId === channel.id)
    .sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.position !== b.position) return a.position - b.position;
      return b.connectedAt.localeCompare(a.connectedAt);
    });

  let previewBlocks: BlockSummary[] | undefined;
  if (includePreviews) {
    previewBlocks = channelConns
      .slice(0, 4)
      .map((conn) => store.blocks.find((b) => b.id === conn.blockId))
      .filter((b): b is DemoBlockRecord => Boolean(b))
      .map((b) => toBlockSummary(store, b));
  }

  const isOwn = channel.ownerId === store.user.id;
  const collabEntry = !isOwn
    ? store.collaborators?.find(
        (c) => c.channelId === channel.id && c.userId === store.user.id
      )
    : undefined;
  const isCollaborator = !isOwn && Boolean(collabEntry);
  const canAddBlocks = isOwn || Boolean(collabEntry?.canAddBlocks);

  return {
    id: channel.id,
    ownerId: channel.ownerId,
    ownerUsername: channel.ownerUsername || owner.username,
    ownerFullName: channel.ownerFullName ?? owner.fullName,
    isOwnChannel: isOwn,
    isCollaborator,
    canAddBlocks,
    slug: channel.slug,
    title: channel.title,
    descriptionMd: channel.descriptionMd,
    visibility: channel.visibility,
    arenaChannelId: channel.arenaChannelId ?? null,
    arenaSlug: channel.arenaSlug ?? null,
    bridgeSyncMode: channel.bridgeSyncMode ?? "none",
    protectFromPrune: false,
    lastSyncedAt: channel.lastSyncedAt ?? null,
    localAddedAt: channel.localAddedAt ?? channel.createdAt,
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
    blockCount: channelConns.length,
    archivedCount: 0,
    pendingPushCount: 0,
    previewBlocks,
  };
}

export async function upsertDemoChannelCollaborator(input: {
  channelId: string;
  userId?: string;
  canAddBlocks: boolean;
}): Promise<void> {
  const store = await ensureDemoStoreLoaded();
  const targetUserId = input.userId || store.user.id;
  if (!store.collaborators) {
    store.collaborators = [];
  }
  const existing = store.collaborators.find(
    (c) => c.channelId === input.channelId && c.userId === targetUserId
  );
  if (existing) {
    existing.canAddBlocks = input.canAddBlocks;
  } else {
    store.collaborators.push({
      channelId: input.channelId,
      userId: targetUserId,
      canAddBlocks: input.canAddBlocks,
    });
  }
  await persistDemoStore(store);
}

export async function syncDemoUserWithArenaIdentity(input: {
  arenaUsername?: string | null;
  arenaFullName?: string | null;
  arenaAvatarUrl?: string | null;
  arenaBio?: string | null;
}): Promise<void> {
  const store = await ensureDemoStoreLoaded();
  let changed = false;
  const exactSlug = sanitizeExactArenaUsername(input.arenaUsername);
  if (exactSlug && exactSlug !== store.user.username) {
    store.user.username = exactSlug;
    changed = true;
  }
  const trimmedName =
    typeof input.arenaFullName === "string" && input.arenaFullName.trim()
      ? input.arenaFullName.trim().slice(0, 120)
      : null;
  if (trimmedName && trimmedName !== store.user.fullName) {
    store.user.fullName = trimmedName;
    changed = true;
  }
  const validAvatarUrl = validateHttpsAvatarUrl(input.arenaAvatarUrl);
  if (validAvatarUrl && validAvatarUrl !== store.user.avatarPath) {
    store.user.avatarPath = validAvatarUrl;
    changed = true;
  }
  const trimmedBio =
    typeof input.arenaBio === "string" && input.arenaBio.trim()
      ? input.arenaBio.trim().slice(0, 2000)
      : null;
  if (trimmedBio && trimmedBio !== store.user.bio) {
    store.user.bio = trimmedBio;
    changed = true;
  }
  if (changed) {
    for (const ch of store.channels) {
      if (ch.ownerId === store.user.id) {
        if (ch.ownerUsername) ch.ownerUsername = store.user.username;
        if (ch.ownerFullName) ch.ownerFullName = store.user.fullName;
      }
    }
    await persistDemoStore(store);
  }
}

export async function getDemoAuthMe() {
  const store = await ensureDemoStoreLoaded();
  const arenaConnection = getDemoArenaConnectionSummary();
  return {
    authenticated: true,
    user: toUserSummary(store.user),
    preferences: { ...store.preferences },
    arenaConnection,
    capabilities: {
      hasRegisteredUsers: false,
      registrationOpen: true,
      arenaOAuthConfigured: false,
      serverArenaTokenConfigured: Boolean(process.env.ARENA_ACCESS_TOKEN?.trim()),
    },
  };
}

export async function updateDemoPreferences(
  patch: Partial<UserPreferencesSummary>
): Promise<UserPreferencesSummary> {
  const store = await ensureDemoStoreLoaded();
  store.preferences = {
    ...store.preferences,
    ...patch,
  };
  await persistDemoStore(store);
  return { ...store.preferences };
}

export async function getDemoFeed(maxGroups = 24): Promise<FeedResponse> {
  const store = await ensureDemoStoreLoaded();
  const sorted = [...store.connections]
    .sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))
    .slice(0, Math.min(maxGroups * 6, 180));

  const rawRows: RawFeedConnectionRow[] = [];
  for (const conn of sorted) {
    const channel = store.channels.find((c) => c.id === conn.channelId);
    const block = store.blocks.find((b) => b.id === conn.blockId);
    if (!channel || !block) continue;

    const actor = resolveDemoUserById(store, conn.connectedById);
    const channelOwner = resolveDemoUserById(store, channel.ownerId);
    const channelBlockCount = store.connections.filter(
      (c) => c.channelId === channel.id
    ).length;

    rawRows.push({
      connectionId: conn.id,
      connectedAt: conn.connectedAt,
      actorUsername: actor.username,
      actorFullName: actor.fullName,
      channelId: channel.id,
      channelSlug: channel.slug,
      channelTitle: channel.title,
      channelVisibility: channel.visibility,
      channelOwnerUsername: channel.ownerUsername || channelOwner.username,
      channelBlockCount,
      channelArenaId: channel.arenaChannelId ?? null,
      channelIsOwn: channel.ownerId === store.user.id,
      block: toBlockSummary(store, block),
    });
  }

  return {
    groups: groupFeedEntries(rawRows, maxGroups),
    owner: toUserSummary(store.user),
    totalConnections: rawRows.length,
  };
}

export async function listDemoChannels(options?: {
  includePreviews?: boolean;
  sort?: ChannelListSortMode;
}): Promise<{ channels: ChannelSummary[]; owner: UserSummary }> {
  const store = await ensureDemoStoreLoaded();
  const includePreviews = Boolean(options?.includePreviews);
  const summaries = store.channels.map((c) =>
    toChannelSummary(store, c, includePreviews)
  );

  if (options?.sort === "alpha") {
    summaries.sort(
      (a, b) =>
        a.title.toLowerCase().localeCompare(b.title.toLowerCase()) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id)
    );
  } else if (options?.sort === "connections") {
    summaries.sort(
      (a, b) =>
        b.blockCount - a.blockCount ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id)
    );
  } else {
    summaries.sort(
      (a, b) =>
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.createdAt.localeCompare(a.createdAt) ||
        a.id.localeCompare(b.id)
    );
  }

  return {
    channels: summaries,
    owner: toUserSummary(store.user),
  };
}

export async function getDemoChannelDetail(
  slugOrId: string,
  sort: ChannelApiSortField = "manual",
  dir?: SortDirection,
  ownerHint?: string | null
): Promise<ChannelDetail | null> {
  const store = await ensureDemoStoreLoaded();
  const normalizedTarget = slugOrId.trim().toLowerCase();
  const normalizedOwner = ownerHint?.trim().toLowerCase() || null;

  const candidates = store.channels.filter(
    (c) =>
      c.id === slugOrId ||
      c.slug === slugOrId ||
      c.slug.toLowerCase() === normalizedTarget ||
      (typeof c.arenaSlug === "string" &&
        c.arenaSlug.toLowerCase() === normalizedTarget)
  );
  if (candidates.length === 0) return null;

  const scoreCandidate = (c: DemoChannelRecord): number => {
    const ownerUsername = (
      c.ownerUsername || resolveDemoUserById(store, c.ownerId).username
    ).toLowerCase();
    let score = 0;
    if (c.id === slugOrId) score += 100;
    if (normalizedOwner && ownerUsername === normalizedOwner) score += 20;
    if (c.slug === slugOrId) score += 10;
    else if (c.slug.toLowerCase() === normalizedTarget) score += 8;
    else if (c.arenaSlug?.toLowerCase() === normalizedTarget) score += 5;
    return score;
  };

  candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
  const channel = candidates[0];
  if (!channel) return null;

  const effectiveDir: SortDirection =
    dir === "asc" || dir === "desc"
      ? dir
      : sort === "newest" || sort === "connections"
        ? "desc"
        : "asc";

  const blockById = new Map<string, DemoBlockRecord>();
  for (const b of store.blocks) {
    blockById.set(b.id, b);
  }

  const connectionItems: ConnectionWithBlock[] = [];
  for (const conn of store.connections) {
    if (conn.channelId !== channel.id) continue;
    const block = blockById.get(conn.blockId);
    if (!block) continue;
    connectionItems.push({
      connectionId: conn.id,
      channelId: conn.channelId,
      blockId: conn.blockId,
      position: conn.position,
      isPinned: conn.isPinned,
      syncState: "local_only",
      localVerifiedSha256: null,
      onlinePrunedAt: null,
      protectFromPrune: false,
      localAddedAt: conn.localAddedAt ?? conn.connectedAt,
      connectedAt: conn.connectedAt,
      block: toBlockSummary(store, block),
    });
  }

  const mul = effectiveDir === "desc" ? -1 : 1;
  connectionItems.sort((a, b) => {
    switch (sort) {
      case "newest":
        return effectiveDir === "asc"
          ? a.connectedAt.localeCompare(b.connectedAt) ||
              a.connectionId.localeCompare(b.connectionId)
          : b.connectedAt.localeCompare(a.connectedAt) ||
              b.connectionId.localeCompare(a.connectionId);
      case "oldest":
        return effectiveDir === "desc"
          ? b.connectedAt.localeCompare(a.connectedAt) ||
              b.connectionId.localeCompare(a.connectionId)
          : a.connectedAt.localeCompare(b.connectedAt) ||
              a.connectionId.localeCompare(b.connectionId);
      case "title": {
        const aTitle = (a.block.title ?? "").toLowerCase();
        const bTitle = (b.block.title ?? "").toLowerCase();
        const cmp = aTitle < bTitle ? -1 : aTitle > bTitle ? 1 : 0;
        if (cmp !== 0) return cmp * mul;
        return (
          b.connectedAt.localeCompare(a.connectedAt) ||
          a.connectionId.localeCompare(b.connectionId)
        );
      }
      case "type": {
        const cmp =
          a.block.type < b.block.type
            ? -1
            : a.block.type > b.block.type
              ? 1
              : 0;
        if (cmp !== 0) return cmp * mul;
        return (
          b.connectedAt.localeCompare(a.connectedAt) ||
          a.connectionId.localeCompare(b.connectionId)
        );
      }
      case "origin": {
        const cmp =
          a.block.origin < b.block.origin
            ? -1
            : a.block.origin > b.block.origin
              ? 1
              : 0;
        if (cmp !== 0) return cmp * mul;
        return (
          b.connectedAt.localeCompare(a.connectedAt) ||
          a.connectionId.localeCompare(b.connectionId)
        );
      }
      case "connections": {
        const diff =
          (a.block.connectionCount ?? 0) - (b.block.connectionCount ?? 0);
        if (diff !== 0) return effectiveDir === "asc" ? diff : -diff;
        return (
          b.connectedAt.localeCompare(a.connectedAt) ||
          a.connectionId.localeCompare(b.connectionId)
        );
      }
      case "manual":
      default:
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        if (a.position !== b.position) return a.position - b.position;
        return (
          b.connectedAt.localeCompare(a.connectedAt) ||
          a.connectionId.localeCompare(b.connectionId)
        );
    }
  });

  return {
    ...toChannelSummary(store, channel, false),
    connections: connectionItems,
  };
}

export async function createDemoChannel(input: {
  title: string;
  descriptionMd?: string | null;
  visibility?: ChannelVisibility;
}): Promise<ChannelSummary> {
  const store = await ensureDemoStoreLoaded();
  if (store.channels.length >= DEMO_MAX_CHANNELS) {
    throw new Error(
      `Preview demo mode is capped at ${DEMO_MAX_CHANNELS} channels to stay fast and stable.`
    );
  }

  const baseSlug = slugifyTitle(input.title);
  let candidateSlug = baseSlug;
  let suffix = 2;
  while (store.channels.some((c) => c.slug === candidateSlug)) {
    candidateSlug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const nowIso = new Date().toISOString();
  const created: DemoChannelRecord = {
    id: randomUUID(),
    ownerId: store.user.id,
    slug: candidateSlug,
    title: input.title.trim(),
    descriptionMd: input.descriptionMd?.trim() || null,
    visibility: input.visibility ?? "open",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  store.channels.unshift(created);
  await persistDemoStore(store);
  return toChannelSummary(store, created, false);
}

export async function updateDemoChannel(
  slugOrId: string,
  patch: {
    title?: string;
    descriptionMd?: string | null;
    visibility?: ChannelVisibility;
  }
): Promise<ChannelSummary | null> {
  const store = await ensureDemoStoreLoaded();
  const channel = store.channels.find(
    (c) => c.slug === slugOrId || c.id === slugOrId
  );
  if (!channel) return null;

  if (typeof patch.title === "string" && patch.title.trim()) {
    channel.title = patch.title.trim();
  }
  if (patch.descriptionMd !== undefined) {
    channel.descriptionMd = patch.descriptionMd?.trim() || null;
  }
  if (patch.visibility) {
    channel.visibility = patch.visibility;
  }
  channel.updatedAt = new Date().toISOString();

  await persistDemoStore(store);
  return toChannelSummary(store, channel, false);
}

export async function deleteDemoChannel(slugOrId: string): Promise<boolean> {
  const store = await ensureDemoStoreLoaded();
  const idx = store.channels.findIndex(
    (c) => c.slug === slugOrId || c.id === slugOrId
  );
  if (idx === -1) return false;
  const [removed] = store.channels.splice(idx, 1);
  store.connections = store.connections.filter(
    (c) => c.channelId !== removed.id
  );
  store.blocks = store.blocks.filter((b) => b.linkedChannelId !== removed.id);
  await persistDemoStore(store);
  return true;
}

export async function listDemoBlocks(options?: {
  limit?: number;
  offset?: number;
  type?: BlockType;
  q?: string;
  sort?: BlockListSortMode;
}): Promise<{ blocks: BlockSummary[]; total: number }> {
  const store = await ensureDemoStoreLoaded();
  const needle = options?.q?.trim().toLowerCase() ?? "";
  const filtered = store.blocks.filter((b) => {
    if (options?.type && b.type !== options.type) {
      return false;
    }
    if (needle) {
      return (
        (b.title?.toLowerCase().includes(needle) ?? false) ||
        (b.descriptionMd?.toLowerCase().includes(needle) ?? false) ||
        (b.contentMd?.toLowerCase().includes(needle) ?? false) ||
        (b.sourceUrl?.toLowerCase().includes(needle) ?? false)
      );
    }
    return true;
  });

  const sort = options?.sort ?? "newest";
  const connCounts = new Map<string, number>();
  if (sort === "connections") {
    for (const c of store.connections) {
      connCounts.set(c.blockId, (connCounts.get(c.blockId) ?? 0) + 1);
    }
  }

  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case "oldest":
        return (
          a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
        );
      case "updated":
        return (
          b.updatedAt.localeCompare(a.updatedAt) ||
          b.createdAt.localeCompare(a.createdAt) ||
          b.id.localeCompare(a.id)
        );
      case "alpha": {
        const aTitle = (a.title ?? "").toLowerCase();
        const bTitle = (b.title ?? "").toLowerCase();
        const cmp = aTitle < bTitle ? -1 : aTitle > bTitle ? 1 : 0;
        if (cmp !== 0) return cmp;
        return (
          b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
        );
      }
      case "connections": {
        const diff = (connCounts.get(b.id) ?? 0) - (connCounts.get(a.id) ?? 0);
        if (diff !== 0) return diff;
        return (
          b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
        );
      }
      case "newest":
      default:
        return (
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
        );
    }
  });
  const offset = Math.max(0, options?.offset ?? 0);
  const limit = Math.max(1, Math.min(100, options?.limit ?? 48));

  return {
    blocks: sorted.slice(offset, offset + limit).map((b) => toBlockSummary(store, b)),
    total: sorted.length,
  };
}

export async function getDemoBlockDetail(blockId: string): Promise<BlockDetail | null> {
  const store = await ensureDemoStoreLoaded();
  let block = store.blocks.find((b) => b.id === blockId);

  if (!block) {
    const arenaMatch = /^arena-(\d{1,12})$/.exec(blockId.trim());
    if (arenaMatch) {
      const arenaId = Number.parseInt(arenaMatch[1], 10);
      block = store.blocks.find((b) => b.arenaBlockId === arenaId);
      if (!block) {
        const cached = store.discoveryItems.find(
          (item) => item.arenaBlockId === arenaId
        );
        if (cached) {
          const authorHandle = (cached.authorSlug || cached.authorName || "arena")
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "arena";
          return {
            id: `arena-${arenaId}`,
            authorId: `arena-remote-${authorHandle}`,
            authorUsername: authorHandle,
            authorFullName: cached.authorName || authorHandle,
            type: cached.type,
            origin: "arena_bridged",
            title: cached.title,
            descriptionMd: cached.descriptionMd,
            contentMd: cached.contentMd,
            sourceUrl: cached.sourceUrl,
            embedHtml: null,
            altText: null,
            localFilePath: cached.thumbPath || cached.remoteThumbUrl,
            thumbFilePath: cached.thumbPath || cached.remoteThumbUrl,
            blurDataUrl: cached.blurDataUrl ?? null,
            mimeType: null,
            fileSizeBytes: cached.thumbSizeBytes || null,
            width: null,
            height: null,
            linkedChannelId: null,
            linkedChannel: null,
            arenaBlockId: arenaId,
            arenaSourceUrl: `https://www.are.na/block/${arenaId}`,
            remoteChannels: [],
            syncState: "synced",
            localVerifiedSha256: null,
            onlinePrunedAt: null,
            protectFromPrune: false,
            createdAt: cached.publishedAt,
            updatedAt: cached.publishedAt,
            connectionCount: cached.connectionsCount,
            commentCount: 0,
            ownership: "external_arena",
            canEdit: false,
            canDelete: false,
            canShield: false,
            canPushToArena: false,
            connections: [],
            comments: [],
          };
        }
      }
    }
  }

  if (!block) return null;

  const backlinks: BlockConnectionBacklink[] = [];
  for (const conn of store.connections) {
    if (conn.blockId !== block.id) continue;
    const channel = store.channels.find((c) => c.id === conn.channelId);
    if (!channel) continue;
    const blockCount = store.connections.filter(
      (c) => c.channelId === channel.id
    ).length;
    const owner = resolveDemoUserById(store, channel.ownerId);
    backlinks.push({
      connectionId: conn.id,
      channelId: channel.id,
      slug: channel.slug,
      title: channel.title,
      visibility: channel.visibility,
      ownerUsername: channel.ownerUsername || owner.username,
      position: conn.position,
      isPinned: conn.isPinned,
      connectedAt: conn.connectedAt,
      blockCount,
    });
  }

  backlinks.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));

  const comments: CommentWithAuthor[] = store.comments
    .filter((c) => c.blockId === block.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((c) => {
      const commentAuthor = resolveDemoUserById(store, c.authorId);
      return {
        id: c.id,
        blockId: c.blockId,
        authorId: c.authorId,
        authorUsername: commentAuthor.username,
        authorFullName: commentAuthor.fullName,
        bodyMd: c.bodyMd,
        createdAt: c.createdAt,
      };
    });

  return {
    ...toBlockSummary(store, block),
    connections: backlinks,
    comments,
  };
}

export async function createDemoBlock(input: {
  type: BlockType;
  title?: string | null;
  descriptionMd?: string | null;
  contentMd?: string | null;
  sourceUrl?: string | null;
  embedHtml?: string | null;
  altText?: string | null;
  localFilePath?: string | null;
  thumbFilePath?: string | null;
  blurDataUrl?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  width?: number | null;
  height?: number | null;
  linkedChannelId?: string | null;
  channelId?: string | null;
  channelSlug?: string | null;
}): Promise<{ block: BlockSummary; connection: ConnectionWithBlock | null }> {
  const store = await ensureDemoStoreLoaded();
  if (store.blocks.length >= DEMO_MAX_BLOCKS) {
    throw new Error(
      `Preview demo mode is capped at ${DEMO_MAX_BLOCKS} blocks to stay fast and stable.`
    );
  }

  const nowIso = new Date().toISOString();
  const block: DemoBlockRecord = {
    id: randomUUID(),
    authorId: store.user.id,
    type: input.type,
    origin: "local",
    title: input.title?.trim() || null,
    descriptionMd: input.descriptionMd?.trim() || null,
    contentMd: input.contentMd ?? null,
    sourceUrl: input.sourceUrl ?? null,
    embedHtml: input.embedHtml ?? null,
    altText: input.altText ?? null,
    localFilePath: input.localFilePath ?? null,
    thumbFilePath: input.thumbFilePath ?? null,
    blurDataUrl: input.blurDataUrl ?? null,
    mimeType: input.mimeType ?? null,
    fileSizeBytes: input.fileSizeBytes ?? null,
    width: input.width ?? null,
    height: input.height ?? null,
    linkedChannelId: input.linkedChannelId ?? null,
    discoveryLastShownAt: null,
    discoverySeenCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  store.blocks.unshift(block);

  let createdConnection: ConnectionWithBlock | null = null;
  const targetChannel = input.channelId
    ? store.channels.find((c) => c.id === input.channelId)
    : input.channelSlug
      ? store.channels.find((c) => c.slug === input.channelSlug)
      : null;

  if (targetChannel) {
    // Shift existing positions down so new block appears first (position 0)
    for (const existing of store.connections) {
      if (existing.channelId === targetChannel.id) {
        existing.position += 1;
      }
    }
    const conn: DemoConnectionRecord = {
      id: randomUUID(),
      channelId: targetChannel.id,
      blockId: block.id,
      connectedById: store.user.id,
      position: 0,
      isPinned: false,
      connectedAt: nowIso,
    };
    store.connections.unshift(conn);
    targetChannel.updatedAt = nowIso;

    createdConnection = {
      connectionId: conn.id,
      channelId: conn.channelId,
      blockId: conn.blockId,
      position: conn.position,
      isPinned: conn.isPinned,
      syncState: "local_only",
      localVerifiedSha256: null,
      onlinePrunedAt: null,
      protectFromPrune: false,
      connectedAt: conn.connectedAt,
      block: toBlockSummary(store, block),
    };
  }

  await persistDemoStore(store);
  return { block: toBlockSummary(store, block), connection: createdConnection };
}

export async function updateDemoBlock(
  blockId: string,
  patch: {
    title?: string | null;
    descriptionMd?: string | null;
    contentMd?: string | null;
    sourceUrl?: string | null;
    altText?: string | null;
  }
): Promise<BlockDetail | null> {
  const store = await ensureDemoStoreLoaded();
  const block = store.blocks.find((b) => b.id === blockId);
  if (!block) return null;

  if (patch.title !== undefined) {
    block.title = patch.title?.trim() || null;
  }
  if (patch.descriptionMd !== undefined) {
    block.descriptionMd = patch.descriptionMd?.trim() || null;
  }
  if (patch.contentMd !== undefined) {
    block.contentMd = patch.contentMd;
  }
  if (patch.sourceUrl !== undefined) {
    block.sourceUrl = patch.sourceUrl?.trim() || null;
  }
  if (patch.altText !== undefined) {
    block.altText = patch.altText?.trim() || null;
  }
  block.updatedAt = new Date().toISOString();

  await persistDemoStore(store);
  return getDemoBlockDetail(blockId);
}

export async function deleteDemoBlock(blockId: string): Promise<boolean> {
  const store = await ensureDemoStoreLoaded();
  const idx = store.blocks.findIndex((b) => b.id === blockId);
  if (idx === -1) return false;
  store.blocks.splice(idx, 1);
  store.connections = store.connections.filter((c) => c.blockId !== blockId);
  store.comments = store.comments.filter((c) => c.blockId !== blockId);
  await persistDemoStore(store);
  return true;
}

export async function createDemoConnection(input: {
  channelId: string;
  blockId?: string;
  linkedChannelId?: string;
}): Promise<{ connection: ConnectionWithBlock; alreadyConnected: boolean }> {
  const store = await ensureDemoStoreLoaded();
  const targetChannel = store.channels.find((c) => c.id === input.channelId);
  if (!targetChannel) {
    throw new Error("Target channel not found.");
  }

  let blockId = input.blockId;

  if (!blockId && input.linkedChannelId) {
    if (input.linkedChannelId === targetChannel.id) {
      throw new Error("A channel cannot be connected to itself.");
    }
    const linked = store.channels.find((c) => c.id === input.linkedChannelId);
    if (!linked) {
      throw new Error("Channel to connect was not found.");
    }
    let existingChannelBlock = store.blocks.find(
      (b) => b.type === "Channel" && b.linkedChannelId === linked.id
    );
    if (!existingChannelBlock) {
      const nowIso = new Date().toISOString();
      existingChannelBlock = {
        id: randomUUID(),
        authorId: store.user.id,
        type: "Channel",
        origin: "local",
        title: linked.title,
        descriptionMd: linked.descriptionMd,
        contentMd: null,
        sourceUrl: null,
        embedHtml: null,
        altText: null,
        localFilePath: null,
        thumbFilePath: null,
        mimeType: null,
        fileSizeBytes: null,
        width: null,
        height: null,
        linkedChannelId: linked.id,
        discoveryLastShownAt: null,
        discoverySeenCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.blocks.unshift(existingChannelBlock);
    }
    blockId = existingChannelBlock.id;
  }

  if (!blockId) {
    throw new Error("Either blockId or linkedChannelId is required.");
  }

  const block = store.blocks.find((b) => b.id === blockId);
  if (!block) {
    throw new Error("Block not found.");
  }

  const existing = store.connections.find(
    (c) => c.channelId === targetChannel.id && c.blockId === block.id
  );
  if (existing) {
    return {
      alreadyConnected: true,
      connection: {
        connectionId: existing.id,
        channelId: existing.channelId,
        blockId: existing.blockId,
        position: existing.position,
        isPinned: existing.isPinned,
        syncState: "local_only",
        localVerifiedSha256: null,
        onlinePrunedAt: null,
        protectFromPrune: false,
        connectedAt: existing.connectedAt,
        block: toBlockSummary(store, block),
      },
    };
  }

  for (const c of store.connections) {
    if (c.channelId === targetChannel.id) {
      c.position += 1;
    }
  }

  const nowIso = new Date().toISOString();
  const conn: DemoConnectionRecord = {
    id: randomUUID(),
    channelId: targetChannel.id,
    blockId: block.id,
    connectedById: store.user.id,
    position: 0,
    isPinned: false,
    connectedAt: nowIso,
  };
  store.connections.unshift(conn);
  targetChannel.updatedAt = nowIso;
  await persistDemoStore(store);

  return {
    alreadyConnected: false,
    connection: {
      connectionId: conn.id,
      channelId: conn.channelId,
      blockId: conn.blockId,
      position: conn.position,
      isPinned: conn.isPinned,
      syncState: "local_only",
      localVerifiedSha256: null,
      onlinePrunedAt: null,
      protectFromPrune: false,
      connectedAt: conn.connectedAt,
      block: toBlockSummary(store, block),
    },
  };
}

export async function updateDemoConnection(input: {
  connectionId?: string;
  channelId?: string;
  orderedConnectionIds?: string[];
  isPinned?: boolean;
  position?: number;
}): Promise<{ updated: boolean }> {
  const store = await ensureDemoStoreLoaded();

  if (
    input.channelId &&
    Array.isArray(input.orderedConnectionIds) &&
    input.orderedConnectionIds.length > 0
  ) {
    input.orderedConnectionIds.forEach((connId, idx) => {
      const conn = store.connections.find(
        (c) => c.id === connId && c.channelId === input.channelId
      );
      if (conn) {
        conn.position = idx;
      }
    });
    const channel = store.channels.find((c) => c.id === input.channelId);
    if (channel) channel.updatedAt = new Date().toISOString();
    await persistDemoStore(store);
    return { updated: true };
  }

  if (input.connectionId) {
    const conn = store.connections.find((c) => c.id === input.connectionId);
    if (!conn) return { updated: false };
    if (typeof input.isPinned === "boolean") {
      conn.isPinned = input.isPinned;
    }
    if (typeof input.position === "number" && Number.isFinite(input.position)) {
      conn.position = input.position;
    }
    await persistDemoStore(store);
    return { updated: true };
  }

  return { updated: false };
}

export async function deleteDemoConnection(input: {
  connectionId?: string | null;
  channelId?: string | null;
  blockId?: string | null;
}): Promise<boolean> {
  const store = await ensureDemoStoreLoaded();
  const before = store.connections.length;

  if (input.connectionId) {
    store.connections = store.connections.filter(
      (c) => c.id !== input.connectionId
    );
  } else if (input.channelId && input.blockId) {
    store.connections = store.connections.filter(
      (c) => !(c.channelId === input.channelId && c.blockId === input.blockId)
    );
  }

  if (store.connections.length === before) return false;
  await persistDemoStore(store);
  return true;
}

export async function createDemoComment(input: {
  blockId: string;
  bodyMd: string;
}): Promise<CommentWithAuthor> {
  const store = await ensureDemoStoreLoaded();
  const block = store.blocks.find((b) => b.id === input.blockId);
  if (!block) {
    throw new Error("Block not found.");
  }

  const existingForBlock = store.comments.filter(
    (c) => c.blockId === block.id
  ).length;
  if (existingForBlock >= DEMO_MAX_COMMENTS_PER_BLOCK) {
    throw new Error(
      `Preview demo mode is capped at ${DEMO_MAX_COMMENTS_PER_BLOCK} comments per block.`
    );
  }

  const record: DemoCommentRecord = {
    id: randomUUID(),
    blockId: block.id,
    authorId: store.user.id,
    bodyMd: input.bodyMd.trim(),
    createdAt: new Date().toISOString(),
  };
  store.comments.push(record);
  await persistDemoStore(store);

  return {
    id: record.id,
    blockId: record.blockId,
    authorId: record.authorId,
    authorUsername: store.user.username,
    authorFullName: store.user.fullName,
    bodyMd: record.bodyMd,
    createdAt: record.createdAt,
  };
}

export async function deleteDemoComment(commentId: string): Promise<boolean> {
  const store = await ensureDemoStoreLoaded();
  const before = store.comments.length;
  store.comments = store.comments.filter((c) => c.id !== commentId);
  if (store.comments.length === before) return false;
  await persistDemoStore(store);
  return true;
}

export async function searchDemoVault(options: {
  query: string;
  type: SearchTypeFilter;
  origin: SearchOriginFilter;
  limit?: number;
}): Promise<SearchResponse> {
  const store = await ensureDemoStoreLoaded();
  const q = options.query.trim().toLowerCase();
  const limit =
    typeof options.limit === "number" && options.limit > 0
      ? Math.min(50, Math.floor(options.limit))
      : 50;

  const shouldQueryUsers = options.type === "All" || options.type === "User";
  const shouldQueryChannels =
    options.type === "All" || options.type === "Channel";
  const shouldQueryBlocks = options.type !== "User";

  const allDemoUsers = [store.user, ...(store.remoteUsers ?? [])];
  const allMatchedUsers: SearchUserResult[] = shouldQueryUsers
    ? allDemoUsers
        .filter((u) => {
          const isArenaBacked =
            typeof u.arenaUserId === "number" || !u.isLocalOwner;
          if (options.origin === "local" && !u.isLocalOwner && isArenaBacked) {
            return false;
          }
          if (options.origin === "arena_bridged" && !isArenaBacked) {
            return false;
          }
          if (!q) return true;
          const normQ = q.replace(/^@+/, "");
          return (
            u.username.toLowerCase().includes(normQ) ||
            (u.fullName?.toLowerCase().includes(normQ) ?? false) ||
            (u.bio?.toLowerCase().includes(normQ) ?? false)
          );
        })
        .map((u) => ({
          id: u.id,
          username: u.username,
          fullName: u.fullName ?? null,
          avatarPath: u.avatarPath ?? null,
          bio: u.bio ?? null,
          source: "local" as const,
          arenaUserId: u.arenaUserId ?? null,
          channelCount: store.channels.filter((c) => c.ownerId === u.id).length,
          blockCount: store.blocks.filter((b) => b.authorId === u.id).length,
        }))
    : [];

  const allMatchedChannels = shouldQueryChannels
    ? store.channels
        .filter((c) => {
          if (options.origin === "local" && c.arenaChannelId !== null) {
            return false;
          }
          if (options.origin === "arena_bridged" && c.arenaChannelId === null) {
            return false;
          }
          if (!q) return true;
          return (
            c.title.toLowerCase().includes(q) ||
            c.slug.toLowerCase().includes(q) ||
            (c.descriptionMd?.toLowerCase().includes(q) ?? false)
          );
        })
        .map((c) => toChannelSummary(store, c, true))
    : [];

  const allMatchedBlocks = shouldQueryBlocks
    ? store.blocks
        .filter((b) => {
          if (options.type !== "All" && b.type !== options.type) return false;
          if (options.origin !== "All" && b.origin !== options.origin)
            return false;
          if (!q) return true;
          return (
            (b.title?.toLowerCase().includes(q) ?? false) ||
            (b.descriptionMd?.toLowerCase().includes(q) ?? false) ||
            (b.contentMd?.toLowerCase().includes(q) ?? false) ||
            (b.sourceUrl?.toLowerCase().includes(q) ?? false)
          );
        })
        .map((b) => toBlockSummary(store, b))
    : [];

  const allMatchedComments: SearchCommentResult[] = [];
  if (shouldQueryBlocks) {
    for (const comment of store.comments) {
      if (q && !comment.bodyMd.toLowerCase().includes(q)) continue;
      const block = store.blocks.find((b) => b.id === comment.blockId);
      if (!block) continue;
      if (options.type !== "All" && block.type !== options.type) continue;
      if (options.origin !== "All" && block.origin !== options.origin) continue;
      allMatchedComments.push({
        id: comment.id,
        blockId: block.id,
        blockTitle: block.title,
        blockType: block.type,
        blockOrigin: block.origin,
        authorId: comment.authorId,
        authorUsername: store.user.username,
        authorFullName: store.user.fullName,
        bodyMd: comment.bodyMd,
        createdAt: comment.createdAt,
      });
    }
  }

  const matchedUsers = allMatchedUsers.slice(0, limit);
  const matchedChannels = allMatchedChannels.slice(0, limit);
  const matchedBlocks = allMatchedBlocks.slice(0, limit);
  const matchedComments = allMatchedComments.slice(0, limit);

  return {
    query: options.query,
    type: options.type,
    origin: options.origin,
    trigramEnabled: false,
    users: matchedUsers,
    channels: matchedChannels,
    blocks: matchedBlocks,
    comments: matchedComments,
    counts: {
      users: allMatchedUsers.length,
      channels: allMatchedChannels.length,
      blocks: allMatchedBlocks.length,
      comments: allMatchedComments.length,
      total:
        allMatchedUsers.length +
        allMatchedChannels.length +
        allMatchedBlocks.length +
        allMatchedComments.length,
    },
  };
}

export async function getDemoProfile(
  username?: string,
  sort: ProfileApiSortMode = "updated",
  options?: {
    visibility?: string | null;
    origin?: string | null;
    blocksPage?: number;
    blocksPer?: number;
  }
): Promise<ProfileResponse | null> {
  const store = await ensureDemoStoreLoaded();
  const allUsers = [store.user, ...(store.remoteUsers ?? [])];
  const arenaConn = getDemoArenaConnectionSummary();
  const normalized = username ? username.trim().replace(/^@+/, "").toLowerCase() : "";
  const targetUser = normalized
    ? allUsers.find(
        (u) => u.username.toLowerCase() === normalized
      ) ??
      (arenaConn?.arenaUsername &&
      arenaConn.arenaUsername.trim().toLowerCase() === normalized
        ? store.user
        : null)
    : store.user;

  if (!targetUser) {
    return null;
  }

  const visibility = options?.visibility ?? null;
  const origin = options?.origin ?? null;

  const collaboratorChannelIds = new Set(
    (store.collaborators ?? [])
      .filter((entry) => entry.userId === targetUser.id)
      .map((entry) => entry.channelId)
  );
  const profileChannelRecords = store.channels.filter(
    (c) => c.ownerId === targetUser.id || collaboratorChannelIds.has(c.id)
  );
  const profileChannelIds = new Set(profileChannelRecords.map((c) => c.id));

  const channels = profileChannelRecords
    .map((c) => {
      const summary = toChannelSummary(store, c, true);
      if (c.ownerId !== targetUser.id) {
        return {
          ...summary,
          isCollaborator: true,
        };
      }
      return summary;
    })
    .filter((ch) => {
      if (
        (visibility === "open" ||
          visibility === "closed" ||
          visibility === "private") &&
        ch.visibility !== visibility
      ) {
        return false;
      }
      if (origin === "local" && ch.arenaChannelId !== null) return false;
      if (origin === "arena_bridged" && ch.arenaChannelId === null) {
        return false;
      }
      return true;
    });

  channels.sort((a, b) => {
    switch (sort) {
      case "alpha": {
        const aTitle = a.title.toLowerCase();
        const bTitle = b.title.toLowerCase();
        const cmp = aTitle < bTitle ? -1 : aTitle > bTitle ? 1 : 0;
        if (cmp !== 0) return cmp;
        return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
      }
      case "connections":
        return (
          b.blockCount - a.blockCount ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.id.localeCompare(b.id)
        );
      case "newest":
        return (
          b.createdAt.localeCompare(a.createdAt) ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.id.localeCompare(b.id)
        );
      case "oldest":
        return (
          a.createdAt.localeCompare(b.createdAt) ||
          a.updatedAt.localeCompare(b.updatedAt) ||
          a.id.localeCompare(b.id)
        );
      case "updated":
      default:
        return (
          b.updatedAt.localeCompare(a.updatedAt) ||
          b.createdAt.localeCompare(a.createdAt) ||
          a.id.localeCompare(b.id)
        );
    }
  });

  const blockConnCounts = new Map<string, number>();
  const collectedBlockIds = new Set<string>();
  const collectedConnectedAt = new Map<string, string>();
  for (const conn of store.connections) {
    blockConnCounts.set(conn.blockId, (blockConnCounts.get(conn.blockId) ?? 0) + 1);
    if (!profileChannelIds.has(conn.channelId)) continue;
    if (
      !collectedConnectedAt.has(conn.blockId) ||
      conn.connectedAt > (collectedConnectedAt.get(conn.blockId) ?? "")
    ) {
      collectedConnectedAt.set(conn.blockId, conn.connectedAt);
    }
    collectedBlockIds.add(conn.blockId);
  }

  // Only blocks actually authored by targetUser
  const allAuthoredBlocks = store.blocks
    .filter((b) => {
      if (b.type === "Channel" || b.authorId !== targetUser.id) return false;
      if (origin === "local" || origin === "arena_bridged") {
        return b.origin === origin;
      }
      return true;
    })
    .sort((a, b) => {
      switch (sort) {
        case "alpha": {
          const aTitle = (a.title ?? "").toLowerCase();
          const bTitle = (b.title ?? "").toLowerCase();
          const cmp = aTitle < bTitle ? -1 : aTitle > bTitle ? 1 : 0;
          if (cmp !== 0) return cmp;
          return (
            b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
          );
        }
        case "connections": {
          const diff =
            (blockConnCounts.get(b.id) ?? 0) - (blockConnCounts.get(a.id) ?? 0);
          if (diff !== 0) return diff;
          return (
            b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
          );
        }
        case "newest":
          return (
            b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
          );
        case "oldest":
          return (
            a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
          );
        case "updated":
        default:
          return (
            b.updatedAt.localeCompare(a.updatedAt) ||
            b.createdAt.localeCompare(a.createdAt) ||
            a.id.localeCompare(b.id)
          );
      }
    })
    .map((b) => toBlockSummary(store, b));

  // Distinct external blocks collected into targetUser's channels
  const allCollectedBlocks = store.blocks
    .filter((b) => {
      if (
        b.type === "Channel" ||
        b.authorId === targetUser.id ||
        !collectedBlockIds.has(b.id)
      ) {
        return false;
      }
      if (origin === "local" || origin === "arena_bridged") {
        return b.origin === origin;
      }
      return true;
    })
    .sort((a, b) => {
      const aConnAt = collectedConnectedAt.get(a.id) ?? a.createdAt;
      const bConnAt = collectedConnectedAt.get(b.id) ?? b.createdAt;
      switch (sort) {
        case "alpha": {
          const aTitle = (a.title ?? "").toLowerCase();
          const bTitle = (b.title ?? "").toLowerCase();
          const cmp = aTitle < bTitle ? -1 : aTitle > bTitle ? 1 : 0;
          if (cmp !== 0) return cmp;
          return bConnAt.localeCompare(aConnAt) || a.id.localeCompare(b.id);
        }
        case "connections": {
          const diff =
            (blockConnCounts.get(b.id) ?? 0) - (blockConnCounts.get(a.id) ?? 0);
          if (diff !== 0) return diff;
          return bConnAt.localeCompare(aConnAt) || a.id.localeCompare(b.id);
        }
        case "newest":
          return bConnAt.localeCompare(aConnAt) || b.id.localeCompare(a.id);
        case "oldest":
          return aConnAt.localeCompare(bConnAt) || a.id.localeCompare(b.id);
        case "updated":
        default:
          return (
            b.updatedAt.localeCompare(a.updatedAt) ||
            bConnAt.localeCompare(aConnAt) ||
            a.id.localeCompare(b.id)
          );
      }
    })
    .map((b) => toBlockSummary(store, b));

  const isBlocksPaginated =
    options?.blocksPage !== undefined || options?.blocksPer !== undefined;
  const blocksPage = Math.max(1, options?.blocksPage ?? 1);
  const blocksPer = Math.min(200, Math.max(1, options?.blocksPer ?? 48));
  const start = (blocksPage - 1) * blocksPer;

  const pagedBlocks = isBlocksPaginated
    ? allAuthoredBlocks.slice(start, start + blocksPer)
    : allAuthoredBlocks;
  const pagedCollected = isBlocksPaginated
    ? allCollectedBlocks.slice(start, start + blocksPer)
    : allCollectedBlocks;

  let ownerSocialCounts: { following: number; followers: number } | null = null;
  if (targetUser.isLocalOwner) {
    const social = await listDemoSocialConnections({
      relation: "following",
      page: 1,
      per: 1,
    });
    if (social.hasSnapshot) {
      ownerSocialCounts = social.counts;
    }
  }

  return {
    user: {
      ...toUserSummary(targetUser),
      ...(targetUser.bio ? { bio: targetUser.bio } : {}),
      ...(ownerSocialCounts
        ? {
            followingCount: ownerSocialCounts.following,
            followerCount: ownerSocialCounts.followers,
          }
        : {}),
      createdAt: targetUser.createdAt,
    },
    channels,
    blocks: pagedBlocks,
    collectedBlocks: pagedCollected,
    ...(isBlocksPaginated ? { blocksPage, blocksPer } : {}),
    counts: {
      channels: channels.length,
      blocks: allAuthoredBlocks.length,
      collectedBlocks: allCollectedBlocks.length,
    },
  };
}

interface RawDemoDiscoveryCandidate extends DiscoveryRankCandidate {
  source: DiscoveryItemSource;
  localBlockId: string | null;
  discoveryItemId: string | null;
  arenaBlockId: number | null;
  type: BlockType;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  authorName: string | null;
  authorSlug: string | null;
  thumbPath: string | null;
  remoteThumbUrl: string | null;
  blurDataUrl: string | null;
  width: number | null;
  height: number | null;
  localFilePath: string | null;
  originalImageUrl: string | null;
  attachmentUrl: string | null;
  mimeType: string | null;
  embedHtml: string | null;
  fallbackMediaUrls: string[];
}

export async function getDemoDiscoveryFeed(options: {
  seed?: number;
  cursor?: number;
  limit?: number;
  scope?: DiscoveryScope;
  sort?: "ranked" | "recent";
  asOf?: number | null;
}): Promise<DiscoveryFeedResponse> {
  const store = await ensureDemoStoreLoaded();
  const seed =
    options.seed && Number.isFinite(options.seed) && options.seed > 0
      ? options.seed
      : generateDiscoverySeed();
  const cursor = Math.max(0, options.cursor ?? 0);
  const limit = Math.max(1, Math.min(48, options.limit ?? 24));
  const scope: DiscoveryScope =
    options.scope === "mine" || options.scope === "all"
      ? options.scope
      : "network";
  const sort: "ranked" | "recent" =
    options.sort === "recent" ? "recent" : "ranked";
  const asOfDate =
    typeof options.asOf === "number" && Number.isFinite(options.asOf)
      ? new Date(options.asOf)
      : undefined;
  const halfLifeDays = normalizeHalfLifeDays(
    store.preferences.discoveryHalfLifeDays
  );
  const minifluxIncluded = Boolean(store.preferences.minifluxEnabled);
  const connectedIdentity = getDemoConnectedIdentity();
  const mySlugs = new Set(
    [
      store.user.username.toLowerCase(),
      connectedIdentity.myArenaSlug?.toLowerCase() ?? "",
    ].filter(Boolean)
  );

  const candidates: RawDemoDiscoveryCandidate[] = [];

  for (const block of store.blocks) {
    if (block.type === "Channel") continue;
    const isMine = block.authorId === store.user.id;
    if (scope === "network" && isMine) continue;
    if (scope === "mine" && !isMine) continue;

    const author = resolveDemoUserById(store, block.authorId);
    const connectionsCount = store.connections.filter(
      (c) => c.blockId === block.id
    ).length;
    candidates.push({
      id: `vault:${block.id}`,
      source: "local_vault",
      localBlockId: block.id,
      discoveryItemId: null,
      arenaBlockId: block.arenaBlockId ?? null,
      type: block.type,
      title: block.title,
      descriptionMd: block.descriptionMd,
      contentMd: block.contentMd,
      sourceUrl: block.sourceUrl,
      authorName: block.authorFullName || author.fullName || author.username,
      authorSlug: block.authorUsername || author.username,
      thumbPath: block.thumbFilePath || block.localFilePath,
      remoteThumbUrl: null,
      blurDataUrl: block.blurDataUrl ?? null,
      width: block.width ?? null,
      height: block.height ?? null,
      localFilePath: block.localFilePath,
      originalImageUrl: null,
      attachmentUrl: null,
      mimeType: block.mimeType,
      embedHtml: block.embedHtml,
      fallbackMediaUrls: [],
      connectionsCount,
      publishedAt: new Date(block.createdAt),
      lastShownAt: block.discoveryLastShownAt
        ? new Date(block.discoveryLastShownAt)
        : null,
      seenCount: block.discoverySeenCount,
    });
  }

  if (scope !== "mine") {
    for (const item of store.discoveryItems) {
      if (item.source === "miniflux_rss" && !minifluxIncluded) continue;
      if (
        scope === "network" &&
        item.authorSlug &&
        mySlugs.has(item.authorSlug.trim().toLowerCase())
      ) {
        continue;
      }
      candidates.push({
        id: `ephemeral:${item.id}`,
        source: item.source,
        localBlockId: null,
        discoveryItemId: item.id,
        arenaBlockId: item.arenaBlockId,
        type: item.type,
        title: item.title,
        descriptionMd: item.descriptionMd,
        contentMd: item.contentMd,
        sourceUrl: item.sourceUrl,
        authorName: item.authorName,
        authorSlug: item.authorSlug,
        thumbPath: item.thumbPath,
        remoteThumbUrl: item.remoteThumbUrl,
        blurDataUrl: item.blurDataUrl ?? null,
        width: item.width ?? null,
        height: item.height ?? null,
        localFilePath: item.thumbPath || item.remoteThumbUrl,
        originalImageUrl: item.remoteThumbUrl,
        attachmentUrl: null,
        mimeType: null,
        embedHtml: null,
        fallbackMediaUrls: item.remoteThumbUrl ? [item.remoteThumbUrl] : [],
        connectionsCount: item.connectionsCount,
        publishedAt: new Date(item.publishedAt),
        lastShownAt: item.lastShownAt ? new Date(item.lastShownAt) : null,
        seenCount: item.seenCount,
      });
    }
  }

  const ranked = rankDiscoveryCandidates(candidates, {
    seed,
    halfLifeDays,
    now: asOfDate,
    sessionStartedAt: asOfDate ?? null,
    sort,
  });
  const page = paginateRankedCandidates(ranked, cursor, limit);

  const items: DiscoveryFeedItem[] = page.items.map((entry) => ({
    id: entry.item.id,
    source: entry.item.source,
    localBlockId: entry.item.localBlockId,
    discoveryItemId: entry.item.discoveryItemId,
    arenaBlockId: entry.item.arenaBlockId,
    type: entry.item.type,
    title: entry.item.title,
    descriptionMd: entry.item.descriptionMd,
    contentMd: entry.item.contentMd,
    sourceUrl: entry.item.sourceUrl,
    authorName: entry.item.authorName,
    authorSlug: entry.item.authorSlug,
    thumbPath: entry.item.thumbPath,
    remoteThumbUrl: entry.item.remoteThumbUrl,
    blurDataUrl: entry.item.blurDataUrl,
    width: entry.item.width,
    height: entry.item.height,
    localFilePath: entry.item.localFilePath,
    originalImageUrl: entry.item.originalImageUrl,
    attachmentUrl: entry.item.attachmentUrl,
    mimeType: entry.item.mimeType,
    embedHtml: entry.item.embedHtml,
    fallbackMediaUrls: entry.item.fallbackMediaUrls,
    connectionsCount: entry.item.connectionsCount,
    publishedAt:
      entry.item.publishedAt instanceof Date
        ? entry.item.publishedAt.toISOString()
        : String(entry.item.publishedAt),
    lastShownAt:
      entry.item.lastShownAt instanceof Date
        ? entry.item.lastShownAt.toISOString()
        : entry.item.lastShownAt
          ? String(entry.item.lastShownAt)
          : null,
    seenCount: entry.item.seenCount,
    score: Math.round(entry.score * 10000) / 10000,
  }));

  const sourceCounts = {
    localVault: 0,
    arenaCache: 0,
    minifluxRss: 0,
    localFolder: 0,
  };
  for (const c of candidates) {
    if (c.source === "local_vault") sourceCounts.localVault += 1;
    else if (c.source === "arena_view_cache") sourceCounts.arenaCache += 1;
    else if (c.source === "miniflux_rss") sourceCounts.minifluxRss += 1;
    else if (c.source === "local_folder") sourceCounts.localFolder += 1;
  }

  return {
    seed,
    cursor: page.cursor,
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
    totalPoolCount: page.totalPoolCount,
    halfLifeDays,
    minifluxIncluded,
    scope,
    sourceCounts,
    items,
  };
}

export async function promoteDemoDiscoveryItem(input: {
  discoveryItemId?: string;
  blockId?: string;
  channelIds: string[];
}): Promise<{ blockId: string; connectedChannelIds: string[] }> {
  const store = await ensureDemoStoreLoaded();
  let blockId = input.blockId ?? null;

  if (!blockId && input.discoveryItemId) {
    const discIdx = store.discoveryItems.findIndex(
      (d) => d.id === input.discoveryItemId
    );
    if (discIdx === -1) {
      throw new Error("Discovery item not found.");
    }
    const item = store.discoveryItems[discIdx];
    const imageRef = item.thumbPath || item.remoteThumbUrl || null;
    const created = await createDemoBlock({
      type: item.type,
      title: item.title,
      descriptionMd: item.descriptionMd,
      contentMd: item.contentMd,
      sourceUrl: item.sourceUrl,
      localFilePath: imageRef,
      thumbFilePath: item.remoteThumbUrl && item.thumbPath ? item.thumbPath : imageRef,
      blurDataUrl: item.blurDataUrl ?? null,
      mimeType: item.thumbPath?.endsWith(".svg") ? "image/svg+xml" : null,
      fileSizeBytes: item.thumbSizeBytes || null,
      width: item.width ?? null,
      height: item.height ?? null,
    });
    blockId = created.block.id;
    store.discoveryItems.splice(discIdx, 1);
    await persistDemoStore(store);
  }

  if (!blockId) {
    throw new Error("Either discoveryItemId or blockId is required.");
  }

  const connectedChannelIds: string[] = [];
  for (const channelId of input.channelIds) {
    try {
      await createDemoConnection({ channelId, blockId });
      connectedChannelIds.push(channelId);
    } catch {
      // Skip invalid channel IDs gracefully
    }
  }

  return { blockId, connectedChannelIds };
}

export async function getDemoDiscoveryCacheStats(): Promise<DiscoveryCacheStatsResponse> {
  const store = await ensureDemoStoreLoaded();
  const maxGb = store.preferences.discoveryCacheMaxGb ?? 5;
  const maxBytes = Math.round(maxGb * 1024 * 1024 * 1024);
  const countsBySource = {
    arena_view_cache: 0,
    miniflux_rss: 0,
    local_folder: 0,
  };
  let usedBytes = 0;

  for (const item of store.discoveryItems) {
    countsBySource[item.source] += 1;
    usedBytes += item.thumbSizeBytes || 0;
  }

  return {
    usedBytes,
    maxBytes,
    maxGb,
    percentUsed: maxBytes > 0 ? Math.min(100, (usedBytes / maxBytes) * 100) : 0,
    itemCount: store.discoveryItems.length,
    countsBySource,
    halfLifeDays: store.preferences.discoveryHalfLifeDays,
    minifluxEnabled: store.preferences.minifluxEnabled,
    minifluxEffectiveUrl: "http://127.0.0.1:8080",
    minifluxCustomUrl: null,
    minifluxHasUserApiKey: false,
    minifluxHasEnvApiKey: false,
    minifluxConfigured: false,
    minifluxLastSyncedAt: null,
  };
}

export async function clearDemoDiscoveryCache(): Promise<{
  clearedRows: number;
  clearedBytes: number;
}> {
  const store = await ensureDemoStoreLoaded();
  const clearedRows = store.discoveryItems.length;
  const clearedBytes = store.discoveryItems.reduce(
    (sum, item) => sum + (item.thumbSizeBytes || 0),
    0
  );
  store.discoveryItems = [];
  await persistDemoStore(store);
  return { clearedRows, clearedBytes };
}

export function getDemoDirectorySummary(): {
  baseDir: string;
  storePath: string;
} {
  return {
    baseDir: getDemoBaseDir(),
    storePath: getDemoStorePath(),
  };
}

/**
 * Idempotently upserts a synced Are.na channel and its blocks into the local demo store.
 * Attributes channels and blocks owned by other Are.na users to dedicated remote user records
 * (never `store.user.id`), preserves local edits where appropriate, and respects preview caps.
 */
export async function upsertDemoArenaChannelAndBlocks(input: {
  channel: BridgeRemoteChannelPreview;
  blocks: BridgeRemoteBlockPreview[];
  syncMode?: BridgeSyncMode;
  myArenaUserId?: number | null;
  myArenaSlug?: string | null;
}): Promise<{
  channel: ChannelSummary;
  blocksUpserted: number;
  connectionsUpserted: number;
  newConnectionsCount: number;
  updatedPositionsCount: number;
}> {
  const store = await ensureDemoStoreLoaded();
  const now = new Date();
  const nowIso = now.toISOString();

  // Manual mirror clears any prior Autopilot dismissal for this external channel
  if (
    typeof input.channel.arenaChannelId === "number" &&
    Array.isArray(store.dismissedFollowedArenaChannelIds) &&
    store.dismissedFollowedArenaChannelIds.includes(input.channel.arenaChannelId)
  ) {
    store.dismissedFollowedArenaChannelIds =
      store.dismissedFollowedArenaChannelIds.filter(
        (id) => id !== input.channel.arenaChannelId
      );
  }

  const { user: channelOwner } = upsertDemoRemoteUser(store, {
    arenaUserId: input.channel.ownerArenaUserId ?? null,
    slug: input.channel.ownerSlug,
    name: input.channel.ownerName,
    myArenaUserId: input.myArenaUserId,
    myArenaSlug: input.myArenaSlug,
  });
  const isExternalChannel = channelOwner.id !== store.user.id;
  const effectiveSyncMode: BridgeSyncMode = isExternalChannel
    ? "pull_mirror"
    : input.syncMode ?? "pull_mirror";

  let demoChannel = store.channels.find(
    (c) =>
      c.arenaChannelId === input.channel.arenaChannelId ||
      (input.channel.slug && c.arenaSlug === input.channel.slug)
  );

  const remoteUpdatedMs = input.channel.updatedAt
    ? Date.parse(input.channel.updatedAt)
    : 0;
  const syncedAtIso =
    Number.isFinite(remoteUpdatedMs) && remoteUpdatedMs > Date.now()
      ? new Date(remoteUpdatedMs).toISOString()
      : nowIso;

  const canonicalChannelTimes = resolveCanonicalChannelTimestamps({
    remoteCreatedAt: input.channel.createdAt ?? null,
    remoteUpdatedAt: input.channel.updatedAt ?? null,
    existingCreatedAt: demoChannel
      ? parseArenaTimestamp(demoChannel.createdAt)
      : null,
    existingUpdatedAt: demoChannel
      ? parseArenaTimestamp(demoChannel.updatedAt)
      : null,
    fallbackNow: now,
  });

  if (demoChannel) {
    demoChannel.ownerId = channelOwner.id;
    demoChannel.ownerUsername = channelOwner.username;
    demoChannel.ownerFullName = channelOwner.fullName;
    demoChannel.ownerArenaUserId =
      input.channel.ownerArenaUserId ?? demoChannel.ownerArenaUserId ?? null;
    demoChannel.title = input.channel.title;
    demoChannel.descriptionMd = input.channel.descriptionMd;
    demoChannel.visibility = input.channel.visibility;
    demoChannel.arenaChannelId = input.channel.arenaChannelId;
    demoChannel.arenaSlug = input.channel.slug;
    demoChannel.bridgeSyncMode = isExternalChannel
      ? "pull_mirror"
      : input.syncMode ?? demoChannel.bridgeSyncMode ?? "pull_mirror";
    demoChannel.positionOrderVersion = CANONICAL_POSITION_ORDER_VERSION;
    demoChannel.lastSyncedAt = syncedAtIso;
    demoChannel.localAddedAt = demoChannel.localAddedAt ?? nowIso;
    demoChannel.createdAt = canonicalChannelTimes.createdAt.toISOString();
    demoChannel.updatedAt = canonicalChannelTimes.updatedAt.toISOString();
  } else {
    if (store.channels.length >= DEMO_MAX_CHANNELS) {
      throw new Error(
        `Preview demo mode is capped at ${DEMO_MAX_CHANNELS} channels.`
      );
    }
    const baseSlug = slugifyTitle(input.channel.slug || input.channel.title);
    let candidateSlug = baseSlug;
    let suffix = 2;
    while (store.channels.some((c) => c.slug === candidateSlug)) {
      candidateSlug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    demoChannel = {
      id: randomUUID(),
      ownerId: channelOwner.id,
      ownerUsername: channelOwner.username,
      ownerFullName: channelOwner.fullName,
      ownerArenaUserId: input.channel.ownerArenaUserId ?? null,
      slug: candidateSlug,
      title: input.channel.title,
      descriptionMd: input.channel.descriptionMd,
      visibility: input.channel.visibility,
      arenaChannelId: input.channel.arenaChannelId,
      arenaSlug: input.channel.slug,
      bridgeSyncMode: effectiveSyncMode,
      positionOrderVersion: CANONICAL_POSITION_ORDER_VERSION,
      lastSyncedAt: syncedAtIso,
      localAddedAt: nowIso,
      createdAt: canonicalChannelTimes.createdAt.toISOString(),
      updatedAt: canonicalChannelTimes.updatedAt.toISOString(),
    };
    store.channels.unshift(demoChannel);
  }

  let blocksUpserted = 0;
  let connectionsUpserted = 0;
  let newConnectionsCount = 0;
  let updatedPositionsCount = 0;

  for (let idx = 0; idx < input.blocks.length; idx += 1) {
    const remote = input.blocks[idx];
    const { user: blockAuthor } = upsertDemoRemoteUser(store, {
      arenaUserId: remote.arenaAuthorId ?? null,
      slug: remote.authorSlug,
      name: remote.authorName,
      myArenaUserId: input.myArenaUserId,
      myArenaSlug: input.myArenaSlug,
      fallbackRemoteUser: isExternalChannel ? channelOwner : null,
    });

    let demoBlock = store.blocks.find(
      (b) => b.arenaBlockId === remote.arenaBlockId
    );

    const isAttachment = remote.type === "Attachment";
    const resolvedMime =
      remote.attachmentContentType || remote.imageContentType || null;
    const isAnimatedGif = Boolean(
      resolvedMime?.toLowerCase().includes("image/gif") ||
        /\.gif(?:$|\?|#)/i.test(remote.previewImageUrl ?? "") ||
        /\.gif(?:$|\?|#)/i.test(remote.attachmentUrl ?? "")
    );
    const fileRef = isAttachment
      ? (remote.attachmentUrl || remote.previewImageUrl || remote.thumbnailUrl || null)
      : (remote.previewImageUrl || remote.thumbnailUrl || null);
    const thumbRef = isAnimatedGif
      ? null
      : (remote.thumbnailUrl || remote.previewImageUrl || null);
    const canonicalBlockTimes = resolveCanonicalBlockTimestamps({
      remoteCreatedAt: remote.createdAt ?? null,
      remoteUpdatedAt: remote.updatedAt ?? null,
      existingCreatedAt: demoBlock
        ? parseArenaTimestamp(demoBlock.createdAt)
        : null,
      existingUpdatedAt: demoBlock
        ? parseArenaTimestamp(demoBlock.updatedAt)
        : null,
      fallbackNow: now,
    });

    if (demoBlock) {
      if (demoBlock.authorId === store.user.id && blockAuthor.id !== store.user.id) {
        demoBlock.authorId = blockAuthor.id;
      }
      demoBlock.type = remote.type;
      demoBlock.authorUsername =
        blockAuthor.username || remote.authorSlug || demoBlock.authorUsername;
      demoBlock.authorFullName =
        blockAuthor.fullName || remote.authorName || demoBlock.authorFullName;
      demoBlock.arenaAuthorId =
        remote.arenaAuthorId ?? demoBlock.arenaAuthorId ?? null;
      demoBlock.title = remote.title ?? demoBlock.title;
      demoBlock.descriptionMd = remote.descriptionMd ?? demoBlock.descriptionMd;
      demoBlock.contentMd = remote.contentMd ?? demoBlock.contentMd;
      demoBlock.sourceUrl = remote.sourceUrl ?? demoBlock.sourceUrl;
      demoBlock.embedHtml = remote.embedHtml ?? demoBlock.embedHtml;
      demoBlock.localFilePath =
        (isAttachment && remote.attachmentUrl) || isAnimatedGif
          ? (fileRef || demoBlock.localFilePath)
          : (demoBlock.localFilePath || fileRef);
      demoBlock.thumbFilePath = isAnimatedGif
        ? null
        : (demoBlock.thumbFilePath || thumbRef);
      demoBlock.smallImageUrl = remote.smallImageUrl ?? demoBlock.smallImageUrl ?? null;
      demoBlock.squareImageUrl = remote.squareImageUrl ?? demoBlock.squareImageUrl ?? null;
      demoBlock.mimeType = resolvedMime ?? demoBlock.mimeType;
      demoBlock.fileSizeBytes =
        remote.attachmentFileSize ?? demoBlock.fileSizeBytes;
      demoBlock.arenaSourceUrl = remote.arenaUrl;
      demoBlock.syncState = "synced";
      demoBlock.repairVersion = 2;
      demoBlock.localAddedAt = demoBlock.localAddedAt ?? nowIso;
      demoBlock.createdAt = canonicalBlockTimes.createdAt.toISOString();
      demoBlock.updatedAt = canonicalBlockTimes.updatedAt.toISOString();
    } else {
      if (store.blocks.length >= DEMO_MAX_BLOCKS) {
        break;
      }
      demoBlock = {
        id: randomUUID(),
        authorId: blockAuthor.id,
        authorUsername: blockAuthor.username,
        authorFullName: blockAuthor.fullName,
        arenaAuthorId: remote.arenaAuthorId ?? null,
        type: remote.type,
        origin: "arena_bridged",
        title: remote.title,
        descriptionMd: remote.descriptionMd,
        contentMd: remote.contentMd,
        sourceUrl: remote.sourceUrl,
        embedHtml: remote.embedHtml,
        altText: remote.title,
        localFilePath: fileRef,
        thumbFilePath: thumbRef,
        smallImageUrl: remote.smallImageUrl ?? null,
        squareImageUrl: remote.squareImageUrl ?? null,
        mimeType: resolvedMime,
        fileSizeBytes: remote.attachmentFileSize,
        width: null,
        height: null,
        linkedChannelId: null,
        arenaBlockId: remote.arenaBlockId,
        arenaSourceUrl: remote.arenaUrl,
        syncState: "synced",
        repairVersion: 2,
        discoveryLastShownAt: null,
        discoverySeenCount: 0,
        localAddedAt: nowIso,
        createdAt: canonicalBlockTimes.createdAt.toISOString(),
        updatedAt: canonicalBlockTimes.updatedAt.toISOString(),
      };
      store.blocks.unshift(demoBlock);
    }
    blocksUpserted += 1;

    const existingConn = store.connections.find(
      (c) => c.channelId === demoChannel.id && c.blockId === demoBlock.id
    );
    const parsedRemoteConnectedAt = parseArenaTimestamp(
      remote.connectedAt ?? null
    );
    const canonicalConnAt = resolveCanonicalConnectionTime({
      remoteConnectedAt: parsedRemoteConnectedAt,
      remoteBlockCreatedAt: remote.createdAt ?? null,
      remoteBlockUpdatedAt: remote.updatedAt ?? null,
      existingConnectedAt: existingConn
        ? parseArenaTimestamp(existingConn.connectedAt)
        : null,
      fallbackNow: now,
    });

    const mappedPosition = mapArenaPositionToLocalPosition(
      remote.position,
      idx + 1
    );
    const mappedPinned = Boolean(remote.pinned);

    if (!existingConn) {
      store.connections.push({
        id: randomUUID(),
        channelId: demoChannel.id,
        blockId: demoBlock.id,
        connectedById: channelOwner.id,
        position: mappedPosition,
        isPinned: mappedPinned,
        localAddedAt: nowIso,
        connectedAt: canonicalConnAt.toISOString(),
      });
      connectionsUpserted += 1;
      newConnectionsCount += 1;
    } else {
      if (
        existingConn.position !== mappedPosition ||
        existingConn.isPinned !== mappedPinned
      ) {
        existingConn.position = mappedPosition;
        existingConn.isPinned = mappedPinned;
        updatedPositionsCount += 1;
      }
      existingConn.localAddedAt = existingConn.localAddedAt ?? existingConn.connectedAt;
      if (parsedRemoteConnectedAt) {
        existingConn.connectedAt = parsedRemoteConnectedAt.toISOString();
      }
    }
  }

  await persistDemoStore(store);

  return {
    channel: toChannelSummary(store, demoChannel, false),
    blocksUpserted,
    connectionsUpserted,
    newConnectionsCount,
    updatedPositionsCount,
  };
}

/**
 * Idempotently ensures demo store synced channels, blocks, and connections
 * have `localAddedAt` initialized without mutating canonical Are.na chronology.
 */
export async function repairDemoSyncedTimestamps(): Promise<{
  repaired: number;
}> {
  const store = await ensureDemoStoreLoaded();
  let repaired = 0;

  for (const ch of store.channels) {
    if (!ch.localAddedAt) {
      ch.localAddedAt = ch.lastSyncedAt || ch.createdAt;
      repaired += 1;
    }
  }
  for (const b of store.blocks) {
    if (!b.localAddedAt) {
      b.localAddedAt = b.createdAt;
      repaired += 1;
    }
  }
  for (const c of store.connections) {
    if (!c.localAddedAt) {
      c.localAddedAt = c.connectedAt;
      repaired += 1;
    }
  }

  if (repaired > 0) {
    await persistDemoStore(store);
  }
  return { repaired };
}

/**
 * Returns existing synced Are.na channel watermarks in the demo store keyed by
 * `arenaChannelId` so incremental syncs skip unchanged channels with zero API draws.
 */
export async function getDemoChannelSyncMap(): Promise<
  Map<
    number,
    {
      id: string;
      ownerId: string;
      arenaSlug: string | null;
      bridgeSyncMode: BridgeSyncMode;
      lastSyncedAt: string | null;
      blockCount: number;
      needsTimestampRepair: boolean;
      needsPositionRepair: boolean;
    }
  >
> {
  const store = await ensureDemoStoreLoaded();
  const map = new Map<
    number,
    {
      id: string;
      ownerId: string;
      arenaSlug: string | null;
      bridgeSyncMode: BridgeSyncMode;
      lastSyncedAt: string | null;
      blockCount: number;
      needsTimestampRepair: boolean;
      needsPositionRepair: boolean;
    }
  >();
  for (const ch of store.channels) {
    if (typeof ch.arenaChannelId === "number") {
      const channelConns = store.connections.filter((c) => c.channelId === ch.id);
      const needsTimestampRepair = Boolean(
        ch.lastSyncedAt &&
          channelConns.some((c) =>
            isLikelySyncStampedTimestamp(c.connectedAt, ch.lastSyncedAt)
          )
      );
      const needsPositionRepair =
        (ch.positionOrderVersion ?? 1) < CANONICAL_POSITION_ORDER_VERSION;
      map.set(ch.arenaChannelId, {
        id: ch.id,
        ownerId: ch.ownerId,
        arenaSlug: ch.arenaSlug ?? null,
        bridgeSyncMode: ch.bridgeSyncMode ?? "none",
        lastSyncedAt: ch.lastSyncedAt ?? null,
        blockCount: channelConns.length,
        needsTimestampRepair,
        needsPositionRepair,
      });
    }
  }
  return map;
}

/**
 * Connects an already-synced demo Are.na block into target local channels with
 * zero upstream Are.na API calls. Returns `null` if the block is not yet in the store.
 */
export async function connectExistingDemoArenaBlock(
  arenaBlockId: number,
  channelIds: string[]
): Promise<{ block: BlockSummary; connectedChannelIds: string[] } | null> {
  const store = await ensureDemoStoreLoaded();
  const demoBlock = store.blocks.find((b) => b.arenaBlockId === arenaBlockId);
  if (!demoBlock) return null;

  const nowIso = new Date().toISOString();
  const connectedChannelIds: string[] = [];
  for (const channelId of channelIds) {
    const ch = store.channels.find((c) => c.id === channelId);
    if (!ch || ch.ownerId !== store.user.id) continue;
    const existingConn = store.connections.find(
      (c) => c.channelId === ch.id && c.blockId === demoBlock.id
    );
    if (!existingConn) {
      const minPos = store.connections
        .filter((c) => c.channelId === ch.id)
        .reduce((acc, c) => Math.min(acc, c.position), 0);
      store.connections.push({
        id: randomUUID(),
        channelId: ch.id,
        blockId: demoBlock.id,
        connectedById: store.user.id,
        position: minPos - 1,
        isPinned: false,
        connectedAt: nowIso,
      });
    }
    ch.updatedAt = nowIso;
    connectedChannelIds.push(ch.id);
  }

  await persistDemoStore(store);
  return {
    block: toBlockSummary(store, demoBlock),
    connectedChannelIds,
  };
}

function demoBlockToRemotePreview(
  block: DemoBlockRecord,
  position: number | null = null,
  pinned = false
): BridgeRemoteBlockPreview {
  const arenaBlockId = block.arenaBlockId ?? 0;
  const blockType = block.type === "Channel" ? "Link" : block.type;
  const authorSlug = block.authorUsername || "are.na";
  return {
    arenaBlockId,
    type: blockType,
    rawArenaType: blockType,
    title: block.title,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    sourceUrl: block.sourceUrl,
    thumbnailUrl: block.thumbFilePath || block.localFilePath,
    previewImageUrl: block.localFilePath || block.thumbFilePath,
    imageContentType: block.type === "Image" ? block.mimeType : null,
    attachmentUrl: block.type === "Attachment" ? block.localFilePath : null,
    attachmentFilename:
      block.type === "Attachment" ? block.title || block.localFilePath : null,
    attachmentContentType: block.mimeType,
    attachmentFileSize: block.fileSizeBytes,
    embedHtml: block.embedHtml,
    authorName: block.authorFullName || authorSlug,
    authorSlug,
    arenaAuthorId: block.arenaAuthorId ?? null,
    arenaUrl: block.arenaSourceUrl || `https://www.are.na/block/${arenaBlockId}`,
    state: "Available",
    position,
    pinned,
    updatedAt: block.updatedAt,
  };
}

/**
 * Local-first Are.na Hub inspector for preview demo mode. Returns a complete
 * `BridgeInspectResponse` with `servedFromLocalCache: true` whenever the
 * requested Are.na channel or block is already synced in the local vault.
 */
export async function inspectDemoLocalArenaTarget(params: {
  kind: "channel" | "block" | "numeric";
  slug?: string;
  id?: number;
  query: string;
  page: number;
  per: number;
  writeEnabled: boolean;
}): Promise<BridgeInspectResponse | null> {
  const store = await ensureDemoStoreLoaded();

  const matchBlock = (arenaId: number): BridgeInspectResponse | null => {
    const block = store.blocks.find((b) => b.arenaBlockId === arenaId);
    if (!block) return null;
    const blockConns = store.connections.filter((c) => c.blockId === block.id);
    const remoteConnections = blockConns
      .map((conn) => store.channels.find((ch) => ch.id === conn.channelId))
      .filter((ch): ch is DemoChannelRecord => Boolean(ch && ch.arenaChannelId))
      .map((ch) => {
        const ownerSlug = ch.ownerUsername || "are.na";
        return {
          id: ch.arenaChannelId!,
          slug: ch.arenaSlug || ch.slug,
          title: ch.title,
          visibility: ch.visibility,
          ownerUsername: ownerSlug,
          url: `https://www.are.na/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(ch.arenaSlug || ch.slug)}`,
        };
      });

    return {
      kind: "block",
      query: params.query,
      writeEnabled: params.writeEnabled,
      servedFromLocalCache: true,
      localLastSyncedAt: block.updatedAt,
      channel: null,
      blocks: [demoBlockToRemotePreview(block)],
      channels: [],
      remoteConnections,
    };
  };

  const matchChannel = (
    predicate: (ch: DemoChannelRecord) => boolean
  ): BridgeInspectResponse | null => {
    const ch = store.channels.find(
      (c) => typeof c.arenaChannelId === "number" && predicate(c)
    );
    if (!ch || typeof ch.arenaChannelId !== "number") return null;

    const chConns = store.connections
      .filter((c) => c.channelId === ch.id)
      .sort((a, b) => a.position - b.position);
    const allBlocks: BridgeRemoteBlockPreview[] = [];
    for (const conn of chConns) {
      const b = store.blocks.find((blk) => blk.id === conn.blockId);
      if (b && typeof b.arenaBlockId === "number") {
        allBlocks.push(demoBlockToRemotePreview(b, conn.position, conn.isPinned));
      }
    }

    const totalCount = allBlocks.length;
    const offset = (params.page - 1) * params.per;
    const paged = allBlocks.slice(offset, offset + params.per);
    const slug = ch.arenaSlug || ch.slug;

    const ownerSlug = ch.ownerUsername || "are.na";
    const preview: BridgeRemoteChannelPreview = {
      arenaChannelId: ch.arenaChannelId,
      slug,
      title: ch.title,
      descriptionMd: ch.descriptionMd,
      visibility: ch.visibility,
      ownerName: ch.ownerFullName || ownerSlug,
      ownerSlug,
      ownerArenaUserId: ch.ownerArenaUserId ?? null,
      blockCount: totalCount,
      totalContents: totalCount,
      arenaUrl: `https://www.are.na/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(slug)}`,
      updatedAt: ch.updatedAt,
    };

    return {
      kind: "channel",
      query: params.query,
      writeEnabled: params.writeEnabled,
      servedFromLocalCache: true,
      localLastSyncedAt: ch.lastSyncedAt ?? ch.updatedAt,
      channel: preview,
      blocks: paged,
      channels: [],
      meta: {
        page: params.page,
        per: params.per,
        totalCount,
        hasMorePages: offset + params.per < totalCount,
      },
    };
  };

  if (params.kind === "block" && typeof params.id === "number") {
    return matchBlock(params.id);
  }
  if (params.kind === "channel" && params.slug) {
    const target = params.slug.toLowerCase();
    return matchChannel(
      (ch) =>
        (ch.arenaSlug ?? "").toLowerCase() === target ||
        ch.slug.toLowerCase() === target
    );
  }
  if (params.kind === "numeric" && typeof params.id === "number") {
    return (
      matchBlock(params.id) ??
      matchChannel((ch) => ch.arenaChannelId === params.id)
    );
  }
  return null;
}

/**
 * Caches live Are.na blocks into the demo discovery pool (idempotent by arenaBlockId,
 * bounded to 120 ephemeral items to keep preview lightweight).
 */
export async function cacheDemoDiscoveryBlocks(
  blocks: BridgeRemoteBlockPreview[]
): Promise<number> {
  if (blocks.length === 0) return 0;
  const store = await ensureDemoStoreLoaded();
  let added = 0;

  for (const remote of blocks) {
    if (!remote.arenaBlockId) continue;
    const alreadyInVault = store.blocks.some(
      (b) => b.arenaBlockId === remote.arenaBlockId
    );
    if (alreadyInVault) continue;

    const existing = store.discoveryItems.find(
      (d) => d.arenaBlockId === remote.arenaBlockId
    );
    if (existing) {
      existing.title = remote.title ?? existing.title;
      existing.descriptionMd = remote.descriptionMd ?? existing.descriptionMd;
      existing.contentMd = remote.contentMd ?? existing.contentMd;
      existing.remoteThumbUrl =
        remote.previewImageUrl || remote.thumbnailUrl || existing.remoteThumbUrl;
      existing.sourceUrl = remote.sourceUrl || remote.arenaUrl || existing.sourceUrl;
      continue;
    }

    store.discoveryItems.unshift({
      id: randomUUID(),
      source: "arena_view_cache",
      arenaBlockId: remote.arenaBlockId,
      type: remote.type,
      title: remote.title,
      descriptionMd: remote.descriptionMd,
      contentMd: remote.contentMd,
      sourceUrl: remote.sourceUrl || remote.arenaUrl,
      authorName: remote.authorName || null,
      authorSlug: remote.authorSlug || null,
      thumbPath: null,
      remoteThumbUrl: remote.previewImageUrl || remote.thumbnailUrl || null,
      thumbSizeBytes: 0,
      connectionsCount: 1,
      publishedAt: remote.updatedAt || new Date().toISOString(),
      lastShownAt: null,
      seenCount: 0,
    });
    added += 1;
  }

  if (store.discoveryItems.length > 120) {
    store.discoveryItems = store.discoveryItems.slice(0, 120);
  }

  await persistDemoStore(store);
  return added;
}

/**
 * Connects a single remote Are.na block preview into one or more local demo channels.
 * Preserves the real remote Are.na author under `remoteUsers`.
 */
export async function connectDemoBridgedBlock(input: {
  block: BridgeRemoteBlockPreview;
  channelIds: string[];
  myArenaUserId?: number | null;
  myArenaSlug?: string | null;
}): Promise<{ block: BlockSummary; connectedChannelIds: string[] }> {
  const store = await ensureDemoStoreLoaded();
  const nowIso = new Date().toISOString();

  const { user: blockAuthor } = upsertDemoRemoteUser(store, {
    arenaUserId: input.block.arenaAuthorId ?? null,
    slug: input.block.authorSlug,
    name: input.block.authorName,
    myArenaUserId: input.myArenaUserId,
    myArenaSlug: input.myArenaSlug,
  });

  let demoBlock = store.blocks.find(
    (b) => b.arenaBlockId === input.block.arenaBlockId
  );

  if (!demoBlock) {
    if (store.blocks.length >= DEMO_MAX_BLOCKS) {
      throw new Error(
        `Preview demo mode is capped at ${DEMO_MAX_BLOCKS} blocks.`
      );
    }
    const fileRef =
      input.block.previewImageUrl || input.block.thumbnailUrl || null;
    const thumbRef =
      input.block.thumbnailUrl || input.block.previewImageUrl || null;

    const canonicalBlockTimes = resolveCanonicalBlockTimestamps({
      remoteCreatedAt: input.block.createdAt ?? null,
      remoteUpdatedAt: input.block.updatedAt ?? null,
    });

    demoBlock = {
      id: randomUUID(),
      authorId: blockAuthor.id,
      authorUsername: blockAuthor.username,
      authorFullName: blockAuthor.fullName,
      arenaAuthorId: input.block.arenaAuthorId ?? null,
      type: input.block.type,
      origin: "arena_bridged",
      title: input.block.title,
      descriptionMd: input.block.descriptionMd,
      contentMd: input.block.contentMd,
      sourceUrl: input.block.sourceUrl,
      embedHtml: input.block.embedHtml,
      altText: input.block.title,
      localFilePath: fileRef,
      thumbFilePath: thumbRef,
      smallImageUrl: input.block.smallImageUrl ?? null,
      squareImageUrl: input.block.squareImageUrl ?? null,
      mimeType: input.block.attachmentContentType,
      fileSizeBytes: input.block.attachmentFileSize,
      width: null,
      height: null,
      linkedChannelId: null,
      arenaBlockId: input.block.arenaBlockId,
      arenaSourceUrl: input.block.arenaUrl,
      syncState: "synced",
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      localAddedAt: nowIso,
      createdAt: canonicalBlockTimes.createdAt.toISOString(),
      updatedAt: canonicalBlockTimes.updatedAt.toISOString(),
    };
    store.blocks.unshift(demoBlock);
    await persistDemoStore(store);
  } else if (
    demoBlock.authorId === store.user.id &&
    blockAuthor.id !== store.user.id
  ) {
    demoBlock.authorId = blockAuthor.id;
    demoBlock.authorUsername = blockAuthor.username;
    demoBlock.authorFullName = blockAuthor.fullName;
    demoBlock.arenaAuthorId =
      input.block.arenaAuthorId ?? demoBlock.arenaAuthorId ?? null;
    await persistDemoStore(store);
  }

  const connectedChannelIds: string[] = [];
  for (const channelId of input.channelIds) {
    const ch = store.channels.find((c) => c.id === channelId);
    if (!ch || ch.ownerId !== store.user.id) continue;
    try {
      await createDemoConnection({ channelId, blockId: demoBlock.id });
      connectedChannelIds.push(channelId);
    } catch {
      // Skip invalid channels
    }
  }

  const refreshedStore = await ensureDemoStoreLoaded();
  const finalBlock =
    refreshedStore.blocks.find((b) => b.id === demoBlock.id) ?? demoBlock;
  return {
    block: toBlockSummary(refreshedStore, finalBlock),
    connectedChannelIds,
  };
}

export async function getDemoSyncStatsAndChannels(): Promise<{
  stats: {
    totalChannels: number;
    pullMirrorChannels: number;
    bidirectionalChannels: number;
    syncedBlocks: number;
    ownedSyncedBlocks: number;
    externalSyncedBlocks: number;
    followedNetworkChannels: number;
    pendingPushCount: number;
    archivedLocalOnlyCount: number;
    conflictCount: number;
    verifiedMediaCount: number;
  };
  channels: ChannelSummary[];
  followedChannels: ChannelSummary[];
  mirroredGroups: MirroredGroupSummary[];
}> {
  const store = await ensureDemoStoreLoaded();
  const ownedChannelRecords = store.channels.filter(
    (c) => c.ownerId === store.user.id
  );
  const followedChannelRecords = store.channels.filter(
    (c) => c.ownerId !== store.user.id && Boolean(c.arenaChannelId)
  );

  const channels = ownedChannelRecords
    .map((c) => toChannelSummary(store, c, false))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const followedChannels = followedChannelRecords
    .map((c) => toChannelSummary(store, c, false))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const existingChannelIds = new Set(store.channels.map((c) => c.id));
  const mirroredGroups: MirroredGroupSummary[] = (store.mirroredGroups ?? [])
    .map((g) => ({
      id: g.id,
      arenaGroupId: g.arenaGroupId,
      slug: g.slug,
      name: g.name,
      descriptionMd: g.descriptionMd,
      avatarPath: g.avatarPath,
      ownerSlug: g.ownerSlug,
      ownerName: g.ownerName,
      memberCount: g.memberCount,
      channelCount: Math.max(g.channelCount, g.channelIds.length),
      mirroredChannelCount: g.channelIds.filter((cid) =>
        existingChannelIds.has(cid)
      ).length,
      bridgeSyncMode: g.bridgeSyncMode,
      lastSyncedAt: g.lastSyncedAt,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  let pullMirrorChannels = 0;
  let bidirectionalChannels = 0;
  for (const c of ownedChannelRecords) {
    if (c.bridgeSyncMode === "pull_mirror") pullMirrorChannels += 1;
    if (c.bridgeSyncMode === "bidirectional") bidirectionalChannels += 1;
  }

  const ownedSyncedChannelIds = new Set(
    ownedChannelRecords
      .filter((c) => c.bridgeSyncMode !== "none")
      .map((c) => c.id)
  );
  const blockIdsInOwnedSyncedChannels = new Set(
    store.connections
      .filter((conn) => ownedSyncedChannelIds.has(conn.channelId))
      .map((conn) => conn.blockId)
  );

  const allSyncedBlocks = store.blocks.filter(
    (b) =>
      b.type !== "Channel" &&
      (b.origin === "arena_bridged" || Boolean(b.arenaBlockId))
  );
  const ownedSyncedBlocks = allSyncedBlocks.filter(
    (b) =>
      b.authorId === store.user.id &&
      b.syncState !== "archived_local_only" &&
      blockIdsInOwnedSyncedChannels.has(b.id)
  ).length;
  const externalSyncedBlocks = allSyncedBlocks.filter(
    (b) => b.authorId !== store.user.id
  ).length;

  return {
    stats: {
      totalChannels: ownedChannelRecords.length,
      pullMirrorChannels,
      bidirectionalChannels,
      syncedBlocks: allSyncedBlocks.length,
      ownedSyncedBlocks,
      externalSyncedBlocks,
      followedNetworkChannels: followedChannels.length,
      pendingPushCount: 0,
      archivedLocalOnlyCount: 0,
      conflictCount: 0,
      verifiedMediaCount: store.blocks.filter((b) => Boolean(b.localFilePath)).length,
    },
    channels,
    followedChannels,
    mirroredGroups,
  };
}

export async function updateDemoFollowedChannelMirror(
  channelId: string,
  paused: boolean
): Promise<ChannelSummary | null> {
  const store = await ensureDemoStoreLoaded();
  const target = store.channels.find(
    (c) =>
      c.id === channelId &&
      c.ownerId !== store.user.id &&
      Boolean(c.arenaChannelId)
  );
  if (!target) return null;

  target.bridgeSyncMode = paused ? "none" : "pull_mirror";
  target.updatedAt = new Date().toISOString();
  await persistDemoStore(store);
  return toChannelSummary(store, target, false);
}

export async function isDemoFollowedChannelDismissed(
  arenaChannelId: number
): Promise<boolean> {
  const store = await ensureDemoStoreLoaded();
  return Boolean(
    store.dismissedFollowedArenaChannelIds?.includes(arenaChannelId)
  );
}

export async function removeDemoFollowedChannelMirror(
  channelId: string
): Promise<{
  removed: boolean;
  removedChannelId?: string;
  removedChannelSlug?: string;
  removedChannelTitle?: string;
  removedOrphanBlocks: number;
  preservedCollectedBlocks: number;
  removedMediaFiles: number;
  freedBytes: number;
  backgroundMediaCleanup: boolean;
  queuedMediaFiles: number;
}> {
  const store = await ensureDemoStoreLoaded();
  const idx = store.channels.findIndex(
    (c) =>
      c.id === channelId &&
      c.ownerId !== store.user.id &&
      Boolean(c.arenaChannelId)
  );
  if (idx === -1) {
    return {
      removed: false,
      removedOrphanBlocks: 0,
      preservedCollectedBlocks: 0,
      removedMediaFiles: 0,
      freedBytes: 0,
      backgroundMediaCleanup: false,
      queuedMediaFiles: 0,
    };
  }

  const [removedChannel] = store.channels.splice(idx, 1);
  if (typeof removedChannel.arenaChannelId === "number") {
    const existing = store.dismissedFollowedArenaChannelIds ?? [];
    if (!existing.includes(removedChannel.arenaChannelId)) {
      store.dismissedFollowedArenaChannelIds = [
        ...existing,
        removedChannel.arenaChannelId,
      ];
    }
  }
  const candidateBlockIds = new Set<string>();
  const keptConnections = [];
  for (const conn of store.connections) {
    if (conn.channelId === removedChannel.id) {
      candidateBlockIds.add(conn.blockId);
    } else {
      keptConnections.push(conn);
    }
  }
  store.connections = keptConnections;

  let removedOrphanBlocks = 0;
  let preservedCollectedBlocks = 0;
  const candidateMediaPaths: Array<string | null | undefined> = [];

  if (candidateBlockIds.size > 0) {
    const stillConnected = new Set<string>();
    for (const conn of store.connections) {
      if (candidateBlockIds.has(conn.blockId)) {
        stillConnected.add(conn.blockId);
      }
    }

    const orphanIdsToDelete = new Set<string>();
    for (const blockId of candidateBlockIds) {
      const block = store.blocks.find((b) => b.id === blockId);
      if (!block) continue;
      if (
        !stillConnected.has(blockId) &&
        block.authorId !== store.user.id &&
        block.origin === "arena_bridged"
      ) {
        orphanIdsToDelete.add(blockId);
        candidateMediaPaths.push(block.localFilePath, block.thumbFilePath);
      } else {
        preservedCollectedBlocks += 1;
      }
    }

    if (orphanIdsToDelete.size > 0) {
      store.blocks = store.blocks.filter((b) => !orphanIdsToDelete.has(b.id));
      store.comments = store.comments.filter(
        (c) => !orphanIdsToDelete.has(c.blockId)
      );
      removedOrphanBlocks = orphanIdsToDelete.size;
    }
  }

  const stillReferencedPaths = new Set<string>();
  for (const block of store.blocks) {
    if (block.localFilePath) {
      stillReferencedPaths.add(block.localFilePath.replace(/\\/g, "/").replace(/^\/+/, ""));
    }
    if (block.thumbFilePath) {
      stillReferencedPaths.add(block.thumbFilePath.replace(/\\/g, "/").replace(/^\/+/, ""));
    }
  }
  if (store.user.avatarPath) {
    stillReferencedPaths.add(store.user.avatarPath.replace(/\\/g, "/").replace(/^\/+/, ""));
  }
  for (const remoteUser of store.remoteUsers ?? []) {
    if (remoteUser.avatarPath) {
      stillReferencedPaths.add(remoteUser.avatarPath.replace(/\\/g, "/").replace(/^\/+/, ""));
    }
  }

  const { removedFiles: removedMediaFiles, freedBytes } =
    candidateMediaPaths.length > 0
      ? await reclaimUnreferencedMediaFiles({
          candidatePaths: candidateMediaPaths,
          stillReferencedPaths,
        })
      : { removedFiles: 0, freedBytes: 0 };

  await persistDemoStore(store);
  return {
    removed: true,
    removedChannelId: removedChannel.id,
    removedChannelSlug: removedChannel.slug,
    removedChannelTitle: removedChannel.title,
    removedOrphanBlocks,
    preservedCollectedBlocks,
    removedMediaFiles,
    freedBytes,
    backgroundMediaCleanup: false,
    queuedMediaFiles: 0,
  };
}

/**
 * Idempotently repairs misclassified demo-store blocks (e.g. Link/Media saved
 * as Text, placeholder bookmark descriptions, or missing allowlisted embeds).
 */
export async function repairDemoBlocks(): Promise<{
  scanned: number;
  fixed: number;
}> {
  const store = await ensureDemoStoreLoaded();
  let fixed = 0;
  let dirty = false;

  for (const block of store.blocks) {
    if ((block.repairVersion ?? 0) >= 2 && block.type !== "Text") {
      continue;
    }
    const classified = inferCanonicalBlockClassification({
      type: block.type,
      title: block.title,
      sourceUrl: block.sourceUrl,
      embedHtml: block.embedHtml,
      mimeType: block.mimeType,
      localFilePath: block.localFilePath,
      thumbFilePath: block.thumbFilePath,
      contentMd: block.contentMd,
      descriptionMd: block.descriptionMd,
      linkedChannelId: block.linkedChannelId,
    });

    const clearStaticGifThumb =
      (block.mimeType?.toLowerCase() === "image/gif" ||
        /\.gif(?:$|\?|#)/i.test(block.localFilePath ?? "")) &&
      Boolean(block.thumbFilePath) &&
      /\.webp(?:$|\?|#)/i.test(block.thumbFilePath ?? "");

    const changed =
      classified.type !== block.type ||
      classified.sourceUrl !== block.sourceUrl ||
      classified.embedHtml !== block.embedHtml ||
      classified.descriptionMd !== block.descriptionMd ||
      classified.contentMd !== block.contentMd ||
      clearStaticGifThumb;

    if (changed) {
      block.type = classified.type;
      block.sourceUrl = classified.sourceUrl;
      block.embedHtml = classified.embedHtml;
      block.descriptionMd = classified.descriptionMd;
      block.contentMd = classified.contentMd;
      if (clearStaticGifThumb) {
        block.thumbFilePath = null;
      }
      fixed += 1;
      dirty = true;
    }
    if ((block.repairVersion ?? 0) < 2) {
      block.repairVersion = 2;
      dirty = true;
    }
  }

  if (dirty) {
    await persistDemoStore(store);
  }
  return { scanned: store.blocks.length, fixed };
}

export interface DemoVaultBackfillResult {
  blocksLqipBackfilled: number;
  discoveryLqipBackfilled: number;
  blocksDeterministicallyRepaired: number;
  blocksRepairScanned: number;
}

/**
 * Demo Mode parity for the production vault upgrade backfill:
 * generates missing 24px WebP LQIP blur previews locally from existing media files
 * on disk (zero network fetches) and runs deterministic block repair.
 */
export async function backfillDemoVaultMedia(): Promise<DemoVaultBackfillResult> {
  const store = await ensureDemoStoreLoaded();
  let blocksLqipBackfilled = 0;
  let discoveryLqipBackfilled = 0;
  let dirty = false;

  const isLocalPath = (value: string | null | undefined): value is string =>
    Boolean(value && value.trim() && !/^https?:\/\//i.test(value.trim()));

  for (const block of store.blocks) {
    if (block.blurDataUrl) continue;
    const candidatePath = isLocalPath(block.thumbFilePath)
      ? block.thumbFilePath
      : isLocalPath(block.localFilePath)
        ? block.localFilePath
        : null;
    if (!candidatePath) continue;
    const blur = await generateBlurDataUrlFromMediaPath(candidatePath);
    if (blur) {
      block.blurDataUrl = blur;
      blocksLqipBackfilled += 1;
      dirty = true;
    }
  }

  for (const item of store.discoveryItems) {
    if (item.blurDataUrl) continue;
    if (!isLocalPath(item.thumbPath)) continue;
    const blur = await generateBlurDataUrlFromMediaPath(item.thumbPath);
    if (blur) {
      item.blurDataUrl = blur;
      discoveryLqipBackfilled += 1;
      dirty = true;
    }
  }

  if (dirty) {
    await persistDemoStore(store);
  }

  const repaired = await repairDemoBlocks();
  return {
    blocksLqipBackfilled,
    discoveryLqipBackfilled,
    blocksDeterministicallyRepaired: repaired.fixed,
    blocksRepairScanned: repaired.scanned,
  };
}

function makeInitialsFromName(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export async function replaceDemoSocialConnections(
  relation: ArenaSocialRelation,
  items: DemoSocialConnectionRecord[],
  syncedAt: string
): Promise<number> {
  const store = await ensureDemoStoreLoaded();
  const kept = (store.socialConnections ?? []).filter(
    (entry) => entry.relation !== relation
  );
  const seen = new Set<string>();
  const deduped: DemoSocialConnectionRecord[] = [];
  for (const item of items) {
    const key = `${item.relation}:${item.targetType}:${item.arenaEntityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...item, relation, syncedAt });
  }
  store.socialConnections = [...kept, ...deduped];
  store.socialGraphSyncedAt = syncedAt;
  await persistDemoStore(store);
  return deduped.length;
}

export async function listDemoSocialConnections(options: {
  relation: ArenaSocialRelation;
  filterType?: "User" | "Channel" | "Group";
  page: number;
  per: number;
}): Promise<{
  hasSnapshot: boolean;
  users: ArenaRemoteUserProfile[];
  channels: BridgeRemoteChannelPreview[];
  groups: ArenaGroupSummary[];
  totalCount: number;
  hasMorePages: boolean;
  syncedAt: string | null;
  counts: { following: number; followers: number };
}> {
  const store = await ensureDemoStoreLoaded();
  const all = store.socialConnections ?? [];
  const followingCount = all.filter((i) => i.relation === "following").length;
  const followersCount = all.filter((i) => i.relation === "followers").length;
  const syncedAt = store.socialGraphSyncedAt ?? all[0]?.syncedAt ?? null;

  const filtered = all.filter((entry) => {
    if (entry.relation !== options.relation) return false;
    if (options.filterType && entry.targetType !== options.filterType) {
      return false;
    }
    return true;
  });

  const totalCount = filtered.length;
  const offset = Math.max(0, (options.page - 1) * options.per);
  const slice = filtered.slice(offset, offset + options.per);

  const users: ArenaRemoteUserProfile[] = [];
  const channels: BridgeRemoteChannelPreview[] = [];
  const groups: ArenaGroupSummary[] = [];

  for (const row of slice) {
    if (row.targetType === "User") {
      users.push({
        arenaUserId: row.arenaEntityId,
        slug: row.slug,
        name: row.name,
        initials: makeInitialsFromName(row.name || row.slug),
        avatarUrl: row.avatarUrl,
        bioMd: row.bioPlain,
        bioPlain: row.bioPlain,
        badge: null,
        tier: null,
        channelCount: row.channelCount,
        followerCount: row.followerCount,
        followingCount: row.followingCount,
        arenaUrl: row.arenaUrl,
      });
    } else if (row.targetType === "Channel") {
      channels.push({
        arenaChannelId: row.arenaEntityId,
        slug: row.slug,
        title: row.name,
        descriptionMd: row.bioPlain,
        visibility: row.visibility ?? "open",
        ownerName: row.ownerName ?? row.ownerSlug ?? "Are.na",
        ownerSlug: row.ownerSlug ?? "arena",
        blockCount: row.blockCount,
        totalContents: row.blockCount,
        arenaUrl: row.arenaUrl,
        updatedAt: row.syncedAt,
      });
    } else {
      groups.push({
        id: row.arenaEntityId,
        name: row.name,
        slug: row.slug,
        descriptionMd: row.bioPlain,
        avatarUrl: row.avatarUrl,
        initials: makeInitialsFromName(row.name || row.slug),
        ownerName: row.ownerName ?? row.ownerSlug ?? "Are.na",
        ownerSlug: row.ownerSlug ?? "arena",
        channelCount: row.channelCount,
        memberCount: row.memberCount,
        defaultRole: "member",
        canManage: false,
        canInvite: false,
        arenaUrl: row.arenaUrl,
        updatedAt: row.syncedAt,
      });
    }
  }

  return {
    hasSnapshot: Boolean(syncedAt) || all.length > 0,
    users,
    channels,
    groups,
    totalCount,
    hasMorePages: offset + slice.length < totalCount,
    syncedAt,
    counts: {
      following: followingCount,
      followers: followersCount,
    },
  };
}

export async function lookupDemoLocalImports(params: {
  arenaChannelIds?: number[];
  arenaBlockIds?: number[];
  arenaGroupIds?: number[];
}): Promise<{
  channelsByArenaId: Map<number, LocalChannelImportStatus>;
  blocksByArenaId: Map<number, LocalBlockImportStatus>;
  groupsByArenaId: Map<number, LocalGroupImportStatus>;
}> {
  const store = await ensureDemoStoreLoaded();
  const channelsByArenaId = new Map<number, LocalChannelImportStatus>();
  const blocksByArenaId = new Map<number, LocalBlockImportStatus>();
  const groupsByArenaId = new Map<number, LocalGroupImportStatus>();

  const channelIdSet = new Set(
    (params.arenaChannelIds ?? []).filter(
      (id) => Number.isFinite(id) && id > 0
    )
  );
  if (channelIdSet.size > 0) {
    const blockCountByChannelId = new Map<string, number>();
    for (const conn of store.connections) {
      blockCountByChannelId.set(
        conn.channelId,
        (blockCountByChannelId.get(conn.channelId) ?? 0) + 1
      );
    }

    const syncRank = (mode?: BridgeSyncMode | null): number =>
      mode === "bidirectional" ? 2 : mode === "pull_mirror" ? 1 : 0;

    for (const ch of store.channels) {
      if (
        typeof ch.arenaChannelId === "number" &&
        channelIdSet.has(ch.arenaChannelId)
      ) {
        const existing = channelsByArenaId.get(ch.arenaChannelId);
        const importedBlockCount = blockCountByChannelId.get(ch.id) ?? 0;
        const nextRank = syncRank(ch.bridgeSyncMode);
        const existingRank = syncRank(existing?.bridgeSyncMode);
        if (
          !existing ||
          nextRank > existingRank ||
          (nextRank === existingRank &&
            importedBlockCount > existing.importedBlockCount)
        ) {
          const owner = resolveDemoUserById(store, ch.ownerId);
          channelsByArenaId.set(ch.arenaChannelId, {
            imported: true,
            localChannelId: ch.id,
            localChannelSlug: ch.slug,
            localOwnerUsername: ch.ownerUsername || owner.username,
            importedBlockCount,
            lastSyncedAt: ch.lastSyncedAt ?? ch.updatedAt ?? null,
            bridgeSyncMode: ch.bridgeSyncMode,
          });
        }
      }
    }
  }

  const blockIdSet = new Set(
    (params.arenaBlockIds ?? []).filter((id) => Number.isFinite(id) && id > 0)
  );
  if (blockIdSet.size > 0) {
    for (const block of store.blocks) {
      if (
        typeof block.arenaBlockId === "number" &&
        blockIdSet.has(block.arenaBlockId)
      ) {
        blocksByArenaId.set(block.arenaBlockId, {
          imported: true,
          localBlockId: block.id,
          syncState: block.syncState ?? null,
        });
      }
    }
  }

  const groupIdSet = new Set(
    (params.arenaGroupIds ?? []).filter((id) => Number.isFinite(id) && id > 0)
  );
  if (groupIdSet.size > 0) {
    const existingChannelIds = new Set(store.channels.map((c) => c.id));
    for (const grp of store.mirroredGroups ?? []) {
      if (groupIdSet.has(grp.arenaGroupId)) {
        const mirroredChannelCount = grp.channelIds.filter((cid) =>
          existingChannelIds.has(cid)
        ).length;
        groupsByArenaId.set(grp.arenaGroupId, {
          imported: true,
          mirroredGroupId: grp.id,
          bridgeSyncMode: grp.bridgeSyncMode,
          mirroredChannelCount,
          totalChannelCount: Math.max(grp.channelCount, mirroredChannelCount),
          lastSyncedAt: grp.lastSyncedAt ?? grp.updatedAt ?? null,
        });
      }
    }
  }

  return { channelsByArenaId, blocksByArenaId, groupsByArenaId };
}

function toDemoMirroredGroupSummary(
  store: DemoStoreData,
  record: DemoMirroredGroupRecord
): MirroredGroupSummary {
  const existingChannelIds = new Set(store.channels.map((c) => c.id));
  const mirroredChannelCount = record.channelIds.filter((cid) =>
    existingChannelIds.has(cid)
  ).length;
  return {
    id: record.id,
    arenaGroupId: record.arenaGroupId,
    slug: record.slug,
    name: record.name,
    descriptionMd: record.descriptionMd,
    avatarPath: record.avatarPath,
    ownerSlug: record.ownerSlug,
    ownerName: record.ownerName,
    memberCount: record.memberCount,
    channelCount: Math.max(record.channelCount, mirroredChannelCount),
    mirroredChannelCount,
    bridgeSyncMode: record.bridgeSyncMode,
    lastSyncedAt: record.lastSyncedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toDemoArenaGroupSummary(
  store: DemoStoreData,
  record: DemoMirroredGroupRecord
): ArenaGroupSummary {
  const summary = toDemoMirroredGroupSummary(store, record);
  const avatarUrl = record.avatarPath
    ? record.avatarPath.startsWith("http://") ||
      record.avatarPath.startsWith("https://")
      ? record.avatarPath
      : `/api/media/${record.avatarPath.replace(/^\/+/, "")}`
    : null;
  return {
    id: record.arenaGroupId,
    name: record.name,
    slug: record.slug,
    descriptionMd: record.descriptionMd,
    avatarUrl,
    initials: record.name.slice(0, 2).toUpperCase(),
    ownerName: record.ownerName || record.ownerSlug || "are.na",
    ownerSlug: record.ownerSlug || "arena",
    channelCount: summary.channelCount,
    memberCount: record.memberCount,
    defaultRole: "member",
    canManage: false,
    canInvite: false,
    arenaUrl: `https://www.are.na/group/${encodeURIComponent(record.slug)}`,
    updatedAt: record.updatedAt,
    localImport: {
      imported: true,
      mirroredGroupId: record.id,
      bridgeSyncMode: record.bridgeSyncMode,
      mirroredChannelCount: summary.mirroredChannelCount,
      totalChannelCount: summary.channelCount,
      lastSyncedAt: record.lastSyncedAt,
    },
  };
}

export async function upsertDemoMirroredGroup(input: {
  arenaGroupId: number;
  slug: string;
  name: string;
  descriptionMd?: string | null;
  avatarPath?: string | null;
  ownerSlug?: string | null;
  ownerName?: string | null;
  memberCount?: number;
  channelCount?: number;
  bridgeSyncMode?: "pull_mirror" | "none";
  channelIds?: string[];
  lastSyncedAt?: string | null;
}): Promise<MirroredGroupSummary> {
  const store = await ensureDemoStoreLoaded();
  if (!Array.isArray(store.mirroredGroups)) {
    store.mirroredGroups = [];
  }
  const nowIso = new Date().toISOString();
  const existing = store.mirroredGroups.find(
    (g) =>
      g.arenaGroupId === input.arenaGroupId ||
      g.slug.toLowerCase() === input.slug.toLowerCase()
  );
  const nextChannelIds = Array.from(
    new Set([...(existing?.channelIds ?? []), ...(input.channelIds ?? [])])
  );
  const syncMode: "pull_mirror" | "none" =
    input.bridgeSyncMode === "none" ? "none" : "pull_mirror";

  if (existing) {
    existing.arenaGroupId = input.arenaGroupId;
    existing.slug = input.slug;
    existing.name = input.name;
    existing.descriptionMd = input.descriptionMd ?? null;
    if (input.avatarPath !== undefined) {
      existing.avatarPath = input.avatarPath;
    }
    existing.ownerSlug = input.ownerSlug ?? existing.ownerSlug;
    existing.ownerName = input.ownerName ?? existing.ownerName;
    existing.memberCount = input.memberCount ?? existing.memberCount;
    existing.channelCount = Math.max(
      input.channelCount ?? existing.channelCount,
      nextChannelIds.length
    );
    existing.bridgeSyncMode = syncMode;
    existing.channelIds = nextChannelIds;
    existing.lastSyncedAt = input.lastSyncedAt ?? nowIso;
    existing.updatedAt = nowIso;
    await persistDemoStore(store);
    return toDemoMirroredGroupSummary(store, existing);
  }

  const created: DemoMirroredGroupRecord = {
    id: randomUUID(),
    arenaGroupId: input.arenaGroupId,
    slug: input.slug,
    name: input.name,
    descriptionMd: input.descriptionMd ?? null,
    avatarPath: input.avatarPath ?? null,
    ownerSlug: input.ownerSlug ?? null,
    ownerName: input.ownerName ?? null,
    memberCount: input.memberCount ?? 0,
    channelCount: Math.max(input.channelCount ?? 0, nextChannelIds.length),
    bridgeSyncMode: syncMode,
    channelIds: nextChannelIds,
    lastSyncedAt: input.lastSyncedAt ?? nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  store.mirroredGroups.push(created);
  await persistDemoStore(store);
  return toDemoMirroredGroupSummary(store, created);
}

export async function listDemoMirroredGroups(): Promise<{
  summaries: MirroredGroupSummary[];
  arenaGroups: ArenaGroupSummary[];
}> {
  const store = await ensureDemoStoreLoaded();
  const records = [...(store.mirroredGroups ?? [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
  return {
    summaries: records.map((r) => toDemoMirroredGroupSummary(store, r)),
    arenaGroups: records.map((r) => toDemoArenaGroupSummary(store, r)),
  };
}

export async function getDemoMirroredGroupBySlug(slug: string): Promise<{
  group: ArenaGroupSummary;
  channels: BridgeRemoteChannelPreview[];
} | null> {
  const store = await ensureDemoStoreLoaded();
  const normalized = slug.trim().toLowerCase();
  const record = (store.mirroredGroups ?? []).find(
    (g) =>
      g.slug.toLowerCase() === normalized ||
      String(g.arenaGroupId) === normalized
  );
  if (!record) return null;

  const blockCountByChannelId = new Map<string, number>();
  for (const conn of store.connections) {
    blockCountByChannelId.set(
      conn.channelId,
      (blockCountByChannelId.get(conn.channelId) ?? 0) + 1
    );
  }

  const linkedIdSet = new Set(record.channelIds);
  const channels: BridgeRemoteChannelPreview[] = store.channels
    .filter((ch) => linkedIdSet.has(ch.id))
    .map((ch) => {
      const owner = resolveDemoUserById(store, ch.ownerId);
      const ownerSlug = ch.ownerUsername || owner.username;
      const blockCount = blockCountByChannelId.get(ch.id) ?? 0;
      return {
        arenaChannelId: ch.arenaChannelId ?? 0,
        slug: ch.arenaSlug || ch.slug,
        title: ch.title,
        descriptionMd: ch.descriptionMd,
        visibility: ch.visibility,
        ownerName: owner.fullName || ownerSlug,
        ownerSlug,
        blockCount,
        totalContents: blockCount,
        arenaUrl: `https://www.are.na/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(ch.arenaSlug || ch.slug)}`,
        createdAt: ch.createdAt,
        updatedAt: ch.updatedAt,
        localImport: {
          imported: true,
          localChannelId: ch.id,
          localChannelSlug: ch.slug,
          localOwnerUsername: ownerSlug,
          importedBlockCount: blockCount,
          lastSyncedAt: ch.lastSyncedAt ?? ch.updatedAt ?? null,
          bridgeSyncMode: ch.bridgeSyncMode,
        },
      };
    });

  return {
    group: toDemoArenaGroupSummary(store, record),
    channels,
  };
}

export async function updateDemoMirroredGroupMode(
  id: string,
  bridgeSyncMode: "pull_mirror" | "none"
): Promise<MirroredGroupSummary | null> {
  const store = await ensureDemoStoreLoaded();
  const target = (store.mirroredGroups ?? []).find((g) => g.id === id);
  if (!target) return null;
  target.bridgeSyncMode = bridgeSyncMode;
  target.updatedAt = new Date().toISOString();
  await persistDemoStore(store);
  return toDemoMirroredGroupSummary(store, target);
}

export async function deleteDemoMirroredGroup(id: string): Promise<{
  removed: boolean;
  removedGroupId?: string;
  removedGroupSlug?: string;
  removedGroupName?: string;
  removedChannelsCount?: number;
  removedOrphanBlocks?: number;
  preservedCollectedBlocks?: number;
}> {
  const store = await ensureDemoStoreLoaded();
  const groups = store.mirroredGroups ?? [];
  const idx = groups.findIndex((g) => g.id === id);
  if (idx === -1) {
    return { removed: false };
  }

  const [target] = groups.splice(idx, 1);
  store.mirroredGroups = groups;

  // Identify group-only external channels (not owned by the local user and not
  // referenced by any remaining mirrored group) and remove them safely while
  // preserving collected blocks.
  const remainingGroupChannelIds = new Set<string>();
  for (const other of groups) {
    for (const cid of other.channelIds) {
      remainingGroupChannelIds.add(cid);
    }
  }

  const groupOnlyExternalChannelIds = target.channelIds.filter((cid) => {
    if (remainingGroupChannelIds.has(cid)) return false;
    const ch = store.channels.find((c) => c.id === cid);
    return Boolean(ch && ch.ownerId !== store.user.id && ch.arenaChannelId);
  });

  await persistDemoStore(store);

  let removedChannelsCount = 0;
  let removedOrphanBlocks = 0;
  let preservedCollectedBlocks = 0;

  for (const chId of groupOnlyExternalChannelIds) {
    const res = await removeDemoFollowedChannelMirror(chId);
    if (res.removed) {
      removedChannelsCount += 1;
      removedOrphanBlocks += res.removedOrphanBlocks ?? 0;
      preservedCollectedBlocks += res.preservedCollectedBlocks ?? 0;
    }
  }

  return {
    removed: true,
    removedGroupId: target.id,
    removedGroupSlug: target.slug,
    removedGroupName: target.name,
    removedChannelsCount,
    removedOrphanBlocks,
    preservedCollectedBlocks,
  };
}
