import { err, ok, type Result } from "@/lib/result";
import { parseXUrl } from "@/lib/url-parser";

import type { TweetData } from "./types";

import { PageError, pageResults, readPage } from "./page";
import { mapTweetResult, parseTweetsFromInstructions } from "./posts";
import { timelineInstructions } from "./timeline";

export function parsePublicPosts(html: string, tweetId?: string): TweetData[] {
  const posts = new Map<string, TweetData>();
  for (const { data } of pageResults(html)) {
    const instructions = tweetId
      ? data.threaded_conversation_with_injections_v2?.instructions
      : timelineInstructions("UserTweets", data);
    for (const post of parseTweetsFromInstructions(instructions, 1)) {
      if (!tweetId || post.id === tweetId) posts.set(post.id, post);
    }
    if (tweetId && !posts.has(tweetId)) {
      const post = mapTweetResult(data.tweet_result_by_rest_id?.result, 1);
      if (post?.id === tweetId) posts.set(tweetId, post);
    }
  }
  return [...posts.values()];
}

export async function getPublicPosts(
  input: string
): Promise<Result<TweetData[]>> {
  const route = parseXUrl(input);
  if (route.type === "invalid") return err(route.error);
  const id = route.type === "tweet" ? route.tweetId : undefined;
  try {
    const posts = parsePublicPosts(await readPage(route), id);
    return posts.length
      ? ok(posts)
      : err(
          "X did not include any public posts for this link. Try a different post or sign in with xfeed."
        );
  } catch (error) {
    if (error instanceof PageError)
      return err(error.message + " for this preview.");
    return err(
      "Could not load the public X page. Check your connection and the URL."
    );
  }
}
