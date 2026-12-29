/**
 * Two fingers, a trackpad or Ctrl with the wheel zoom the document and not the
 * whole page with its toolbar. The place under the pointer stays where it is.
 * Goes with `touch-action` in base.css. `view` has `scale` and
 * `zoomAt(scale, x, y)`, with x and y inside the scroller.
 */
export function addZoomGestures(scroller, view) {
  let start = null;
  let wanted = null;
  const apart = ([one, two]) => Math.hypot(one.clientX - two.clientX, one.clientY - two.clientY);

  const ask = (scale, clientX, clientY) => {
    if (!wanted) {
      requestAnimationFrame(() => {
        const { scale: value, x, y } = wanted;
        wanted = null;
        view.zoomAt(value, x, y);
      });
    }
    const box = scroller.getBoundingClientRect();
    wanted = { scale, x: clientX - box.left, y: clientY - box.top };
  };

  scroller.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    ask((wanted?.scale ?? view.scale) * wheelFactor(event), event.clientX, event.clientY);
  }, { passive: false });

  scroller.addEventListener("touchstart", ({ touches }) => {
    start = touches.length === 2 ? { apart: apart(touches), scale: view.scale } : null;
  }, { passive: true });
  scroller.addEventListener("touchmove", (event) => {
    const { touches } = event;
    if (!start?.apart || touches.length !== 2) return;
    event.preventDefault();
    ask((start.scale * apart(touches)) / start.apart,
      (touches[0].clientX + touches[1].clientX) / 2, (touches[0].clientY + touches[1].clientY) / 2);
  }, { passive: false });
  for (const name of ["touchend", "touchcancel"]) scroller.addEventListener(name, () => { start = null; });
}

/** Runs `change` and then scrolls so that the same spot of `element` is at x, y again. */
export function keepSpot(scroller, element, x, y, change) {
  const outer = scroller.getBoundingClientRect();
  const before = element.getBoundingClientRect();
  const across = (outer.left + x - before.left) / before.width;
  const down = (outer.top + y - before.top) / before.height;
  change();
  const after = element.getBoundingClientRect();
  scroller.scrollLeft += after.left + across * after.width - outer.left - x;
  scroller.scrollTop += after.top + down * after.height - outer.top - y;
}

/** One step for a notch of a wheel. Trackpads send many small movements instead. */
export function wheelFactor({ deltaY, deltaMode = 0 }) {
  if (deltaMode !== 0 || Math.abs(deltaY) >= 50) return deltaY < 0 ? 1.1 : 1 / 1.1;
  return Math.exp(-deltaY / 100);
}
