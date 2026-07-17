import { readFile } from "node:fs/promises";
import { join } from "node:path";

const HISTORY_PATH = join(process.cwd(), ".local-data", "webdav-comparison-v1.json");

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

function safeJson(body: Record<string, unknown>): Response {
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}

function isEntry(value: unknown): value is ComparisonEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ComparisonEntry>;
  return typeof entry.name === "string" && typeof entry.path === "string" && typeof entry.sizeBytes === "number";
}

function isHistory(value: unknown): value is ComparisonHistory {
  if (!value || typeof value !== "object") return false;
  const history = value as Partial<ComparisonHistory>;
  return history.version === 1 && Array.isArray(history.snapshots) && history.snapshots.every((snapshot) => {
    if (!snapshot || typeof snapshot !== "object") return false;
    const item = snapshot as Partial<ComparisonSnapshot>;
    return typeof item.id === "string" && typeof item.completedAt === "number" && typeof item.totalBytes === "number" && typeof item.fileCount === "number" && typeof item.directoryCount === "number" && Array.isArray(item.files) && Array.isArray(item.folders) && item.files.every(isEntry) && item.folders.every(isEntry);
  });
}

function summary(snapshot: ComparisonSnapshot) {
  return { completedAt: snapshot.completedAt, totalBytes: snapshot.totalBytes, fileCount: snapshot.fileCount, directoryCount: snapshot.directoryCount };
}

function largestAdded(current: ComparisonEntry[], previous: ComparisonEntry[]): ComparisonEntry | null {
  const previousPaths = new Set(previous.map((entry) => entry.path));
  return current.filter((entry) => !previousPaths.has(entry.path)).sort((a, b) => b.sizeBytes - a.sizeBytes)[0] ?? null;
}

function largestFolderDelta(current: ComparisonEntry[], previous: ComparisonEntry[]): (ComparisonEntry & { deltaBytes: number }) | null {
  const currentByPath = new Map(current.map((entry) => [entry.path, entry]));
  const previousByPath = new Map(previous.map((entry) => [entry.path, entry]));
  const paths = new Set([...currentByPath.keys(), ...previousByPath.keys()]);
  const changes = [...paths].map((path) => {
    const now = currentByPath.get(path);
    const before = previousByPath.get(path);
    return { ...(now ?? before!), deltaBytes: (now?.sizeBytes ?? 0) - (before?.sizeBytes ?? 0) };
  }).filter((entry) => entry.deltaBytes !== 0);
  return changes.sort((a, b) => Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes))[0] ?? null;
}

export async function GET(): Promise<Response> {
  let history: ComparisonHistory | null = null;
  try {
    const parsed = JSON.parse(await readFile(HISTORY_PATH, "utf8"));
    if (isHistory(parsed)) history = parsed;
  } catch {
    // No completed full-scan snapshot has been saved locally yet.
  }

  const current = history?.snapshots[0];
  const previous = history?.snapshots[1];
  if (!current) return safeJson({ ok: true, available: false });
  if (!previous) return safeJson({ ok: true, available: false, current: summary(current) });

  return safeJson({
    ok: true,
    available: true,
    current: summary(current),
    previous: summary(previous),
    totalBytesDelta: current.totalBytes - previous.totalBytes,
    fileCountDelta: current.fileCount - previous.fileCount,
    directoryCountDelta: current.directoryCount - previous.directoryCount,
    largestAddedFile: largestAdded(current.files, previous.files),
    largestRemovedFile: largestAdded(previous.files, current.files),
    largestFolderDelta: largestFolderDelta(current.folders, previous.folders),
  });
}
