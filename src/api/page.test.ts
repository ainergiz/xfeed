import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";

import { XClient } from "./client";
import { getPublicPosts } from "./public-page";
import { runtimeQueryIds } from "./query-ids";

const cookies = {
  authToken: "test",
  ct0: "fake",
  cookieHeader: null,
  source: null,
};
const photo = {
  rest_id: "123",
  core: {
    user_results: { result: { core: { screen_name: "ada", name: "Ada" } } },
  },
  details: { full_text: "Photo from the page" },
  media_entities2: [
    { type: "photo", media_url_https: "https://pbs.twimg.com/media/test.jpg" },
  ],
};
const timeline = {
  instructions: [
    {
      entries: [
        { content: { content: { tweet_results: { result: photo } } } },
        { content: { cursor_type: "Bottom", value: "next" } },
      ],
    },
  ],
};

function relay(name: string, data: unknown) {
  const key = JSON.stringify(name + '-id{"variables":true}');
  const value = JSON.stringify(JSON.stringify({ data }));
  return `$R[0]={kind:0,requestId:0,key:${key},name:"${name}"},$R[1]={kind:1,requestId:0,key:${key},result:$R[2]={kind:0,value:${value}}}`;
}

function routes(handle: (url: string, init?: RequestInit) => Response) {
  return spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
        handle(String(url), init),
      { preconnect: fetch.preconnect }
    )
  );
}

const missing = () => new Response("", { status: 404 });

beforeEach(() => {
  spyOn(runtimeQueryIds, "getQueryId").mockResolvedValue(null);
  spyOn(runtimeQueryIds, "refresh").mockResolvedValue(null);
});
afterEach(() => mock.restore());

describe("shared links", () => {
  it("follows one canonical redirect without cookies or tracking parameters", async () => {
    const requests = routes((url) =>
      url.includes("/i/status/")
        ? new Response(null, {
            status: 307,
            headers: { location: "/ada/status/123?src=app" },
          })
        : new Response(
            relay("TweetResultByRestId", {
              tweet_result_by_rest_id: { result: photo },
            })
          )
    );
    const result = await getPublicPosts("https://x.com/i/web/status/123");
    expect(result.ok && result.value[0]?.id).toBe("123");
    expect(requests.mock.calls.map(([url]) => url)).toEqual([
      "https://x.com/i/status/123",
      "https://x.com/ada/status/123",
    ]);
    for (const [, init] of requests.mock.calls) {
      expect(init?.credentials).toBe("omit");
      expect(new Headers(init?.headers).has("cookie")).toBe(false);
    }
  });

  it("refuses another origin, another ID and login redirects", async () => {
    for (const location of [
      "https://example.org/ada/status/123",
      "/ada/status/222",
      "/i/flow/login",
    ]) {
      const requests = routes(
        () => new Response(null, { status: 307, headers: { location } })
      );
      expect((await getPublicPosts("https://x.com/i/status/123")).ok).toBe(
        false
      );
      expect(requests).toHaveBeenCalledTimes(1);
      requests.mockRestore();
    }
  });
});

describe("fallback after missing operation IDs", () => {
  it("uses only the matching home tab, then requests the next cursor with the updated ID", async () => {
    const client = new XClient({ cookies });
    const data = { home: { home_timeline_urt: timeline } };
    const requests = routes((url) => {
      if (url === "https://x.com/home")
        return new Response(relay("HomeTimeline", data));
      if (url.includes("/HomeTimeline-id/HomeTimeline?"))
        return Response.json({ data });
      return missing();
    });
    const first = await client.getHomeTimeline();
    expect(first.success && first.tweets[0]?.media?.[0]?.type).toBe("photo");
    expect(first.success && first.nextCursor).toBe("next");
    const next = await client.getHomeTimeline(20, "next");
    expect(next.success).toBe(true);
    const call = new URL(String(requests.mock.calls.at(-1)?.[0]));
    expect(call.pathname).toEndWith("/HomeTimeline-id/HomeTimeline");
    expect(JSON.parse(call.searchParams.get("variables")!).cursor).toBe("next");
    const following = await client.getHomeLatestTimeline();
    expect(following.success).toBe(false);
  });

  it("stops on an access error on the account page", async () => {
    const client = new XClient({ cookies });
    const requests = routes((url) =>
      url === "https://x.com/i/bookmarks"
        ? new Response("", { status: 403 })
        : missing()
    );
    const result = await client.getBookmarksV2();
    expect(!result.success && result.error.type).toBe("auth_expired");
    expect(requests.mock.calls.at(-1)?.[0]).toBe("https://x.com/i/bookmarks");
  });

  it("falls back to the exact focal post, including its media", async () => {
    const client = new XClient({ cookies });
    routes((url) =>
      url === "https://x.com/i/status/123"
        ? new Response(
            relay("TweetDetail", {
              threaded_conversation_with_injections_v2: timeline,
            })
          )
        : missing()
    );
    const result = await client.getTweet("123");
    expect(result.tweet?.media?.[0]?.url).toBe(
      "https://pbs.twimg.com/media/test.jpg"
    );
  });

  it("reads the named profile and originals from separate results", async () => {
    const client = new XClient({ cookies });
    const html =
      relay("UserByScreenName", {
        user_result_by_screen_name: {
          result: { rest_id: "42", core: { screen_name: "ada", name: "Ada" } },
        },
      }) +
      relay("UserOriginalsTimeline", {
        user_result_by_screen_name: {
          result: { profile_user_originals_timeline: { timeline } },
        },
      });
    routes((url) =>
      url === "https://x.com/ada" ? new Response(html) : missing()
    );
    const user = await client.getUserByScreenName("ada");
    expect(user.user?.id).toBe("42");
    const posts = await client.getUserTweets("42", 20, "ada");
    expect(posts.tweets?.[0]?.id).toBe("123");
  });
});
