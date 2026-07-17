import type { Metadata } from "next";
import WebDavTestClient from "./webdav-test-client";

export const metadata: Metadata = {
  title: "WebDAV 连接测试 | PikPak 文件大小分析器",
  description: "仅以只读方式测试 WebDAV 根目录元数据连接。",
};

export default function WebDavTestPage() {
  return <WebDavTestClient />;
}
