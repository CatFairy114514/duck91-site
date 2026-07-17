"use client";

import { useState } from "react";
import "./webdav-test.css";

type WebDavItem = { name: string; kind: "file" | "folder"; size: number | null };
type TestResult =
  | { ok: true; status: string; totalItems: number; items: WebDavItem[] }
  | { ok: false; error: string };

function formatSize(size: number | null): string {
  if (size === null) return "未提供大小";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export default function WebDavTestClient() {
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  async function testConnection() {
    setIsLoading(true);
    setResult(null);
    try {
      const response = await fetch("/api/webdav-test", { method: "POST", cache: "no-store" });
      const payload = (await response.json()) as TestResult;
      if (typeof payload?.ok !== "boolean") throw new Error("Invalid response");
      setResult(payload);
    } catch {
      setResult({ ok: false, error: "无法连接测试服务" });
    } finally {
      setIsLoading(false);
    }
  }

  const statusClass = isLoading ? "loading" : result?.ok ? "success" : result ? "error" : "idle";
  const statusText = isLoading
    ? "正在以只读方式读取根目录第一层元数据…"
    : result?.ok
      ? `${result.status}：根目录可见 ${result.totalItems} 个项目`
      : result
        ? result.error
        : "尚未发起连接。不会读取文件内容，也不会递归扫描。";

  return (
    <main className="webdav-test-page">
      <section className="webdav-test-card" aria-labelledby="webdav-test-title">
        <p className="webdav-test-kicker">仅本机预览 · 服务端只读测试</p>
        <h1 id="webdav-test-title">WebDAV 连接测试</h1>
        <p className="webdav-test-description">
          点击后，服务端只会对根目录发起一次 Depth: 1 的只读元数据请求。浏览器不会接触或保存 WebDAV 凭据。
        </p>
        <button className="webdav-test-button" type="button" onClick={testConnection} disabled={isLoading}>
          {isLoading ? "测试中…" : "测试连接"}
        </button>
        <div className={`webdav-test-status ${statusClass}`} role="status" aria-live="polite">
          <span className="webdav-test-status-dot" aria-hidden="true" />
          <span>{statusText}</span>
        </div>
      </section>

      {result?.ok && (
        <section className="webdav-results" aria-labelledby="webdav-results-title">
          <div className="webdav-results-heading">
            <div>
              <p className="webdav-test-kicker">根目录第一层</p>
              <h2 id="webdav-results-title">前 {result.items.length} 个项目</h2>
            </div>
            <span className="webdav-results-count">共 {result.totalItems} 项</span>
          </div>
          <div className="webdav-table-wrap">
            <table>
              <thead><tr><th scope="col">名称</th><th scope="col">类型</th><th scope="col">大小</th></tr></thead>
              <tbody>
                {result.items.map((item, index) => (
                  <tr key={`${item.kind}-${item.name}-${index}`}>
                    <td>{item.name}</td>
                    <td>{item.kind === "folder" ? "文件夹" : "文件"}</td>
                    <td>{item.kind === "folder" ? "文件夹，未统计大小" : formatSize(item.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}
