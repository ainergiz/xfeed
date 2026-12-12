/**
 * Vim-style list navigation hook
 * Provides j/k navigation, Home/End jump to top/bottom, Enter/u to select
 */

import { useState, useCallback } from "react";

import { useFocusedKeyboard } from "@/hooks/useFocusedKeyboard";

export interface UseListNavigationOptions {
  /** Total number of items in the list */
  itemCount: number;
  /** Callback when Enter or u is pressed on current selection */
  onSelect?: (index: number) => void;
  /** Whether this component should handle keyboard input */
  enabled?: boolean;
  /** Main screens reserve lowercase g for the URL dialog. */
  gToTop?: boolean;
}

export interface UseListNavigationResult {
  /** Currently selected index */
  selectedIndex: number;
  /** Set the selected index directly */
  setSelectedIndex: (index: number | ((prev: number) => number)) => void;
  /** Move selection up by one */
  moveUp: () => void;
  /** Move selection down by one */
  moveDown: () => void;
  /** Jump to first item */
  jumpToTop: () => void;
  /** Jump to last item */
  jumpToBottom: () => void;
}

export function useListNavigation({
  itemCount,
  onSelect,
  enabled = true,
  gToTop = true,
}: UseListNavigationOptions): UseListNavigationResult {
  const [selectedIndex, setSelectedIndex] = useState(0);

  const clampIndex = useCallback(
    (index: number): number => {
      if (itemCount === 0) return 0;
      return Math.max(0, Math.min(index, itemCount - 1));
    },
    [itemCount]
  );

  const moveUp = useCallback(() => {
    setSelectedIndex((prev) => clampIndex(prev - 1));
  }, [clampIndex]);

  const moveDown = useCallback(() => {
    setSelectedIndex((prev) => clampIndex(prev + 1));
  }, [clampIndex]);

  const jumpToTop = useCallback(() => {
    setSelectedIndex(0);
  }, []);

  const jumpToBottom = useCallback(() => {
    setSelectedIndex(clampIndex(itemCount - 1));
  }, [clampIndex, itemCount]);

  // Memoize the exposed setSelectedIndex to prevent re-render loops
  // when used in useEffect dependency arrays
  const setSelectedIndexClamped = useCallback(
    (indexOrFn: number | ((prev: number) => number)) => {
      if (typeof indexOrFn === "function") {
        setSelectedIndex((prev) => clampIndex(indexOrFn(prev)));
      } else {
        setSelectedIndex(clampIndex(indexOrFn));
      }
    },
    [clampIndex]
  );

  useFocusedKeyboard(enabled && itemCount > 0, (key) => {
    switch (key.name) {
      case "j":
      case "down":
        key.preventDefault();
        moveDown();
        break;
      case "k":
      case "up":
        key.preventDefault();
        moveUp();
        break;
      case "g":
        if (!key.shift && !gToTop) break;
        key.preventDefault();
        if (key.shift) jumpToBottom();
        else jumpToTop();
        break;
      case "home":
        key.preventDefault();
        jumpToTop();
        break;
      case "G":
      case "end":
        key.preventDefault();
        jumpToBottom();
        break;
      case "return":
      case "u":
        onSelect?.(selectedIndex);
        break;
    }
  });

  // Ensure selected index stays in bounds when itemCount changes
  const safeSelectedIndex = clampIndex(selectedIndex);
  if (safeSelectedIndex !== selectedIndex) {
    setSelectedIndex(safeSelectedIndex);
  }

  return {
    selectedIndex: safeSelectedIndex,
    setSelectedIndex: setSelectedIndexClamped,
    moveUp,
    moveDown,
    jumpToTop,
    jumpToBottom,
  };
}
