import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DAV_PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<propfind xmlns="DAV:">
  <prop>
    <displayname />
    <resourcetype />
    <getcontentlength />
    <getlastmodified />
  </prop>
</propfind>`;

const CHECKPOINT_BYTES = 1024 ** 4;
const MAX_DISCOVERED_ITEMS = 250_000;
const REQUEST_TIMEOUT_MS = 25_000;
const MAX_DIRECTORY_RETRIES = 2;
const SNAPSHOT_INTERVAL_MS = 15_000;
const SNAPSHOT_DIRECTORY = join(process.cwd(), ".local-data");
const SNAPSHOT_PATH = join(SNAPSHOT_DIRECTORY, "webdav-scan-v1.json");
const COMPARISON_HISTORY_PATH = join(SNAPSHOT_DIRECTORY, "webdav-comparison-v1.json");

type FileCategory = "视频" | "压缩包" | "图片" | "文档" | "其他";
type ScanStatus = "running" | "paused" | "completed" | "failed" | "cancelled";
type PauseReason = "manual" | "item_limit" | "restart";
type ScanMode = "full" | "folder_refresh";
type ScanError = "认证失败" | "无法连接" | "权限不足" | "服务响应异常";

type ScanNode = {
  id: string;
  name: string;
  path: string;
  kind: "file" | "folder";
  sizeBytes: number;
  updatedAt: string;
  category?: FileCategory;
  extension?: string;
  children?: ScanNode[];
};

type QueueItem = { url: URL; node: ScanNode };
type StoredQueueItem = { nodeId: string };
type ComparisonEntry = { name: string; path: string; sizeBytes: number };
type ComparisonSnapshot = {
  id: string;
  completedAt: number;
  totalBytes: number;
  fileCount: number;
  directoryCount: number;
  files: ComparisonEntry[];
  folders: ComparisonEntry[];
};
type ComparisonHistory = { version: 1; snapshots: ComparisonSnapshot[] };
type StoredScanJob = {
  version: 1;
  job: {
    id: string;
    status: ScanStatus;
    startedAt: number;
    completedAt?: number;
    directoryCount: number;
    fileCount: number;
    totalBytes: number;
    skippedDirectoryCount: number;
    mode?: ScanMode;
    root: ScanNode;
    queue: StoredQueueItem[];
    visited: string[];
    pauseReason?: PauseReason;
    error?: ScanError;
  };
};
type ScanJob = {
  id: string;
  status: ScanStatus;
  startedAt: number;
  completedAt?: number;
  directoryCount: number;
  fileCount: number;
  totalBytes: number;
  skippedDirectoryCount: number;
  mode: ScanMode;
  root: ScanNode;
  queue: QueueItem[];
  visited: Set<string>;
  controller: AbortController;
  stopRequest?: "pause" | "cancel";
  pauseReason?: PauseReason;
  error?: ScanError;
  lastPersistedAt: number;
  pendingQueueNodeIds?: string[];
};

type WebDavConfig = { url: URL; username: string; password: string };
type ParsedEntry = {
  url: URL;
  name: string;
  path: string;
  isFolder: boolean;
  sizeBytes: number;
  updatedAt: string;
};

const jobs = new Map<string, ScanJob>();
let activeJobId: string | null = null;
let latestJobId: string | null = null;
let hydratePromise: Promise<void> | null = null;
let snapshotWrite = Promise.resolve();
let comparisonHistory: ComparisonHistory = { version: 1, snapshots: [] };
let comparisonHydratePromise: Promise<void> | null = null;
let comparisonWrite = Promise.resolve();

function safeJson(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function indexFolders(node: ScanNode, folders: Map<string, ScanNode>): void {
  if (node.kind !== "folder") return;
  folders.set(node.id, node);
  for (const child of node.children ?? []) indexFolders(child, folders);
}

function findFolder(node: ScanNode, id: string): ScanNode | undefined {
  if (node.kind !== "folder") return undefined;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findFolder(child, id);
    if (found) return found;
  }
}

function countFiles(node: ScanNode): number {
  return node.kind === "file" ? 1 : (node.children ?? []).reduce((total, child) => total + countFiles(child), 0);
}

function countFolders(node: ScanNode): number {
  return node.kind === "file" ? 0 : 1 + (node.children ?? []).reduce((total, child) => total + countFolders(child), 0);
}

function storedJob(job: ScanJob): StoredScanJob {
  sumFolderSizes(job.root);
  job.totalBytes = job.root.sizeBytes;
  return {
    version: 1,
    job: {
      id: job.id,
      status: job.status,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      directoryCount: job.directoryCount,
      fileCount: job.fileCount,
      totalBytes: job.totalBytes,
      skippedDirectoryCount: job.skippedDirectoryCount,
      mode: job.mode,
      root: job.root,
      // The local checkpoint deliberately stores no WebDAV URL, credentials, or request data.
      queue: [...job.queue.map((item) => ({ nodeId: item.node.id })), ...(job.pendingQueueNodeIds ?? []).map((nodeId) => ({ nodeId }))],
      visited: [...job.visited],
      pauseReason: job.pauseReason,
      error: job.error,
    },
  };
}

function isStoredScanJob(value: unknown): value is StoredScanJob {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as Partial<StoredScanJob>;
  const job = snapshot.job;
  return snapshot.version === 1 && !!job && typeof job === "object" && typeof job.id === "string" && !!job.root && job.root.kind === "folder" && Array.isArray(job.queue) && Array.isArray(job.visited);
}

function restoreJob(value: unknown): ScanJob | null {
  if (!isStoredScanJob(value)) return null;
  const stored = value.job;
  const folders = new Map<string, ScanNode>();
  indexFolders(stored.root, folders);
  const pendingQueueNodeIds = stored.queue.flatMap((item) => item && typeof item.nodeId === "string" && folders.has(item.nodeId) ? [item.nodeId] : []);

  const wasInterrupted = stored.status === "running";
  return {
    id: stored.id,
    status: wasInterrupted ? "paused" : stored.status,
    startedAt: stored.startedAt,
    completedAt: wasInterrupted ? Date.now() : stored.completedAt,
    directoryCount: stored.directoryCount,
    fileCount: stored.fileCount,
    totalBytes: stored.totalBytes,
    skippedDirectoryCount: stored.skippedDirectoryCount,
    mode: stored.mode === "folder_refresh" ? "folder_refresh" : "full",
    root: stored.root,
    queue: [],
    visited: new Set(stored.visited.filter((item): item is string => typeof item === "string")),
    controller: new AbortController(),
    pauseReason: wasInterrupted ? "restart" : stored.pauseReason,
    error: stored.error,
    lastPersistedAt: Date.now(),
    pendingQueueNodeIds,
  };
}

async function persistJob(job: ScanJob, force = false): Promise<void> {
  if (!force && Date.now() - job.lastPersistedAt < SNAPSHOT_INTERVAL_MS) return;
  job.lastPersistedAt = Date.now();
  const data = JSON.stringify(storedJob(job));
  snapshotWrite = snapshotWrite.catch(() => undefined).then(async () => {
    await mkdir(SNAPSHOT_DIRECTORY, { recursive: true });
    const temporaryPath = `${SNAPSHOT_PATH}.tmp`;
    await writeFile(temporaryPath, data, "utf8");
    await rename(temporaryPath, SNAPSHOT_PATH);
  });
  try { await snapshotWrite; } catch { /* A checkpoint failure must not interrupt the read-only scan. */ }
}

function isComparisonEntry(value: unknown): value is ComparisonEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ComparisonEntry>;
  return typeof entry.name === "string" && typeof entry.path === "string" && typeof entry.sizeBytes === "number";
}

function isComparisonHistory(value: unknown): value is ComparisonHistory {
  if (!value || typeof value !== "object") return false;
  const history = value as Partial<ComparisonHistory>;
  return history.version === 1 && Array.isArray(history.snapshots) && history.snapshots.every((snapshot) => {
    if (!snapshot || typeof snapshot !== "object") return false;
    const item = snapshot as Partial<ComparisonSnapshot>;
    return typeof item.id === "string" && typeof item.completedAt === "number" && typeof item.totalBytes === "number" && typeof item.fileCount === "number" && typeof item.directoryCount === "number" && Array.isArray(item.files) && Array.isArray(item.folders) && item.files.every(isComparisonEntry) && item.folders.every(isComparisonEntry);
  });
}

function buildComparisonSnapshot(job: ScanJob): ComparisonSnapshot {
  const files: ComparisonEntry[] = [];
  const folders: ComparisonEntry[] = [];
  const visit = (node: ScanNode, isRoot = false): void => {
    if (node.kind === "file") {
      files.push({ name: node.name, path: node.path, sizeBytes: node.sizeBytes });
      return;
    }
    if (!isRoot) folders.push({ name: node.name, path: node.path, sizeBytes: node.sizeBytes });
    for (const child of node.children ?? []) visit(child);
  };
  sumFolderSizes(job.root);
  visit(job.root, true);
  return {
    id: job.id,
    completedAt: job.completedAt ?? Date.now(),
    totalBytes: job.root.sizeBytes,
    fileCount: files.length,
    directoryCount: folders.length,
    files,
    folders,
  };
}

async function ensureComparisonHistory(): Promise<void> {
  if (comparisonHydratePromise) return comparisonHydratePromise;
  comparisonHydratePromise = (async () => {
    try {
      const parsed = JSON.parse(await readFile(COMPARISON_HISTORY_PATH, "utf8"));
      if (isComparisonHistory(parsed)) comparisonHistory = { version: 1, snapshots: parsed.snapshots.slice(0, 2) };
    } catch {
      // Comparison history is optional local metadata and can be rebuilt by future full scans.
    }
  })();
  return comparisonHydratePromise;
}

async function persistComparisonHistory(): Promise<void> {
  const data = JSON.stringify(comparisonHistory);
  comparisonWrite = comparisonWrite.catch(() => undefined).then(async () => {
    await mkdir(SNAPSHOT_DIRECTORY, { recursive: true });
    const temporaryPath = `${COMPARISON_HISTORY_PATH}.tmp`;
    await writeFile(temporaryPath, data, "utf8");
    await rename(temporaryPath, COMPARISON_HISTORY_PATH);
  });
  try { await comparisonWrite; } catch { /* Comparison history must never turn a successful read-only scan into a failure. */ }
}

async function recordCompletedComparison(job: ScanJob): Promise<void> {
  if (job.mode !== "full") return;
  await ensureComparisonHistory();
  const latest = comparisonHistory.snapshots[0];
  const current = buildComparisonSnapshot(job);
  comparisonHistory = {
    version: 1,
    snapshots: latest?.id === current.id ? [current, ...comparisonHistory.snapshots.slice(1)] : [current, ...comparisonHistory.snapshots.filter((snapshot) => snapshot.id !== current.id)].slice(0, 2),
  };
  await persistComparisonHistory();
}

async function ensureHydrated(): Promise<void> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const restored = restoreJob(JSON.parse(await readFile(SNAPSHOT_PATH, "utf8")));
      if (!restored) return;
      jobs.set(restored.id, restored);
      latestJobId = restored.id;
      if (restored.status === "completed" && restored.mode === "full") await recordCompletedComparison(restored);
    } catch {
      // No local checkpoint yet, or a prior checkpoint was incomplete. Start normally.
    }
  })();
  return hydratePromise;
}

function getConfig(): WebDavConfig | null {
  const rawUrl = process.env.WEBDAV_URL?.trim();
  const username = process.env.WEBDAV_USERNAME;
  const password = process.env.WEBDAV_PASSWORD;
  if (!rawUrl || !username || !password) return null;

  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    return { url, username, password };
  } catch {
    return null;
  }
}

function createBasicAuthorization(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

function extractTag(xml: string, tagName: string): string | null {
  const qualifiedName = `(?:[\\w.-]+:)?${tagName}`;
  const match = xml.match(new RegExp(`<${qualifiedName}\\b[^>]*>([\\s\\S]*?)<\\/${qualifiedName}\\s*>`, "i"));
  return match?.[1] ?? null;
}

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizedPath(pathname: string): string {
  return safeDecodeURIComponent(pathname).replace(/\/+$/, "") || "/";
}

function displayPath(url: URL, rootUrl: URL): string {
  const rootPath = normalizedPath(rootUrl.pathname);
  const itemPath = normalizedPath(url.pathname);
  if (rootPath === "/") return itemPath;
  if (itemPath === rootPath) return "/";
  const relative = itemPath.startsWith(`${rootPath}/`) ? itemPath.slice(rootPath.length) : itemPath;
  return relative.startsWith("/") ? relative : `/${relative}`;
}

function directoryUrlForPath(rootUrl: URL, path: string): URL {
  if (normalizedPath(path) === "/") return new URL(rootUrl);
  const url = new URL(rootUrl);
  const rootPath = normalizedPath(rootUrl.pathname);
  const encodedPath = normalizedPath(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  url.pathname = `${rootPath === "/" ? "" : rootPath}/${encodedPath}/`;
  return url;
}

function restorePendingQueue(job: ScanJob, config: WebDavConfig): void {
  const pendingIds = job.pendingQueueNodeIds;
  if (!pendingIds?.length) return;
  const folders = new Map<string, ScanNode>();
  indexFolders(job.root, folders);
  job.queue = pendingIds.flatMap((id) => {
    const node = folders.get(id);
    return node ? [{ url: directoryUrlForPath(config.url, node.path), node }] : [];
  });
  job.pendingQueueNodeIds = undefined;
}

function nameFromUrl(url: URL): string {
  return safeDecodeURIComponent(url.pathname).split("/").filter(Boolean).at(-1) ?? "未命名项目";
}

function categoryForExtension(extension: string): FileCategory {
  if (["mp4", "mkv", "mov", "avi", "wmv", "flv", "webm", "m4v", "ts", "m2ts"].includes(extension)) return "视频";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"].includes(extension)) return "压缩包";
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "dng", "raw", "psd", "svg", "bmp", "tiff"].includes(extension)) return "图片";
  if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "epub"].includes(extension)) return "文档";
  return "其他";
}

function extensionForName(name: string): string {
  const dotIndex = name.lastIndexOf(".");
  return dotIndex > 0 && dotIndex < name.length - 1 ? name.slice(dotIndex + 1).toUpperCase() : "文件";
}

function toNodeId(kind: "file" | "folder", path: string): string {
  return `${kind}:${path}`;
}

function parseEntries(xml: string, directoryUrl: URL, rootUrl: URL): ParsedEntry[] | null {
  const blocks = xml.match(/<(?:[\w.-]+:)?response\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?response\s*>/gi);
  if (!blocks) return null;

  const directoryPath = normalizedPath(directoryUrl.pathname);
  const entries: ParsedEntry[] = [];
  for (const block of blocks) {
    const rawHref = extractTag(block, "href");
    if (!rawHref) continue;

    let url: URL;
    try {
      url = new URL(decodeXml(rawHref).trim(), directoryUrl);
    } catch {
      continue;
    }
    if (normalizedPath(url.pathname) === directoryPath) continue;

    const isFolder = /<(?:[\w.-]+:)?collection\b[^>]*\/?\s*>/i.test(block);
    const rawSize = extractTag(block, "getcontentlength");
    const size = rawSize ? Number.parseInt(decodeXml(rawSize).trim(), 10) : Number.NaN;
    const displayName = extractTag(block, "displayname");
    entries.push({
      url,
      name: decodeXml(displayName ?? "").trim() || nameFromUrl(url),
      path: displayPath(url, rootUrl),
      isFolder,
      sizeBytes: isFolder || !Number.isFinite(size) || size < 0 ? 0 : size,
      updatedAt: decodeXml(extractTag(block, "getlastmodified") ?? "").trim() || "未提供",
    });
  }
  return entries;
}

async function requestDirectory(config: WebDavConfig, directoryUrl: URL, signal: AbortSignal): Promise<ParsedEntry[]> {
  const requestController = new AbortController();
  const abortRequest = () => requestController.abort();
  signal.addEventListener("abort", abortRequest, { once: true });
  const timeout = setTimeout(() => requestController.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(directoryUrl, {
      method: "PROPFIND",
      headers: {
        Authorization: createBasicAuthorization(config.username, config.password),
        Depth: "1",
        "Content-Type": "application/xml; charset=utf-8",
      },
      body: DAV_PROPFIND_BODY,
      redirect: "error",
      cache: "no-store",
      signal: requestController.signal,
    });

    if (response.status === 401) throw new Error("authentication");
    if (response.status === 403) throw new Error("permission");
    if (response.status < 200 || response.status >= 300) throw new Error("response");
    const entries = parseEntries(await response.text(), directoryUrl, config.url);
    if (!entries) throw new Error("response");
    return entries;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abortRequest);
  }
}

function isPermanentError(error: unknown): boolean {
  return error instanceof Error && ["authentication", "permission", "response"].includes(error.message);
}

async function listDirectory(config: WebDavConfig, directoryUrl: URL, signal: AbortSignal): Promise<ParsedEntry[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_DIRECTORY_RETRIES; attempt += 1) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      return await requestDirectory(config, directoryUrl, signal);
    } catch (error) {
      if (signal.aborted || isPermanentError(error) || attempt === MAX_DIRECTORY_RETRIES) throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 650 * (attempt + 1)));
    }
  }
  throw lastError ?? new Error("connection");
}

function errorCategory(error: unknown): ScanError {
  if (error instanceof Error && error.message === "authentication") return "认证失败";
  if (error instanceof Error && error.message === "permission") return "权限不足";
  if (error instanceof Error && error.message === "response") return "服务响应异常";
  return "无法连接";
}

function sumFolderSizes(node: ScanNode): number {
  if (node.kind === "file") return node.sizeBytes;
  node.sizeBytes = (node.children ?? []).reduce((total, child) => total + sumFolderSizes(child), 0);
  return node.sizeBytes;
}

function settleStoppedJob(job: ScanJob): void {
  sumFolderSizes(job.root);
  job.totalBytes = job.root.sizeBytes;
  job.completedAt = Date.now();
  if (job.stopRequest === "pause") {
    job.status = "paused";
    job.pauseReason = "manual";
  } else {
    job.status = "cancelled";
  }
}

function pauseAtItemLimit(job: ScanJob): void {
  sumFolderSizes(job.root);
  job.totalBytes = job.root.sizeBytes;
  job.status = "paused";
  job.pauseReason = "item_limit";
  job.completedAt = Date.now();
}

function serializableSnapshot(job: ScanJob): Record<string, unknown> {
  sumFolderSizes(job.root);
  job.totalBytes = job.root.sizeBytes;
  return {
    id: job.id,
    status: job.status,
    directoryCount: job.directoryCount,
    fileCount: job.fileCount,
    totalBytes: job.totalBytes,
    skippedDirectoryCount: job.skippedDirectoryCount,
    checkpointBytes: CHECKPOINT_BYTES,
    checkpointCount: Math.floor(job.totalBytes / CHECKPOINT_BYTES),
    pauseReason: job.pauseReason,
    error: job.error,
    tree: job.root,
  };
}

async function runScan(job: ScanJob, config: WebDavConfig): Promise<void> {
  try {
    while (job.queue.length) {
      if (job.controller.signal.aborted) {
        settleStoppedJob(job);
        return;
      }

      const current = job.queue.shift();
      if (!current) break;
      const key = normalizedPath(current.url.pathname);
      if (job.visited.has(key)) continue;

      let entries: ParsedEntry[];
      try {
        entries = await listDirectory(config, current.url, job.controller.signal);
      } catch (error) {
        if (job.controller.signal.aborted) {
          job.queue.unshift(current);
          settleStoppedJob(job);
          return;
        }
        if (job.directoryCount === 0) {
          job.queue.unshift(current);
          throw error;
        }
        job.visited.add(key);
        job.skippedDirectoryCount += 1;
        await persistJob(job);
        continue;
      }

      job.visited.add(key);
      job.directoryCount += 1;
      current.node.children = [];

      for (const entry of entries) {
        if (job.fileCount + job.directoryCount >= MAX_DISCOVERED_ITEMS) {
          pauseAtItemLimit(job);
          return;
        }

        if (entry.isFolder) {
          const folder: ScanNode = {
            id: toNodeId("folder", entry.path),
            name: entry.name,
            path: entry.path,
            kind: "folder",
            sizeBytes: 0,
            updatedAt: entry.updatedAt,
            children: [],
          };
          current.node.children.push(folder);
          job.queue.push({ url: entry.url, node: folder });
          continue;
        }

        const extension = extensionForName(entry.name);
        current.node.children.push({
          id: toNodeId("file", entry.path),
          name: entry.name,
          path: entry.path,
          kind: "file",
          sizeBytes: entry.sizeBytes,
          updatedAt: entry.updatedAt,
          extension,
          category: categoryForExtension(extension.toLowerCase()),
        });
        job.fileCount += 1;
        job.totalBytes += entry.sizeBytes;
      }
      await persistJob(job);
    }

    sumFolderSizes(job.root);
    job.totalBytes = job.root.sizeBytes;
    job.completedAt = Date.now();
    await recordCompletedComparison(job);
    job.status = "completed";
  } catch (error) {
    if (job.controller.signal.aborted) {
      settleStoppedJob(job);
    } else {
      job.status = "failed";
      job.error = errorCategory(error);
      job.completedAt = Date.now();
    }
  } finally {
    await persistJob(job, true);
    if (activeJobId === job.id) activeJobId = null;
  }
}

function createJob(config: WebDavConfig): ScanJob {
  const root: ScanNode = {
    id: "folder:/",
    name: "根目录",
    path: "/",
    kind: "folder",
    sizeBytes: 0,
    updatedAt: "未提供",
    children: [],
  };
  const job: ScanJob = {
    id: crypto.randomUUID(),
    status: "running",
    startedAt: Date.now(),
    directoryCount: 0,
    fileCount: 0,
    totalBytes: 0,
    skippedDirectoryCount: 0,
    mode: "full",
    root,
    queue: [{ url: config.url, node: root }],
    visited: new Set<string>(),
    controller: new AbortController(),
    lastPersistedAt: 0,
  };
  jobs.set(job.id, job);
  activeJobId = job.id;
  latestJobId = job.id;
  void persistJob(job, true);
  void runScan(job, config);
  return job;
}

function createFolderRefreshJob(config: WebDavConfig, source: ScanJob, folder: ScanNode): ScanJob {
  const job: ScanJob = {
    id: crypto.randomUUID(),
    status: "running",
    startedAt: Date.now(),
    directoryCount: Math.max(0, countFolders(source.root) - countFolders(folder)),
    fileCount: Math.max(0, countFiles(source.root) - countFiles(folder)),
    totalBytes: source.root.sizeBytes,
    skippedDirectoryCount: 0,
    mode: "folder_refresh",
    root: source.root,
    queue: [{ url: directoryUrlForPath(config.url, folder.path), node: folder }],
    visited: new Set<string>(),
    controller: new AbortController(),
    lastPersistedAt: 0,
  };
  jobs.set(job.id, job);
  activeJobId = job.id;
  latestJobId = job.id;
  void persistJob(job, true);
  void runScan(job, config);
  return job;
}

type ScanAction = "start" | "pause" | "resume" | "cancel" | "refresh_folder";

export async function POST(request: Request): Promise<Response> {
  let payload: { action?: ScanAction; id?: string; folderId?: string } = {};
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    // An empty request body is treated as a scan start request.
  }

  await ensureHydrated();

  if (payload.action === "pause" || payload.action === "cancel") {
    const job = payload.id ? jobs.get(payload.id) : activeJobId ? jobs.get(activeJobId) : undefined;
    if (job?.status === "running") {
      job.stopRequest = payload.action;
      job.controller.abort();
    }
    return safeJson(job ? { ok: true, ...serializableSnapshot(job) } : { ok: true, status: "cancelled" });
  }

  if (payload.action === "resume") {
    const job = payload.id ? jobs.get(payload.id) : undefined;
    const config = getConfig();
    if (!config) return safeJson({ ok: false, error: "服务器未配置连接秘密" }, 503);
    const canResumeConnectionFailure = job?.status === "failed" && job.error === "无法连接";
    if (!job || (job.status !== "paused" && !canResumeConnectionFailure)) return safeJson({ ok: false, error: "未找到可继续的扫描任务" }, 404);
    if (job.status === "paused" && job.pauseReason !== "manual" && job.pauseReason !== "restart") {
      return safeJson({ ok: false, error: "扫描已因项目数量安全上限暂停，请开始新的扫描任务。" }, 409);
    }
    restorePendingQueue(job, config);
    job.controller = new AbortController();
    job.stopRequest = undefined;
    job.pauseReason = undefined;
    job.error = undefined;
    job.status = "running";
    job.completedAt = undefined;
    activeJobId = job.id;
    latestJobId = job.id;
    void persistJob(job, true);
    void runScan(job, config);
    return safeJson({ ok: true, ...serializableSnapshot(job) }, 202);
  }

  if (payload.action === "refresh_folder") {
    const source = payload.id ? jobs.get(payload.id) : jobs.get(latestJobId ?? "");
    const config = getConfig();
    if (!config) return safeJson({ ok: false, error: "服务器未配置连接秘密" }, 503);
    if (!source || source.status !== "completed") return safeJson({ ok: false, error: "请先完成当前全盘扫描后再刷新文件夹" }, 409);
    if (activeJobId) return safeJson({ ok: false, error: "当前已有扫描任务正在运行" }, 409);
    const folder = payload.folderId ? findFolder(source.root, payload.folderId) : undefined;
    if (!folder || folder.id === source.root.id) return safeJson({ ok: false, error: "请选择需要刷新的子文件夹" }, 400);
    const job = createFolderRefreshJob(config, source, folder);
    return safeJson({ ok: true, ...serializableSnapshot(job) }, 202);
  }

  const config = getConfig();
  if (!config) return safeJson({ ok: false, error: "服务器未配置连接秘密" }, 503);

  if (activeJobId) {
    const active = jobs.get(activeJobId);
    if (active?.status === "running") {
      active.stopRequest = "cancel";
      active.controller.abort();
    }
  }

  const job = createJob(config);
  return safeJson({ ok: true, ...serializableSnapshot(job) }, 202);
}

export async function GET(request: Request): Promise<Response> {
  await ensureHydrated();
  const id = new URL(request.url).searchParams.get("id");
  const job = id ? jobs.get(id) : jobs.get(activeJobId ?? latestJobId ?? "");
  if (!job) return safeJson({ ok: false, error: "未找到扫描任务" }, 404);
  return safeJson({ ok: true, ...serializableSnapshot(job) });
}
