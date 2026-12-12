# Dialogs

[DialogProvider](../contexts/DialogContext.tsx) renders dialogs inside the app's query and preferences providers. Call `useDialog()` from a component and choose `prompt`, `choice`, `confirm`, or `alert`. Dialogs receive a scoped keyboard handler ID and a dismiss callback.

```tsx
const dialog = useDialog();
const result = await dialog.choice<ExitChoice>({
  content: (ctx) => <ExitConfirmationContent {...ctx} />,
});
```

Use `useDialogKeyboard(handler, dialogId)` in the dialog content. Guard screen shortcuts with `useDialogOpen()` or the screen's `focused` prop. A dismissal resolves the promise with `undefined`. For input dialogs, let the focused OpenTUI input handle bracketed paste.

[MediaViewer](MediaViewer.tsx) uses a full-screen alert so navigation stays inside the gallery until the user closes it. The previous screen stays mounted to preserve scroll position.
