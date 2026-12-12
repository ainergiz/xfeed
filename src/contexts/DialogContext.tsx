import type { KeyEvent } from "@opentui/core";

import { useKeyboard } from "@opentui/react";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";

export interface AlertContext {
  dialogId: number;
  dismiss: () => void;
}

export interface PromptContext<T> extends AlertContext {
  resolve: (value: T) => void;
}

export type ChoiceContext<T> = PromptContext<T>;
export type ConfirmContext = PromptContext<boolean>;

interface DialogOptions<T> {
  content: (ctx: PromptContext<T>) => ReactNode;
  fullScreen?: boolean;
}

interface Dialog {
  id: number;
  content: ReactNode;
  fullScreen?: boolean;
}

type OpenDialog = <T>(options: DialogOptions<T>) => Promise<T | undefined>;
const Actions = createContext<{
  choice: OpenDialog;
  prompt: OpenDialog;
  alert: (options: DialogOptions<void>) => Promise<void>;
  confirm: (options: DialogOptions<boolean>) => Promise<boolean | undefined>;
} | null>(null);
const ActiveDialog = createContext<number | undefined>(undefined);

export function useDialog() {
  const actions = useContext(Actions);
  if (!actions) throw new Error("Dialogs require a DialogProvider");
  return actions;
}

export function useDialogOpen() {
  return useContext(ActiveDialog) !== undefined;
}

export function useDialogKeyboard(
  handler: (key: KeyEvent) => void,
  dialogId: number
) {
  const activeId = useContext(ActiveDialog);
  useKeyboard((key) => {
    if (activeId === dialogId) handler(key);
  });
}

/** Keep dialogs inside the same React tree as the feed, including its query cache. */
export function DialogProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<Dialog[]>([]);
  const nextId = useRef(0);
  const actions = useMemo(() => {
    function open<T>({ content, fullScreen }: DialogOptions<T>) {
      const id = nextId.current++;
      return new Promise<T | undefined>((resolve) => {
        const close = (value?: T) => {
          setStack((dialogs) => dialogs.filter((dialog) => dialog.id !== id));
          resolve(value);
        };
        const node = content({
          dialogId: id,
          dismiss: () => close(),
          resolve: close,
        });
        setStack((dialogs) => [...dialogs, { id, content: node, fullScreen }]);
      });
    }
    return {
      alert: open<void>,
      confirm: open<boolean>,
      prompt: open,
      choice: open,
    };
  }, []);

  const active = stack.at(-1);
  return (
    <Actions.Provider value={actions}>
      <ActiveDialog.Provider value={active?.id}>
        {children}
        {active && (
          <box
            key={active.id}
            position="absolute"
            top={0}
            left={0}
            width="100%"
            height="100%"
            backgroundColor="#000000cc"
            zIndex={10000}
            alignItems="center"
            justifyContent="center"
          >
            <box
              maxWidth="100%"
              maxHeight="100%"
              width={active.fullScreen ? "100%" : 56}
              height={active.fullScreen ? "100%" : "auto"}
            >
              {active.content}
            </box>
          </box>
        )}
      </ActiveDialog.Provider>
    </Actions.Provider>
  );
}
