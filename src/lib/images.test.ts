import { describe, expect, it, spyOn } from "bun:test";

import { previewText } from "./format";
import { imageUrl, loadImage, mediaForPost } from "./images";

const raw = "https://pbs.twimg.com/media/key.jpg";

describe("image previews", () => {
  it("rejects file paths, lookalike hosts, credentials, unexpected ports and cleartext", () => {
    for (const url of [
      "/tmp/pic.jpg",
      "file:///tmp/pic.jpg",
      "http://pbs.twimg.com/media/foo",
      "https://pbs.twimg.com.example.com/x",
      "https://localhost/a",
      "https://alice@pbs.twimg.com/media/x",
      "https://pbs.twimg.com:8443/x",
      "data:image/png;base64,AA==",
    ])
      expect(imageUrl(url, "small")).toBeUndefined();
  });
  it("rejects untrusted inputs at the point of download", async () => {
    const network = spyOn(globalThis, "fetch");
    try {
      await expect(loadImage("file:///tmp/image", "large")).rejects.toThrow(
        "Unsupported"
      );
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });
  it("requests CDN sizes without rewriting unrelated avatar URLs", () => {
    expect(imageUrl(raw, "small")).toBe(
      "https://pbs.twimg.com/media/key?format=jpg&name=small"
    );
    expect(
      imageUrl("https://pbs.twimg.com/media/key?format=png&name=orig", "large")
    ).toBe("https://pbs.twimg.com/media/key?format=png&name=large");
    const avatar = "https://pbs.twimg.com/profile_images/u/avatar_400x400.jpg";
    expect(imageUrl(avatar, "large")).toBe(avatar);
  });
  it("offers article artwork if a post has no media", () => {
    expect(
      mediaForPost({
        id: "20",
        author: { name: "Ada", username: "ada" },
        text: "",
        articleTitle: "A title",
        articleCoverImageUrl: raw,
      })
    ).toEqual([{ id: "20", type: "photo", url: raw, altText: "A title" }]);
  });
  it("rejects oversized and corrupt responses without rendering them", async () => {
    const mockFetch = spyOn(globalThis, "fetch");
    try {
      mockFetch.mockResolvedValueOnce(
        new Response("x", { headers: { "content-length": "9000000" } })
      );
      mockFetch.mockResolvedValueOnce(new Response("not an image"));
      for (let i = 0; i < 2; i++) {
        await expect(
          loadImage(raw, "small", new AbortController().signal)
        ).rejects.toThrow();
      }
    } finally {
      mockFetch.mockRestore();
    }
  });
});
describe("previewText", () => {
  it("respects whitespace, wide characters and narrow terminal widths", () => {
    expect(previewText("hello world", 7, 1)).toBe("hello");
    expect(previewText("🌌 stars", 8, 1)).toBe("🌌 stars");
    expect(previewText("a\n\nb\nmore", 6, 3)).toBe("a\n\nb");
    expect(previewText("helloworld", 4, 2)).toBe("hellowor");
  });
});
