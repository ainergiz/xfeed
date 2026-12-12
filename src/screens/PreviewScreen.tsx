import { useKeyboard, useRenderer } from "@opentui/react";
import { useState } from "react";

import type { TweetData } from "@/api/types";

import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { PostCard } from "@/components/PostCard";
import { PostList } from "@/components/PostList";
import { useDialogOpen } from "@/contexts/DialogContext";
import { useMediaViewer } from "@/modals/MediaViewer";

/** A read-only way to try the real post renderer without obtaining a session. */
export function PreviewScreen({ posts }: { posts: TweetData[] }) {
  const renderer = useRenderer();
  const dialogOpen = useDialogOpen();
  const [selected, setSelected] = useState<TweetData | null>(null);
  const [showFooter, setShowFooter] = useState(true);
  const { viewPost } = useMediaViewer();
  useKeyboard((key) => {
    if (dialogOpen) return;
    if (key.sequence === ".") setShowFooter((shown) => !shown);
    if (key.name === "i" && selected) viewPost(selected);
    if (key.name === "q" || (key.name === "escape" && !selected))
      renderer.destroy();
    if (key.name === "escape" || key.name === "h" || key.name === "backspace") {
      setSelected(null);
    }
  });

  return (
    <box height="100%">
      <Header
        title="Public preview"
        subtitle={posts.length === 1 ? "1 post" : `${posts.length} posts`}
      />
      <box visible={!selected} flexGrow={1} flexBasis={0} minHeight={0}>
        <PostList
          posts={posts}
          focused={!selected && !dialogOpen}
          onPostSelect={setSelected}
          gToTop
          readOnly
        />
      </box>
      {selected && (
        <scrollbox focused={!dialogOpen} flexGrow={1} flexBasis={0}>
          <PostCard post={selected} isSelected={false} expanded readOnly />
        </scrollbox>
      )}
      <Footer
        visible={showFooter}
        bindings={[
          { key: "j/k", label: selected ? "scroll" : "nav" },
          selected
            ? { key: "Esc", label: "back" }
            : { key: "Enter", label: "read" },
          { key: "i", label: "media" },
          { key: "q", label: "quit" },
        ]}
      />
    </box>
  );
}
