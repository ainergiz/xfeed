import { useCallback, useEffect, useRef, useState } from "react";

const accents = { success: "#a6e3a1", error: "#f38ba8", info: "#89b4fa" };
type Notice = { id: number; message: string; kind: keyof typeof accents };

export function useToasts() {
  const nextId = useRef(0);
  const [notices, setNotices] = useState<Notice[]>([]);
  const dismiss = useCallback((id: number) => {
    setNotices((items) => items.filter((item) => item.id !== id));
  }, []);
  const notify = useCallback((kind: Notice["kind"], message: string) => {
    const notice = { id: nextId.current++, message, kind };
    setNotices((items) => [...items.slice(-4), notice]);
  }, []);

  return {
    notify,
    toasts: notices.length > 0 && (
      <box
        position="absolute"
        top={1}
        right={1}
        zIndex={9999}
        maxWidth="90%"
        alignItems="flex-end"
      >
        {notices.map((notice) => (
          <Toast key={notice.id} notice={notice} dismiss={dismiss} />
        ))}
      </box>
    ),
  };
}

function Toast({
  notice,
  dismiss,
}: {
  notice: Notice;
  dismiss: (id: number) => void;
}) {
  useEffect(() => {
    const timer = setTimeout(() => dismiss(notice.id), 3000);
    return () => clearTimeout(timer);
  }, [notice.id, dismiss]);

  return (
    <box
      border
      borderStyle="rounded"
      borderColor={accents[notice.kind]}
      backgroundColor="#1e1e2e"
      paddingX={1}
      onMouseUp={() => dismiss(notice.id)}
    >
      <text fg="#cdd6f4">{notice.message}</text>
    </box>
  );
}
