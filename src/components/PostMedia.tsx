import {
  type BoxRenderable,
  CliRenderEvents,
  ScrollBoxRenderable,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TweetData } from "@/api/types";

import { MediaImage } from "@/components/MediaImage";
import { useDialogOpen } from "@/contexts/DialogContext";
import { useTerminalSize } from "@/contexts/FeedProvider";
import { usePreferences } from "@/contexts/PreferencesContext";
import { colors } from "@/lib/colors";
import { mediaForPost, mediaLabel } from "@/lib/images";
import { useMediaViewer } from "@/modals/MediaViewer";

function isInView(box: BoxRenderable): boolean {
  if (box.isDestroyed || !box.height || !box.width) return false;
  for (let parent = box.parent; parent; parent = parent.parent) {
    if (!parent.visible) return false;
    if (parent instanceof ScrollBoxRenderable) {
      const viewport = parent.viewport;
      const y = box.screenY - viewport.screenY;
      if (y + box.height <= 0 || y >= viewport.height) return false;
    }
  }
  return true;
}

/** Keep the layout allocated while offscreen. Start work on first paint,
 * and release decoded images and pending fetches when scrolled out. */
function useOnScreen() {
  const renderer = useRenderer();
  const ref = useRef<BoxRenderable>(null);
  const [visible, setVisible] = useState(false);
  const onPaint = useCallback(() => {
    if (ref.current && isInView(ref.current)) setVisible(true);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const check = () => {
      if (!ref.current || !isInView(ref.current)) setVisible(false);
    };
    renderer.on(CliRenderEvents.FRAME, check);
    return () => {
      renderer.off(CliRenderEvents.FRAME, check);
    };
  }, [renderer, visible]);
  return { ref, visible, renderBefore: visible ? undefined : onPaint };
}

interface PostMediaProps {
  post: TweetData;
  mode?: "feed" | "detail" | "compact";
}

export function PostMedia({ post, mode = "feed" }: PostMediaProps) {
  const items = mediaForPost(post);
  if (!items.length) return null;
  return <MediaLayout post={post} mode={mode} items={items} />;
}

function MediaLayout({
  post,
  mode,
  items,
}: PostMediaProps & { items: ReturnType<typeof mediaForPost> }) {
  const { preferences } = usePreferences();
  const dialogOpen = useDialogOpen();
  const { width, height } = useTerminalSize();
  const { viewPost } = useMediaViewer();
  const { ref, visible, renderBefore } = useOnScreen();
  const first = items[0]!;
  const single = items.length === 1;
  const sensitive =
    post.possiblySensitive || items.some((item) => item.sensitive);
  const label = single
    ? mediaLabel(first)
    : items.every((item) => item.type === "photo")
      ? `${items.length} photos`
      : `${items.length} attachments`;
  const compact = mode === "compact";

  // Explicitly reserve space before any bytes arrive so navigation never jumps.
  const rows = Math.min(
    compact ? 6 : mode === "detail" ? 20 : 12,
    Math.max(3, Math.floor(height * (mode === "detail" ? 0.48 : 0.32)))
  );
  const ratio =
    single && first.width && first.height && first.width > 0 && first.height > 0
      ? first.width / first.height
      : items.length === 2
        ? 3
        : 1.9;
  const columns = Math.min(
    width - 6,
    Math.max(8, Math.round(rows * ratio * 2))
  );
  const textOnly =
    sensitive || !preferences.media.inline || width < 24 || height < 14;

  function tile(index: number) {
    const item = items[index];
    if (!item) return null;
    return (
      <box
        key={item.url}
        flexGrow={1}
        flexBasis={0}
        overflow="hidden"
        backgroundColor="#101923"
        onMouseUp={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          viewPost(post, index);
        }}
      >
        {visible && !dialogOpen && (
          <MediaImage item={item} size="small" fit={single ? "fit" : "cover"} />
        )}
      </box>
    );
  }

  return (
    <box marginTop={1} alignItems="flex-start">
      {!textOnly && (
        <box
          ref={ref}
          renderBefore={renderBefore}
          width={columns}
          maxWidth="100%"
          height={rows}
          flexDirection="row"
          gap={1}
          flexShrink={0}
        >
          {items.length >= 4 ? (
            <box flexGrow={1} flexBasis={0} gap={1}>
              {tile(0)}
              {tile(2)}
            </box>
          ) : (
            tile(0)
          )}
          {items.length > 2 ? (
            <box flexGrow={1} flexBasis={0} gap={1}>
              {tile(1)}
              {tile(items.length >= 4 ? 3 : 2)}
            </box>
          ) : (
            tile(1)
          )}
        </box>
      )}
      <text
        fg={colors.handle}
        onMouseUp={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          viewPost(post);
        }}
      >
        {sensitive ? "Sensitive media" : label}
        <span fg={colors.primary}>{compact ? "  ↗" : "  [i] view"}</span>
      </text>
    </box>
  );
}
