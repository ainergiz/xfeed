import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { MediaItem } from "@/api/types";

import { colors } from "@/lib/colors";
import { loadImage, type ImageSize } from "@/lib/images";

interface Props {
  item: MediaItem;
  size: ImageSize;
  reload?: boolean;
  fit?: "fit" | "cover";
}

export function MediaImage({ item, size, reload, fit = "fit" }: Props) {
  const [failed, setFailed] = useState(false);
  const { data, isError, isFetching } = useQuery({
    queryKey: ["image", item.url, size],
    queryFn: ({ signal }) => loadImage(item.url, size, signal),
    gcTime: size === "small" ? 30_000 : 5_000,
    staleTime: Infinity,
    refetchOnMount: reload ? "always" : false,
    retry: false,
  });

  if (data && !failed && !isFetching && !isError) {
    return (
      <image
        source={data}
        protocol="auto"
        fit={fit}
        width="100%"
        height="100%"
        onError={() => setFailed(true)}
      />
    );
  }
  const unavailable = failed || isError;
  return (
    <box
      width="100%"
      height="100%"
      justifyContent="center"
      alignItems="center"
      overflow="hidden"
    >
      <text fg={colors.muted}>
        {unavailable
          ? size === "small" && item.altText
            ? item.altText
            : "Image unavailable"
          : "Loading…"}
      </text>
    </box>
  );
}
