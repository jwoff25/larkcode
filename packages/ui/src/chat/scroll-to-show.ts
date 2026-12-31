/**
 * A `ref` for something that appears above the chat box: scrolls it into view when it mounts, because that area
 * scrolls in a short window and would otherwise hide it. jsdom has no scrollIntoView.
 */
export function scrollToShow(element: HTMLElement | null): void {
  element?.scrollIntoView?.({ block: "nearest" });
}
