/**
 * Shared post mapping for the X client and public page previews.
 * Derived from Bird (MIT, Peter Steinberger). See THIRD_PARTY_NOTICES.
 */
import type {
  GraphqlTweetResult,
  MentionEntity,
  TweetData,
  UrlEntity,
} from "./types";

import { extractMedia } from "./media";
import { tweetGroups, unwrapTweet, type TimelineInstruction } from "./timeline";

export function firstText(
  ...values: Array<string | undefined | null>
): string | undefined {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function collectTextFields(
  value: unknown,
  keys: Set<string>,
  output: string[]
): void {
  if (!value) {
    return;
  }
  if (typeof value === "string") {
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectTextFields(item, keys, output);
    }
    return;
  }

  if (typeof value === "object") {
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>
    )) {
      if (keys.has(key)) {
        if (typeof nested === "string") {
          const trimmed = nested.trim();
          if (trimmed) {
            output.push(trimmed);
          }
          continue;
        }
      }
      collectTextFields(nested, keys, output);
    }
  }
}

function uniqueOrdered(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function extractArticleText(
  result: GraphqlTweetResult | undefined
): string | undefined {
  const article = result?.article;
  if (!article) {
    return undefined;
  }

  const articleResult = article.article_results?.result ?? article;
  if (process.env.XFEED_DEBUG_ARTICLE === "1") {
    console.error(
      "[xfeed][debug][article] payload:",
      JSON.stringify(
        {
          rest_id: result?.rest_id,
          article: articleResult,
          note_tweet: result?.note_tweet?.note_tweet_results?.result ?? null,
        },
        null,
        2
      )
    );
  }
  const title = firstText(articleResult.title, article.title);
  let body = firstText(
    articleResult.plain_text,
    article.plain_text,
    articleResult.body?.text,
    articleResult.body?.richtext?.text,
    articleResult.body?.rich_text?.text,
    articleResult.content?.text,
    articleResult.content?.richtext?.text,
    articleResult.content?.rich_text?.text,
    articleResult.text,
    articleResult.richtext?.text,
    articleResult.rich_text?.text,
    article.body?.text,
    article.body?.richtext?.text,
    article.body?.rich_text?.text,
    article.content?.text,
    article.content?.richtext?.text,
    article.content?.rich_text?.text,
    article.text,
    article.richtext?.text,
    article.rich_text?.text
  );

  if (body && title && body.trim() === title.trim()) {
    body = undefined;
  }

  if (!body) {
    const collected: string[] = [];
    collectTextFields(articleResult, new Set(["text", "title"]), collected);
    collectTextFields(article, new Set(["text", "title"]), collected);
    const unique = uniqueOrdered(collected);
    const filtered = title ? unique.filter((value) => value !== title) : unique;
    if (filtered.length > 0) {
      body = filtered.join("\n\n");
    }
  }

  if (title && body && !body.startsWith(title)) {
    return `${title}\n\n${body}`;
  }

  return body ?? title;
}

function extractNoteTweetText(
  result: GraphqlTweetResult | undefined
): string | undefined {
  const note = result?.note_tweet?.note_tweet_results?.result;
  if (!note) {
    return undefined;
  }

  return firstText(
    note.text,
    note.richtext?.text,
    note.rich_text?.text,
    note.content?.text,
    note.content?.richtext?.text,
    note.content?.rich_text?.text
  );
}

function extractTweetText(
  result: GraphqlTweetResult | undefined
): string | undefined {
  return (
    extractArticleText(result) ??
    extractNoteTweetText(result) ??
    firstText(result?.details?.full_text, result?.legacy?.full_text)
  );
}

/**
 * Decode HTML entities in tweet text
 * X API returns text with HTML entities encoded
 */
function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    );
}

/**
 * Check if a URL points to media (should be hidden from tweet text)
 */
function isMediaUrl(expandedUrl: string | undefined): boolean {
  if (!expandedUrl) return false;
  const lower = expandedUrl.toLowerCase();
  return (
    lower.includes("pic.twitter.com") ||
    lower.includes("video.twimg.com") ||
    lower.includes("/photo/") ||
    lower.includes("/video/")
  );
}

/**
 * Extract URL entities from legacy.entities.urls
 * Long posts also carry the links of their full text in note_tweet's entity_set
 * Filters out media URLs (t.co links that point to pic.twitter.com)
 */
function extractUrls(result: GraphqlTweetResult): UrlEntity[] | undefined {
  const legacyUrls = result.url_entities ?? result.legacy?.entities?.urls ?? [];
  const noteUrls =
    result.note_tweet?.note_tweet_results?.result?.entity_set?.urls ?? [];

  // legacy.entities only covers the truncated text of a long post, so the
  // note's own links come first; each t.co link is listed once
  let rawUrls = legacyUrls;
  if (noteUrls.length > 0) {
    const seen = new Set<string>();
    rawUrls = [...noteUrls, ...legacyUrls].filter((u) => {
      if (seen.has(u.url)) {
        return false;
      }
      seen.add(u.url);
      return true;
    });
  }
  if (rawUrls.length === 0) {
    return undefined;
  }

  // Filter out media URLs (pic.twitter.com, video.twimg.com) and undefined URLs
  const urls = rawUrls
    .filter((u) => u.expanded_url && !isMediaUrl(u.expanded_url))
    .map((u) => ({
      url: u.url,
      expandedUrl: u.expanded_url,
      displayUrl: u.display_url,
      indices: u.indices,
    }));

  return urls.length > 0 ? urls : undefined;
}

/**
 * Extract @mention entities from legacy.entities.user_mentions
 */
function extractMentions(
  result: GraphqlTweetResult
): MentionEntity[] | undefined {
  const rawMentions =
    result.mention_entities ?? result.legacy?.entities?.user_mentions;
  if (!rawMentions || rawMentions.length === 0) {
    return undefined;
  }

  const mentions = rawMentions.map((m) => ({
    username: m.screen_name,
    userId: m.id_str,
    name: m.name,
    indices: m.indices,
  }));

  return mentions.length > 0 ? mentions : undefined;
}

/**
 * Strip all URLs from tweet text (media and external links)
 * X includes t.co links in full_text, but hides them in UI
 * Media URLs can be in entities.urls (pointing to pic.twitter.com) OR entities.media
 * External URLs are stripped but still available in TweetData.urls for rendering
 */
function stripUrlsFromText(text: string, result: GraphqlTweetResult): string {
  // Long posts take their text from note_tweet, while the legacy indices
  // below refer to the truncated legacy.full_text
  if (extractNoteTweetText(result) !== undefined) {
    return stripNoteTweetUrls(text, result);
  }

  if (result.details?.full_text) {
    // Current X entities count code points. Use their exact short URLs instead
    // of UTF-16 offsets, and only remove media ranges that really are t.co links.
    const points = Array.from(result.details.full_text);
    const mediaLinks = (result.media_entities2 ?? []).map((item) => {
      if (!item.indices) return "";
      const link = points.slice(...item.indices).join("");
      return /^https:\/\/t\.co\/\w+$/.test(link) ? link : "";
    });
    return stripNoteTweetUrls(text, result, mediaLinks);
  }

  const allIndices: [number, number][] = [];

  // Collect ALL URL indices from entities.urls (both media and external)
  const rawUrls = result.legacy?.entities?.urls;
  if (rawUrls) {
    for (const u of rawUrls) {
      allIndices.push(u.indices);
    }
  }

  // Check entities.media for direct media t.co URLs (videos, images)
  const mediaEntities = result.legacy?.entities?.media;
  if (mediaEntities) {
    for (const m of mediaEntities) {
      if (m.indices) allIndices.push(m.indices);
    }
  }

  if (allIndices.length === 0) {
    return text;
  }

  // Sort by index descending to remove from end first (preserves earlier indices)
  allIndices.sort((a, b) => b[0] - a[0]);

  // Remove each URL from text (working backwards to preserve indices)
  let result_text = text;
  for (const [start, end] of allIndices) {
    // Also trim trailing whitespace before the URL
    let trimStart = start;
    while (trimStart > 0 && result_text[trimStart - 1] === " ") {
      trimStart--;
    }
    result_text =
      result_text.substring(0, trimStart) + result_text.substring(end);
  }

  return result_text.trim();
}

/**
 * Strip t.co links from the note_tweet text of a long post
 * Removes the links by matching them in the text instead of cutting by index:
 * legacy indices would delete real text around char 280, and X counts
 * indices in code points rather than UTF-16 units
 */
function stripNoteTweetUrls(
  text: string,
  result: GraphqlTweetResult,
  mediaLinks: string[] = []
): string {
  const shortUrls = [
    ...(result.note_tweet?.note_tweet_results?.result?.entity_set?.urls ?? []),
    ...(result.legacy?.entities?.urls ?? []),
    ...(result.legacy?.entities?.media ?? []),
    ...(result.url_entities ?? []),
  ]
    .map((entity) => entity.url)
    .concat(mediaLinks);

  let result_text = text;
  for (const shortUrl of shortUrls) {
    if (!shortUrl) {
      continue;
    }
    let start = result_text.indexOf(shortUrl);
    while (start !== -1) {
      const end = start + shortUrl.length;
      // Also trim trailing whitespace before the URL
      while (start > 0 && result_text[start - 1] === " ") {
        start--;
      }
      result_text =
        result_text.substring(0, start) + result_text.substring(end);
      start = result_text.indexOf(shortUrl, start);
    }
  }

  return result_text.trim();
}

function formatCreatedAt(result: GraphqlTweetResult) {
  const ms = result.details?.created_at_ms;
  if (typeof ms === "number" && Number.isFinite(new Date(ms).getTime())) {
    return new Date(ms).toISOString();
  }
  return result.legacy?.created_at;
}

export function mapTweetResult(
  result: GraphqlTweetResult | undefined,
  quoteDepth: number
): TweetData | undefined {
  const wrapper = unwrapTweet(result);
  const original = unwrapTweet(
    wrapper?.legacy?.retweeted_status_result?.result
  );
  result = original?.rest_id ? original : wrapper;
  const repostUser = original ? wrapper?.core?.user_results?.result : undefined;
  const by = repostUser?.core?.screen_name ?? repostUser?.legacy?.screen_name;
  const userResult = result?.core?.user_results?.result;
  const userLegacy = userResult?.legacy;
  const userCore = userResult?.core;
  const username = userLegacy?.screen_name ?? userCore?.screen_name;
  const name = userLegacy?.name ?? userCore?.name ?? username;
  const userId = userResult?.rest_id;
  if (!result?.rest_id || !username) {
    return undefined;
  }

  const isArticle = !!result.article;
  const media = extractMedia(result.legacy, result.media_entities2);
  const article = extractArticleMetadata(result);
  const rawText = extractTweetText(result) ?? "";
  if (!rawText && !media && !article.articleCoverImageUrl) {
    return undefined;
  }
  // Article text comes from plain_text field, not legacy.full_text,
  // so legacy URL indices don't apply — skip stripping for articles
  const strippedText = isArticle ? rawText : stripUrlsFromText(rawText, result);
  const text = decodeHtmlEntities(strippedText);

  // Handle quoted tweets recursively
  let quotedTweet: TweetData | undefined;
  if (quoteDepth > 0) {
    const quotedResult = unwrapTweet(result.quoted_status_result?.result);
    if (quotedResult) {
      quotedTweet = mapTweetResult(quotedResult, quoteDepth - 1);
    }
  }

  return {
    id: result.rest_id,
    text,
    createdAt: formatCreatedAt(result),
    replyCount: result.counts?.reply_count ?? result.legacy?.reply_count,
    retweetCount: result.counts?.retweet_count ?? result.legacy?.retweet_count,
    likeCount: result.counts?.favorite_count ?? result.legacy?.favorite_count,
    conversationId: result.legacy?.conversation_id_str,
    inReplyToStatusId:
      result.reply_to_results?.rest_id ??
      result.legacy?.in_reply_to_status_id_str ??
      undefined,
    author: {
      username,
      name: name || username,
    },
    authorId: userId,
    quotedTweet,
    media,
    possiblySensitive: result.legacy?.possibly_sensitive,
    repostedBy: by
      ? {
          username: by,
          name: repostUser?.core?.name ?? repostUser?.legacy?.name ?? by,
        }
      : undefined,
    urls: extractUrls(result),
    mentions: extractMentions(result),
    favorited: result.legacy?.favorited ?? false,
    bookmarked: result.legacy?.bookmarked ?? false,
    ...article,
  };
}

function extractArticleMetadata(
  result: GraphqlTweetResult
): Pick<
  TweetData,
  | "isArticle"
  | "articleTitle"
  | "articlePreviewText"
  | "articleId"
  | "articleCoverImageUrl"
> {
  const article = result.article;
  if (!article) {
    return {};
  }
  const ar = article.article_results?.result;
  const title = firstText(ar?.title, article.title);
  const previewText = ar?.preview_text;
  const articleId = ar?.rest_id;
  const coverImageUrl = ar?.cover_media?.media_info?.original_img_url;

  return {
    isArticle: true,
    articleTitle: title,
    articlePreviewText: previewText,
    articleId,
    articleCoverImageUrl: coverImageUrl,
  };
}

export function parseTweetsFromInstructions(
  instructions: TimelineInstruction[] | undefined,
  quoteDepth: number
): TweetData[] {
  const tweets = new Map<string, TweetData>();
  for (const group of tweetGroups(instructions)) {
    for (const result of group) {
      const tweet = mapTweetResult(result, quoteDepth);
      if (tweet && !tweets.has(tweet.id)) tweets.set(tweet.id, tweet);
    }
  }
  return [...tweets.values()];
}
