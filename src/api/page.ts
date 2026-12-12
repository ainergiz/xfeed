import type { ParsedUrl } from "@/lib/url-parser";

import { readLimitedBody } from "@/lib/response";

import type { ProfileResponse } from "./profile";
import type { TimelineData, TimelineInstruction } from "./timeline";
import type { GraphqlTweetResult } from "./types";

export type Page =
  | Exclude<ParsedUrl, { type: "invalid" }>
  | { type: "home" }
  | { type: "bookmarks" };

export class PageError extends Error {
  constructor(public status: number) {
    super(`X returned HTTP ${status}`);
  }
}

function pageUrl(page: Page) {
  if (page.type === "home") return "https://x.com/home";
  if (page.type === "bookmarks") return "https://x.com/i/bookmarks";
  if (!/^\w{1,15}$/.test(page.username)) throw new Error("Invalid X handle");
  if (page.type === "profile") return `https://x.com/${page.username}`;
  if (!/^\d+$/.test(page.tweetId)) throw new Error("Invalid post ID");
  return `https://x.com/${page.username}/status/${page.tweetId}`;
}

/** X redirects shared /i/status links to the author's post. Only allow one
 * canonical move to the same post on x.com, without query parameters. */
export async function readPage(
  page: Page,
  session?: { cookie: string; userAgent: string }
): Promise<string> {
  const url = pageUrl(page);
  const request: RequestInit = {
    credentials: "omit",
    redirect: "manual",
    headers: {
      Accept: "text/html",
      ...(session && {
        cookie: session.cookie,
        "user-agent": session.userAgent,
      }),
    },
    signal: AbortSignal.timeout(15_000),
  };
  let response = await fetch(url, request);
  if (
    page.type === "tweet" &&
    [301, 302, 303, 307, 308].includes(response.status)
  ) {
    const location = response.headers.get("location");
    await response.body?.cancel();
    const target = location && new URL(location, url);
    const match =
      target && /^\/(\w{1,15})\/status\/(\d+)\/?$/.exec(target.pathname);
    if (
      !target ||
      target.origin !== "https://x.com" ||
      !match ||
      match[2] !== page.tweetId
    ) {
      throw new Error("Unexpected post redirect");
    }
    response = await fetch(pageUrl({ ...page, username: match[1]! }), request);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PageError(response.status);
  }
  const bytes = await readLimitedBody(response, 4 * 1024 * 1024);
  return new TextDecoder().decode(bytes);
}

type PageData = TimelineData &
  NonNullable<ProfileResponse["data"]> & {
    tweet_result_by_rest_id?: { result?: GraphqlTweetResult };
    threaded_conversation_with_injections_v2?: {
      instructions?: TimelineInstruction[];
    };
  };

interface PageResult {
  data: PageData;
  operation?: string;
  queryId?: string;
}

/** Decode the embedded Relay JSON strings without running any page code.
 * Pair named requests with their responses by ID. Older pages and standalone
 * payloads may only contain the result, with no operation metadata. */
export function* pageResults(html: string): Generator<PageResult> {
  const operations = new Map<string, string>();
  const requests =
    /\bkey\s*:\s*"([\w-]{1,80})\{(?:[^"\\]|\\.)*"\s*,\s*name\s*:\s*"(\w+)"/g;
  for (const match of html.matchAll(requests))
    operations.set(match[1]!, match[2]!);

  const values =
    /(?:\bkey\s*:\s*"([\w-]{1,80})\{(?:[^"\\]|\\.)*"\s*,\s*result:\$R\[\d+\]=\{kind:0,)?\bvalue\s*:\s*("\{\\"data\\"\s*:(?:[^"\\]|\\.)*")/g;
  for (const match of html.matchAll(values)) {
    try {
      const payload = JSON.parse(JSON.parse(match[2]!));
      const queryId = match[1];
      if (payload?.data && typeof payload.data === "object") {
        yield {
          data: payload.data,
          queryId,
          operation: queryId ? operations.get(queryId) : undefined,
        };
      }
    } catch {
      // Ignore unrelated or incomplete entries.
    }
  }
}
