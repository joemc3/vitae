/** Scrolls as little as is needed for the cursor to stand clear of what covers the page above and below. */
export function keepClear(frame: HTMLElement, box: { top: number; bottom: number }, above?: HTMLElement | null, below?: HTMLElement | null) {
  let scroller: Element | null = frame.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) {
    scroller = scroller.parentElement;
  }
  const inner = scroller?.getBoundingClientRect();
  scroller ??= document.scrollingElement;
  if (!scroller) return;
  const screen = window.visualViewport;
  const room = 8;
  const high = Math.max(inner?.top ?? 0, screen?.offsetTop ?? 0, above?.getBoundingClientRect().bottom ?? 0) + room;
  const low =
    Math.min(
      inner?.bottom ?? window.innerHeight,
      screen ? screen.offsetTop + screen.height : window.innerHeight,
      below?.getBoundingClientRect().top ?? Infinity
    ) - room;
  const at = frame.getBoundingClientRect().top;
  if (at + box.bottom > low) scroller.scrollTop += at + box.bottom - low;
  else if (at + box.top < high) scroller.scrollTop -= high - (at + box.top);
}

/**
 * Scrolls so that the first of `boxes` (in the frame's own coordinates, document order) stands a
 * little below the strip. With `onlyIfNoneSeen` nothing happens when any of them is on the screen.
 */
export function revealIn(
  frame: HTMLElement,
  boxes: { top: number; bottom: number }[],
  above?: HTMLElement | null,
  below?: HTMLElement | null,
  onlyIfNoneSeen = false
) {
  if (boxes.length === 0) return;
  let scroller: Element | null = frame.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) {
    scroller = scroller.parentElement;
  }
  const inner = scroller?.getBoundingClientRect();
  scroller ??= document.scrollingElement;
  if (!scroller) return;
  const screen = window.visualViewport;
  const high = Math.max(inner?.top ?? 0, screen?.offsetTop ?? 0, above?.getBoundingClientRect().bottom ?? 0);
  const low = Math.min(
    inner?.bottom ?? window.innerHeight,
    screen ? screen.offsetTop + screen.height : window.innerHeight,
    below?.getBoundingClientRect().top ?? Infinity
  );
  const at = frame.getBoundingClientRect().top;
  if (onlyIfNoneSeen && boxes.some((b) => at + b.bottom > high && at + b.top < low)) return;
  scroller.scrollTop += at + boxes[0].top - high - 24;
}
