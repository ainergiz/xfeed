import { useTerminalDimensions } from "@opentui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  type ReactNode,
} from "react";

import type { UserPreferences } from "@/config/preferences-types";

import { DialogProvider } from "@/contexts/DialogContext";
import { PreferencesProvider } from "@/contexts/PreferencesContext";
import { createQueryClient } from "@/experiments/query-client";

const TerminalSize = createContext<ReturnType<
  typeof useTerminalDimensions
> | null>(null);

export function useTerminalSize() {
  const size = useContext(TerminalSize);
  if (!size) throw new Error("Terminal size requires a FeedProvider");
  return size;
}

/** Share a single resize listener across all cards, including inactive tabs. */
export function FeedProvider({
  children,
  preferences,
}: {
  children: ReactNode;
  preferences: UserPreferences;
}) {
  const size = useTerminalDimensions();
  const [queryClient] = useState(createQueryClient);
  // Drop GC timers after the last observers detach, so quitting is immediate.
  useEffect(
    () => () => queueMicrotask(() => queryClient.clear()),
    [queryClient]
  );

  return (
    <TerminalSize.Provider value={size}>
      <PreferencesProvider preferences={preferences}>
        <QueryClientProvider client={queryClient}>
          <DialogProvider>{children}</DialogProvider>
        </QueryClientProvider>
      </PreferencesProvider>
    </TerminalSize.Provider>
  );
}
