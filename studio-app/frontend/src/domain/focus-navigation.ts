// Use the browser's layout and disabled state; summaries are native Tab stops too.
export function focusableControls(container: HTMLElement): HTMLElement[] {
  const controls = Array.from(container.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], summary, [contenteditable], [tabindex]',
  )).filter(control => {
    const style = getComputedStyle(control);
    return control.tabIndex >= 0 && !control.matches(':disabled') &&
      !control.closest('[inert], [hidden]') && style.visibility !== 'hidden' &&
      style.visibility !== 'collapse' && control.getClientRects().length > 0;
  });
  // Positive tabindex participates before natural document order.
  return controls.sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
}
