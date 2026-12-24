# Architecture

Static HTML, CSS and JavaScript in `web/`, wrapped by a small Tauri 2 shell in `src-tauri/`. There is no framework. The only build step is `npm run vendor`, which fills `web/vendor` from pinned npm packages.

## Opening a document

1. `app.js` gets the bytes from a file input, a drop, or the desktop shell.
2. `formats.js` decides the type from the content and refuses what is not supported.
3. The matching engine is loaded. Engines are not loaded before they are needed.

| Format | Engine | Where it runs | What reaches the page |
| --- | --- | --- | --- |
| PDF | PDF.js | its own worker | a canvas and a text layer |
| HWP, HWPX | rhwp (WebAssembly) | `engines/hwp-worker.js` | SVG inside `<img>` and a text layer |
| DOCX | docx-preview | sandboxed frame | messages only |
| ODT | own converter (`frame/odt-entry.js`) | sandboxed frame | messages only |
| ODP | own converter (`frame/odp-entry.js`) | sandboxed frame | messages only |
| RTF | own reader (`frame/rtf-reader.js`, `frame/rtf-entry.js`) | sandboxed frame | messages only |
| EPUB | own reader (`frame/epub-entry.js`) | sandboxed frame | messages only |
| PPTX | pptx-renderer | sandboxed frame | messages only |

DOCX, ODT, RTF, EPUB, PPTX and ODP become HTML, so they are the risky ones. `engines/framed.js` puts them in an iframe with `sandbox="allow-scripts allow-modals"` and no `allow-same-origin`. The frame has an opaque origin and a policy without network access. `allow-modals` is there for printing. The frame code is bundled as classic scripts because module scripts would need CORS headers from an opaque origin.

## Views

Every view has the same methods: `setZoom`, `zoomBy`, `goTo`, `find`, `findStep`, `setSide`, `print`, `focus` and `destroy`.

- `paged-view.js` handles fixed-size pages. It is used directly for PDF and HWP and inside the frame for PPTX and ODP. Only pages near the viewport are drawn. The comment at the top lists what a document has to provide. `frame/slide-view.js` adds the full-screen presentation.
- `frame/flow-view.js` scrolls through sheets of HTML. DOCX, ODT, RTF and EPUB use it, because they do not store page positions. `frame/paginate.js` splits pages that are too tall, which is every document that was not last saved by Word.
- `engines/framed.js` forwards the same methods into the frame.

Search (`find.js`) drops white space because PDF and HWP split lines into many runs. Matches keep their run and offset, and are painted with the CSS Custom Highlight API. PPTX marks the whole text box instead.

## Desktop shell

The page never handles paths. `lib.rs` keeps the files the user chose and gives the page a number for each; `read_document` accepts only those numbers. Updates are downloaded and verified in `lib.rs` as well; the page only learns the version.

## Limits and decisions

- **`.doc` and `.ppt`:** no light, maintained renderer exists. LibreOffice compiled to WebAssembly could do it, but the package is about 250 MB.
- **Equations in HWP:** see the comment in `hwp-worker.js`. It can go once rhwp is newer than 0.9.3.
- **OpenDocument:** `frame/opendocument.js` holds what ODT and ODP share: styles, text, lists, tables and shapes. `frame/shapes.js` works out shape outlines from the small formulas in the file, and `frame/fill.js` turns fills into CSS. Charts have no renderer here; the picture saved next to them is used when a browser can show it.
- **ODP text:** matches are highlighted in the slide itself. The slide is built again for searching, so a slide must always produce the same text in the same order.
- **RTF:** `rtf-reader.js` has no DOM, so Node can test it. Equations become plain text, columns become one column, and of WMF and EMF only the picture inside is shown (`frame/metafile.js`).
- **ODT:** charts, multi-column pages and footnotes at the foot of each page. The library that was tried dropped headers, frames and headings, so the converter is our own.
- **EPUB:** obfuscated fonts fall back to system fonts. Existing reader libraries show chapters in same-origin frames, which would give a book access to the app, so chapters are placed in the sandboxed frame instead. `@scope` keeps the styles of each chapter apart, and links carry the chapter number because ids repeat.
