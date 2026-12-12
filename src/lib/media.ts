/**
 * Media handling utilities: Quick Look preview, download, and browser open
 */

import { spawn } from "node:child_process";
import { link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { join } from "node:path";

import type { MediaItem, UrlEntity } from "@/api/types";

import { imageUrl, loadImage } from "./images";

/**
 * Result type for media operations
 */
export type MediaResult =
  | { success: true; message: string }
  | { success: false; error: string };

/**
 * Check if a URL is safe to fetch (not targeting internal/private resources)
 * Prevents SSRF attacks
 */
function isUrlSafeToFetch(url: string): boolean {
  try {
    const parsed = new URL(url);

    // Only allow http/https schemes
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }

    const hostname = parsed.hostname.toLowerCase();

    // Block localhost variants
    if (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "0.0.0.0" ||
      hostname === "::1" ||
      hostname.endsWith(".localhost")
    ) {
      return false;
    }

    // Block private IP ranges (RFC 1918) and link-local
    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
      hostname
    );
    if (ipv4Match) {
      const [, a, b] = ipv4Match.map(Number);
      // 10.x.x.x (Class A private)
      if (a === 10) return false;
      // 172.16-31.x.x (Class B private)
      if (a === 172 && b !== undefined && b >= 16 && b <= 31) return false;
      // 192.168.x.x (Class C private)
      if (a === 192 && b === 168) return false;
      // 127.x.x.x (loopback)
      if (a === 127) return false;
      // 169.254.x.x (link-local, includes cloud metadata endpoint)
      if (a === 169 && b === 254) return false;
      // 0.x.x.x
      if (a === 0) return false;
    }

    // Block common internal hostnames
    const internalPatterns = [
      /^internal\./i,
      /^intranet\./i,
      /^private\./i,
      /\.internal$/i,
      /\.local$/i,
      /\.corp$/i,
    ];
    if (internalPatterns.some((pattern) => pattern.test(hostname))) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a URL scheme is safe to open in browser
 */
function isUrlSafeToOpen(url: string): boolean {
  try {
    const parsed = new URL(url);
    // Only allow http/https - block file://, javascript:, data:, etc.
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Open a URL in the default browser
 * Only allows http/https URLs for security (blocks file://, javascript:, etc.)
 */
export async function openInBrowser(url: string): Promise<void> {
  // Security: Validate URL scheme to prevent opening local files or executing scripts
  if (!isUrlSafeToOpen(url)) {
    throw new Error("URL scheme not allowed");
  }

  const os = platform();
  const cmd = os === "darwin" ? "open" : os === "win32" ? "start" : "xdg-open";

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [url], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", reject);
    child.unref();
    // Give it a moment to launch
    setTimeout(resolve, 100);
  });
}

/** The CDN path does not always have an extension. Derive it from a known
 * image type, never from arbitrary path text in a post. */
function imageExtension(url: string, contentType?: string | null) {
  const { pathname, searchParams } = new URL(url);
  const format =
    contentType?.match(/^image\/(jpe?g|png|gif|webp)\b/i)?.[1] ??
    searchParams.get("format") ??
    pathname.match(/\.(\w+)$/)?.[1] ??
    "";
  return /^(png|gif|webp)$/i.test(format) ? format.toLowerCase() : "jpg";
}

/** A video poster is a still image. Never save it under an MP4 extension. */
function videoUrl(media: MediaItem): string | undefined {
  for (const variant of media.videoVariants ?? []) {
    if (variant.contentType !== "video/mp4" || !URL.canParse(variant.url))
      continue;
    const url = new URL(variant.url);
    if (
      url.origin === "https://video.twimg.com" &&
      !url.username &&
      !url.password
    )
      return url.href;
  }
}

/** Open the current attachment outside the TUI on explicit request. */
export async function previewMedia(
  media: MediaItem,
  tweetId: string
): Promise<MediaResult> {
  const photo = media.type === "photo";
  const url = photo ? imageUrl(media.url, "large") : videoUrl(media);
  if (!url && (photo || !/^\d+$/.test(tweetId))) {
    return { success: false, error: "Media unavailable" };
  }
  if (!photo || platform() !== "darwin") {
    try {
      await openInBrowser(url ?? `https://x.com/i/status/${tweetId}`);
      return { success: true, message: "Opened in browser" };
    } catch {
      return { success: false, error: "Failed to open browser" };
    }
  }

  let folder: string | undefined;
  try {
    const bytes = await loadImage(media.url, "large");
    folder = await mkdtemp(join(tmpdir(), "xfeed-"));
    const path = join(folder, `image.${imageExtension(media.url)}`);
    await Bun.write(path, bytes);
    const child = Bun.spawn(["qlmanage", "-p", path], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await child.exited) !== 0) throw new Error("Quick Look failed");
    return { success: true, message: "Closed Quick Look" };
  } catch {
    return { success: false, error: "Failed to preview image" };
  } finally {
    if (folder)
      await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

/** Stream the original file to a private staging folder. Link the complete
 * file into Downloads without overwriting a previous save or a symlink. */
export async function downloadMedia(
  media: MediaItem,
  tweetId: string,
  index: number,
  directory = join(homedir(), "Downloads", "xfeed")
): Promise<MediaResult> {
  if (!/^[\w-]+$/.test(tweetId) || !Number.isSafeInteger(index) || index < 0) {
    return { success: false, error: "Invalid attachment ID" };
  }
  const photo = media.type === "photo";
  const url = photo ? imageUrl(media.url, "orig") : videoUrl(media);
  if (!url)
    return {
      success: false,
      error: photo ? "Image unavailable" : "No MP4 available",
    };

  let folder: string | undefined;
  try {
    await mkdir(directory, { recursive: true });
    folder = await mkdtemp(join(directory, ".xfeed-"));
    const response = await fetch(url, {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
    const type = response.headers.get("content-type");
    const expected = photo
      ? /^image\/(jpe?g|png|gif|webp)\b/i
      : /^video\/mp4\b/i;
    if (
      !response.ok ||
      !response.body ||
      (type &&
        !expected.test(type) &&
        !/^application\/octet-stream\b/i.test(type))
    ) {
      await response.body?.cancel();
      return {
        success: false,
        error: response.ok
          ? "Unsupported media response"
          : `Download failed (HTTP ${response.status})`,
      };
    }

    const ext = photo ? imageExtension(url, type) : "mp4";
    const filename = `${tweetId}_${index}.${ext}`;
    const staged = join(folder, filename);
    const written = await Bun.write(staged, response);
    if (!written) return { success: false, error: "Empty download" };
    await link(staged, join(directory, filename));
    return { success: true, message: `Saved to ~/Downloads/xfeed/${filename}` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return {
        success: false,
        error: "File already exists in ~/Downloads/xfeed/",
      };
    }
    return { success: false, error: "Download failed" };
  } finally {
    if (folder)
      await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

export async function downloadAllMedia(
  mediaItems: MediaItem[],
  tweetId: string
): Promise<MediaResult> {
  if (!mediaItems.length)
    return { success: false, error: "No media to download" };
  if (mediaItems.length === 1) return downloadMedia(mediaItems[0]!, tweetId, 0);
  let saved = 0;
  for (const [index, item] of mediaItems.entries()) {
    const result = await downloadMedia(item, tweetId, index);
    if (result.success) saved++;
  }
  if (!saved) return { success: false, error: "No new files saved" };
  return {
    success: true,
    message: `Saved ${saved}/${mediaItems.length} files to ~/Downloads/xfeed/`,
  };
}

/**
 * Link metadata from HEAD/GET request
 */
export interface LinkMetadata {
  /** Page title if available */
  title?: string;
  /** Domain extracted from URL */
  domain: string;
  /** Content type from headers */
  contentType?: string;
  /** Whether the link is reachable */
  reachable: boolean;
}

/**
 * Extract domain from URL
 */
function extractDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * Fetch metadata for a URL using HEAD request with GET fallback
 * Returns domain and title (if available from HTML)
 */
export async function fetchLinkMetadata(
  urlEntity: UrlEntity
): Promise<LinkMetadata> {
  const url = urlEntity.expandedUrl;
  const domain = extractDomain(url);

  // Security: Block requests to internal/private resources (SSRF prevention)
  if (!isUrlSafeToFetch(url)) {
    return { domain, reachable: false };
  }

  try {
    // Try HEAD first for quick metadata
    // Note: redirect: "manual" to prevent redirect-based SSRF bypass
    const headResponse = await fetch(url, {
      method: "HEAD",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "text/html,application/xhtml+xml,*/*",
      },
      redirect: "manual",
    });

    // Handle redirects manually - check if redirect target is also safe
    if (headResponse.status >= 300 && headResponse.status < 400) {
      const location = headResponse.headers.get("location");
      if (location) {
        // Resolve relative URLs
        const redirectUrl = new URL(location, url).href;
        if (!isUrlSafeToFetch(redirectUrl)) {
          return { domain, reachable: false };
        }
        // Follow one redirect if safe
        const redirectResponse = await fetch(redirectUrl, {
          method: "HEAD",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            Accept: "text/html,application/xhtml+xml,*/*",
          },
          redirect: "manual",
        });
        if (!redirectResponse.ok && redirectResponse.status < 300) {
          return { domain, reachable: false };
        }
      }
    }

    if (!headResponse.ok) {
      return { domain, reachable: false };
    }

    const contentType = headResponse.headers.get("content-type") ?? undefined;

    // If HTML, try to fetch title with a GET request
    if (contentType?.includes("text/html")) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);

        const getResponse = await fetch(url, {
          method: "GET",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            Accept: "text/html",
            // Disable compression to avoid ZlibError with partial content
            "Accept-Encoding": "identity",
          },
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (getResponse.ok) {
          // Only read first 16KB to find title quickly
          const reader = getResponse.body?.getReader();
          if (reader) {
            let html = "";
            let bytesRead = 0;
            const maxBytes = 16384;

            while (bytesRead < maxBytes) {
              const { done, value } = await reader.read();
              if (done) break;
              html += new TextDecoder().decode(value);
              bytesRead += value.length;

              // Check if we found the title already
              const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(html);
              if (titleMatch?.[1]) {
                reader.cancel();
                const title = titleMatch[1]
                  .trim()
                  .replace(/\s+/g, " ")
                  .slice(0, 100);
                return { domain, contentType, title, reachable: true };
              }
            }
            reader.cancel();
          }
        }
      } catch {
        // Ignore GET errors, still return HEAD success
      }
    }

    return { domain, contentType, reachable: true };
  } catch {
    return { domain, reachable: false };
  }
}
