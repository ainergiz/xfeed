import { ImageRenderable, type BaseRenderable } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act, type ReactNode } from "react";

import type { TweetData } from "@/api/types";

import { XClient } from "@/api/client";
import { App } from "@/app";
import * as annotations from "@/config/annotations";
import { DEFAULT_PREFERENCES } from "@/config/preferences-types";
import { FeedProvider } from "@/contexts/FeedProvider";
import { PreviewScreen } from "@/screens/PreviewScreen";

// A small RGB PNG exercises native decoding and the block fallback in headless CI.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAM0lEQVR4nGPQSNmHFTHkVaxHRv9fHIIwGLb0LkBG/18c2tK7QFLHk0FSxxOOfi2cCGcDAEkoLJgePZAgAAAAAElFTkSuQmCC",
  "base64"
);

function post(id: number, count: number, sensitive = false): TweetData {
  return {
    id: String(id),
    author: { name: "Ada", username: `ada${id}` },
    text: "Today in pictures",
    media: Array.from({ length: count }, (_, index) => ({
      type: "photo",
      id: `${id}-${index}`,
      url: `https://pbs.twimg.com/media/${id}-${index}.jpg`,
      altText: `Caption ${index + 1}`,
      sensitive,
    })),
  };
}

function images(node: BaseRenderable): ImageRenderable[] {
  return node instanceof ImageRenderable
    ? [node]
    : node.getChildren().flatMap(images);
}

function renderPreview(posts: TweetData[], inline = true) {
  return renderFeed(<PreviewScreen posts={posts} />, inline);
}

async function renderFeed(children: ReactNode, inline = true) {
  const settings = { ...DEFAULT_PREFERENCES, media: { inline } };
  const app = await testRender(
    <FeedProvider preferences={settings}>{children}</FeedProvider>,
    { width: 80, height: 24 }
  );
  async function settle() {
    await act(async () => {
      await app.flush();
      await Bun.sleep(6);
    });
    await act(async () => {
      await app.flush();
      await Bun.sleep(6);
    });
    await act(async () => {
      await app.flush();
    });
  }
  async function press(key: string) {
    await act(async () => {
      app.mockInput.pressKey(key);
      // A standalone Escape has a timeout to disambiguate ANSI key sequences.
      if (key === "ESCAPE") await Bun.sleep(50);
    });
    await settle();
  }
  await settle();
  return {
    ...app,
    press,
    settle,
    dispose: () =>
      act(async () => {
        await app.dispose();
      }),
    getImages: () => images(app.renderer.root),
  };
}

function stubCdn() {
  const mocked = spyOn(globalThis, "fetch");
  mocked.mockImplementation(
    Object.assign(
      async () =>
        new Response(png, { headers: { "Content-Type": "image/png" } }),
      { preconnect: fetch.preconnect }
    )
  );
  return mocked;
}

afterEach(() => {
  mock.restore();
});

describe("terminal image interaction", () => {
  it("only decodes visible rows, navigates the selected gallery and releases hidden images", async () => {
    const cdn = stubCdn();
    const app = await renderPreview([post(1, 1), post(2, 2), post(3, 4)]);
    try {
      expect(app.getImages()).toHaveLength(1);
      expect(app.getImages()[0]?.image?.width).toBe(8);
      expect(cdn).toHaveBeenCalledTimes(1);
      expect(String(cdn.mock.calls[0]?.[0])).toEndWith("name=small");
      await app.press("j");
      expect(app.captureCharFrame()).toContain("@ada2");
      expect(app.getImages()).toHaveLength(2);
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/2");
      expect(app.getImages()).toHaveLength(1);
      expect(String(cdn.mock.calls.at(-1)?.[0])).toEndWith("name=large");
      await app.press("ARROW_RIGHT");
      expect(app.captureCharFrame()).toContain("Caption 2");
      await app.press("a");
      expect(app.getImages()).toHaveLength(0);
      expect(app.captureCharFrame()).toContain("j/k scroll");
      await app.press("ESCAPE");
      expect(app.captureCharFrame()).toContain("Photo 2/2");
      expect(app.getImages()).toHaveLength(1);
      await app.press("ESCAPE");
      expect(app.captureCharFrame()).toContain("2 photos");
      expect(app.getImages()).toHaveLength(2);
    } finally {
      await app.dispose();
    }
  });

  it("opens the clicked attachment, wraps between photos and resizes with the terminal", async () => {
    stubCdn();
    const app = await renderPreview([post(1, 5)]);
    try {
      const second = app.getImages().find((image) => image.screenX > 6);
      expect(second).toBeDefined();
      await act(async () => {
        await app.mockMouse.click(second!.screenX + 1, second!.screenY + 1);
      });
      await app.settle();
      expect(app.captureCharFrame()).toContain("Photo 2/5");
      await app.press("k");
      await app.press("k");
      expect(app.captureCharFrame()).toContain("Photo 5/5");
      await act(async () => {
        app.resize(42, 18);
      });
      await app.settle();
      expect(app.getImages()[0]?.width).toBe(42);
      expect(app.captureCharFrame()).toContain("o open d save r retry");
      await app.press("q");
      expect(app.captureCharFrame()).toContain("5 photos");
    } finally {
      await app.dispose();
    }
  });

  for (const sensitive of [true, false]) {
    it(`waits for explicit viewing with ${sensitive ? "sensitive media" : "inline images off"}`, async () => {
      const cdn = stubCdn();
      const app = await renderPreview([post(1, 1, sensitive)], sensitive);
      try {
        expect(cdn).not.toHaveBeenCalled();
        expect(app.getImages()).toHaveLength(0);
        await app.press("i");
        expect(cdn).toHaveBeenCalledTimes(1);
        expect(app.getImages()[0]?.image?.height).toBe(4);
      } finally {
        await app.dispose();
      }
    });
  }

  it("cancels pending gallery requests and ignores a previous attachment", async () => {
    const cdn = stubCdn();
    cdn.mockImplementationOnce(
      Object.assign(
        (_input: Parameters<typeof fetch>[0], init?: RequestInit) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason),
              { once: true }
            );
          }),
        { preconnect: fetch.preconnect }
      )
    );
    const app = await renderPreview([post(1, 2)], false);
    try {
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Loading…");
      const first = cdn.mock.calls[0]?.[1]?.signal;
      expect(first?.aborted).toBe(false);
      await app.press("j");
      expect(first?.aborted).toBe(true);
      expect(app.captureCharFrame()).toContain("Photo 2/2");
      expect(app.getImages()[0]?.image?.width).toBe(8);
    } finally {
      await app.dispose();
    }
  });

  it("opens the quote's gallery and keeps sensitive article covers opt-in", async () => {
    const cdn = stubCdn();
    const app = await renderPreview([
      { ...post(1, 0), quotedTweet: post(10, 2) },
      {
        ...post(2, 0),
        articleCoverImageUrl: "https://pbs.twimg.com/media/cover.jpg",
        possiblySensitive: true,
      },
    ]);
    try {
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/2");
      expect(app.captureCharFrame()).toContain("@ada10");
      await app.press("q");
      await app.press("j");
      expect(app.captureCharFrame()).toContain("Sensitive media");
      expect(
        cdn.mock.calls.some(([url]) => String(url).includes("/cover"))
      ).toBe(false);
      await app.press("i");
      expect(String(cdn.mock.calls.at(-1)?.[0])).toContain(
        "/cover?format=jpg&name=large"
      );
    } finally {
      await app.dispose();
    }
  });

  it("keeps a failed download local to one tile and allows retry", async () => {
    const cdn = stubCdn();
    cdn.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    const app = await renderPreview([post(1, 1)], false);
    try {
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Image unavailable");
      await app.press("r");
      expect(app.getImages()[0]?.image?.width).toBe(8);
      expect(cdn).toHaveBeenCalledTimes(2);
    } finally {
      await app.dispose();
    }
  });
});

describe("timeline image navigation", () => {
  it("isolates keys, restores selection and accepts a pasted URL once", async () => {
    const cdn = stubCdn();
    spyOn(annotations, "loadAnnotations").mockReturnValue({
      version: 1,
      annotations: {},
    });
    const client = new XClient({
      cookies: {
        authToken: "fake",
        ct0: "fake",
        source: null,
        cookieHeader: null,
      },
    });
    const user = { id: "12", username: "ada", name: "Ada" };
    spyOn(client, "getHomeTimelineV2").mockResolvedValue({
      success: true,
      tweets: [post(1, 1), post(2, 2), post(3, 3)],
    });
    spyOn(client, "getHomeLatestTimelineV2").mockResolvedValue({
      success: true,
      tweets: [],
    });
    spyOn(client, "getBookmarksV2").mockResolvedValue({
      success: true,
      tweets: [post(10, 4)],
    });
    spyOn(client, "getNotifications").mockResolvedValue({
      success: true,
      notifications: [],
    });
    spyOn(client, "getReplies").mockResolvedValue({
      success: true,
      tweets: [post(7, 3)],
    });
    const findTweet = spyOn(client, "getTweet").mockResolvedValue({
      success: true,
      tweet: post(5, 1),
    });
    const like = spyOn(client, "likeTweet").mockResolvedValue({
      success: true,
    });
    const app = await renderFeed(<App client={client} user={user} />);
    try {
      await act(async () => {
        await Bun.sleep(520);
      });
      await app.settle();
      expect(app.captureCharFrame()).toContain("For You");
      expect(cdn).toHaveBeenCalledTimes(1);
      await app.press("j");
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/2");
      await app.press("l");
      expect(app.captureCharFrame()).toContain("Photo 2/2");
      expect(like).not.toHaveBeenCalled();
      await app.press("q");
      await app.press("g");
      expect(app.captureCharFrame()).toContain("Go to URL");
      expect(app.getImages()).toHaveLength(0);
      await app.press("ESCAPE");
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/2");
      await app.press("ESCAPE");
      await app.press("g");
      const url = "https://x.com/ada5/status/555";
      await act(async () => {
        await app.mockInput.pasteBracketedText(url);
      });
      await app.settle();
      expect(app.captureCharFrame()).toContain(url);
      await app.press("RETURN");
      expect(findTweet.mock.calls).toEqual([["555"]]);
      expect(app.captureCharFrame()).toContain("@ada5");
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/1");
      await app.press("ESCAPE");
      await app.press("r");
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/3");
      await app.press("ESCAPE");
      await app.press("TAB");
      await app.press("TAB");
      await app.press("i");
      expect(app.captureCharFrame()).toContain("Photo 1/4");
    } finally {
      await app.dispose();
    }
  });
});
