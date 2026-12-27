// Treat a substantial loss of vertical space while editing as a software
// keyboard. Ignore pinch zoom, desktop resizing without an editable focus,
// and small address-bar changes on mobile browsers.
export function keyboardViewportHeight({
  layoutHeight, visibleHeight, scale, editing, width,
}: { layoutHeight: number; visibleHeight: number; scale: number; editing: boolean; width: number }): number | null {
  if (!editing || width >= 900 || Math.abs(scale - 1) > 0.05 ||
    !Number.isFinite(visibleHeight) || visibleHeight <= 0 ||
    layoutHeight - visibleHeight < 100) return null;
  return Math.floor(visibleHeight);
}

export function compactKeyboardHeader(visible: boolean, width: number, height: number) {
  return visible && (width < 900 || height < 500);
}
