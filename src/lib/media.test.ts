import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MediaItem } from "@/api/types";

import { downloadMedia } from "./media";
import { readLimitedBody } from "./response";

const photo: MediaItem = {
  type: "photo",
  id: "123",
  url: "https://pbs.twimg.com/media/id?name=small&format=png",
};

describe("saving attachments", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "xfeed-test-"));
  });
  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  it("requests original photos and preserves existing files", async () => {
    const cdn = spyOn(globalThis, "fetch");
    try {
      for (const bytes of ["original", "replacement"]) {
        cdn.mockResolvedValueOnce(
          new Response(bytes, { headers: { "content-type": "image/png" } })
        );
      }
      const first = await downloadMedia(photo, "123", 1, directory);
      expect(first.success).toBe(true);
      expect(String(cdn.mock.calls[0]?.[0])).toContain("name=orig");
      expect(cdn.mock.calls[0]?.[1]).toMatchObject({
        credentials: "omit",
        redirect: "error",
      });
      const second = await downloadMedia(photo, "123", 1, directory);
      expect(second.success).toBe(false);
      expect(await readdir(directory)).toEqual(["123_1.png"]);
      expect(await Bun.file(join(directory, "123_1.png")).text()).toBe(
        "original"
      );
    } finally {
      cdn.mockRestore();
    }
  });

  it("rejects invalid names, unknown hosts and videos without an MP4", async () => {
    const cdn = spyOn(globalThis, "fetch");
    try {
      const poster: MediaItem = { ...photo, type: "video" };
      expect(
        (await downloadMedia(photo, "../../outside", 0, directory)).success
      ).toBe(false);
      expect(
        (
          await downloadMedia(
            { ...photo, url: "https://example.org/x" },
            "10",
            0,
            directory
          )
        ).success
      ).toBe(false);
      expect((await downloadMedia(poster, "10", 0, directory)).success).toBe(
        false
      );
      expect(cdn).not.toHaveBeenCalled();
      expect(await readdir(directory)).toEqual([]);
    } finally {
      cdn.mockRestore();
    }
  });

  it("saves an MP4 instead of the poster and leaves no partial file on a failed response", async () => {
    const cdn = spyOn(globalThis, "fetch");
    const url = "https://video.twimg.com/tweet_video/abc.mp4";
    const gif: MediaItem = {
      ...photo,
      type: "animated_gif",
      videoVariants: [{ contentType: "video/mp4", url }],
    };
    try {
      cdn.mockResolvedValueOnce(
        new Response("poster", { headers: { "content-type": "image/jpeg" } })
      );
      cdn.mockResolvedValueOnce(
        new Response("movie", { headers: { "content-type": "video/mp4" } })
      );
      expect((await downloadMedia(gif, "10", 0, directory)).success).toBe(
        false
      );
      expect(await readdir(directory)).toEqual([]);
      expect((await downloadMedia(gif, "10", 0, directory)).success).toBe(true);
      expect(cdn.mock.calls[1]?.[0]).toBe(url);
      expect(await Bun.file(join(directory, "10_0.mp4")).text()).toBe("movie");
    } finally {
      cdn.mockRestore();
    }
  });
});

it("limits chunked responses even when Content-Length is absent", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(8));
      controller.enqueue(new Uint8Array(4));
      controller.close();
    },
  });
  await expect(readLimitedBody(new Response(body), 10)).rejects.toThrow(
    "too large"
  );
});
