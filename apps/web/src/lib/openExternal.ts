/**
 * Open an external URL robustly.
 *
 * Normally `<a href="..." target="_blank" rel="noopener noreferrer">` is
 * enough, but some embedded contexts block popups silently:
 *   - Claude's in-app browser pane
 *   - Users with strict popup-blocker extensions
 *   - Some iframe sandboxes
 *
 * In those cases target="_blank" does nothing visible and the user thinks
 * the "Read original" button is broken. We attempt `window.open`; if it
 * returns null (blocked), we fall back to same-tab navigation so the user
 * can still reach the destination.
 *
 * Call this from the onClick handler alongside preventDefault() to avoid
 * opening a duplicate tab in browsers where the anchor's own target
 * already works.
 */
export function openExternal(url: string): void {
  if (typeof window === "undefined" || !url) return;
  const win = window.open(url, "_blank", "noopener,noreferrer");
  if (win === null) {
    // Popup was blocked. Fall back to same-tab nav so the link isn't dead.
    window.location.href = url;
  }
}

/**
 * React MouseEvent handler for an anchor pointing at an external URL.
 * Honours modifier keys (middle-click, Ctrl/Cmd-click, Shift-click) by
 * delegating to the browser's native behaviour. Only intercepts plain
 * left-click to apply the popup-blocked fallback.
 */
export function handleExternalClick(
  url: string,
): (e: React.MouseEvent) => void {
  return (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
      // Let the browser handle modified/non-primary clicks natively
      // (new background tab, new window, download, etc.).
      return;
    }
    e.preventDefault();
    openExternal(url);
  };
}
