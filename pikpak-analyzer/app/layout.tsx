import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PikPak 文件大小分析器（演示版）",
  description: "仅使用内置模拟数据的本地嵌套文件空间分析演示。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
