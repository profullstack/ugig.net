/**
 * URL-based metadata extraction for skill listing autofill.
 *
 * Fetches a URL and extracts title, description, og:image, keywords/tags.
 * Includes SSRF protections (private IP blocking, domain allowlisting option).
 */

import { URL } from "url";
import { checkUrlPolicy, safeFetch, SafeFetchError, assertPublicUrl } from "@/lib/net/safe-fetch";

// ── Types ──────────────────────────────────────────────────────────

export interface ExtractedMetadata {
  title?: string;
  description?: string;
  imageUrl?: string;
  tags?: string[];
  url: string;
}

// ── SSRF Protection ────────────────────────────────────────────────
// All policy lives in lib/net/safe-fetch (DNS-resolved, redirect-aware).

export function isUrlSafe(urlString: string): { safe: boolean; reason?: string } {
  const policy = checkUrlPolicy(urlString);
  return policy.ok ? { safe: true } : { safe: false, reason: policy.reason };
}

// ── Metadata Extraction ────────────────────────────────────────────

const FETCH_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * Extract metadata from a URL.
 * Safe against SSRF — validates URL before fetching.
 */
export async function extractMetadata(urlString: string): Promise<ExtractedMetadata> {
  const safety = isUrlSafe(urlString);
  if (!safety.safe) {
    throw new MetadataExtractionError(safety.reason || "URL is not safe");
  }

  try {
    const response = await safeFetch(urlString, {
      timeoutMs: FETCH_TIMEOUT_MS,
      maxBytes: MAX_BODY_BYTES,
      headers: {
        "User-Agent": "ugig-metadata-bot/1.0",
        Accept: "text/html, application/json",
      },
    });

    if (!response.ok) {
      throw new MetadataExtractionError(`HTTP ${response.status}: ${response.statusText}`);
    }

    const contentType = response.headers["content-type"] || "";
    const body = response.text();

    if (contentType.includes("application/json")) {
      return extractFromJson(body, response.url);
    }

    return extractFromHtml(body, response.url);
  } catch (err) {
    if (err instanceof MetadataExtractionError) throw err;
    if (err instanceof SafeFetchError) {
      throw new MetadataExtractionError(
        err.blocked ? err.message : /timed out/.test(err.message) ? "Request timed out" : err.message
      );
    }
    throw new MetadataExtractionError(err instanceof Error ? err.message : "Unknown error");
  }
}

// ── HTML parsing (regex-based, no heavy deps) ──────────────────────

function extractFromHtml(html: string, url: string): ExtractedMetadata {
  const result: ExtractedMetadata = { url };

  // og:title or <title>
  result.title =
    getMetaContent(html, "og:title") ||
    getMetaContent(html, "twitter:title") ||
    getTitleTag(html);

  // og:description or meta description
  result.description =
    getMetaContent(html, "og:description") ||
    getMetaContent(html, "twitter:description") ||
    getMetaContentByName(html, "description");

  // og:image
  result.imageUrl =
    getMetaContent(html, "og:image") ||
    getMetaContent(html, "twitter:image");

  // Resolve relative image URLs
  if (result.imageUrl && !result.imageUrl.startsWith("http")) {
    try {
      result.imageUrl = new URL(result.imageUrl, url).toString();
    } catch {
      result.imageUrl = undefined;
    }
  }

  // keywords → tags
  const keywords = getMetaContentByName(html, "keywords");
  if (keywords) {
    result.tags = keywords
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter((k) => k.length > 0 && k.length <= 30)
      .slice(0, 10);
  }

  // Trim values
  if (result.title) result.title = result.title.slice(0, 120).trim();
  if (result.description) result.description = result.description.slice(0, 2000).trim();

  return result;
}

function getMetaContent(html: string, property: string): string | undefined {
  // Match both property="..." and name="..." attributes
  const re = new RegExp(
    `<meta[^>]*(?:property|name)=["']${escapeRegex(property)}["'][^>]*content=["']([^"']*)["']`,
    "i"
  );
  const match = html.match(re);
  if (match) return decodeHtmlEntities(match[1]);

  // Reversed attribute order: content before property
  const re2 = new RegExp(
    `<meta[^>]*content=["']([^"']*)["'][^>]*(?:property|name)=["']${escapeRegex(property)}["']`,
    "i"
  );
  const match2 = html.match(re2);
  if (match2) return decodeHtmlEntities(match2[1]);

  return undefined;
}

function getMetaContentByName(html: string, name: string): string | undefined {
  return getMetaContent(html, name);
}

function getTitleTag(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return match ? decodeHtmlEntities(match[1]).trim() : undefined;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/");
}

// ── JSON parsing (e.g., npm package.json, GitHub API) ──────────────

function extractFromJson(json: string, url: string): ExtractedMetadata {
  const result: ExtractedMetadata = { url };

  try {
    const data = JSON.parse(json);

    result.title = data.name || data.title;
    result.description = data.description;

    if (data.homepage) result.imageUrl = data.homepage;
    if (data.avatar_url) result.imageUrl = data.avatar_url;

    if (Array.isArray(data.keywords)) {
      result.tags = data.keywords.slice(0, 10).map((k: string) => String(k).toLowerCase().slice(0, 30));
    } else if (Array.isArray(data.topics)) {
      result.tags = data.topics.slice(0, 10).map((k: string) => String(k).toLowerCase().slice(0, 30));
    }

    if (result.title) result.title = String(result.title).slice(0, 120);
    if (result.description) result.description = String(result.description).slice(0, 2000);
  } catch {
    // Not valid JSON — return empty result
  }

  return result;
}

// ── Puppeteer-based fallback extraction ────────────────────────────

const PUPPETEER_TIMEOUT_MS = 15_000;

/**
 * Check whether extracted metadata has sufficient content.
 * Returns true if we got at least a title and description.
 */
export function isMetadataSufficient(meta: ExtractedMetadata): boolean {
  return !!(meta.title && meta.description);
}

/**
 * Extract metadata using Puppeteer (headless browser).
 * Used as a fallback when fetch-based extraction fails or returns
 * insufficient data (e.g. SPA pages that require JS rendering).
 */
export async function extractMetadataWithPuppeteer(urlString: string): Promise<ExtractedMetadata> {
  try {
    await assertPublicUrl(urlString);
  } catch (err) {
    throw new MetadataExtractionError(err instanceof Error ? err.message : "URL is not safe");
  }

  let browser;
  try {
    // Puppeteer is optional. Use Function to keep Turbopack from resolving
    // the package at build time when it is intentionally not installed.
    const importOptional = new Function("specifier", "return import(specifier)") as <T>(specifier: string) => Promise<T>;
    const puppeteer = await importOptional<{ launch: (options: Record<string, unknown>) => Promise<any> }>("puppeteer");
    browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
    });

    const page = await browser.newPage();
    await page.setUserAgent("ugig-metadata-bot/1.0");
    // Every request the page makes (redirects, subresources) passes the same
    // URL policy; a refused one is aborted instead of reaching an internal host.
    await page.setRequestInterception(true);
    page.on("request", (req: any) => {
      if (checkUrlPolicy(req.url()).ok || req.url().startsWith("data:")) req.continue();
      else req.abort();
    });
    await page.goto(urlString, { waitUntil: "networkidle2", timeout: PUPPETEER_TIMEOUT_MS });

    const html = await page.content();
    return extractFromHtml(html, urlString);
  } catch (err) {
    if (err instanceof MetadataExtractionError) throw err;
    throw new MetadataExtractionError(
      `Puppeteer extraction failed: ${err instanceof Error ? err.message : "Unknown error"}`
    );
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

/**
 * Extract metadata with fetch first, then Puppeteer fallback.
 * This is the main entry point for the metadata API route.
 */
export async function extractMetadataWithFallback(urlString: string): Promise<ExtractedMetadata> {
  try {
    const meta = await extractMetadata(urlString);
    if (isMetadataSufficient(meta)) {
      return meta;
    }
    // Fetch succeeded but metadata is insufficient — try Puppeteer
    try {
      return await extractMetadataWithPuppeteer(urlString);
    } catch {
      // Puppeteer also failed — return whatever fetch got
      return meta;
    }
  } catch (fetchErr) {
    // A URL refused by the SSRF policy is final: never retry it in a browser.
    if (fetchErr instanceof MetadataExtractionError && !isUrlSafe(urlString).safe) throw fetchErr;
    if (fetchErr instanceof MetadataExtractionError && /private|internal|blocked|not allowed/i.test(fetchErr.message)) {
      throw fetchErr;
    }
    // Fetch failed entirely — try Puppeteer as fallback
    try {
      return await extractMetadataWithPuppeteer(urlString);
    } catch (puppeteerErr) {
      // Both failed — throw the original fetch error
      throw fetchErr;
    }
  }
}

// ── Errors ─────────────────────────────────────────────────────────

export class MetadataExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetadataExtractionError";
  }
}
