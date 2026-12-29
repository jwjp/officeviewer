/**
 * The print rules for sheets of the given { width, height } in pixels. Every
 * size gets a named page, so that portrait and landscape sheets each get paper
 * that fits. Gives { css, names }, a name for each sheet.
 */
export function paperFor(sizes) {
  const known = new Map();
  const names = sizes.map(({ width, height }) => {
    const size = `${Math.round(width * 100) / 100}px ${Math.round(height * 100) / 100}px`;
    if (!known.has(size)) known.set(size, `sheet-${known.size}`);
    return known.get(size);
  });
  // The first rule is for browsers without named pages.
  const css = [...known].map(([size, name], index) =>
    `${index ? "" : `@page { size: ${size}; margin: 0; }\n`}@page ${name} { size: ${size}; margin: 0; }`).join("\n");
  return { css, names };
}
