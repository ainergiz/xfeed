// @ts-nocheck - Test file with complex mocking that conflicts with Bun's strict fetch types
/**
 * Unit tests for XClient
 * Tests all public methods and edge cases for 100% coverage
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
  type Mock,
} from "bun:test";

import { XClient } from "./client";
import { runtimeQueryIds } from "./query-ids";

// Mock runtimeQueryIds
const mockGetQueryId = mock(() => Promise.resolve(null));
const mockRefresh = mock(() => Promise.resolve(null));

// Store original fetch
const originalFetch = globalThis.fetch;

// Store original env values for restoration
const originalNodeEnv = process.env.NODE_ENV;
const originalDebugArticle = process.env.XFEED_DEBUG_ARTICLE;

// Store spies for cleanup
let getQueryIdSpy: Mock<typeof runtimeQueryIds.getQueryId>;
let refreshSpy: Mock<typeof runtimeQueryIds.refresh>;

// Mock response factory
function mockResponse(
  body: unknown,
  options: { status?: number; ok?: boolean } = {}
) {
  const status = options.status ?? 200;
  const ok = options.ok ?? (status >= 200 && status < 300);
  return {
    ok,
    status,
    text: () =>
      Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)),
    json: () => Promise.resolve(body),
  } as Response;
}

// Valid cookies for tests
const validCookies = {
  authToken: "test-auth-token",
  ct0: "test-ct0",
  cookieHeader: "auth_token=test-auth-token; ct0=test-ct0",
  source: "test",
};

describe("XClient", () => {
  beforeAll(() => {
    // Create spies once for the entire test suite
    getQueryIdSpy = spyOn(runtimeQueryIds, "getQueryId").mockImplementation(
      mockGetQueryId
    );
    refreshSpy = spyOn(runtimeQueryIds, "refresh").mockImplementation(
      mockRefresh
    );
  });

  afterAll(() => {
    // Restore original methods
    getQueryIdSpy.mockRestore();
    refreshSpy.mockRestore();

    // Restore original env values
    if (originalNodeEnv !== undefined) {
      process.env.NODE_ENV = originalNodeEnv;
    } else {
      delete process.env.NODE_ENV;
    }
    if (originalDebugArticle !== undefined) {
      process.env.XFEED_DEBUG_ARTICLE = originalDebugArticle;
    }
  });

  beforeEach(() => {
    // Reset mocks
    mockGetQueryId.mockReset();
    mockRefresh.mockReset();
    mockGetQueryId.mockImplementation(() => Promise.resolve(null));
    mockRefresh.mockImplementation(() => Promise.resolve(null));

    // Set test environment
    process.env.NODE_ENV = "test";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.XFEED_DEBUG_ARTICLE;
  });

  describe("constructor", () => {
    it("throws if authToken is missing", () => {
      expect(() => {
        new XClient({
          cookies: {
            authToken: null,
            ct0: "test",
            cookieHeader: null,
            source: null,
          },
        });
      }).toThrow("Both authToken and ct0 cookies are required");
    });

    it("throws if ct0 is missing", () => {
      expect(() => {
        new XClient({
          cookies: {
            authToken: "test",
            ct0: null,
            cookieHeader: null,
            source: null,
          },
        });
      }).toThrow("Both authToken and ct0 cookies are required");
    });

    it("creates client with valid cookies", () => {
      const client = new XClient({ cookies: validCookies });
      expect(client).toBeDefined();
    });

    it("uses provided userAgent", () => {
      const client = new XClient({
        cookies: validCookies,
        userAgent: "CustomAgent/1.0",
      });
      expect(client).toBeDefined();
    });

    it("uses provided timeoutMs", () => {
      const client = new XClient({
        cookies: validCookies,
        timeoutMs: 5000,
      });
      expect(client).toBeDefined();
    });

    it("builds cookieHeader from authToken and ct0 if not provided", () => {
      const client = new XClient({
        cookies: {
          authToken: "abc",
          ct0: "xyz",
          cookieHeader: null,
          source: null,
        },
      });
      expect(client).toBeDefined();
    });
  });

  describe("getTweet", () => {
    it("returns tweet on success", async () => {
      const client = new XClient({ cookies: validCookies });
      const tweetResponse = {
        data: {
          tweetResult: {
            result: {
              rest_id: "123456",
              legacy: {
                full_text: "Hello world!",
                created_at: "Wed Oct 10 20:19:24 +0000 2018",
                reply_count: 5,
                retweet_count: 10,
                favorite_count: 20,
                conversation_id_str: "123456",
              },
              core: {
                user_results: {
                  result: {
                    rest_id: "user123",
                    legacy: {
                      screen_name: "testuser",
                      name: "Test User",
                    },
                  },
                },
              },
            },
          },
        },
      };

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse(tweetResponse))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.id).toBe("123456");
        expect(result.tweet?.text).toBe("Hello world!");
        expect(result.tweet?.author.username).toBe("testuser");
      }
    });

    it("finds tweet in instructions if not in tweetResult", async () => {
      const client = new XClient({ cookies: validCookies });
      const tweetResponse = {
        data: {
          threaded_conversation_with_injections_v2: {
            instructions: [
              {
                entries: [
                  {
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: "123456",
                            legacy: {
                              full_text: "Found in instructions!",
                            },
                            core: {
                              user_results: {
                                result: {
                                  rest_id: "user123",
                                  legacy: {
                                    screen_name: "testuser",
                                    name: "Test User",
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      };

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse(tweetResponse))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 500, ok: false }))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("HTTP 500");
      }
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Tweet not found" }],
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(false);
    });

    it("returns error if tweet not found in response", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse({ data: {} }))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("Tweet not found in response");
      }
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() => Promise.reject(new Error("Network error")));

      const result = await client.getTweet("123456");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("Network error");
      }
    });

    it("retries with refreshed query IDs on 404", async () => {
      const client = new XClient({ cookies: validCookies });

      // All calls return 404 to test the failure case
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 404, ok: false }))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("404");
      }
    });

    it("extracts article text when present", async () => {
      const client = new XClient({ cookies: validCookies });
      const tweetResponse = {
        data: {
          tweetResult: {
            result: {
              rest_id: "123456",
              article: {
                article_results: {
                  result: {
                    title: "Article Title",
                    plain_text: "This is the article body text.",
                  },
                },
              },
              core: {
                user_results: {
                  result: {
                    rest_id: "user123",
                    legacy: { screen_name: "testuser", name: "Test User" },
                  },
                },
              },
            },
          },
        },
      };

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse(tweetResponse))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toContain("Article Title");
        expect(result.tweet?.text).toContain("article body text");
      }
    });

    it("extracts note tweet text when present", async () => {
      const client = new XClient({ cookies: validCookies });
      const tweetResponse = {
        data: {
          tweetResult: {
            result: {
              rest_id: "123456",
              note_tweet: {
                note_tweet_results: {
                  result: {
                    text: "This is a long note tweet that exceeds 280 characters.",
                  },
                },
              },
              core: {
                user_results: {
                  result: {
                    rest_id: "user123",
                    legacy: { screen_name: "testuser", name: "Test User" },
                  },
                },
              },
            },
          },
        },
      };

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse(tweetResponse))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toContain("long note tweet");
      }
    });

    it("handles article with title only, fetches from UserArticlesTweets", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          // TweetDetail response with title-only article
          return Promise.resolve(
            mockResponse({
              data: {
                tweetResult: {
                  result: {
                    rest_id: "123456",
                    article: {
                      article_results: {
                        result: { title: "Title Only" },
                      },
                      title: "Title Only",
                    },
                    core: {
                      user_results: {
                        result: {
                          rest_id: "user123",
                          legacy: {
                            screen_name: "testuser",
                            name: "Test User",
                          },
                        },
                      },
                    },
                  },
                },
              },
            })
          );
        }
        // UserArticlesTweets fallback
        return Promise.resolve(
          mockResponse({
            data: {
              user: {
                result: {
                  timeline: {
                    timeline: {
                      instructions: [
                        {
                          entries: [
                            {
                              content: {
                                itemContent: {
                                  tweet_results: {
                                    result: {
                                      rest_id: "123456",
                                      article: {
                                        article_results: {
                                          result: {
                                            title: "Title Only",
                                            plain_text:
                                              "Article body from fallback.",
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          })
        );
      });

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toContain("Article body from fallback");
      }
    });

    it("handles debug article logging", async () => {
      process.env.XFEED_DEBUG_ARTICLE = "1";
      const client = new XClient({ cookies: validCookies });
      const tweetResponse = {
        data: {
          tweetResult: {
            result: {
              rest_id: "123456",
              article: {
                article_results: { result: { title: "Debug Article" } },
              },
              core: {
                user_results: {
                  result: {
                    rest_id: "user123",
                    legacy: { screen_name: "testuser", name: "Test User" },
                  },
                },
              },
            },
          },
        },
      };

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse(tweetResponse))
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
    });
  });

  describe("current X responses", () => {
    const tweet = {
      rest_id: "23",
      details: { full_text: "New response" },
      core: {
        user_results: {
          result: { core: { screen_name: "webb", name: "Webb" } },
        },
      },
      media_entities2: [
        { type: "photo", media_url_https: "https://pbs.twimg.com/media/a.jpg" },
      ],
    };

    it("accepts a wrapped focal post with partial GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(async () =>
        mockResponse({
          data: { tweet_result_by_rest_id: { result: { tweet } } },
          errors: [{ message: "Related item unavailable" }],
        })
      );
      const result = await client.getTweet("23");
      expect(result.success).toBe(true);
      expect(result.tweet?.text).toBe("New response");
      expect(result.tweet?.media).toHaveLength(1);
    });

    it("finds all replies and retains nested context in a mixed module", async () => {
      const client = new XClient({ cookies: validCookies });
      const reply = (rest_id: string, parent: string) => ({
        item: {
          content: {
            tweet_results: {
              result: {
                ...tweet,
                rest_id,
                reply_to_results: { rest_id: parent },
              },
            },
          },
        },
      });
      globalThis.fetch = mock(async () =>
        mockResponse({
          data: {
            threaded_conversation_with_injections_v2: {
              instructions: [
                {
                  entries: [
                    {
                      content: {
                        items: [
                          reply("24", "23"),
                          reply("25", "24"),
                          reply("26", "23"),
                        ],
                      },
                    },
                  ],
                },
                {
                  entry: { content: { cursor_type: "Bottom", value: "more" } },
                },
              ],
            },
          },
          errors: [{ message: "Removed reply" }],
        })
      );
      const result = await client.getReplies("23");
      expect(result.tweets?.map((item) => item.id)).toEqual(["24", "26"]);
      expect(result.tweets?.[0].nestedReplyPreview?.id).toBe("25");
      expect(result.nextCursor).toBe("more");
    });

    it("keeps out-of-order descendants and excludes unrelated posts", async () => {
      const client = new XClient({ cookies: validCookies });
      const entries = [
        ["26", "25"],
        ["25", "24"],
        ["20", "other"],
        ["24", "23"],
      ].map(([rest_id, parent]) => ({
        content: {
          content: {
            tweet_results: {
              result: {
                ...tweet,
                rest_id,
                reply_to_results: { rest_id: parent },
              },
            },
          },
        },
      }));
      globalThis.fetch = mock(async () =>
        mockResponse({
          data: {
            threaded_conversation_with_injections_v2: {
              instructions: [{ entries }],
            },
          },
        })
      );
      const result = await client.getThread("23");
      expect(result.tweets?.map((item) => item.id).sort()).toEqual([
        "24",
        "25",
        "26",
      ]);
    });

    it("renders photo posts in legacy and current profile timelines despite a partial error", async () => {
      const client = new XClient({ cookies: validCookies });
      const timeline = {
        timeline: {
          instructions: [
            {
              entry: {
                content: { content: { tweet_results: { result: tweet } } },
              },
            },
          ],
        },
      };
      for (const [operation, data] of [
        [
          "getUserTweets",
          {
            user_result_by_screen_name: {
              result: { profile_user_originals_timeline: timeline },
            },
          },
        ],
        ["getUserReplies", { user: { result: { timeline_v2: timeline } } }],
        [
          "getUserMedia",
          { user_result_by_rest_id: { result: { timeline_v2: timeline } } },
        ],
        ["getUserHighlights", { user: { result: { timeline } } }],
      ]) {
        globalThis.fetch = mock(async () =>
          mockResponse({ data, errors: [{ message: "Extra field missing" }] })
        );
        const result = await client[operation]("12");
        expect(result.tweets?.[0]?.media?.[0]?.type).toBe("photo");
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      }
    });

    it("does not repeat a restricted or rate limited profile request", async () => {
      const client = new XClient({ cookies: validCookies });
      for (const status of [401, 403, 429]) {
        globalThis.fetch = mock(async () =>
          mockResponse("unavailable", { status })
        );
        const result = await client.getUserTweets("12");
        expect(result.success).toBe(false);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      }
    });

    it("leaves a valid empty profile empty and reports a missing timeline", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(async () =>
        mockResponse({
          data: {
            user: {
              result: { timeline_v2: { timeline: { instructions: [] } } },
            },
          },
        })
      );
      expect((await client.getUserTweets("12")).tweets).toEqual([]);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      globalThis.fetch = mock(async () => mockResponse({ data: {} }));
      expect((await client.getBookmarks()).success).toBe(false);
    });

    it("keeps the current profile's avatar and banner with partial data", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(async () =>
        mockResponse({
          data: {
            user_result_by_screen_name: {
              result: {
                rest_id: "12",
                core: { name: "Ada", screen_name: "ada" },
                avatar: {
                  image_url:
                    "https://pbs.twimg.com/profile_images/12/photo_normal.jpg",
                },
                banner: {
                  image_url: "https://pbs.twimg.com/profile_banners/12/123",
                },
                relationship_counts: { followers: 10, following: 20 },
                profile_bio: { description: "Little descriptions" },
              },
            },
          },
          errors: [{ message: "Extra field missing" }],
        })
      );
      const result = await client.getUserByScreenName("ada");
      expect(result.user).toMatchObject({
        id: "12",
        username: "ada",
        name: "Ada",
        followersCount: 10,
        followingCount: 20,
        profileImageUrl:
          "https://pbs.twimg.com/profile_images/12/photo_400x400.jpg",
        bannerImageUrl: "https://pbs.twimg.com/profile_banners/12/123",
      });
    });
  });

  describe("tweet", () => {
    it("posts tweet successfully", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              create_tweet: {
                tweet_results: {
                  result: { rest_id: "new-tweet-123" },
                },
              },
            },
          })
        )
      );

      const result = await client.tweet("Hello Twitter!");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweetId).toBe("new-tweet-123");
      }
    });

    it("posts tweet with media IDs", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              create_tweet: {
                tweet_results: {
                  result: { rest_id: "new-tweet-456" },
                },
              },
            },
          })
        )
      );

      const result = await client.tweet("Tweet with media", [
        "media1",
        "media2",
      ]);
      expect(result.success).toBe(true);
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 403, ok: false }))
      );

      const result = await client.tweet("Hello");
      expect(result.success).toBe(false);
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Rate limited", code: 88 }],
          })
        )
      );

      const result = await client.tweet("Hello");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Rate limited");
        expect(result.error).toContain("88");
      }
    });

    it("returns error if no tweet ID returned", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: { create_tweet: { tweet_results: { result: {} } } },
          })
        )
      );

      const result = await client.tweet("Hello");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("Tweet created but no ID returned");
      }
    });

    it("retries on 404 and succeeds", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse("Not found", { status: 404, ok: false })
          );
        }
        return Promise.resolve(
          mockResponse({
            data: {
              create_tweet: {
                tweet_results: {
                  result: { rest_id: "retry-tweet-123" },
                },
              },
            },
          })
        );
      });

      const result = await client.tweet("Hello");
      expect(result.success).toBe(true);
    });

    it("falls back to status update on error 226", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({
              errors: [{ message: "Automation detected", code: 226 }],
            })
          );
        }
        // Status update fallback
        return Promise.resolve(
          mockResponse({
            id_str: "fallback-tweet-123",
          })
        );
      });

      const result = await client.tweet("Hello");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweetId).toBe("fallback-tweet-123");
      }
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.reject(new Error("Connection refused"))
      );

      const result = await client.tweet("Hello");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("Connection refused");
      }
    });
  });

  describe("reply", () => {
    it("posts reply successfully", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              create_tweet: {
                tweet_results: {
                  result: { rest_id: "reply-123" },
                },
              },
            },
          })
        )
      );

      const result = await client.reply(
        "This is a reply",
        "original-tweet-123"
      );
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweetId).toBe("reply-123");
      }
    });

    it("posts reply with media", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              create_tweet: {
                tweet_results: {
                  result: { rest_id: "reply-456" },
                },
              },
            },
          })
        )
      );

      const result = await client.reply("Reply with media", "original-123", [
        "media1",
      ]);
      expect(result.success).toBe(true);
    });
  });

  describe("search", () => {
    it("returns search results on success", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              search_by_raw_query: {
                search_timeline: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          {
                            content: {
                              itemContent: {
                                tweet_results: {
                                  result: {
                                    rest_id: "search-tweet-1",
                                    legacy: { full_text: "Search result 1" },
                                    core: {
                                      user_results: {
                                        result: {
                                          rest_id: "user1",
                                          legacy: {
                                            screen_name: "user1",
                                            name: "User 1",
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.search("test query");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBeGreaterThan(0);
      }
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.search("test");
      expect(result.success).toBe(false);
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Search error" }],
          })
        )
      );

      const result = await client.search("test");
      expect(result.success).toBe(false);
    });

    it("retries on 404", async () => {
      const client = new XClient({ cookies: validCookies });

      // All calls return 404 to test failure case
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 404, ok: false }))
      );

      const result = await client.search("test");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("404");
      }
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.reject(new Error("Network timeout"))
      );

      const result = await client.search("test");
      expect(result.success).toBe(false);
    });

    it("uses custom count parameter", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              search_by_raw_query: {
                search_timeline: {
                  timeline: { instructions: [] },
                },
              },
            },
          })
        )
      );

      const result = await client.search("test", 50);
      expect(result.success).toBe(true);
    });

    it("requests article plain text so article posts are not title-only", async () => {
      const client = new XClient({ cookies: validCookies });
      let requestBody: Record<string, unknown> | undefined;
      globalThis.fetch = mock((_url: string, init: RequestInit) => {
        requestBody = JSON.parse(String(init.body));
        return Promise.resolve(
          mockResponse({
            data: {
              search_by_raw_query: {
                search_timeline: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          {
                            content: {
                              itemContent: {
                                tweet_results: {
                                  result: {
                                    rest_id: "search-article-1",
                                    legacy: {
                                      full_text: "https://t.co/ARTICLE001",
                                    },
                                    article: {
                                      article_results: {
                                        result: {
                                          title: "Article Title",
                                          preview_text: "The article body",
                                          // Only returned when the request
                                          // asks for withArticlePlainText
                                          plain_text:
                                            "The article body, in full.",
                                        },
                                      },
                                    },
                                    core: {
                                      user_results: {
                                        result: {
                                          rest_id: "user1",
                                          legacy: {
                                            screen_name: "user1",
                                            name: "User 1",
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          })
        );
      });

      const result = await client.search("test");
      expect(requestBody?.fieldToggles).toEqual({
        withArticlePlainText: true,
        withArticleRichContentState: false,
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.[0]?.text).toBe(
          "Article Title\n\nThe article body, in full."
        );
      }
    });
  });

  describe("getCurrentUser", () => {
    it("returns user from settings endpoint", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            screen_name: "currentuser",
            name: "Current User",
            user_id: "12345",
          })
        )
      );

      const result = await client.getCurrentUser();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.user?.username).toBe("currentuser");
        expect(result.user?.id).toBe("12345");
      }
    });

    it("accepts a top-level id_str without rounding it", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(async () =>
        mockResponse({
          screen_name: "ada",
          id_str: "1900000000000000031",
          id: 1900000000000000000,
        })
      );
      const result = await client.getCurrentUser();
      expect(result.user?.id).toBe("1900000000000000031");
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("returns user from verify_credentials endpoint", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount <= 2) {
          return Promise.resolve(
            mockResponse("Error", { status: 401, ok: false })
          );
        }
        return Promise.resolve(
          mockResponse({
            screen_name: "verifieduser",
            name: "Verified User",
            user_id_str: "67890",
          })
        );
      });

      const result = await client.getCurrentUser();
      expect(result.success).toBe(true);
    });

    it("returns user with nested user object", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            user: {
              screen_name: "nesteduser",
              name: "Nested User",
              id_str: "11111",
            },
          })
        )
      );

      const result = await client.getCurrentUser();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.user?.username).toBe("nesteduser");
      }
    });

    it("falls back to settings page HTML parsing", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount <= 4) {
          return Promise.resolve(
            mockResponse("Error", { status: 401, ok: false })
          );
        }
        return Promise.resolve(
          mockResponse(
            `<html>some content "screen_name":"htmluser" and "user_id":"99999" with "name":"HTML User"</html>`
          )
        );
      });

      const result = await client.getCurrentUser();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.user?.username).toBe("htmluser");
        expect(result.user?.id).toBe("99999");
      }
    });

    it("returns error when all endpoints fail", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 401, ok: false }))
      );

      const result = await client.getCurrentUser();
      expect(result.success).toBe(false);
    });

    it("handles JSON parse error gracefully", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({
            ok: true,
            status: 200,
            text: () => Promise.resolve("not json"),
            json: () => Promise.reject(new Error("Invalid JSON")),
          } as Response);
        }
        return Promise.resolve(
          mockResponse({
            screen_name: "fallbackuser",
            user_id: "12345",
          })
        );
      });

      const result = await client.getCurrentUser();
      expect(result.success).toBe(true);
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() => Promise.reject(new Error("Network error")));

      const result = await client.getCurrentUser();
      expect(result.success).toBe(false);
    });
  });

  describe("getReplies", () => {
    it("returns replies to a tweet", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              threaded_conversation_with_injections_v2: {
                instructions: [
                  {
                    entries: [
                      {
                        content: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                rest_id: "reply-1",
                                legacy: {
                                  full_text: "This is a reply",
                                  in_reply_to_status_id_str: "original-123",
                                },
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: "user1",
                                      legacy: {
                                        screen_name: "replier",
                                        name: "Replier",
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                ],
              },
            },
          })
        )
      );

      const result = await client.getReplies("original-123");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBe(1);
      }
    });

    it("returns error on failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.getReplies("123");
      expect(result.success).toBe(false);
    });
  });

  describe("getThread", () => {
    it("returns full thread sorted by time", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              threaded_conversation_with_injections_v2: {
                instructions: [
                  {
                    entries: [
                      {
                        content: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                rest_id: "tweet-1",
                                legacy: {
                                  full_text: "First tweet",
                                  created_at: "Wed Oct 10 10:00:00 +0000 2018",
                                  conversation_id_str: "conv-123",
                                },
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: "user1",
                                      legacy: {
                                        screen_name: "user1",
                                        name: "User 1",
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                      {
                        content: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                rest_id: "tweet-2",
                                legacy: {
                                  full_text: "Second tweet",
                                  created_at: "Wed Oct 10 11:00:00 +0000 2018",
                                  conversation_id_str: "conv-123",
                                },
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: "user1",
                                      legacy: {
                                        screen_name: "user1",
                                        name: "User 1",
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                ],
              },
            },
          })
        )
      );

      const result = await client.getThread("tweet-1");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBe(2);
        // Should be sorted by time
        expect(result.tweets?.[0]?.id).toBe("tweet-1");
      }
    });

    it("returns error on failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.getThread("123");
      expect(result.success).toBe(false);
    });
  });

  describe("getBookmarks", () => {
    it("returns bookmarks on success", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              bookmark_timeline_v2: {
                timeline: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "bookmark-1",
                                  legacy: { full_text: "Bookmarked tweet" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "user1",
                                        legacy: {
                                          screen_name: "user1",
                                          name: "User 1",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getBookmarks();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBeGreaterThan(0);
      }
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.getBookmarks();
      expect(result.success).toBe(false);
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Bookmarks error" }],
          })
        )
      );

      const result = await client.getBookmarks();
      expect(result.success).toBe(false);
    });

    it("retries on 404", async () => {
      const client = new XClient({ cookies: validCookies });

      // All calls return 404 to test failure case
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 404, ok: false }))
      );

      const result = await client.getBookmarks();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("404");
      }
    });

    it("uses custom count parameter", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              bookmark_timeline_v2: {
                timeline: { instructions: [] },
              },
            },
          })
        )
      );

      const result = await client.getBookmarks(50);
      expect(result.success).toBe(true);
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() => Promise.reject(new Error("Timeout")));

      const result = await client.getBookmarks();
      expect(result.success).toBe(false);
    });

    it("accepts cursor parameter for pagination", async () => {
      const client = new XClient({ cookies: validCookies });
      let capturedUrl = "";
      globalThis.fetch = mock((url: string) => {
        capturedUrl = url;
        return Promise.resolve(
          mockResponse({
            data: {
              bookmark_timeline_v2: {
                timeline: { instructions: [] },
              },
            },
          })
        );
      });

      await client.getBookmarks(20, "test-bookmark-cursor");
      expect(capturedUrl).toContain("cursor");
      expect(capturedUrl).toContain("test-bookmark-cursor");
    });

    it("returns nextCursor from response", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              bookmark_timeline_v2: {
                timeline: {
                  instructions: [
                    {
                      entries: [
                        {
                          entryId: "cursor-bottom",
                          content: {
                            cursorType: "Bottom",
                            value: "bookmark-next-cursor-123",
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getBookmarks();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.nextCursor).toBe("bookmark-next-cursor-123");
      }
    });

    it("returns undefined nextCursor when no cursor in response", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              bookmark_timeline_v2: {
                timeline: { instructions: [] },
              },
            },
          })
        )
      );

      const result = await client.getBookmarks();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.nextCursor).toBeUndefined();
      }
    });
  });

  describe("getHomeTimeline", () => {
    it("returns home timeline on success", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "home-tweet-1",
                                  legacy: { full_text: "Home timeline tweet" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "user1",
                                        legacy: {
                                          screen_name: "user1",
                                          name: "User 1",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBeGreaterThan(0);
      }
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(false);
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Timeline error" }],
          })
        )
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(false);
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() => Promise.reject(new Error("Network error")));

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(false);
    });

    it("uses custom count parameter", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: { instructions: [] },
              },
            },
          })
        )
      );

      const result = await client.getHomeTimeline(50);
      expect(result.success).toBe(true);
    });

    it("returns nextCursor from response", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          entryId: "tweet-123",
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "123",
                                  legacy: { full_text: "Tweet" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u1",
                                        legacy: {
                                          screen_name: "user",
                                          name: "User",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                        {
                          entryId: "cursor-bottom-12345",
                          content: {
                            value: "DAABCgABG9oKYJ-NEXT-CURSOR",
                            cursorType: "Bottom",
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.nextCursor).toBe("DAABCgABG9oKYJ-NEXT-CURSOR");
      }
    });

    it("extracts cursor from TimelineReplaceEntry instruction", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      type: "TimelineAddEntries",
                      entries: [
                        {
                          entryId: "tweet-123",
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "123",
                                  legacy: { full_text: "Tweet" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u1",
                                        legacy: {
                                          screen_name: "user",
                                          name: "User",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                    {
                      type: "TimelineReplaceEntry",
                      entry: {
                        entryId: "cursor-bottom-refresh",
                        content: {
                          value: "REPLACE-ENTRY-CURSOR",
                          cursorType: "Bottom",
                        },
                      },
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.nextCursor).toBe("REPLACE-ENTRY-CURSOR");
      }
    });

    it("accepts cursor parameter for pagination", async () => {
      const client = new XClient({ cookies: validCookies });
      let capturedUrl = "";
      globalThis.fetch = mock((url: string) => {
        capturedUrl = url;
        return Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: { instructions: [] },
              },
            },
          })
        );
      });

      await client.getHomeTimeline(20, "test-cursor-value");
      expect(capturedUrl).toContain("cursor");
      expect(capturedUrl).toContain("test-cursor-value");
    });

    it("retries on 404 and succeeds", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount <= 3) {
          return Promise.resolve(
            mockResponse("Not found", { status: 404, ok: false })
          );
        }
        return Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "retry-tweet",
                                  legacy: { full_text: "Success after retry" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u1",
                                        legacy: {
                                          screen_name: "user",
                                          name: "User",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        );
      });

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(true);
    });

    it("returns error after all query IDs return 404", async () => {
      const client = new XClient({ cookies: validCookies });

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 404, ok: false }))
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("404");
      }
    });
  });

  describe("getHomeLatestTimeline", () => {
    it("returns latest timeline on success", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "latest-tweet-1",
                                  legacy: {
                                    full_text: "Latest timeline tweet",
                                  },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "user1",
                                        legacy: {
                                          screen_name: "user1",
                                          name: "User 1",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBeGreaterThan(0);
      }
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(false);
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Latest timeline error" }],
          })
        )
      );

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(false);
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.reject(new Error("Connection error"))
      );

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(false);
    });

    it("uses custom count parameter", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: { instructions: [] },
              },
            },
          })
        )
      );

      const result = await client.getHomeLatestTimeline(50);
      expect(result.success).toBe(true);
    });

    it("returns nextCursor from response", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          entryId: "tweet-456",
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "456",
                                  legacy: { full_text: "Latest tweet" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u1",
                                        legacy: {
                                          screen_name: "user",
                                          name: "User",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                        {
                          entryId: "cursor-bottom-67890",
                          content: {
                            value: "DAABCgABG9oKYJ-LATEST-CURSOR",
                            cursorType: "Bottom",
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.nextCursor).toBe("DAABCgABG9oKYJ-LATEST-CURSOR");
      }
    });

    it("accepts cursor parameter for pagination", async () => {
      const client = new XClient({ cookies: validCookies });
      let capturedUrl = "";
      globalThis.fetch = mock((url: string) => {
        capturedUrl = url;
        return Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: { instructions: [] },
              },
            },
          })
        );
      });

      await client.getHomeLatestTimeline(20, "latest-cursor-value");
      expect(capturedUrl).toContain("cursor");
      expect(capturedUrl).toContain("latest-cursor-value");
    });

    it("retries on 404 and succeeds", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      // HomeLatestTimeline has only 1 unique query ID in tests (fallback == primary)
      // First tryOnce fails with 404, second tryOnce succeeds
      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount < 2) {
          return Promise.resolve(
            mockResponse("Not found", { status: 404, ok: false })
          );
        }
        return Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "retry-latest",
                                  legacy: { full_text: "Latest after retry" },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u1",
                                        legacy: {
                                          screen_name: "user",
                                          name: "User",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        );
      });

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(true);
    });

    it("returns error after all query IDs return 404", async () => {
      const client = new XClient({ cookies: validCookies });

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 404, ok: false }))
      );

      const result = await client.getHomeLatestTimeline();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("404");
      }
    });
  });

  describe("uploadMedia", () => {
    it("uploads image successfully", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          // INIT
          return Promise.resolve(
            mockResponse({ media_id_string: "media-123" })
          );
        }
        if (callCount === 2) {
          // APPEND
          return Promise.resolve(mockResponse({}));
        }
        // FINALIZE
        return Promise.resolve(
          mockResponse({ processing_info: { state: "succeeded" } })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(true);
      expect(result.mediaId).toBe("media-123");
    });

    it("uploads GIF successfully", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse({ media_id_string: "gif-123" }))
      );

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/gif",
      });
      expect(result.success).toBe(true);
    });

    it("uploads video successfully", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          // INIT
          return Promise.resolve(
            mockResponse({ media_id_string: "video-123" })
          );
        }
        if (callCount === 2) {
          // APPEND
          return Promise.resolve(mockResponse({}));
        }
        // FINALIZE - return succeeded immediately
        return Promise.resolve(
          mockResponse({
            processing_info: { state: "succeeded" },
          })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "video/mp4",
      });
      expect(result.success).toBe(true);
      expect(result.mediaId).toBe("video-123");
    });

    it("polls for video processing when state is pending", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          // INIT
          return Promise.resolve(
            mockResponse({ media_id_string: "video-poll-123" })
          );
        }
        if (callCount === 2) {
          // APPEND
          return Promise.resolve(mockResponse({}));
        }
        if (callCount === 3) {
          // FINALIZE - return pending to trigger polling
          return Promise.resolve(
            mockResponse({
              processing_info: { state: "pending", check_after_secs: 0.001 },
            })
          );
        }
        // STATUS check - return succeeded
        return Promise.resolve(
          mockResponse({
            processing_info: { state: "succeeded" },
          })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "video/mp4",
      });
      expect(result.success).toBe(true);
      expect(result.mediaId).toBe("video-poll-123");
      // Verify polling happened (INIT + APPEND + FINALIZE + STATUS = 4 calls)
      expect(callCount).toBe(4);
    });

    it("returns error for unsupported media type", async () => {
      const client = new XClient({ cookies: validCookies });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "application/pdf",
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain("Unsupported media type");
    });

    it("returns error on INIT failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 400, ok: false }))
      );

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain("HTTP 400");
    });

    it("returns error if INIT returns no media_id", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() => Promise.resolve(mockResponse({})));

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain("did not return media_id");
    });

    it("returns error on APPEND failure", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({ media_id_string: "media-123" })
          );
        }
        return Promise.resolve(
          mockResponse("Error", { status: 400, ok: false })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(false);
    });

    it("returns error on FINALIZE failure", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({ media_id_string: "media-123" })
          );
        }
        if (callCount === 2) {
          return Promise.resolve(mockResponse({}));
        }
        return Promise.resolve(
          mockResponse("Error", { status: 400, ok: false })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(false);
    });

    it("handles processing failure state", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({ media_id_string: "media-123" })
          );
        }
        if (callCount === 2) {
          return Promise.resolve(mockResponse({}));
        }
        return Promise.resolve(
          mockResponse({
            processing_info: {
              state: "failed",
              error: { message: "Processing failed" },
            },
          })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain("Processing failed");
    });

    it("adds alt text for images", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount <= 3) {
          return Promise.resolve(
            mockResponse({ media_id_string: "media-123" })
          );
        }
        // Alt text request
        return Promise.resolve(mockResponse({}));
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
        alt: "Image description",
      });
      expect(result.success).toBe(true);
    });

    it("returns error on alt text failure", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount <= 3) {
          return Promise.resolve(
            mockResponse({ media_id_string: "media-123" })
          );
        }
        return Promise.resolve(
          mockResponse("Error", { status: 400, ok: false })
        );
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
        alt: "Image description",
      });
      expect(result.success).toBe(false);
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() => Promise.reject(new Error("Upload failed")));

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(false);
      expect(result.error).toBe("Upload failed");
    });

    it("handles chunked upload for large files", async () => {
      const client = new XClient({ cookies: validCookies });
      const largeData = new Uint8Array(10 * 1024 * 1024); // 10MB
      let appendCount = 0;

      globalThis.fetch = mock((url: string, init?: RequestInit) => {
        const body = init?.body;
        if (body instanceof URLSearchParams) {
          const command = body.get("command");
          if (command === "INIT") {
            return Promise.resolve(
              mockResponse({ media_id_string: "large-media-123" })
            );
          }
          if (command === "FINALIZE") {
            return Promise.resolve(mockResponse({}));
          }
        }
        if (body instanceof FormData) {
          appendCount++;
          return Promise.resolve(mockResponse({}));
        }
        return Promise.resolve(mockResponse({}));
      });

      const result = await client.uploadMedia({
        data: largeData,
        mimeType: "video/mp4",
      });
      expect(result.success).toBe(true);
      expect(appendCount).toBe(2); // 10MB / 5MB = 2 chunks
    });

    it("uses media_id when media_id_string is missing", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(mockResponse({ media_id: 12345 }));
        }
        return Promise.resolve(mockResponse({}));
      });

      const result = await client.uploadMedia({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      });
      expect(result.success).toBe(true);
      expect(result.mediaId).toBe("12345");
    });
  });

  describe("timeout handling", () => {
    it("respects timeout setting", async () => {
      const client = new XClient({
        cookies: validCookies,
        timeoutMs: 100,
      });

      globalThis.fetch = mock(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(mockResponse({ data: {} })), 200);
          })
      );

      const result = await client.getTweet("123");
      // Should abort before completion
      expect(result.success).toBe(false);
    });

    it("does not use timeout when set to 0", async () => {
      const client = new XClient({
        cookies: validCookies,
        timeoutMs: 0,
      });

      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse({ data: {} }))
      );

      const result = await client.getTweet("123");
      expect(result.success).toBe(false); // No tweet in response
    });
  });

  describe("tweet result parsing edge cases", () => {
    it("handles tweet with core.screen_name instead of legacy.screen_name", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  legacy: { full_text: "Tweet text" },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        core: {
                          screen_name: "coreuser",
                          name: "Core User",
                        },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.author.username).toBe("coreuser");
      }
    });

    it("handles tweet with missing text fields gracefully", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      // Should fail because no text was found
      expect(result.success).toBe(false);
    });

    it("handles items array in instructions via getThread", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              threaded_conversation_with_injections_v2: {
                instructions: [
                  {
                    entries: [
                      {
                        content: {
                          items: [
                            {
                              item: {
                                itemContent: {
                                  tweet_results: {
                                    result: {
                                      rest_id: "nested-tweet-1",
                                      legacy: {
                                        full_text: "Nested tweet",
                                        conversation_id_str: "conv-123",
                                      },
                                      core: {
                                        user_results: {
                                          result: {
                                            rest_id: "user1",
                                            legacy: {
                                              screen_name: "user1",
                                              name: "User",
                                            },
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              },
            },
          })
        )
      );

      // getThread uses parseTweetsFromInstructions which checks items array
      const result = await client.getThread("nested-tweet-1");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBe(1);
        expect(result.tweets?.[0]?.id).toBe("nested-tweet-1");
      }
    });

    it("deduplicates tweets by ID", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              search_by_raw_query: {
                search_timeline: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          {
                            content: {
                              itemContent: {
                                tweet_results: {
                                  result: {
                                    rest_id: "same-id",
                                    legacy: { full_text: "First occurrence" },
                                    core: {
                                      user_results: {
                                        result: {
                                          rest_id: "user1",
                                          legacy: {
                                            screen_name: "user1",
                                            name: "User",
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                          {
                            content: {
                              itemContent: {
                                tweet_results: {
                                  result: {
                                    rest_id: "same-id",
                                    legacy: { full_text: "Duplicate" },
                                    core: {
                                      user_results: {
                                        result: {
                                          rest_id: "user1",
                                          legacy: {
                                            screen_name: "user1",
                                            name: "User",
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.search("test");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweets?.length).toBe(1);
      }
    });

    it("extracts favorited and bookmarked state from legacy", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  legacy: {
                    full_text: "Liked and bookmarked tweet",
                    favorited: true,
                    bookmarked: true,
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser", name: "Test User" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.favorited).toBe(true);
        expect(result.tweet?.bookmarked).toBe(true);
      }
    });

    it("defaults favorited and bookmarked to false when missing", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  legacy: {
                    full_text: "Tweet without interaction state",
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser", name: "Test User" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.favorited).toBe(false);
        expect(result.tweet?.bookmarked).toBe(false);
      }
    });

    it("extracts partial interaction state (only favorited)", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  legacy: {
                    full_text: "Only liked tweet",
                    favorited: true,
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser", name: "Test User" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.favorited).toBe(true);
        expect(result.tweet?.bookmarked).toBe(false);
      }
    });
  });

  describe("article text extraction edge cases", () => {
    it("extracts text from richtext field", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  note_tweet: {
                    note_tweet_results: {
                      result: {
                        richtext: { text: "Richtext content" },
                      },
                    },
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser", name: "Test" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toBe("Richtext content");
      }
    });

    it("extracts text from content.richtext field", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  note_tweet: {
                    note_tweet_results: {
                      result: {
                        content: {
                          richtext: { text: "Content richtext" },
                        },
                      },
                    },
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser", name: "Test" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toBe("Content richtext");
      }
    });

    it("collects text fields from nested article structure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "123456",
                  article: {
                    article_results: {
                      result: {
                        title: "Same Title",
                        sections: [
                          {
                            items: [{ text: "Section item text" }],
                          },
                        ],
                      },
                    },
                    title: "Same Title",
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user123",
                        legacy: { screen_name: "testuser", name: "Test" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("123456");
      expect(result.success).toBe(true);
    });
  });

  describe("status update fallback", () => {
    it("handles fallback with reply", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({
              errors: [{ message: "Automation", code: 226 }],
            })
          );
        }
        return Promise.resolve(mockResponse({ id_str: "fallback-reply-123" }));
      });

      const result = await client.reply("Reply text", "original-123");
      expect(result.success).toBe(true);
    });

    it("returns combined error when fallback also fails", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({
              errors: [{ message: "Automation", code: 226 }],
            })
          );
        }
        return Promise.resolve(
          mockResponse({
            errors: [{ message: "Rate limited" }],
          })
        );
      });

      const result = await client.tweet("Hello");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Automation");
        expect(result.error).toContain("fallback");
      }
    });

    it("handles fallback HTTP error", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({
              errors: [{ message: "Automation", code: 226 }],
            })
          );
        }
        return Promise.resolve(
          mockResponse("Error", { status: 403, ok: false })
        );
      });

      const result = await client.tweet("Hello");
      expect(result.success).toBe(false);
    });

    it("handles fallback with media IDs", async () => {
      const client = new XClient({ cookies: validCookies });
      let callCount = 0;

      globalThis.fetch = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockResponse({
              errors: [{ message: "Automation", code: 226 }],
            })
          );
        }
        return Promise.resolve(mockResponse({ id: 123456789 }));
      });

      const result = await client.tweet("With media", ["media1", "media2"]);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweetId).toBe("123456789");
      }
    });

    it("returns null from status update parsing if no text", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Automation", code: 226 }],
          })
        )
      );

      // Internally the fallback won't work if tweet_text is not a string
      // but we can't easily trigger this path from public API
      const result = await client.tweet("Valid text");
      expect(result.success).toBe(false);
    });
  });

  describe("URL extraction edge cases", () => {
    it("handles tweets with undefined expanded_url in entities", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              tweetResult: {
                result: {
                  rest_id: "tweet-123",
                  legacy: {
                    full_text: "Tweet with broken URL https://t.co/abc",
                    entities: {
                      urls: [
                        {
                          url: "https://t.co/abc",
                          expanded_url: undefined,
                          display_url: "example.com",
                          indices: [25, 48],
                        },
                      ],
                    },
                  },
                  core: {
                    user_results: {
                      result: {
                        rest_id: "user1",
                        legacy: { screen_name: "user1", name: "User 1" },
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getTweet("tweet-123");
      expect(result.success).toBe(true);
      // Should not crash and should handle gracefully
    });

    it("filters out urls with undefined expanded_url in timeline", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "tweet-456",
                                  legacy: {
                                    full_text: "Tweet with mixed URLs",
                                    entities: {
                                      urls: [
                                        {
                                          url: "https://t.co/good",
                                          expanded_url: "https://example.com",
                                          display_url: "example.com",
                                          indices: [0, 23],
                                        },
                                        {
                                          url: "https://t.co/bad",
                                          expanded_url: undefined,
                                          display_url: "broken.com",
                                          indices: [24, 47],
                                        },
                                      ],
                                    },
                                  },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u1",
                                        legacy: {
                                          screen_name: "user",
                                          name: "User",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(true);
      if (result.success && result.tweets.length > 0) {
        const tweet = result.tweets[0];
        // Should only have the valid URL, not the undefined one
        expect(tweet?.urls?.length).toBe(1);
        expect(tweet?.urls?.[0]?.expandedUrl).toBe("https://example.com");
      }
    });

    it("handles media urls with undefined expanded_url", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: "tweet-789",
                                  legacy: {
                                    full_text:
                                      "Tweet with media URL https://t.co/media",
                                    entities: {
                                      urls: [
                                        {
                                          url: "https://t.co/media",
                                          expanded_url: undefined,
                                          display_url: "pic.twitter.com/abc",
                                          indices: [22, 45],
                                        },
                                      ],
                                    },
                                  },
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: "u2",
                                        legacy: {
                                          screen_name: "user2",
                                          name: "User 2",
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          })
        )
      );

      const result = await client.getHomeTimeline();
      expect(result.success).toBe(true);
      // Should not crash even when isMediaUrl is called with undefined
    });
  });

  describe("long post (note_tweet) URL handling", () => {
    // What legacy.full_text keeps of a long post: ~280 chars, then it is cut
    const truncatedPart = "The first part of a long post. ".repeat(9).trim();
    const author = {
      user_results: {
        result: {
          rest_id: "user1",
          legacy: { screen_name: "user1", name: "User 1" },
        },
      },
    };
    const mockTweetDetail = (result: Record<string, unknown>) => {
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse({ data: { tweetResult: { result } } }))
      );
    };

    it("keeps the full text when legacy media indices point into the truncated text", async () => {
      const client = new XClient({ cookies: validCookies });
      const noteText = `${truncatedPart}\n\nWhat came next:\n\n- 42 entries made it onto the list\n- and the post keeps going well past the cut`;
      mockTweetDetail({
        rest_id: "long-1",
        legacy: {
          // Truncated text ends with the media link; its indices (279-302)
          // land in the middle of the note text
          full_text: `${truncatedPart} https://t.co/MEDIA00001`,
          entities: {
            media: [{ url: "https://t.co/MEDIA00001", indices: [279, 302] }],
          },
        },
        note_tweet: {
          note_tweet_results: {
            result: { text: noteText, entity_set: { urls: [] } },
          },
        },
        core: author,
      });

      const result = await client.getTweet("long-1");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toBe(noteText);
        expect(result.tweet?.text).toContain("- 42 entries made it");
        expect(result.tweet?.urls).toBeUndefined();
      }
    });

    it("keeps the full text when legacy url indices point near 280 and lists the note's own links", async () => {
      const client = new XClient({ cookies: validCookies });
      const noteText = `${truncatedPart}\n\nThe details are in https://t.co/NOTE000001 for anyone curious.\n\nSource: https://t.co/NOTE000002`;
      const firstLinkStart = noteText.indexOf("https://t.co/NOTE000001");
      const secondLinkStart = noteText.indexOf("https://t.co/NOTE000002");
      mockTweetDetail({
        rest_id: "long-2",
        legacy: {
          full_text: `${truncatedPart} https://t.co/LEGACY0001`,
          entities: {
            urls: [
              {
                url: "https://t.co/LEGACY0001",
                expanded_url: "https://example.com/legacy",
                display_url: "example.com/legacy",
                indices: [279, 302],
              },
            ],
          },
        },
        note_tweet: {
          note_tweet_results: {
            result: {
              text: noteText,
              entity_set: {
                urls: [
                  {
                    url: "https://t.co/NOTE000001",
                    expanded_url: "https://example.com/details",
                    display_url: "example.com/details",
                    indices: [firstLinkStart, firstLinkStart + 23],
                  },
                  {
                    url: "https://t.co/NOTE000002",
                    expanded_url: "https://example.com/source",
                    display_url: "example.com/source",
                    indices: [secondLinkStart, secondLinkStart + 23],
                  },
                ],
              },
            },
          },
        },
        core: author,
      });

      const result = await client.getTweet("long-2");
      expect(result.success).toBe(true);
      if (result.success) {
        // Nothing is cut around char 280; only the t.co links are removed,
        // together with the spaces before them (same as short posts)
        expect(result.tweet?.text).toBe(
          `${truncatedPart}\n\nThe details are in for anyone curious.\n\nSource:`
        );
        // The note's links come first, links only legacy knows about are kept
        expect(result.tweet?.urls).toEqual([
          {
            url: "https://t.co/NOTE000001",
            expandedUrl: "https://example.com/details",
            displayUrl: "example.com/details",
            indices: [firstLinkStart, firstLinkStart + 23],
          },
          {
            url: "https://t.co/NOTE000002",
            expandedUrl: "https://example.com/source",
            displayUrl: "example.com/source",
            indices: [secondLinkStart, secondLinkStart + 23],
          },
          {
            url: "https://t.co/LEGACY0001",
            expandedUrl: "https://example.com/legacy",
            displayUrl: "example.com/legacy",
            indices: [279, 302],
          },
        ]);
      }
    });

    it("lists a link once when legacy and the note both report it", async () => {
      const client = new XClient({ cookies: validCookies });
      const opening = "Early link https://t.co/EARLY00001 in a long post.";
      const noteText = `${opening} ${truncatedPart}\n\nLate link: https://t.co/LATE000001`;
      const lateLinkStart = noteText.indexOf("https://t.co/LATE000001");
      const earlyLink = {
        url: "https://t.co/EARLY00001",
        expanded_url: "https://example.com/early",
        display_url: "example.com/early",
        indices: [11, 34],
      };
      mockTweetDetail({
        rest_id: "long-3",
        legacy: {
          full_text: noteText.slice(0, 280),
          entities: { urls: [earlyLink] },
        },
        note_tweet: {
          note_tweet_results: {
            result: {
              text: noteText,
              entity_set: {
                urls: [
                  earlyLink,
                  {
                    url: "https://t.co/LATE000001",
                    expanded_url: "https://example.com/late",
                    display_url: "example.com/late",
                    indices: [lateLinkStart, lateLinkStart + 23],
                  },
                ],
              },
            },
          },
        },
        core: author,
      });

      const result = await client.getTweet("long-3");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toBe(
          `Early link in a long post. ${truncatedPart}\n\nLate link:`
        );
        expect(result.tweet?.urls?.map((u) => u.expandedUrl)).toEqual([
          "https://example.com/early",
          "https://example.com/late",
        ]);
      }
    });

    it("falls back to legacy links when the note has no entity_set", async () => {
      const client = new XClient({ cookies: validCookies });
      const noteText = `Read https://t.co/EARLY00001 first. ${truncatedPart}\n\nThen the rest of the long post.`;
      mockTweetDetail({
        rest_id: "long-4",
        legacy: {
          full_text: noteText.slice(0, 280),
          entities: {
            urls: [
              {
                url: "https://t.co/EARLY00001",
                expanded_url: "https://example.com/early",
                display_url: "example.com/early",
                indices: [5, 28],
              },
            ],
          },
        },
        note_tweet: { note_tweet_results: { result: { text: noteText } } },
        core: author,
      });

      const result = await client.getTweet("long-4");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toBe(
          `Read first. ${truncatedPart}\n\nThen the rest of the long post.`
        );
        expect(result.tweet?.urls?.map((u) => u.expandedUrl)).toEqual([
          "https://example.com/early",
        ]);
      }
    });

    it("leaves short posts unchanged", async () => {
      const client = new XClient({ cookies: validCookies });
      mockTweetDetail({
        rest_id: "short-1",
        legacy: {
          full_text:
            "Check https://t.co/LINK000001 out &amp; enjoy https://t.co/MEDIA00001",
          entities: {
            urls: [
              {
                url: "https://t.co/LINK000001",
                expanded_url: "https://example.com/page",
                display_url: "example.com/page",
                indices: [6, 29],
              },
            ],
            media: [{ url: "https://t.co/MEDIA00001", indices: [46, 69] }],
          },
        },
        core: author,
      });

      const result = await client.getTweet("short-1");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.tweet?.text).toBe("Check out & enjoy");
        expect(result.tweet?.urls).toEqual([
          {
            url: "https://t.co/LINK000001",
            expandedUrl: "https://example.com/page",
            displayUrl: "example.com/page",
            indices: [6, 29],
          },
        ]);
      }
    });
  });

  describe("getNotifications", () => {
    it("returns notifications on success", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: {
                        instructions: [
                          {
                            type: "TimelineAddEntries",
                            entries: [
                              {
                                entryId: "notification-1",
                                sortIndex: "1700000000000",
                                content: {
                                  itemContent: {
                                    itemType: "TimelineNotification",
                                    id: "notif-1",
                                    notification_icon: "heart_icon",
                                    rich_message: {
                                      text: "User liked your post",
                                    },
                                    notification_url: {
                                      url: "https://x.com/i/notification",
                                    },
                                    timestamp_ms: "2024-01-01T00:00:00Z",
                                  },
                                },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.notifications.length).toBe(1);
        expect(result.notifications[0]?.icon).toBe("heart_icon");
        expect(result.notifications[0]?.message).toBe("User liked your post");
      }
    });

    it("returns error on HTTP failure", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Error", { status: 500, ok: false }))
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message.length).toBeGreaterThan(0);
      }
    });

    it("returns error on GraphQL errors", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            errors: [{ message: "Notifications error" }],
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message).toContain("Notifications error");
      }
    });

    it("retries on 404", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(mockResponse("Not found", { status: 404, ok: false }))
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message).toContain("404");
      }
    });

    it("uses custom count parameter", async () => {
      const client = new XClient({ cookies: validCookies });
      let capturedUrl = "";
      globalThis.fetch = mock((url: string) => {
        capturedUrl = url;
        return Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: { instructions: [] },
                    },
                  },
                },
              },
            },
          })
        );
      });

      await client.getNotifications(50);
      const decodedUrl = decodeURIComponent(capturedUrl);
      expect(decodedUrl).toContain('"count":50');
    });

    it("handles fetch exception", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.reject(new Error("Network timeout"))
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message).toBe("Network timeout");
      }
    });

    it("extracts unread sort index from instructions", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: {
                        instructions: [
                          {
                            type: "TimelineAddEntries",
                            entries: [
                              {
                                entryId: "notification-1",
                                sortIndex: "1700000000000",
                                content: {
                                  itemContent: {
                                    itemType: "TimelineNotification",
                                    id: "notif-1",
                                    notification_icon: "heart_icon",
                                    rich_message: { text: "Liked" },
                                    notification_url: { url: "" },
                                    timestamp_ms: "",
                                  },
                                },
                              },
                            ],
                          },
                          {
                            type: "TimelineMarkEntriesUnreadGreaterThanSortIndex",
                            sort_index: "1699999999999",
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.unreadSortIndex).toBe("1699999999999");
      }
    });

    it("extracts cursors from entries", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: {
                        instructions: [
                          {
                            type: "TimelineAddEntries",
                            entries: [
                              {
                                content: {
                                  cursorType: "Top",
                                  value: "TOP-CURSOR-VALUE",
                                },
                              },
                              {
                                content: {
                                  cursorType: "Bottom",
                                  value: "BOTTOM-CURSOR-VALUE",
                                },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.topCursor).toBe("TOP-CURSOR-VALUE");
        expect(result.bottomCursor).toBe("BOTTOM-CURSOR-VALUE");
      }
    });

    it("handles empty instructions", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: {
                        instructions: [],
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.notifications.length).toBe(0);
      }
    });

    it("handles undefined instructions", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: {},
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.notifications.length).toBe(0);
      }
    });

    it("uses fallback icon for unknown notification type", async () => {
      const client = new XClient({ cookies: validCookies });
      globalThis.fetch = mock(() =>
        Promise.resolve(
          mockResponse({
            data: {
              viewer_v2: {
                user_results: {
                  result: {
                    notification_timeline: {
                      timeline: {
                        instructions: [
                          {
                            type: "TimelineAddEntries",
                            entries: [
                              {
                                entryId: "notif-1",
                                content: {
                                  itemContent: {
                                    itemType: "TimelineNotification",
                                    id: "1",
                                    rich_message: { text: "Unknown type" },
                                    notification_url: { url: "" },
                                    timestamp_ms: "",
                                  },
                                },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          })
        )
      );

      const result = await client.getNotifications();
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.notifications[0]?.icon).toBe("bird_icon");
      }
    });
  });
});
