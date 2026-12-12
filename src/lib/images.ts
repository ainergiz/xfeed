import { imageInfo } from "@opentui/core";

import type { MediaItem, TweetData } from "@/api/types";

import { readLimitedBody } from "./response";

export type ImageSize = "small" | "large";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;

/** Only X image CDN URLs may be fetched automatically. Never pass a post's
 * untrusted URL to OpenTUI, which also accepts local paths and file: URLs. */
export function imageUrl(
  raw: string,
  size: ImageSize | "orig"
): string | undefined {
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "pbs.twimg.com" && url.hostname !== "abs.twimg.com") ||
    url.port ||
    url.username ||
    url.password
  )
    return;

  if (url.hostname === "pbs.twimg.com" && url.pathname.startsWith("/media/")) {
    const extension = /\.(jpe?g|png|webp)(?::\w+)?$/i.exec(url.pathname);
    if (extension) {
      url.pathname = url.pathname.slice(0, extension.index);
      url.searchParams.set(
        "format",
        extension[1]!.toLowerCase().replace("jpeg", "jpg")
      );
    }
    url.searchParams.set("name", size);
  }
  return url.href;
}

export async function loadImage(
  raw: string,
  size: ImageSize,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const url = imageUrl(raw, size);
  if (!url) throw new Error("Unsupported image URL");
  const timeout = AbortSignal.timeout(12_000);
  const response = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    headers: { Accept: "image/jpeg,image/png,image/webp,image/gif" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Image unavailable");
  }
  const bytes = await readLimitedBody(response, MAX_BYTES);
  const { width, height } = imageInfo(bytes);
  if (width * height > MAX_PIXELS) throw new Error("Image too large");
  return bytes;
}

export function mediaForPost(post: TweetData): MediaItem[] {
  if (post.media?.length) return post.media;
  if (!post.articleCoverImageUrl) return [];
  return [
    {
      id: post.id,
      type: "photo",
      url: post.articleCoverImageUrl,
      altText: post.articleTitle,
      sensitive: post.possiblySensitive,
    },
  ];
}

export function mediaLabel(item: MediaItem): string {
  if (item.type === "video") return "Video";
  if (item.type === "animated_gif") return "GIF";
  return "Photo";
}
