const DAV_PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<propfind xmlns="DAV:">
  <prop>
    <displayname />
    <resourcetype />
    <getcontentlength />
    <getlastmodified />
  </prop>
</propfind>`;

const ROOT_LISTING_LIMIT = 20;
const REQUEST_TIMEOUT_MS = 10_000;

type WebDavItem = {
  name: string;
  kind: "file" | "folder";
  size: number | null;
};

type SafeErrorCategory =
  | "服务器未配置连接秘密"
  | "认证失败"
  | "无法连接"
  | "权限不足"
  | "服务响应异常";

function safeJson(body: Record<string, unknown>, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function getWebDavSecrets(): { url: string; username: string; password: string } | null {
  const url = process.env.WEBDAV_URL?.trim();
  const username = process.env.WEBDAV_USERNAME;
  const password = process.env.WEBDAV_PASSWORD;

  return url && username && password ? { url, username, password } : null;
}

function getSafeWebDavUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    return url;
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
  const match = xml.match(
    new RegExp(`<${qualifiedName}\\b[^>]*>([\\s\\S]*?)<\\/${qualifiedName}\\s*>`, "i"),
  );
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

function getNameFromHref(href: string): string {
  try {
    const pathname = safeDecodeURIComponent(new URL(href, "https://dav.local").pathname);
    return pathname.split("/").filter(Boolean).at(-1) ?? "未命名项目";
  } catch {
    return "未命名项目";
  }
}

function parseRootListing(xml: string, rootUrl: URL): WebDavItem[] | null {
  const responseBlocks = xml.match(
    /<(?:[\w.-]+:)?response\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?response\s*>/gi,
  );
  if (!responseBlocks) return null;

  const rootPath = normalizedPath(rootUrl.pathname);
  const items: WebDavItem[] = [];

  for (const block of responseBlocks) {
    const rawHref = extractTag(block, "href");
    if (!rawHref) continue;

    let itemUrl: URL;
    try {
      itemUrl = new URL(decodeXml(rawHref).trim(), rootUrl);
    } catch {
      continue;
    }
    if (normalizedPath(itemUrl.pathname) === rootPath) continue;

    const isFolder = /<(?:[\w.-]+:)?collection\b[^>]*\/?\s*>/i.test(block);
    const displayName = extractTag(block, "displayname");
    const rawSize = extractTag(block, "getcontentlength");
    const parsedSize = rawSize ? Number.parseInt(decodeXml(rawSize).trim(), 10) : NaN;

    items.push({
      name: decodeXml(displayName ?? "").trim() || getNameFromHref(rawHref),
      kind: isFolder ? "folder" : "file",
      size: isFolder || !Number.isFinite(parsedSize) || parsedSize < 0 ? null : parsedSize,
    });
  }
  return items;
}

function getErrorCategory(error: unknown): SafeErrorCategory {
  if (error instanceof DOMException && error.name === "AbortError") return "无法连接";
  return "无法连接";
}

export async function POST(): Promise<Response> {
  const secrets = getWebDavSecrets();
  const webDavUrl = secrets && getSafeWebDavUrl(secrets.url);
  if (!secrets || !webDavUrl) {
    return safeJson({ ok: false, error: "服务器未配置连接秘密" }, 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(webDavUrl, {
      method: "PROPFIND",
      headers: {
        Authorization: createBasicAuthorization(secrets.username, secrets.password),
        Depth: "1",
        "Content-Type": "application/xml; charset=utf-8",
      },
      body: DAV_PROPFIND_BODY,
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    });

    if (response.status === 401) return safeJson({ ok: false, error: "认证失败" }, 401);
    if (response.status === 403) return safeJson({ ok: false, error: "权限不足" }, 403);
    if (response.status < 200 || response.status >= 300) {
      return safeJson({ ok: false, error: "服务响应异常" }, 502);
    }

    const items = parseRootListing(await response.text(), webDavUrl);
    if (!items) return safeJson({ ok: false, error: "服务响应异常" }, 502);

    return safeJson(
      { ok: true, status: "连接成功", totalItems: items.length, items: items.slice(0, ROOT_LISTING_LIMIT) },
      200,
    );
  } catch (error) {
    return safeJson({ ok: false, error: getErrorCategory(error) }, 502);
  } finally {
    clearTimeout(timeout);
  }
}
