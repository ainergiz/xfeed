/**
 * Tests for annotations storage layer
 */

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAnnotationStore, type AnnotationsFile } from "./annotations";

describe("annotations storage", () => {
  const root = mkdtempSync(path.join(tmpdir(), "xfeed-annotations-"));
  const configDir = path.join(root, "config");
  const {
    loadAnnotations,
    saveAnnotations,
    getAnnotation,
    setAnnotation,
    deleteAnnotation,
    exportAnnotations,
    getAnnotationsPath,
  } = createAnnotationStore(configDir);
  const annotationsPath = getAnnotationsPath();

  beforeEach(() => {
    rmSync(configDir, { force: true, recursive: true });
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  describe("loadAnnotations", () => {
    it("returns empty annotations when file does not exist", () => {
      const result = loadAnnotations();
      expect(result.version).toBe(1);
      expect(result.annotations).toEqual({});
    });

    it("loads annotations from file", () => {
      const testData: AnnotationsFile = {
        version: 1,
        annotations: {
          "123": {
            text: "Test annotation",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      };

      if (!existsSync(configDir)) {
        mkdirSync(configDir, { recursive: true });
      }
      writeFileSync(annotationsPath, JSON.stringify(testData));

      const result = loadAnnotations();
      expect(result.version).toBe(1);
      expect(result.annotations["123"]?.text).toBe("Test annotation");
    });

    it("returns empty annotations for corrupt JSON", () => {
      if (!existsSync(configDir)) {
        mkdirSync(configDir, { recursive: true });
      }
      writeFileSync(annotationsPath, "not valid json {{{");

      const result = loadAnnotations();
      expect(result.version).toBe(1);
      expect(result.annotations).toEqual({});
    });

    it("returns empty annotations for invalid structure", () => {
      if (!existsSync(configDir)) {
        mkdirSync(configDir, { recursive: true });
      }
      writeFileSync(annotationsPath, '"just a string"');

      const result = loadAnnotations();
      expect(result.version).toBe(1);
      expect(result.annotations).toEqual({});
    });
  });

  describe("saveAnnotations", () => {
    it("creates directory if it does not exist", () => {
      const testData: AnnotationsFile = {
        version: 1,
        annotations: {},
      };

      expect(existsSync(configDir)).toBe(false);

      saveAnnotations(testData);
      expect(existsSync(annotationsPath)).toBe(true);
    });

    it("saves annotations to file", () => {
      const testData: AnnotationsFile = {
        version: 1,
        annotations: {
          "456": {
            text: "Saved annotation",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      };

      saveAnnotations(testData);
      const loaded = loadAnnotations();
      expect(loaded.annotations["456"]?.text).toBe("Saved annotation");
    });
  });

  describe("getAnnotation", () => {
    it("returns undefined for non-existent annotation", () => {
      const result = getAnnotation("nonexistent");
      expect(result).toBeUndefined();
    });

    it("returns annotation when it exists", () => {
      const testData: AnnotationsFile = {
        version: 1,
        annotations: {
          "789": {
            text: "Existing annotation",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      };
      saveAnnotations(testData);

      const result = getAnnotation("789");
      expect(result?.text).toBe("Existing annotation");
    });
  });

  describe("setAnnotation", () => {
    it("creates new annotation", () => {
      setAnnotation("new-tweet", "New annotation text");

      const result = getAnnotation("new-tweet");
      expect(result?.text).toBe("New annotation text");
      expect(result?.createdAt).toBeDefined();
      expect(result?.updatedAt).toBeDefined();
    });

    it("updates existing annotation", () => {
      setAnnotation("update-tweet", "Original text");
      const original = getAnnotation("update-tweet");

      const originalCreatedAt = original?.createdAt;

      setAnnotation("update-tweet", "Updated text");
      const updated = getAnnotation("update-tweet");

      expect(updated?.text).toBe("Updated text");
      // createdAt should remain the same when updating
      expect(updated?.createdAt).toBe(originalCreatedAt);
      // updatedAt should be set (may be same as original if executed quickly)
      expect(updated?.updatedAt).toBeDefined();
    });
  });

  describe("deleteAnnotation", () => {
    it("deletes existing annotation", () => {
      setAnnotation("delete-tweet", "To be deleted");
      expect(getAnnotation("delete-tweet")).toBeDefined();

      deleteAnnotation("delete-tweet");
      expect(getAnnotation("delete-tweet")).toBeUndefined();
    });

    it("handles deleting non-existent annotation gracefully", () => {
      // Should not throw
      deleteAnnotation("nonexistent");
      expect(getAnnotation("nonexistent")).toBeUndefined();
    });
  });

  describe("exportAnnotations", () => {
    it("exports empty annotations", () => {
      const result = exportAnnotations();
      expect(result.version).toBe(1);
      expect(result.exportedAt).toBeDefined();
      expect(result.annotations).toEqual([]);
    });

    it("exports all annotations", () => {
      setAnnotation("export-1", "First annotation");
      setAnnotation("export-2", "Second annotation");

      const result = exportAnnotations();
      expect(result.annotations.length).toBe(2);
      expect(result.annotations.some((a) => a.tweetId === "export-1")).toBe(
        true
      );
      expect(result.annotations.some((a) => a.tweetId === "export-2")).toBe(
        true
      );
    });
  });
});
