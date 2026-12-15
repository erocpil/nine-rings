/** WebKit can start a backwards selection on a user-select:none spacer.
 * Only suppress presses here. Drags from text and touch scrolling stay native. */
export function DocumentScrollTail({ height }: { height?: number }) {
  return <div className="document-scroll-tail" aria-hidden="true" style={{ height }}
    onMouseDown={event => { if (event.button === 0) event.preventDefault(); }} />;
}
