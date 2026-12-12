import type { GraphqlTweetResult } from "./types";

interface TweetContent {
  tweet_results?: { result?: GraphqlTweetResult };
}
interface Item {
  itemContent?: TweetContent;
  content?: TweetContent;
}

interface ModuleItem extends Item {
  item?: Item;
  content?: Item & TweetContent;
}

interface TimelineEntry {
  entryId?: string;
  content?: Item & {
    item?: Item;
    items?: ModuleItem[];
    cursorType?: string;
    cursor_type?: string;
    value?: string;
  };
}

export interface TimelineInstruction {
  entries?: TimelineEntry[];
  entry?: TimelineEntry;
  moduleItems?: ModuleItem[];
}

export function unwrapTweet(result?: GraphqlTweetResult) {
  return result?.tweet ?? result;
}

/** Normalize add, replace, pin and conversation-module responses in wire order.
 * Keep each conversation together so replies can retain their nested preview. */
export function* tweetGroups(instructions: TimelineInstruction[] = []) {
  for (const instruction of instructions) {
    const entries = [...(instruction.entries ?? [])];
    if (instruction.entry) entries.push(instruction.entry);
    if (instruction.moduleItems) {
      entries.push({ content: { items: instruction.moduleItems } });
    }
    for (const { content } of entries) {
      if (!content) continue;
      const results: GraphqlTweetResult[] = [];
      const collect = (item?: Item) => {
        const result = unwrapTweet(
          (item?.itemContent ?? item?.content)?.tweet_results?.result
        );
        if (result?.rest_id) results.push(result);
      };
      collect(content);
      collect(content.item);
      for (const row of content.items ?? []) {
        collect(row.item);
        collect(row);
        collect(row.content);
      }
      if (results.length) yield results;
    }
  }
}

export function findTweet(
  instructions: TimelineInstruction[] | undefined,
  id: string
) {
  for (const group of tweetGroups(instructions)) {
    const result = group.find((tweet) => tweet.rest_id === id);
    if (result) return result;
  }
}

export function bottomCursor(instructions: TimelineInstruction[] = []) {
  let cursor: string | undefined;
  for (const instruction of instructions) {
    for (const entry of [...(instruction.entries ?? []), instruction.entry]) {
      const content = entry?.content;
      if (
        (content?.cursorType ?? content?.cursor_type)?.toLowerCase() ===
          "bottom" &&
        content?.value
      )
        cursor = content.value;
    }
  }
  return cursor;
}

/** X can return the same bottom cursor indefinitely, even on empty pages. */
export function nextCursor(
  page: { nextCursor?: string },
  _pages: unknown,
  _current: unknown,
  previous: readonly unknown[]
) {
  const cursor = page.nextCursor;
  return cursor && !previous.includes(cursor) ? cursor : undefined;
}

export type TimelineOperation =
  | "HomeTimeline"
  | "HomeLatestTimeline"
  | "Bookmarks"
  | "BookmarkFolderTimeline"
  | "UserTweets"
  | "UserTweetsAndReplies"
  | "UserMedia"
  | "UserHighlightsTweets"
  | "Likes";

interface Timeline {
  instructions?: TimelineInstruction[];
}
interface TimelineContainer {
  timeline?: Timeline;
}
interface UserTimelines {
  timeline_v2?: TimelineContainer;
  timeline?: TimelineContainer;
  profile_user_originals_timeline?: TimelineContainer;
}

export interface TimelineData {
  home?: { home_timeline_urt?: Timeline };
  bookmark_timeline_v2?: TimelineContainer;
  bookmark_collection_timeline?: TimelineContainer;
  user?: { result?: UserTimelines };
  user_result_by_screen_name?: { result?: UserTimelines };
  user_result_by_rest_id?: { result?: UserTimelines };
}

/** A missing timeline is different from an empty page, which is valid. */
export function timelineInstructions(
  operation: TimelineOperation,
  data?: TimelineData
): TimelineInstruction[] | undefined {
  switch (operation) {
    case "HomeTimeline":
    case "HomeLatestTimeline":
      return data?.home?.home_timeline_urt?.instructions;
    case "Bookmarks":
      return data?.bookmark_timeline_v2?.timeline?.instructions;
    case "BookmarkFolderTimeline":
      return data?.bookmark_collection_timeline?.timeline?.instructions;
    default: {
      const user =
        data?.user_result_by_screen_name?.result ??
        data?.user_result_by_rest_id?.result ??
        data?.user?.result;
      const originals =
        operation === "UserTweets"
          ? user?.profile_user_originals_timeline
          : undefined;
      return (originals ?? user?.timeline_v2 ?? user?.timeline)?.timeline
        ?.instructions;
    }
  }
}
