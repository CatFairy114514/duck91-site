"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";

type FileCategory = "视频" | "压缩包" | "图片" | "文档" | "其他";
type ScanPhase = "demo" | "scanning" | "paused" | "completed" | "failed" | "cancelled";
type Rect = { x: number; y: number; width: number; height: number };

type BaseNode = { id: string; name: string; path: string; sizeBytes: number; updatedAt: string };
type FileNode = BaseNode & { kind: "file"; category: FileCategory; extension: string };
type FolderNode = BaseNode & { kind: "folder"; children: TreeNode[] };
type TreeNode = FileNode | FolderNode;
type FileGroupNode = BaseNode & { kind: "file-group"; fileCount: number };
type TreemapNode = FolderNode | FileGroupNode;
type Placement = { node: TreemapNode; rect: Rect; depth: number; parentSize: number; folderHue: number };
type HoverState = Placement & { x: number; y: number };
type MapMotion = { key: number; direction: "in" | "out"; originX: number; originY: number };
type ScanSnapshot = {
  id?: string;
  status?: "running" | "paused" | "completed" | "failed" | "cancelled";
  directoryCount?: number;
  fileCount?: number;
  totalBytes?: number;
  skippedDirectoryCount?: number;
  checkpointBytes?: number;
  checkpointCount?: number;
  pauseReason?: "manual" | "item_limit" | "restart";
  error?: string;
  tree?: RemoteNode;
};
type ComparisonEntry = { name: string; path: string; sizeBytes: number; deltaBytes?: number };
type ScanComparison = {
  available: boolean;
  current?: { completedAt: number; totalBytes: number; fileCount: number; directoryCount: number };
  previous?: { completedAt: number; totalBytes: number; fileCount: number; directoryCount: number };
  totalBytesDelta?: number;
  fileCountDelta?: number;
  directoryCountDelta?: number;
  largestAddedFile?: ComparisonEntry | null;
  largestRemovedFile?: ComparisonEntry | null;
  largestFolderDelta?: ComparisonEntry | null;
};
type ScanState = {
  phase: ScanPhase;
  id: string;
  directoryCount: number;
  fileCount: number;
  totalBytes: number;
  skippedDirectoryCount: number;
  checkpointBytes: number;
  checkpointCount: number;
  pauseReason: "manual" | "item_limit" | "restart" | "";
  error: string;
};
type RemoteNode = {
  id: string; name: string; path: string; kind: "file" | "folder"; sizeBytes: number; updatedAt: string;
  category?: FileCategory; extension?: string; children?: RemoteNode[];
};

const GiB = 1024 ** 3;
const TiB = 1024 ** 4;
const POLL_INTERVAL_MS = 1_500;
const folderHues = [188, 220, 262, 146, 20, 316];
const categories: Array<FileCategory | "全部"> = ["全部", "视频", "压缩包", "图片", "文档", "其他"];

function demoFile(id: string, name: string, path: string, category: FileCategory, extension: string, sizeGb: number, updatedAt: string): FileNode {
  return { id, name, path, kind: "file", category, extension, sizeBytes: Math.round(sizeGb * GiB), updatedAt };
}

function demoFolder(id: string, name: string, path: string, children: TreeNode[], updatedAt = "2026-07-18 10:24"): FolderNode {
  return { id, name, path, kind: "folder", updatedAt, sizeBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0), children };
}

const demoRoot = demoFolder("folder:/", "根目录", "/", [
  demoFolder("folder:/影视收藏", "影视收藏", "/影视收藏", [
    demoFolder("folder:/影视收藏/科幻", "科幻", "/影视收藏/科幻", [
      demoFile("demo-1", "流浪地球2.4K.杜比视界.mkv", "/影视收藏/科幻/流浪地球2.4K.杜比视界.mkv", "视频", "MKV", 28.6, "2026-07-16 22:18"),
      demoFile("demo-2", "三体第一季.S01E01-E08.mkv", "/影视收藏/科幻/三体第一季.S01E01-E08.mkv", "视频", "MKV", 11.6, "2026-04-10 19:42"),
      demoFile("demo-3", "沙丘：第二部.4K.mp4", "/影视收藏/科幻/沙丘：第二部.4K.mp4", "视频", "MP4", 9.1, "2026-03-01 09:12"),
    ]),
    demoFile("demo-4", "行星地球III.全集.mkv", "/影视收藏/行星地球III.全集.mkv", "视频", "MKV", 7.9, "2026-06-20 21:09"),
  ]),
  demoFolder("folder:/旅行影像", "旅行影像", "/旅行影像", [
    demoFile("demo-5", "新疆自驾旅行素材合集.zip", "/旅行影像/新疆自驾旅行素材合集.zip", "压缩包", "ZIP", 21.4, "2026-06-28 08:30"),
    demoFile("demo-6", "GoPro_车载延时原片.mp4", "/旅行影像/GoPro_车载延时原片.mp4", "视频", "MP4", 8.3, "2026-06-27 23:11"),
    demoFile("demo-7", "无人机航拍精选.mov", "/旅行影像/无人机航拍精选.mov", "视频", "MOV", 6.4, "2026-06-22 14:05"),
    demoFile("demo-8", "RAW照片备份.dng", "/旅行影像/RAW照片备份.dng", "图片", "DNG", 2.6, "2026-06-16 11:24"),
  ]),
  demoFolder("folder:/家庭相册", "家庭相册", "/家庭相册", [
    demoFile("demo-9", "婚礼全程原片备份.mov", "/家庭相册/婚礼全程原片备份.mov", "视频", "MOV", 18.9, "2026-05-19 23:44"),
    demoFile("demo-10", "婚礼照片原始文件.rar", "/家庭相册/婚礼照片原始文件.rar", "压缩包", "RAR", 12.8, "2026-05-20 00:08"),
    demoFile("demo-11", "婚礼相册设计稿.psd", "/家庭相册/婚礼相册设计稿.psd", "图片", "PSD", 4.4, "2026-05-18 12:41"),
  ]),
  demoFolder("folder:/游戏备份", "游戏备份", "/游戏备份", [
    demoFile("demo-12", "赛博朋克2077-存档与MOD.7z", "/游戏备份/赛博朋克2077-存档与MOD.7z", "压缩包", "7Z", 15.7, "2026-07-12 01:20"),
    demoFile("demo-13", "游戏高清材质包.zip", "/游戏备份/游戏高清材质包.zip", "压缩包", "ZIP", 4.9, "2026-07-11 23:02"),
  ]),
  demoFolder("folder:/工作资料", "工作资料", "/工作资料", [
    demoFile("demo-14", "设计项目源文件最终版.psd", "/工作资料/设计项目源文件最终版.psd", "图片", "PSD", 6.7, "2026-07-08 14:24"),
    demoFile("demo-15", "年度财务资料汇总.xlsx", "/工作资料/年度财务资料汇总.xlsx", "文档", "XLSX", 1.8, "2026-07-02 10:12"),
    demoFile("demo-16", "NAS迁移说明与清单.pdf", "/工作资料/NAS迁移说明与清单.pdf", "文档", "PDF", 1.2, "2026-06-18 12:10"),
  ]),
]);

const demoTwoTiBSpecs: Array<{ name: string; sizeGb: number; category: FileCategory; extension: string }> = [
  { name: "影视收藏", sizeGb: 420, category: "视频", extension: "MKV" },
  { name: "摄影原片", sizeGb: 350, category: "图片", extension: "DNG" },
  { name: "游戏备份", sizeGb: 280, category: "压缩包", extension: "7Z" },
  { name: "工作归档", sizeGb: 210, category: "文档", extension: "PDF" },
  { name: "软件下载", sizeGb: 160, category: "其他", extension: "ISO" },
  { name: "音乐与音频", sizeGb: 120, category: "其他", extension: "FLAC" },
  { name: "家庭相册", sizeGb: 115, category: "图片", extension: "JPG" },
  { name: "学习资料", sizeGb: 100, category: "文档", extension: "PDF" },
  { name: "系统镜像", sizeGb: 90, category: "其他", extension: "ISO" },
  { name: "项目交付", sizeGb: 80, category: "压缩包", extension: "ZIP" },
  { name: "缓存与临时", sizeGb: 55, category: "其他", extension: "BIN" },
  { name: "其他整理", sizeGb: 68, category: "文档", extension: "DOCX" },
];

function createDemoTwoTiBFolder(index: number, spec: (typeof demoTwoTiBSpecs)[number]): FolderNode {
  const groupNames = ["原始资料", "整理归档", "近期新增"];
  const groupRatios = [0.53, 0.29, 0.18];
  const children = groupNames.map((groupName, groupIndex) => {
    const groupSize = spec.sizeGb * groupRatios[groupIndex];
    const fileSizes = [groupSize * 0.58, groupSize * 0.27, groupSize * 0.15];
    return demoFolder(`demo-2tb-folder-${index}-${groupIndex}`, groupName, `/${spec.name}/${groupName}`, fileSizes.map((sizeGb, fileIndex) => demoFile(
      `demo-2tb-file-${index}-${groupIndex}-${fileIndex}`,
      `${spec.name}_${groupName}_${String(fileIndex + 1).padStart(2, "0")}.${spec.extension.toLowerCase()}`,
      `/${spec.name}/${groupName}/${spec.name}_${groupName}_${String(fileIndex + 1).padStart(2, "0")}.${spec.extension.toLowerCase()}`,
      spec.category,
      spec.extension,
      sizeGb,
      `2026-07-${String(18 - groupIndex).padStart(2, "0")} 10:${String(index + fileIndex).padStart(2, "0")}`,
    )));
  });
  return demoFolder(`demo-2tb-root-${index}`, spec.name, `/${spec.name}`, children);
}

const demoTwoTiBRoot = demoFolder("demo-2tb-root", "2 TB 演示盘", "/", demoTwoTiBSpecs.map((spec, index) => createDemoTwoTiBFolder(index, spec)));
function createDemoTwoTiBStage(folderCount: number): FolderNode {
  return demoFolder("demo-2tb-root", "2 TB 演示盘", "/", demoTwoTiBRoot.children.slice(0, Math.max(1, folderCount)));
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function formatDelta(bytes: number): string {
  if (bytes === 0) return "±0 B";
  return `${bytes > 0 ? "+" : "−"}${formatSize(Math.abs(bytes))}`;
}

function formatCountDelta(value: number): string {
  if (value === 0) return "±0";
  return `${value > 0 ? "+" : "−"}${Math.abs(value).toLocaleString("zh-CN")}`;
}

function formatSnapshotTime(value?: number): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function csvCell(value: string | number): string {
  return `"${String(value).replaceAll("\"", "\"\"")}"`;
}

function flattenFiles(node: TreeNode): FileNode[] { return node.kind === "file" ? [node] : node.children.flatMap(flattenFiles); }
function flattenFolders(node: FolderNode): FolderNode[] { return [node, ...node.children.filter((child): child is FolderNode => child.kind === "folder").flatMap(flattenFolders)]; }
function countFiles(node: TreeNode): number { return node.kind === "file" ? 1 : node.children.reduce((sum, child) => sum + countFiles(child), 0); }
function findFolder(node: FolderNode, id: string): FolderNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children) if (child.kind === "folder") { const found = findFolder(child, id); if (found) return found; }
}
function findFolderTrail(node: FolderNode, id: string): FolderNode[] | undefined {
  if (node.id === id) return [node];
  for (const child of node.children) if (child.kind === "folder") { const trail = findFolderTrail(child, id); if (trail) return [node, ...trail]; }
}
function hashToHue(value: string, depth: number) { return folderHues[([...value].reduce((sum, char) => sum + char.charCodeAt(0), 0) + depth) % folderHues.length]; }
function filterTree(node: TreeNode, predicate: (file: FileNode) => boolean): TreeNode | null {
  if (node.kind === "file") return predicate(node) ? node : null;
  const children = node.children.map((child) => filterTree(child, predicate)).filter((child): child is TreeNode => child !== null);
  return children.length ? { ...node, children, sizeBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0) } : null;
}
function folderFirstTreemapItems(folder: FolderNode): TreemapNode[] {
  const folders = folder.children.filter((item): item is FolderNode => item.kind === "folder");
  const directFiles = folder.children.filter((item): item is FileNode => item.kind === "file");
  const directFileBytes = directFiles.reduce((total, file) => total + file.sizeBytes, 0);
  if (!directFiles.length) return folders;
  return [...folders, {
    id: `file-group:${folder.id}`,
    name: "直接文件汇总",
    path: folder.path,
    kind: "file-group",
    sizeBytes: directFileBytes,
    updatedAt: "汇总项",
    fileCount: directFiles.length,
  }];
}
function worstAspectRatio(areas: number[], side: number): number {
  if (!areas.length || side <= 0) return Number.POSITIVE_INFINITY;
  const total = areas.reduce((sum, area) => sum + area, 0);
  const largest = Math.max(...areas);
  const smallest = Math.min(...areas);
  return Math.max((side ** 2 * largest) / (total ** 2), (total ** 2) / (side ** 2 * smallest));
}
function createPlacements(nodes: TreemapNode[], rect: Rect, depth: number, parentSize: number, parentHue: number): Placement[] {
  const nonEmptyNodes = nodes.filter((node) => node.sizeBytes > 0).sort((left, right) => right.sizeBytes - left.sizeBytes);
  const total = nonEmptyNodes.reduce((sum, item) => sum + item.sizeBytes, 0);
  if (!total || rect.width <= 0 || rect.height <= 0) return [];

  const scale = (rect.width * rect.height) / total;
  const items = nonEmptyNodes.map((node) => ({ node, area: node.sizeBytes * scale }));
  const result: Placement[] = [];
  let remaining = { ...rect };
  let row: Array<{ node: TreemapNode; area: number }> = [];

  const placeRow = () => {
    if (!row.length || remaining.width <= 0 || remaining.height <= 0) return;
    const rowArea = row.reduce((sum, item) => sum + item.area, 0);
    if (remaining.width >= remaining.height) {
      const rowWidth = Math.min(remaining.width, rowArea / remaining.height);
      let y = remaining.y;
      row.forEach((item, index) => {
        const isLast = index === row.length - 1;
        const height = isLast ? remaining.y + remaining.height - y : Math.min(remaining.y + remaining.height - y, item.area / rowWidth);
        result.push({ node: item.node, rect: { x: remaining.x, y, width: rowWidth, height }, depth, parentSize, folderHue: item.node.kind === "folder" ? hashToHue(item.node.id, depth) : parentHue });
        y += height;
      });
      remaining = { x: remaining.x + rowWidth, y: remaining.y, width: Math.max(0, remaining.width - rowWidth), height: remaining.height };
    } else {
      const rowHeight = Math.min(remaining.height, rowArea / remaining.width);
      let x = remaining.x;
      row.forEach((item, index) => {
        const isLast = index === row.length - 1;
        const width = isLast ? remaining.x + remaining.width - x : Math.min(remaining.x + remaining.width - x, item.area / rowHeight);
        result.push({ node: item.node, rect: { x, y: remaining.y, width, height: rowHeight }, depth, parentSize, folderHue: item.node.kind === "folder" ? hashToHue(item.node.id, depth) : parentHue });
        x += width;
      });
      remaining = { x: remaining.x, y: remaining.y + rowHeight, width: remaining.width, height: Math.max(0, remaining.height - rowHeight) };
    }
    row = [];
  };

  for (const item of items) {
    const side = Math.min(remaining.width, remaining.height);
    const currentAreas = row.map((entry) => entry.area);
    const candidateAreas = [...currentAreas, item.area];
    if (!row.length || worstAspectRatio(candidateAreas, side) <= worstAspectRatio(currentAreas, side)) {
      row.push(item);
    } else {
      placeRow();
      row.push(item);
    }
  }
  placeRow();
  return result;
}
function fromRemoteNode(node: RemoteNode): TreeNode {
  if (node.kind === "folder") return { ...node, kind: "folder", children: (node.children ?? []).map(fromRemoteNode) };
  return { ...node, kind: "file", category: node.category ?? "其他", extension: node.extension ?? "文件" };
}

function phaseFromStatus(status?: ScanSnapshot["status"]): ScanPhase {
  if (status === "running") return "scanning";
  if (status === "paused") return "paused";
  if (status === "completed") return "completed";
  if (status === "cancelled") return "cancelled";
  return "failed";
}

export default function Home({ demoOnly = false }: { demoOnly?: boolean }) {
  const [root, setRoot] = useState<FolderNode>(() => demoOnly ? createDemoTwoTiBStage(1) : demoRoot);
  const [hasRealData, setHasRealData] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<FileCategory | "全部">("全部");
  const [minSize, setMinSize] = useState(0);
  const [currentFolderId, setCurrentFolderId] = useState(root.id);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<HoverState | null>(null);
  const [hiddenBlockIds, setHiddenBlockIds] = useState<Set<string>>(() => new Set());
  const [mapMotion, setMapMotion] = useState<MapMotion>({ key: 0, direction: "in", originX: 50, originY: 50 });
  const [demoRun, setDemoRun] = useState(0);
  const [scan, setScan] = useState<ScanState>(() => {
    if (!demoOnly) return { phase: "demo", id: "", directoryCount: 0, fileCount: 0, totalBytes: 0, skippedDirectoryCount: 0, checkpointBytes: TiB, checkpointCount: 0, pauseReason: "", error: "" };
    const stage = createDemoTwoTiBStage(1);
    return { phase: "scanning", id: "demo-2tb", directoryCount: Math.max(0, flattenFolders(stage).length - 1), fileCount: flattenFiles(stage).length, totalBytes: stage.sizeBytes, skippedDirectoryCount: 0, checkpointBytes: TiB, checkpointCount: 0, pauseReason: "", error: "" };
  });
  const [comparison, setComparison] = useState<ScanComparison | null>(null);
  const pollRef = useRef<number | null>(null);

  const allFiles = useMemo(() => flattenFiles(root).sort((a, b) => b.sizeBytes - a.sizeBytes), [root]);
  const allFolders = useMemo(() => flattenFolders(root), [root]);
  const currentFolder = findFolder(root, currentFolderId) ?? root;
  const folderTrail = findFolderTrail(root, currentFolder.id) ?? [root];
  const currentIndex = folderTrail.findIndex((item) => item.id === currentFolder.id);
  const visibleFolder = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return filterTree(currentFolder, (item) => item.name.toLocaleLowerCase().includes(query) && (category === "全部" || item.category === category));
  }, [currentFolder, search, category]);
  const matchedFiles = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return allFiles.filter((item) => item.name.toLocaleLowerCase().includes(query) && (category === "全部" || item.category === category) && item.sizeBytes >= minSize);
  }, [allFiles, search, category, minSize]);
  const availableTreemapItems = useMemo(() => visibleFolder?.kind === "folder" ? folderFirstTreemapItems(visibleFolder) : [], [visibleFolder]);
  const treemapItems = useMemo(() => availableTreemapItems.filter((item) => item.sizeBytes >= minSize && !hiddenBlockIds.has(item.id)), [availableTreemapItems, hiddenBlockIds, minSize]);
  const placements = useMemo(() => {
    const visibleSize = treemapItems.reduce((total, item) => total + item.sizeBytes, 0);
    return createPlacements(treemapItems, { x: 0, y: 0, width: 1000, height: 640 }, 0, visibleSize, 188);
  }, [treemapItems]);
  const selectedFile = selectedFileId ? allFiles.find((file) => file.id === selectedFileId) ?? null : null;
  const largestFile = allFiles[0];
  const largestFolder = [...allFolders].filter((folder) => folder.id !== root.id).sort((a, b) => b.sizeBytes - a.sizeBytes)[0];
  const folderRanking = [...allFolders].filter((folder) => folder.id !== root.id).sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, 8);
  const isLiveScan = scan.phase === "scanning" || scan.phase === "paused";
  const displayDirectories = isLiveScan ? scan.directoryCount : Math.max(0, allFolders.length - 1);
  const displayFiles = isLiveScan ? scan.fileCount : allFiles.length;
  const displayBytes = isLiveScan ? scan.totalBytes : root.sizeBytes;
  const canRefreshCurrentFolder = !demoOnly && hasRealData && scan.phase === "completed" && currentFolder.id !== root.id;

  const refreshComparison = useCallback(async () => {
    if (demoOnly) return;
    try {
      const response = await fetch("/api/webdav-scan-history", { cache: "no-store" });
      if (!response.ok) return;
      setComparison((await response.json()) as ScanComparison);
    } catch {
      // The comparison is a local convenience feature; the space map remains usable without it.
    }
  }, [demoOnly]);

  useEffect(() => () => { if (pollRef.current) window.clearInterval(pollRef.current); }, []);
  useEffect(() => {
    if (demoOnly) return;
    void Promise.resolve().then(refreshComparison);
    let disposed = false;
    const clearPolling = () => { if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; } };
    const accept = (snapshot: ScanSnapshot) => {
      if (disposed || !snapshot.status) return;
      const phase = phaseFromStatus(snapshot.status);
      setScan({ phase, id: snapshot.id ?? "", directoryCount: snapshot.directoryCount ?? 0, fileCount: snapshot.fileCount ?? 0, totalBytes: snapshot.totalBytes ?? 0, skippedDirectoryCount: snapshot.skippedDirectoryCount ?? 0, checkpointBytes: snapshot.checkpointBytes ?? TiB, checkpointCount: snapshot.checkpointCount ?? 0, pauseReason: snapshot.pauseReason ?? "", error: snapshot.error ?? "" });
      if (snapshot.tree && (snapshot.status === "running" || (snapshot.directoryCount ?? 0) > 0 || (snapshot.fileCount ?? 0) > 0)) {
        const received = fromRemoteNode(snapshot.tree);
        if (received.kind === "folder") { setRoot(received); setHasRealData(true); setCurrentFolderId((current) => findFolder(received, current) ? current : received.id); setHovered(null); }
      }
      if (snapshot.status === "completed") void Promise.resolve().then(refreshComparison);
      if (snapshot.status !== "running") clearPolling();
    };
    const readSnapshot = async (id?: string) => {
      const suffix = id ? `?id=${encodeURIComponent(id)}` : "";
      const response = await fetch(`/api/webdav-scan${suffix}`, { cache: "no-store" });
      if (!response.ok) return null;
      return (await response.json()) as ScanSnapshot;
    };
    void readSnapshot().then((snapshot) => {
      if (!snapshot || disposed) return;
      accept(snapshot);
      if (snapshot.status === "running" && snapshot.id && !pollRef.current) {
        pollRef.current = window.setInterval(() => { void readSnapshot(snapshot.id).then((next) => next && accept(next)); }, POLL_INTERVAL_MS);
      }
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [demoOnly, refreshComparison]);
  useEffect(() => {
    if (!demoOnly) return;
    const totalFolders = demoTwoTiBRoot.children.length;
    const startedAt = Date.now();
    const durationMs = 5_400;
    const tick = () => {
      const progress = Math.min(1, (Date.now() - startedAt) / durationMs);
      const folderCount = Math.min(totalFolders, Math.max(1, Math.ceil(progress * totalFolders)));
      const stage = createDemoTwoTiBStage(folderCount);
      const completed = progress >= 1;
      setRoot(stage);
      setCurrentFolderId((current) => findFolder(stage, current) ? current : stage.id);
      setHovered(null);
      setScan({ phase: completed ? "completed" : "scanning", id: "demo-2tb", directoryCount: Math.max(0, flattenFolders(stage).length - 1), fileCount: flattenFiles(stage).length, totalBytes: stage.sizeBytes, skippedDirectoryCount: 0, checkpointBytes: TiB, checkpointCount: Math.floor(stage.sizeBytes / TiB), pauseReason: "", error: "" });
      if (completed) window.clearInterval(timer);
    };
    const timer = window.setInterval(tick, 360);
    tick();
    return () => window.clearInterval(timer);
  }, [demoOnly, demoRun]);

  function stopPolling() { if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; } }
  function applySnapshot(snapshot: ScanSnapshot) {
    const phase = phaseFromStatus(snapshot.status);
    setScan({ phase, id: snapshot.id ?? "", directoryCount: snapshot.directoryCount ?? 0, fileCount: snapshot.fileCount ?? 0, totalBytes: snapshot.totalBytes ?? 0, skippedDirectoryCount: snapshot.skippedDirectoryCount ?? 0, checkpointBytes: snapshot.checkpointBytes ?? TiB, checkpointCount: snapshot.checkpointCount ?? 0, pauseReason: snapshot.pauseReason ?? "", error: snapshot.error ?? "" });
    if (snapshot.tree && (snapshot.status === "running" || (snapshot.directoryCount ?? 0) > 0 || (snapshot.fileCount ?? 0) > 0)) {
      const received = fromRemoteNode(snapshot.tree);
      if (received.kind === "folder") { setRoot(received); setHasRealData(true); setCurrentFolderId((current) => findFolder(received, current) ? current : received.id); setHovered(null); }
    }
    if (snapshot.status === "completed") void refreshComparison();
    if (snapshot.status !== "running") stopPolling();
  }
  async function pollScan(id: string) {
    try {
      const response = await fetch(`/api/webdav-scan?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      const snapshot = (await response.json()) as ScanSnapshot;
      if (!response.ok) throw new Error("status unavailable");
      applySnapshot(snapshot);
    } catch { setScan((previous) => ({ ...previous, phase: "failed", error: "无法连接扫描服务" })); stopPolling(); }
  }
  async function startScan() {
    stopPolling();
    setScan({ phase: "scanning", id: "", directoryCount: 0, fileCount: 0, totalBytes: 0, skippedDirectoryCount: 0, checkpointBytes: TiB, checkpointCount: 0, pauseReason: "", error: "" });
    try {
      const response = await fetch("/api/webdav-scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start" }), cache: "no-store" });
      const snapshot = (await response.json()) as ScanSnapshot & { error?: string };
      if (!response.ok || !snapshot.id) throw new Error(snapshot.error ?? "无法开始扫描");
      applySnapshot(snapshot);
      pollRef.current = window.setInterval(() => { void pollScan(snapshot.id!); }, POLL_INTERVAL_MS);
    } catch { setScan((previous) => ({ ...previous, phase: "failed", error: "无法开始扫描" })); }
  }
  async function pauseScan() {
    if (!scan.id) return;
    try {
      const response = await fetch("/api/webdav-scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "pause", id: scan.id }) });
      const snapshot = (await response.json()) as ScanSnapshot;
      if (response.ok) applySnapshot(snapshot);
    } catch { setScan((previous) => ({ ...previous, phase: "failed", error: "无法暂停扫描" })); }
  }
  async function resumeScan() {
    if (!scan.id) return;
    try {
      const response = await fetch("/api/webdav-scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "resume", id: scan.id }) });
      const snapshot = (await response.json()) as ScanSnapshot;
      if (!response.ok) throw new Error(snapshot.error ?? "无法继续扫描");
      applySnapshot(snapshot);
      pollRef.current = window.setInterval(() => { void pollScan(snapshot.id!); }, POLL_INTERVAL_MS);
    } catch { setScan((previous) => ({ ...previous, phase: "failed", error: "无法继续扫描" })); }
  }
  async function cancelScan() {
    if (!scan.id) return;
    try {
      const response = await fetch("/api/webdav-scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", id: scan.id }) });
      const snapshot = (await response.json()) as ScanSnapshot;
      if (response.ok) applySnapshot(snapshot);
    } catch { setScan((previous) => ({ ...previous, phase: "failed", error: "无法停止扫描" })); }
  }
  async function refreshCurrentFolder() {
    if (!canRefreshCurrentFolder) return;
    try {
      const response = await fetch("/api/webdav-scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "refresh_folder", id: scan.id, folderId: currentFolder.id }), cache: "no-store" });
      const snapshot = (await response.json()) as ScanSnapshot;
      if (!response.ok || !snapshot.id) throw new Error("folder refresh unavailable");
      applySnapshot(snapshot);
      pollRef.current = window.setInterval(() => { void pollScan(snapshot.id!); }, POLL_INTERVAL_MS);
    } catch { setScan((previous) => ({ ...previous, phase: "failed", error: "无法开始文件夹扫描" })); }
  }
  function downloadMatchedFilesCsv() {
    if (!matchedFiles.length) return;
    const rows = [
      ["文件名", "完整路径", "文件类型", "格式", "文件大小", "大小（字节）", "更新时间"],
      ...matchedFiles.map((file) => [file.name, file.path, file.category, file.extension, formatSize(file.sizeBytes), file.sizeBytes, file.updatedAt]),
    ];
    const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "pikpak-file-size-analysis.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  function restartDemoScan() {
    if (!demoOnly) return;
    const firstStage = createDemoTwoTiBStage(1);
    setRoot(firstStage);
    setCurrentFolderId(firstStage.id);
    setSelectedFileId(null);
    setHovered(null);
    setHiddenBlockIds(new Set());
    setDemoRun((previous) => previous + 1);
  }
  function navigateToFolder(id: string, direction: MapMotion["direction"], originX = 50, originY = 50) {
    setMapMotion((previous) => ({ key: previous.key + 1, direction, originX, originY }));
    setCurrentFolderId(id);
    setSelectedFileId(null);
    setHovered(null);
  }
  function activatePlacement(placement: Placement) {
    if (placement.node.kind === "folder") { navigateToFolder(placement.node.id, "in", (placement.rect.x + placement.rect.width / 2) / 10, (placement.rect.y + placement.rect.height / 2) / 6.4); return; }
    setHovered(null);
  }
  function hideTreemapBlock(id: string) {
    setHiddenBlockIds((previous) => new Set(previous).add(id));
    setHovered(null);
  }
  function showAllTreemapBlocks() {
    setHiddenBlockIds(new Set());
    setHovered(null);
  }
  function handleHover(event: MouseEvent<HTMLElement>, placement: Placement) {
    const canvas = event.currentTarget.closest(".treemap-canvas")?.getBoundingClientRect();
    if (!canvas) return;
    setHovered({ ...placement, x: Math.min(Math.max(event.clientX - canvas.left + 14, 12), canvas.width - 280), y: Math.min(Math.max(event.clientY - canvas.top + 14, 12), canvas.height - 190) });
  }

  const scanTitle = demoOnly ? (scan.phase === "scanning" ? "正在模拟扫描 2 TB 演示数据" : "2 TB 演示扫描已完成") : scan.phase === "scanning" ? "正在递归读取 WebDAV 元数据" : scan.phase === "paused" && scan.pauseReason === "item_limit" ? "已达到项目数量安全上限，扫描已暂停" : scan.phase === "paused" && scan.pauseReason === "restart" ? "已从本机快照恢复，可继续扫描" : scan.phase === "paused" ? "扫描已手动暂停" : scan.phase === "completed" ? "WebDAV 扫描已完成" : scan.phase === "failed" ? "扫描未能完成" : scan.phase === "cancelled" ? "扫描已停止" : "模拟目录树已加载";
  const scanNote = demoOnly ? (scan.phase === "scanning" ? `正在分批生成目录树；当前已模拟统计 ${formatSize(scan.totalBytes)}，不会连接 WebDAV。` : "完整 2 TB 内置演示数据已加载；所有文件、文件夹和扫描进度均为模拟结果。") : scan.phase === "scanning" ? `边扫描边更新树图；每累计约 1 TB 会保留一个进度检查点，当前已通过 ${scan.checkpointCount} 个检查点并自动继续。` : scan.phase === "paused" ? "当前已发现的目录树已保存到本机私有快照；可以继续扫描或重新开始。" : hasRealData ? "当前视图来自最近一次只读 WebDAV 扫描结果，元数据快照仅保存在本机。" : "尚未开始真实扫描；当前展示内置模拟数据，所有交互均可预览。";

  return <main className="space-app">
    <header className="app-header">
      <div><p className="eyebrow">PRIVATE · READ-ONLY METADATA SCAN</p><h1>PikPak 文件大小分析器 <span>（本机私有版）</span></h1><p className="header-note">WebDAV 凭据只由服务端读取。扫描只请求目录元数据，不提供下载、播放、打开、编辑、移动或删除能力。</p></div>
      <div className="security-chip"><i /> {demoOnly ? "2 TB 演示版 · 不连接 WebDAV" : "本机预览 · 服务端秘密"}</div>
    </header>

    <section className="summary-grid" aria-label="空间扫描概览">
      <article><span>总占用大小</span><strong>{formatSize(root.sizeBytes)}</strong><small>{demoOnly ? "2 TB 完全模拟数据" : hasRealData ? "最近一次真实扫描" : "内置演示数据"}</small></article>
      <article><span>文件总数</span><strong>{allFiles.length}</strong><small>{Math.max(0, allFolders.length - 1)} 个文件夹</small></article>
      <article><span>最大文件</span><strong className="summary-name">{largestFile?.name ?? "尚无文件"}</strong><small>{largestFile ? formatSize(largestFile.sizeBytes) : "—"}</small></article>
      <article><span>最大文件夹</span><strong className="summary-name">{largestFolder?.name ?? "尚无文件夹"}</strong><small>{largestFolder ? formatSize(largestFolder.sizeBytes) : "—"}</small></article>
    </section>

    <section className="scan-strip" aria-live="polite">
      <div className="scan-copy"><span className={`scan-led ${scan.phase === "scanning" ? "scanning" : scan.phase === "failed" ? "error" : ""}`} /><div><b>{scanTitle}</b><small>{scanNote}</small></div></div>
      <div className={`scan-progress ${scan.phase === "scanning" ? "running" : ""}`}><i style={{ width: `${scan.phase === "scanning" ? 42 : 100}%` }} /></div>
      <div className="scan-metrics"><span>已扫描目录 <b>{displayDirectories}</b></span><span>已发现文件 <b>{displayFiles}</b></span><span>已统计 <b>{formatSize(displayBytes)}</b></span>{scan.phase !== "demo" && <span>1 TB 检查点 <b>{scan.checkpointCount}</b></span>}{scan.skippedDirectoryCount > 0 && <span>已跳过目录 <b>{scan.skippedDirectoryCount}</b></span>}</div>
      {scan.phase === "failed" && <p className="scan-error" role="alert">扫描失败：{scan.error || "服务响应异常"}。已发现的数据会保留，页面不会显示凭据或完整服务端错误。</p>}
    </section>

    {!demoOnly && <section className="comparison-card" aria-label="扫描快照对比">
      <div className="comparison-head"><div><p className="panel-kicker">SCAN DELTA</p><h2>扫描快照对比</h2></div>{comparison?.available && <span>对比 {formatSnapshotTime(comparison.current?.completedAt)} 与 {formatSnapshotTime(comparison.previous?.completedAt)}</span>}</div>
      {comparison?.available ? <div className="comparison-grid">
        <div><span>总占用变化</span><b className={(comparison.totalBytesDelta ?? 0) > 0 ? "delta-up" : (comparison.totalBytesDelta ?? 0) < 0 ? "delta-down" : ""}>{formatDelta(comparison.totalBytesDelta ?? 0)}</b></div>
        <div><span>文件数量变化</span><b className={(comparison.fileCountDelta ?? 0) > 0 ? "delta-up" : (comparison.fileCountDelta ?? 0) < 0 ? "delta-down" : ""}>{formatCountDelta(comparison.fileCountDelta ?? 0)}</b></div>
        <div><span>变化最大的文件夹</span><b>{comparison.largestFolderDelta?.name ?? "没有目录变化"}</b><small>{comparison.largestFolderDelta ? `${formatDelta(comparison.largestFolderDelta.deltaBytes ?? 0)} · ${comparison.largestFolderDelta.path}` : "—"}</small></div>
        <div><span>最大新增 / 删除文件</span><b>{comparison.largestAddedFile?.name ?? comparison.largestRemovedFile?.name ?? "没有文件变化"}</b><small>{comparison.largestAddedFile ? `新增 ${formatSize(comparison.largestAddedFile.sizeBytes)}` : comparison.largestRemovedFile ? `删除 ${formatSize(comparison.largestRemovedFile.sizeBytes)}` : "—"}</small></div>
      </div> : <p className="comparison-empty">{comparison?.current ? "本次完整扫描的本机快照已保存；再完成一次全盘扫描后即可看到差异。" : "尚未有完整扫描快照；完成一次全盘扫描后会自动在本机保存。"}</p>}
    </section>}

    <section className="control-bar" aria-label="空间视图导航">
      <div className="breadcrumb-wrap" aria-label="当前文件夹路径">{folderTrail.map((item, index) => <span key={item.id}><button onClick={() => navigateToFolder(item.id, index < currentIndex ? "out" : "in")} className={item.id === currentFolder.id ? "current" : ""}>{item.name}</button>{index < folderTrail.length - 1 && <i>/</i>}</span>)}</div>
      <div className="navigation-actions">
        <button onClick={() => currentIndex > 0 && navigateToFolder(folderTrail[currentIndex - 1].id, "out")} disabled={currentIndex === 0}>← 返回上一级</button>
        <button onClick={() => navigateToFolder(root.id, "out")} disabled={currentFolder.id === root.id}>回到根目录</button>
        {!demoOnly && <button onClick={refreshCurrentFolder} disabled={!canRefreshCurrentFolder} title={canRefreshCurrentFolder ? "只读取当前文件夹及其子目录的元数据" : "请先完成全盘扫描，并进入一个子文件夹"}>刷新当前文件夹</button>}
        {demoOnly ? <button className="primary-action" onClick={restartDemoScan}>{scan.phase === "scanning" ? "重新演示" : "再次演示"}</button> : scan.phase === "scanning" ? <><button className="cancel-action" onClick={pauseScan}>暂停扫描</button><button onClick={cancelScan}>停止扫描</button></> : scan.phase === "paused" ? <>{scan.pauseReason === "manual" || scan.pauseReason === "restart" ? <button className="primary-action" onClick={resumeScan}>继续扫描</button> : <button disabled>已到项目安全上限</button>}<button onClick={startScan}>重新扫描</button></> : scan.phase === "failed" && scan.error === "无法连接" ? <><button className="primary-action" onClick={resumeScan}>继续扫描</button><button onClick={startScan}>重新扫描</button></> : <button className="primary-action" onClick={startScan}>{hasRealData ? "重新扫描" : "开始扫描"}</button>}
      </div>
    </section>

    <section className="filter-bar" aria-label="文件筛选">
      <label className="search-control"><span>搜索文件</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="按文件名筛选" /></label>
      <div className="type-filter"><span>文件类型</span><div>{categories.map((item) => <button key={item} className={category === item ? "active" : ""} onClick={() => setCategory(item)}>{item}</button>)}</div></div>
      <label className="size-control"><span>最小大小</span><select value={minSize} onChange={(event) => setMinSize(Number(event.target.value))}><option value={0}>不限</option><option value={GiB}>≥ 1 GB</option><option value={5 * GiB}>≥ 5 GB</option><option value={10 * GiB}>≥ 10 GB</option></select></label>
    </section>

    <section className="workspace-grid">
      <article className="treemap-card"><div className="panel-head"><div><p className="panel-kicker">FOLDER SPACE MAP</p><h2>{currentFolder.name}</h2></div><div className="folder-map-actions"><span>文件夹优先 · {countFiles(currentFolder)} 个文件已汇总 · 点击文件夹进入</span><button onClick={showAllTreemapBlocks} disabled={hiddenBlockIds.size === 0}>显示全部{hiddenBlockIds.size ? `（${hiddenBlockIds.size}）` : ""}</button><button onClick={() => currentIndex > 0 && navigateToFolder(folderTrail[currentIndex - 1].id, "out")} disabled={currentIndex === 0}>← 返回上级</button></div></div>
        <div key={`${currentFolder.id}:${mapMotion.key}`} className={`treemap-canvas map-drill-${mapMotion.direction}`} style={{ "--map-origin-x": `${mapMotion.originX}%`, "--map-origin-y": `${mapMotion.originY}%` } as CSSProperties} onMouseLeave={() => setHovered(null)} aria-label="嵌套文件空间树图">
          {placements.map((placement) => {
            const area = placement.rect.width * placement.rect.height; const isFolder = placement.node.kind === "folder"; const isFileGroup = placement.node.kind === "file-group"; const showName = area > 6_000 && placement.rect.width > 56 && placement.rect.height > 38; const showSize = area > 14_000 && placement.rect.width > 82 && placement.rect.height > 58;
            const style = { left: `${placement.rect.x / 10}%`, top: `${placement.rect.y / 6.4}%`, width: `${placement.rect.width / 10}%`, height: `${placement.rect.height / 6.4}%`, zIndex: placement.depth + 1, "--folder-hue": placement.folderHue, "--type-hue": isFileGroup ? 202 : placement.folderHue } as CSSProperties;
            const hideStyle = { left: `calc(${(placement.rect.x + placement.rect.width) / 10}% - 39px)`, top: `calc(${placement.rect.y / 6.4}% + 5px)`, zIndex: 70 + placement.depth } as CSSProperties;
            const canHide = placement.rect.width > 120 && placement.rect.height > 84;
            if (isFolder) return <span key={placement.node.id} className="treemap-block"><button className="space-node folder-node" style={style} onClick={() => activatePlacement(placement)} onMouseEnter={(event) => handleHover(event, placement)} onMouseMove={(event) => handleHover(event, placement)} aria-label={`进入文件夹：${placement.node.name}`}>{showName && <span className="node-name">{placement.node.name}</span>}{showSize && <b>{formatSize(placement.node.sizeBytes)}</b>}{showName && placement.rect.height > 95 && <em>{countFiles(placement.node)} 个文件</em>}</button>{canHide && <button className="block-hide" style={hideStyle} onClick={() => hideTreemapBlock(placement.node.id)} aria-label={`隐藏：${placement.node.name}`}>隐藏</button>}</span>;
            if (isFileGroup) return <span key={placement.node.id} className="treemap-block"><div className="space-node file-group-node" style={style} onMouseEnter={(event) => handleHover(event, placement)} onMouseMove={(event) => handleHover(event, placement)} role="img" aria-label={`${placement.node.fileCount} 个直接文件的汇总大小`}>{showName && <span className="node-name">直接文件汇总</span>}{showSize && <b>{formatSize(placement.node.sizeBytes)}</b>}{showName && placement.rect.height > 95 && <em>{placement.node.fileCount} 个文件</em>}</div>{canHide && <button className="block-hide" style={hideStyle} onClick={() => hideTreemapBlock(placement.node.id)} aria-label="隐藏：直接文件汇总">隐藏</button>}</span>;
            return null;
          })}
          {!placements.length && <div className="map-empty">当前层没有可显示的文件夹或文件汇总。请调整筛选条件，或进入其他文件夹。</div>}
          {hovered && <div className="treemap-tooltip" style={{ left: hovered.x, top: hovered.y, zIndex: 100 }}><span>{hovered.node.kind === "folder" ? "文件夹" : hovered.node.kind === "file-group" ? `直接文件汇总 · ${hovered.node.fileCount} 个文件` : `${hovered.node.category} · ${hovered.node.extension}`}</span><strong>{hovered.node.name}</strong><p>{hovered.node.path}</p><dl><div><dt>大小</dt><dd>{formatSize(hovered.node.sizeBytes)}</dd></div><div><dt>占当前层</dt><dd>{hovered.parentSize ? `${((hovered.node.sizeBytes / hovered.parentSize) * 100).toFixed(1)}%` : "—"}</dd></div><div><dt>{hovered.node.kind === "file-group" ? "说明" : "更新时间"}</dt><dd>{hovered.node.kind === "file-group" ? "单个文件不在树图展开" : hovered.node.updatedAt}</dd></div></dl></div>}
        </div><p className="map-caption">根目录及各级文件夹均按已发现子项大小分配面积；扫描期间实时更新，每累计约 1 TB 自动建立检查点后继续扫描。</p>
      </article>

      <aside className="side-column">
        <article className="detail-card"><div className="panel-head"><div><p className="panel-kicker">FILE DETAILS</p><h2>文件详情</h2></div></div>{selectedFile ? <><div className={`detail-type ${selectedFile.category}`}>{selectedFile.extension}</div><h3>{selectedFile.name}</h3><dl className="metadata-list"><div><dt>完整路径</dt><dd>{selectedFile.path}</dd></div><div><dt>文件类型</dt><dd>{selectedFile.category} · {selectedFile.extension}</dd></div><div><dt>大小</dt><dd>{formatSize(selectedFile.sizeBytes)}</dd></div><div><dt>更新时间</dt><dd>{selectedFile.updatedAt}</dd></div></dl><p className="safe-note">仅展示元数据；不提供打开、下载、播放、编辑、移动或删除操作。</p></> : <div className="detail-placeholder"><b>选择一个文件</b><span>点击 Treemap 内的文件矩形，完整元数据会显示在这里。</span></div>}</article>
        <article className="ranking-card"><div className="panel-head"><div><p className="panel-kicker">TOP 20</p><h2>最大的文件</h2></div><div className="ranking-actions"><span>{matchedFiles.length} 个匹配</span><button type="button" className="download-csv" onClick={downloadMatchedFilesCsv} disabled={!matchedFiles.length}>下载 CSV</button></div></div><ol>{matchedFiles.slice(0, 20).map((item, index) => <li key={item.id}><button onClick={() => setSelectedFileId(item.id)} className={selectedFileId === item.id ? "active" : ""}><b>{String(index + 1).padStart(2, "0")}</b><span><strong>{item.name}</strong><small>{item.path.slice(0, item.path.lastIndexOf("/")) || "/"}</small></span><em>{formatSize(item.sizeBytes)}</em></button></li>)}</ol>{!matchedFiles.length && <p className="ranking-empty">没有符合当前筛选条件的文件。</p>}</article>
        <article className="folder-bars"><div className="panel-head"><div><p className="panel-kicker">LARGEST FOLDERS</p><h2>占用最大的文件夹</h2></div></div>{folderRanking.map((folder) => <button key={folder.id} className="folder-bar" onClick={() => navigateToFolder(folder.id, "in")}><span><b>{folder.name}</b><em>{formatSize(folder.sizeBytes)}</em></span><i><i style={{ width: `${largestFolder ? (folder.sizeBytes / largestFolder.sizeBytes) * 100 : 0}%` }} /></i></button>)}</article>
      </aside>
    </section>
    <footer>{demoOnly ? "2 TB 演示版 · 所有数据与扫描过程均为内置模拟，不连接 WebDAV" : hasRealData ? "本机私有版 · WebDAV 只读元数据与扫描队列仅保存于本机私有快照" : "演示版 · 使用内置模拟目录树 · 点击“开始扫描”后仅由服务端读取真实 WebDAV 元数据"}</footer>
  </main>;
}
