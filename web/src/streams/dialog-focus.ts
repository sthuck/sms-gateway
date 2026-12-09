/**
 * Index of the element that should take focus when Tab is pressed inside a dialog, wrapping at
 * the ends; `null` lets the browser move focus normally.
 */
export function wrappedFocusIndex(
  count: number,
  active: number,
  backwards: boolean,
): number | null {
  if (count === 0) return null;
  if (active < 0) return backwards ? count - 1 : 0;
  if (backwards && active === 0) return count - 1;
  if (!backwards && active === count - 1) return 0;
  return null;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function focusableWithin(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => !element.hasAttribute("disabled") && element.tabIndex >= 0,
  );
}
