import { describe, expect, it } from "bun:test";

import type { GraphqlTweetResult } from "./types";

import { extractMedia } from "./media";
import { mapTweetResult, parseTweetsFromInstructions } from "./posts";
import { getPublicPosts, parsePublicPosts } from "./public-page";
import { bottomCursor, nextCursor } from "./timeline";

function post(id: string, username = "webb"): GraphqlTweetResult {
  return {
    rest_id: id,
    core: {
      user_results: {
        result: {
          rest_id: "55",
          core: { screen_name: username, name: "Webb" },
        },
      },
    },
    details: {
      created_at_ms: 1735689600000,
      full_text: "🌌 Orion https://t.co/xyz",
    },
    counts: { reply_count: 4, retweet_count: 6, favorite_count: 7 },
    media_entities2: [
      {
        type: "photo",
        media_url_https: "https://pbs.twimg.com/media/nebula.jpg",
        ext_alt_text: "  The Orion nebula  ",
        indices: [8, 24],
        original_info: { width: 2048, height: 800 },
      },
    ],
  };
}

function currentItem(id: string) {
  return { content: { tweet_results: { result: post(id) } } };
}

function page(data: unknown) {
  return `$R[1]={kind:0,value:${JSON.stringify(JSON.stringify({ data }))}}`;
}

describe("X post parsing", () => {
  it("preserves the text before a media URL with code point offsets", () => {
    const mapped = mapTweetResult(post("1"), 1);
    expect(mapped).toMatchObject({
      id: "1",
      text: "🌌 Orion",
      createdAt: "2025-01-01T00:00:00.000Z",
      replyCount: 4,
      retweetCount: 6,
      likeCount: 7,
    });
    expect(mapped?.media?.[0]).toMatchObject({
      type: "photo",
      width: 2048,
      height: 800,
      altText: "The Orion nebula",
    });
  });

  it("keeps attachment-only tweets and original authors on wrapped reposts", () => {
    const original = post("2");
    original.details = { full_text: "" };
    const repost = {
      ...post("3", "reposter"),
      legacy: { retweeted_status_result: { result: { tweet: original } } },
    };
    const mapped = mapTweetResult({ tweet: repost }, 1);
    expect(mapped?.id).toBe("2");
    expect(mapped?.author.username).toBe("webb");
    expect(mapped?.repostedBy?.username).toBe("reposter");
    expect(mapped?.media).toHaveLength(1);
  });

  it("handles pin, replacement, wrapped and nested timeline items and duplicate IDs", () => {
    const items = [
      { entry: { content: currentItem("1") } },
      {
        entries: [
          {
            content: {
              itemContent: { tweet_results: { result: { tweet: post("2") } } },
            },
          },
        ],
      },
      { moduleItems: [{ item: currentItem("3") }, { item: currentItem("2") }] },
      { entries: [{ content: { items: [{ item: currentItem("4") }] } }] },
      { entry: { content: { cursor_type: "Bottom", value: "page-two" } } },
    ];
    expect(parseTweetsFromInstructions(items, 1).map((t) => t.id)).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    expect(bottomCursor(items)).toBe("page-two");
  });

  it("extracts fallback dimensions, suppresses duplicates and skips incomplete entities", () => {
    const image = {
      type: "photo" as const,
      media_url_https: "https://pbs.twimg.com/media/p.png",
      sizes: { large: { w: 1200, h: 900 } },
    };
    const media = extractMedia({
      possibly_sensitive: true,
      entities: { media: [{}, image, image] },
    });
    expect(media).toHaveLength(1);
    expect(media?.[0]).toMatchObject({
      width: 1200,
      height: 900,
      sensitive: true,
      id: image.media_url_https,
    });
  });

  it("keeps video posters separate from playable MP4 variants", () => {
    const media = extractMedia({
      extended_entities: {
        media: [
          {
            type: "video",
            id_str: "poster",
            media_url_https: "https://pbs.twimg.com/media/p.jpg",
            video_info: {
              variants: [
                { url: "low", content_type: "video/mp4", bitrate: 200 },
                { url: "playlist", content_type: "application/x-mpegURL" },
                { url: "high", content_type: "video/mp4", bitrate: 1000 },
              ],
            },
          },
        ],
      },
    });
    expect(media?.[0]?.url).toEndWith("p.jpg");
    expect(media?.[0]?.videoVariants?.map((v) => v.url)).toEqual([
      "high",
      "low",
    ]);
  });

  it("stops a repeated or cycling page cursor", () => {
    expect(
      nextCursor({ nextCursor: "a" }, [], "b", [undefined, "a", "b"])
    ).toBeUndefined();
    expect(
      nextCursor({ nextCursor: "c" }, [], "b", [undefined, "a", "b"])
    ).toBe("c");
    expect(nextCursor({}, [], undefined, [undefined])).toBeUndefined();
  });
});

describe("public X pages", () => {
  it("reads only the requested post from a thread, including a direct fallback", () => {
    const html =
      page({ tweet_result_by_rest_id: { result: post("1") } }) +
      page({
        threaded_conversation_with_injections_v2: {
          instructions: [{ entries: [{ content: currentItem("2") }] }],
        },
      });
    expect(parsePublicPosts(html, "1").map((t) => t.id)).toEqual(["1"]);
    expect(parsePublicPosts(html, "2").map((t) => t.id)).toEqual(["2"]);
    expect(parsePublicPosts(html, "missing")).toEqual([]);
  });

  it("skips malformed data and deduplicates profile posts without evaluating scripts", () => {
    const html = page({
      user_result_by_screen_name: {
        result: {
          profile_user_originals_timeline: {
            timeline: {
              instructions: [
                {
                  entries: [
                    { content: currentItem("1") },
                    { content: currentItem("2") },
                  ],
                },
              ],
            },
          },
        },
      },
    });
    expect(
      parsePublicPosts('value:"{invalid}"' + html + html).map((t) => t.id)
    ).toEqual(["1", "2"]);
  });

  it("rejects other domains and invalid handles before making any request", async () => {
    for (const url of [
      "http://localhost/x",
      "https://x.com/bad%2Fname",
      "file:///etc/passwd",
    ]) {
      expect((await getPublicPosts(url)).ok).toBe(false);
    }
  });
});
