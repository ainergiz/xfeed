import type { GraphqlTweetResult, MediaItem } from "./types";

/** GraphQL and the REST timeline fallback use the same media entity shape. */
export interface MediaEntity {
  id_str?: string;
  media_key?: string;
  type?: MediaItem["type"];
  media_url_https?: string;
  indices?: [number, number];
  ext_alt_text?: string;
  sensitive_media_warning?: Record<string, boolean | string>;
  original_info?: { width?: number; height?: number };
  sizes?: Partial<
    Record<"large" | "medium" | "small", { w: number; h: number }>
  >;
  video_info?: {
    variants?: Array<{ bitrate?: number; content_type: string; url: string }>;
  };
}

/** Extended entities contain all attachments. Older responses sometimes
 * supply a single photo in entities.media, or omit original_info. */
export function extractMedia(
  legacy: GraphqlTweetResult["legacy"],
  current?: MediaEntity[]
): MediaItem[] | undefined {
  const extended = current?.length ? current : legacy?.extended_entities?.media;
  const raw = extended?.length ? extended : legacy?.entities?.media;
  const media: MediaItem[] = [];
  const urls = new Set<string>();
  for (const item of raw ?? []) {
    const url = item?.media_url_https;
    if (typeof url !== "string" || !url || urls.has(url)) continue;
    if (
      item.type !== "photo" &&
      item.type !== "video" &&
      item.type !== "animated_gif"
    )
      continue;
    urls.add(url);
    const size = item.sizes?.large ?? item.sizes?.medium ?? item.sizes?.small;
    const variants = item.video_info?.variants
      ?.filter(
        (v) =>
          v?.content_type === "video/mp4" && typeof v.url === "string" && v.url
      )
      .map((v) => ({
        bitrate: v.bitrate,
        contentType: v.content_type,
        url: v.url,
      }))
      .sort((a, b) => (b.bitrate ?? -1) - (a.bitrate ?? -1));
    media.push({
      id: item.id_str || item.media_key || url,
      type: item.type,
      url,
      width: item.original_info?.width ?? size?.w,
      height: item.original_info?.height ?? size?.h,
      altText:
        typeof item.ext_alt_text === "string"
          ? item.ext_alt_text.trim() || undefined
          : undefined,
      sensitive:
        legacy?.possibly_sensitive ||
        Object.values(item.sensitive_media_warning ?? {}).some(
          (value) => value === true
        ),
      videoVariants: variants?.length ? variants : undefined,
    });
  }
  return media.length ? media : undefined;
}
