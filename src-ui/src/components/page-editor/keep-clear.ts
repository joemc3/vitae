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
