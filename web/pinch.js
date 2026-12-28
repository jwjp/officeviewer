/**
 * Two fingers zoom the document and not the whole page with its toolbar. The
 * place between the fingers stays where it is. Goes with `touch-action` in
 * base.css. `view` has `scale` and `setZoom(scale)`.
 */
export function addPinch(scroller, view) {
  let start = null;
  let wanted = null;
  const apart = ([one, two]) => Math.hypot(one.clientX - two.clientX, one.clientY - two.clientY);

  const apply = () => {
    const { scale, x, y } = wanted;
    wanted = null;
    const { scrollLeft, scrollTop } = scroller;
    const before = view.scale;
    view.setZoom(scale);
    const ratio = view.scale / before;
    scroller.scrollLeft = (scrollLeft + x) * ratio - x;
    scroller.scrollTop = (scrollTop + y) * ratio - y;
  };

  scroller.addEventListener("touchstart", ({ touches }) => {
    start = touches.length === 2 ? { apart: apart(touches), scale: view.scale } : null;
  }, { passive: true });
  scroller.addEventListener("touchmove", (event) => {
    const { touches } = event;
    if (!start?.apart || touches.length !== 2) return;
    event.preventDefault();
    const box = scroller.getBoundingClientRect();
    if (!wanted) requestAnimationFrame(apply);
    wanted = {
      scale: (start.scale * apart(touches)) / start.apart,
      x: (touches[0].clientX + touches[1].clientX) / 2 - box.left,
      y: (touches[0].clientY + touches[1].clientY) / 2 - box.top,
    };
  }, { passive: false });
  for (const name of ["touchend", "touchcancel"]) scroller.addEventListener(name, () => { start = null; });
}
