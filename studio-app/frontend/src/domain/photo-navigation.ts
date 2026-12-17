/** Navigate only photo-open buttons; nested metadata controls keep their own keys. */
export function navigateThumbnails(
  event: KeyboardEvent,
  photos: readonly { id: string }[],
  activate: (id: string, event: KeyboardEvent) => void,
) {
  if (event.defaultPrevented || event.altKey ||
      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const container = event.currentTarget;
  const target = event.target;
  if (!(container instanceof HTMLElement) || !(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>("button.thumbnail-image[data-photo-id]");
  if (!button || !container.contains(button)) return;
  const index = photos.findIndex(photo => photo.id === button.dataset.photoId);
  if (index < 0) return;
  const next = event.key === "Home" ? 0 : event.key === "End" ? photos.length - 1 :
    Math.max(0, Math.min(photos.length - 1, index + (event.key === "ArrowRight" ? 1 : -1)));
  event.preventDefault();
  if (next === index) return; // A boundary key must not toggle an additive selection.
  const photo = photos[next]!;
  const nextButton = Array.from(container.querySelectorAll<HTMLButtonElement>(
    "button.thumbnail-image[data-photo-id]",
  )).find(candidate => candidate.dataset.photoId === photo.id);
  if (!nextButton) return;
  // Focus synchronously: repeated keys must not wait for asynchronous route/preview loading.
  nextButton.focus({ preventScroll: true });
  nextButton.scrollIntoView({ block: "nearest", inline: "nearest" });
  activate(photo.id, event);
}
