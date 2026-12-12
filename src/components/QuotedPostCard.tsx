/**
 * QuotedPostCard - Compact display for quoted/embedded tweets
 */

import type { TweetData } from "@/api/types";

import { PostMedia } from "@/components/PostMedia";
import { colors } from "@/lib/colors";
import { truncateText } from "@/lib/format";

const MAX_TEXT_LINES = 2;
const QUOTE_BORDER_COLOR = "#444444";
const QUOTE_BG = "#0d0d14";

interface QuotedPostCardProps {
  post: TweetData;
  /** Show [t] navigation hint */
  showNavigationHint?: boolean;
}

export function QuotedPostCard({
  post,
  showNavigationHint = false,
}: QuotedPostCardProps) {
  const displayText = truncateText(post.text, MAX_TEXT_LINES);

  return (
    <box style={{ flexDirection: "row", marginTop: 1 }}>
      {/* Left border indicator */}
      <text fg={QUOTE_BORDER_COLOR}>│ </text>

      {/* Quote content */}
      <box
        style={{
          flexDirection: "column",
          backgroundColor: QUOTE_BG,
          flexShrink: 1,
          paddingRight: 1,
        }}
      >
        {/* Quoted author line */}
        <box style={{ flexDirection: "row" }}>
          <text>
            <b fg={colors.quoted}>{post.author.name}</b>
          </text>
          <text fg={colors.handle}> @{post.author.username}</text>
          {showNavigationHint && <text fg={colors.dim}> [u]</text>}
        </box>

        {/* Quoted text (truncated) */}
        <box style={{ marginTop: 1 }}>
          <text fg="#aaaaaa" selectable selectionBg="#264F78">
            {displayText}
          </text>
        </box>
        <PostMedia post={post} mode="compact" />
      </box>
    </box>
  );
}
