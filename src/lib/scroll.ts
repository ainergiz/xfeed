import type { ScrollBoxRenderable } from "@opentui/core";

/** A near-screen-height card can never satisfy both scroll margins.
 * Prefer its author and the top of the photo over clipping the header. */
export function revealCard(scroll: ScrollBoxRenderable, id: string) {
  const card = scroll.findDescendantById(id);
  if (!card) return;
  const tall = card.height >= scroll.viewport.height - 2;
  scroll.scrollChildIntoView(card, {
    align: tall ? "start" : "nearest",
    inset: tall ? 0 : 1,
  });
}
