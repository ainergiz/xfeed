import type { KeyEvent } from "@opentui/core";

import { useRenderer } from "@opentui/react";
import { useEffect, useEffectEvent } from "react";

/** Inactive screens stay mounted to preserve selection. Only subscribe to
 * input while focused, so hidden lists and dialogs never handle a keystroke. */
export function useFocusedKeyboard(
  focused: boolean,
  handler: (key: KeyEvent) => void
) {
  const { keyInput } = useRenderer();
  const onKey = useEffectEvent(handler);
  useEffect(() => {
    if (!focused) return;
    keyInput.on("keypress", onKey);
    return () => {
      keyInput.off("keypress", onKey);
    };
  }, [focused, keyInput]);
}
