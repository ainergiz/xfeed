import { useCallback, useRef, useState } from "react";

import type { MediaItem, TweetData } from "@/api/types";

import { MediaImage } from "@/components/MediaImage";
import {
  type AlertContext,
  useDialog,
  useDialogKeyboard,
} from "@/contexts/DialogContext";
import { useTerminalSize } from "@/contexts/FeedProvider";
import { colors } from "@/lib/colors";
import { mediaForPost, mediaLabel } from "@/lib/images";
import { downloadMedia, previewMedia } from "@/lib/media";

interface Gallery {
  items: MediaItem[];
  label: string;
  tweetId: string;
  start?: number;
}

export function useMediaViewer() {
  const dialog = useDialog();
  const open = useCallback(
    (gallery: Gallery) => {
      if (!gallery.items.length) return;
      void dialog.alert({
        fullScreen: true,
        content: (ctx) => <MediaViewer {...ctx} {...gallery} />,
      });
    },
    [dialog]
  );

  const viewPost = useCallback(
    (post: TweetData, start = 0) => {
      const target =
        !mediaForPost(post).length && post.quotedTweet
          ? post.quotedTweet
          : post;
      open({
        items: mediaForPost(target),
        label: `@${target.author.username}`,
        tweetId: target.id,
        start,
      });
    },
    [open]
  );

  return { open, viewPost };
}

const panel = "#141e2b";
const secondary = "#c5d3e3";

function MediaViewer({
  items,
  label,
  tweetId,
  start = 0,
  dialogId,
  dismiss,
}: Gallery & AlertContext) {
  const { width, height } = useTerminalSize();
  const [index, setIndex] = useState(items[start] ? start : 0);
  const [status, setStatus] = useState("");
  const [description, setDescription] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const operation = useRef(0);
  const item = items[index]!;
  const multiple = items.length > 1;

  const step = (by: number) => {
    operation.current++;
    setStatus("");
    setDescription(false);
    setAttempt(0);
    setIndex((current) => (current + by + items.length) % items.length);
  };

  const action = async (download: boolean) => {
    const id = ++operation.current;
    setStatus(download ? "Downloading…" : "Opening…");
    const result = download
      ? await downloadMedia(item, tweetId, index)
      : await previewMedia(item, tweetId);
    if (operation.current === id)
      setStatus(result.success ? result.message : result.error);
  };

  const toggleDescription = () => {
    if (item.altText) setDescription((shown) => !shown);
  };
  const retry = () => {
    setStatus("");
    setAttempt((value) => value + 1);
  };
  useDialogKeyboard((key) => {
    if (description && (key.name === "escape" || key.name === "a")) {
      setDescription(false);
      return;
    }
    if (description && ["j", "k", "up", "down"].includes(key.name)) return;
    switch (key.name) {
      case "escape":
      case "backspace":
      case "i":
      case "q":
        dismiss();
        break;
      case "left":
      case "up":
      case "k":
      case "h":
        step(-1);
        break;
      case "right":
      case "down":
      case "j":
      case "l":
        step(1);
        break;
      case "d":
        void action(true);
        break;
      case "o":
        void action(false);
        break;
      case "a":
        toggleDescription();
        break;
      case "r":
        retry();
        break;
    }
  }, dialogId);

  const dims =
    item.width && item.height ? `  ·  ${item.width} × ${item.height}` : "";
  const compact = width < 64;
  return (
    <box backgroundColor="#0b1018" width="100%" height="100%">
      <box
        backgroundColor={panel}
        flexDirection="row"
        paddingX={1}
        height={1}
        justifyContent="space-between"
        overflow="hidden"
      >
        <text fg={colors.primary}>
          <b>
            {width > 22 ? mediaLabel(item) + " " : ""}
            {index + 1}/{items.length}
          </b>
        </text>
        {width > 42 && (
          <text fg="#aabed0" truncate>
            {label}
            {width > 64 ? dims : ""}
          </text>
        )}
        <text fg="#ffffff" onMouseUp={dismiss}>
          {width > 22 ? "Esc close" : "Esc"}
        </text>
      </box>
      <box flexGrow={1} flexBasis={0} minHeight={0} overflow="hidden">
        {!description && (
          <MediaImage
            key={`${index}-${attempt}`}
            item={item}
            size="large"
            reload={attempt > 0}
          />
        )}
        {description && (
          <scrollbox
            position="absolute"
            top={0}
            left={0}
            width="100%"
            height="100%"
            backgroundColor="#0b1018"
            focused
          >
            <box padding={1}>
              <text fg="#ffffff" selectable>
                {item.altText}
              </text>
            </box>
          </scrollbox>
        )}
      </box>
      {!description && height > 8 && (status || item.altText) && (
        <box
          height={1}
          paddingX={1}
          overflow="hidden"
          onMouseUp={toggleDescription}
        >
          <text fg={secondary} truncate wrapMode="none">
            {status || item.altText?.replace(/\s+/g, " ")}
          </text>
        </box>
      )}
      <box
        backgroundColor={panel}
        height={1}
        flexDirection="row"
        paddingX={1}
        columnGap={compact ? 1 : 2}
        overflow="hidden"
      >
        {description ? (
          <text fg={colors.primary} onMouseUp={toggleDescription}>
            a back · j/k scroll
          </text>
        ) : (
          <>
            {multiple && (
              <>
                <text fg={colors.primary} onMouseUp={() => step(-1)}>
                  {compact ? "←" : "← prev"}
                </text>
                <text fg={colors.primary} onMouseUp={() => step(1)}>
                  {compact ? "→" : "→ next"}
                </text>
              </>
            )}
            {item.altText && (
              <text fg={secondary} onMouseUp={toggleDescription}>
                a alt
              </text>
            )}
            {width >= 26 && (
              <text fg={secondary} onMouseUp={() => void action(false)}>
                {item.type !== "photo"
                  ? "o play"
                  : compact
                    ? "o open"
                    : "o external"}
              </text>
            )}
            {width >= 30 && (
              <text fg={secondary} onMouseUp={() => void action(true)}>
                d save
              </text>
            )}
            {width >= 37 && (
              <text fg={secondary} onMouseUp={retry}>
                r retry
              </text>
            )}
          </>
        )}
      </box>
    </box>
  );
}
