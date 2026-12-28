import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { lockOdf, lockOffice, makeArticleDocx, makeColumnRtf, makeDocx, makeDrawingDocx, makeEpub, makeHwp, makeLongDocx, makeOdp, makeOdt, makePdf, makePptx, makeRtf, makeTableDocx } from "./fixtures.mjs";

const frameOf = (page) => page.frameLocator(".document-frame");
const highlights = (target) => target.evaluate(() => CSS.highlights.get("find")?.size ?? 0);

/** Opens a document and fails the test on page errors or outside requests. */
async function open(page, name, buffer) {
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message));
  page.on("request", (request) => {
    if (!/^(http:\/\/127\.0\.0\.1:|blob:|data:)/.test(request.url())) page.problems.push(request.url());
  });
  await page.goto("/");
  await page.setInputFiles("#fileInput", { name, mimeType: "application/octet-stream", buffer });
}

test.afterEach(({ page }) => expect(page.problems ?? []).toEqual([]));

test("PDF: pages, zoom, text search and links", async ({ page }) => {
  await open(page, "sample.pdf", makePdf(["Alpha one", "Beta two", "Alpha three"]));
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  await expect(page.locator(".page canvas").first()).toBeVisible();

  await page.fill("#findInput", "alpha");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await page.press("#findInput", "Enter");
  await expect(page.locator("#findCount")).toHaveText("2/2");
  await expect(page.locator("#pageInput")).toHaveValue("3");
  expect(await highlights(page)).toBeGreaterThan(0);

  await page.selectOption("#zoomSelect", "0.5");
  await expect.poll(() => page.locator(".page").first().evaluate((element) => Math.round(element.offsetWidth))).toBe(408);
  await page.fill("#pageInput", "1");
  await page.press("#pageInput", "Enter");
  await page.locator(".page-link").first().click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/page1");
});

test("PDF: thumbnails move to a page", async ({ page }) => {
  await open(page, "sample.pdf", makePdf(["One", "Two", "Three"]));
  await page.click("#pagesButton");
  await expect(page.locator(".thumb canvas")).toHaveCount(3);
  await page.locator(".thumb").nth(2).click();
  await expect(page.locator("#pageInput")).toHaveValue("3");
});

for (const format of ["hwp", "hwpx"]) {
  test(`${format.toUpperCase()}: page image, selectable text and search`, async ({ page }) => {
    await open(page, `문서.${format}`, await makeHwp("안녕하세요 한글 문서입니다", { format }));
    await expect(page.locator("#pageCount")).toHaveText("/ 1");
    await expect.poll(() => page.locator(".page img").evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator(".hwp-text")).toContainText("한글 문서");
    await page.fill("#findInput", "한글문서");
    await expect(page.locator("#findCount")).toHaveText("1/1");
    expect(await highlights(page)).toBe(1);
  });
}

test("HWP: a protected document asks again after a wrong password", async ({ page }) => {
  await open(page, "secret.hwp", await makeHwp("비밀 문서", { password: "open-sesame" }));
  await expect(page.locator("#passwordDialog")).toBeVisible();
  await page.fill("#passwordInput", "wrong");
  await page.press("#passwordInput", "Enter");
  await expect(page.locator("#passwordWrong")).toBeVisible();
  await page.fill("#passwordInput", "open-sesame");
  await page.press("#passwordInput", "Enter");
  await expect(page.locator(".hwp-text")).toContainText("비밀 문서");
});

test("HWP: cancelling the password returns to the start", async ({ page }) => {
  await open(page, "secret.hwp", await makeHwp("비밀", { password: "1234" }));
  await page.click("#passwordCancel");
  await expect(page.locator("#welcome")).toBeVisible();
  await expect(page.locator("#problem")).toBeHidden();
});

test("DOCX: pages, contents, search and links stay in the sandbox", async ({ page }) => {
  await open(page, "sample.docx", await makeDocx());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  await expect(page.locator(".document-frame")).toHaveAttribute("sandbox", "allow-scripts allow-modals");
  await expect(frameOf(page).locator("section.docx")).toHaveCount(2);
  await expect(frameOf(page).locator("iframe")).toHaveCount(0);

  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["첫 번째 제목"]);
  await page.fill("#findInput", "한글 문장");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await page.press("#findInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("2");

  // The script in the embedded HTML would have opened this dialog by now.
  await expect(page.locator("#linkDialog")).toBeHidden();
  await frameOf(page).getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/docx");
});

test("DOCX: a document without saved breaks is split into pages", async ({ page }) => {
  await open(page, "long.docx", await makeLongDocx(120, 80, 150));
  await expect(page.locator("#tools")).toBeVisible();
  const result = await frameOf(page).locator(".flow-body").evaluate((body) => {
    const pages = [...body.querySelectorAll("section.docx")];
    return {
      count: pages.length,
      heights: new Set(pages.map((item) => item.offsetHeight)).size,
      words: body.textContent.match(/wrapped words /g).length,
      text: body.textContent.match(/(Paragraph|Row|Line) \d+\.|The end\./g),
    };
  });
  expect(result.count).toBeGreaterThan(2);
  expect(result.heights).toBe(1);
  expect(result.words).toBe(1200);
  expect(result.text).toEqual([
    ...Array.from({ length: 120 }, (_, index) => `Paragraph ${index + 1}.`),
    ...Array.from({ length: 80 }, (_, index) => `Row ${index + 1}.`),
    ...Array.from({ length: 150 }, (_, index) => `Line ${index + 1}.`),
    "The end.",
  ]);
  await expect(page.locator("#pageCount")).toHaveText(`/ ${result.count}`);
});

test("DOCX: equations, footnotes and columns", async ({ page }) => {
  await open(page, "article.docx", await makeArticleDocx());
  await expect(page.locator("#tools")).toBeVisible();
  const frame = frameOf(page);
  await expect(frame.locator("math")).toHaveCount(2);
  await expect(frame.locator("math mfrac")).toHaveText("ab");
  await expect(frame.locator('math[display="block"] munderover')).toHaveText("∑in");
  const pages = await frame.locator(".flow-body").evaluate((body) => [...body.querySelectorAll("section.sheet")].map((sheet) => ({
    tall: sheet.offsetHeight - Number.parseFloat(getComputedStyle(sheet).minHeight),
    columns: [...sheet.querySelectorAll(".column")].map((column) => column.textContent.match(/Column \d+\./g)?.length ?? 0),
    lines: sheet.textContent.match(/Column \d+\./g) ?? [],
    notes: [...sheet.querySelectorAll("[data-note-for]")].map((note) => `${note.value} ${note.textContent.trim()}`),
    marks: [...sheet.querySelectorAll("[data-note]")].map((mark) => mark.nextElementSibling.textContent),
    end: sheet.textContent.includes("The end."),
  })));
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.every(({ tall }) => tall <= 1)).toBe(true);
  expect(pages.flatMap(({ lines }) => lines)).toEqual(Array.from({ length: 150 }, (_, index) => `Column ${index + 1}.`));
  expect(pages[0].notes).toEqual(["1 First note"]);
  expect(pages[0].marks).toEqual(["1"]);
  expect(pages.at(-1).notes).toEqual(["2 Second note"]);
  expect(pages.at(-1).marks).toEqual(["2"]);
  expect(pages.at(-1).end).toBe(true);
  // The last page of the stretch has columns of the same height.
  const last = pages.findLast(({ columns }) => columns.length).columns;
  expect(Math.abs(last[0] - last[1])).toBeLessThan(3);
});

test("DOCX: long tables, rows, notes and uneven columns go over pages", async ({ page }) => {
  await open(page, "table.docx", await makeTableDocx());
  await expect(page.locator("#pageCount")).toHaveText(/\/ \d+$/, { timeout: 20000 });
  const found = await frameOf(page).locator(".flow-body").evaluate((body) => {
    const sheets = [...body.querySelectorAll("section.sheet")];
    const shown = body.cloneNode(true);
    for (const row of shown.querySelectorAll(".repeated")) row.remove();
    const numbers = (name) => [...shown.textContent.matchAll(new RegExp(`${name} (\\d+)`, "g"))].map((match) => Number(match[1]));
    const tables = [...body.querySelectorAll("table")];
    const edge = (row, side) => getComputedStyle(row.cells[row.cells.length - 1])[`border${side}Color`];
    return {
      text: ["Row", "Long", "Short", "Side", "Part", "Note", "After"].map((name) => [name, numbers(name)]),
      headings: tables.map((table) => table.rows[0].textContent),
      cells: tables.every((table) => [...table.rows].every((row) => [...row.cells].filter((cell) => cell.style.display !== "none").length <= 2)),
      tops: tables.slice(1).map((table) => edge(table.rows[1], "Top")),
      bottoms: tables.map((table) => edge(table.rows[table.rows.length - 1], "Bottom")),
      tooTall: sheets.filter((sheet) => sheet.offsetHeight > parseFloat(getComputedStyle(sheet).minHeight) + 2).length,
      columns: [...sheets.at(-2).querySelectorAll(".column")].map((column) => Math.round(column.offsetWidth)),
      words: body.textContent.match(/wide words/g).length,
      ids: [...body.querySelectorAll("[id]")].map((element) => element.id).filter((id, index, all) => all.indexOf(id) !== index),
    };
  });
  const upTo = (count) => Array.from({ length: count }, (_, index) => index + 1);
  expect(found.text).toEqual([["Row", upTo(70)], ["Long", upTo(100)], ["Short", upTo(3)], ["Side", expect.any(Array)], ["Part", upTo(80)], ["Note", upTo(90)], ["After", upTo(5)]]);
  expect(found.text[3][1].toSorted((a, b) => a - b)).toEqual(upTo(75));
  expect(found.headings.length).toBeGreaterThan(4);
  expect(new Set(found.headings)).toEqual(new Set(["HeadingSecond"]));
  expect(found.cells).toBe(true);
  expect(new Set([...found.tops, ...found.bottoms])).toEqual(new Set(["rgb(255, 0, 0)"]));
  expect(found).toMatchObject({ tooTall: 0, words: 600, ids: [], columns: [167, expect.any(Number)] });
  await page.fill("#findInput", "Heading");
  await expect(page.locator("#findCount")).toHaveText("1/1");
});

for (const [name, make] of [
  ["secret.docx", async () => lockOffice(await makeDocx(), "맞는 암호")],
  ["secret.pptx", async () => lockOffice(await makePptx(["One", "Two"]), "맞는 암호", { agile: false })],
  ["secret.odt", async () => lockOdf(await makeOdt(), "맞는 암호", { whole: true })],
  ["secret.odp", async () => lockOdf(await makeOdp(), "맞는 암호")],
]) {
  test(`${name.slice(-4).toUpperCase()}: a protected document opens with its password`, async ({ page }) => {
    await open(page, name, await make());
    await expect(page.locator("#passwordDialog")).toBeVisible();
    await page.fill("#passwordInput", "틀린 암호");
    await page.press("#passwordInput", "Enter");
    await expect(page.locator("#passwordWrong")).toBeVisible();
    await page.fill("#passwordInput", "맞는 암호");
    await page.press("#passwordInput", "Enter");
    await expect(page.locator("#pageCount")).toHaveText(/\/ [2-3]$/);
    await expect(page.locator("#passwordInput")).toHaveValue("");
    await page.setInputFiles("#fileInput", { name, mimeType: "", buffer: await make() });
    await expect(page.locator("#passwordDialog")).toBeVisible();
    await page.click("#passwordCancel");
    await expect(page.locator("#welcome")).toBeVisible();
  });
}

test("RTF: columns of different widths on a page with other text", async ({ page }) => {
  await open(page, "columns.rtf", makeColumnRtf());
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
  const found = await frameOf(page).locator("section.sheet").evaluate((sheet) => ({
    bands: [...sheet.querySelectorAll(":scope > article")].map((article) => article.textContent),
    columns: [...sheet.querySelectorAll(".column")].map((column) => [column.textContent, column.querySelector("p").offsetWidth]),
  }));
  expect(found).toEqual({ bands: ["Above", "LeftRight", "Below"], columns: [["Left", 167], ["Right", 401]] });
});

test("screens have no accessibility problems", async ({ page }) => {
  const script = await readFile(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");
  const check = async () => {
    for (const target of page.frames()) {
      await target.evaluate(script);
      const found = await target.evaluate(async (inFrame) => {
        // The title of the document is outside of its frame.
        const { violations } = await axe.run(document, { iframes: false, rules: inFrame ? { "page-has-heading-one": { enabled: false } } : {} });
        return violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
      }, target !== page.mainFrame());
      expect(found).toEqual([]);
    }
  };
  await open(page, "sample.pdf", makePdf(["One", "Two"]));
  await expect(page.locator(".page canvas").first()).toBeVisible();
  await page.click("#pagesButton");
  await check();
  await page.click("#infoButton");
  await check();
  await page.keyboard.press("Escape");
  await page.setInputFiles("#fileInput", { name: "a.docx", mimeType: "", buffer: await makeDocx() });
  await expect(page.locator("#outlineButton")).toBeVisible();
  await expect(frameOf(page).getByRole("heading", { level: 1 })).toHaveText("첫 번째 제목");
  await page.click("#outlineButton");
  await check();
});

test.describe("phones", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test("two fingers zoom the document and the contents close after a choice", async ({ page }) => {
    const pinch = (scroller) => scroller.evaluate(async (element) => {
      const send = (type, apart) => {
        const touches = apart === null ? [] : [-1, 1].map((side, identifier) =>
          new Touch({ identifier, target: element, clientX: 195 + side * apart, clientY: 300 }));
        element.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
      };
      send("touchstart", 40);
      send("touchmove", 60);
      send("touchmove", 80);
      await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
      send("touchend", null);
    });
    const percent = async () => Number.parseInt(await page.locator("#zoomNow").textContent(), 10);
    await open(page, "sample.pdf", makePdf(["One", "Two"]));
    await expect(page.locator(".page canvas").first()).toBeVisible();
    let before = await percent();
    await pinch(page.locator(".scroller"));
    expect(Math.abs(await percent() - before * 2)).toBeLessThanOrEqual(1);

    await page.setInputFiles("#fileInput", { name: "a.docx", mimeType: "", buffer: await makeDocx() });
    await page.click("#outlineButton");
    before = await percent();
    await page.locator("#outline button").first().click();
    await expect(page.locator("#outline")).toBeHidden();
    await pinch(frameOf(page).locator(".scroller"));
    await expect.poll(async () => Math.abs(await percent() - before * 2)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});

/** The text of every SVG picture in the document. */
const drawingsOf = (page) => frameOf(page).locator("body").evaluate(async () => {
  const urls = [...document.images].map((image) => image.src).filter((url) => url.startsWith("blob:"));
  return (await Promise.all(urls.map(async (url) => (await fetch(url)).text()))).join("\n");
});

test.describe("drawings", () => {
  // Only so that the test can read the pictures. It has no effect on the frames in dist/, where the
  // same code is checked by size alone.
  test.use({ bypassCSP: true });
  const readable = () => test.info().project.name === "web";

  test("DOCX: charts and Windows drawings become pictures", async ({ page }) => {
    await open(page, "drawings.docx", await makeDrawingDocx());
    const pictures = frameOf(page).locator("section.docx img");
    await expect(pictures).toHaveCount(2);
    for (const index of [0, 1]) await expect.poll(() => pictures.nth(index).evaluate((image) => image.naturalWidth)).toBeGreaterThan(300);
    if (!readable()) return;
    const drawings = await drawingsOf(page);
    for (const text of ["계절별 &#60;판매&#62;", "여름", "올해", ">Drawn<"]) expect(drawings).toContain(text);
  });

  test("ODT: charts are drawn from their numbers", async ({ page }) => {
    await open(page, "chart.odt", await makeOdt({ chart: true }));
    const pictures = frameOf(page).locator("img");
    await expect(pictures).toHaveCount(1);
    await expect.poll(() => pictures.evaluate((image) => image.naturalWidth)).toBeGreaterThan(300);
    if (!readable()) return;
    const drawings = await drawingsOf(page);
    for (const text of ["Fruit", "사과", "배", 'fill="#12ab34"']) expect(drawings).toContain(text);
  });
});

test("ODT: numbers, tables, notes, footers and page breaks", async ({ page }) => {
  await open(page, "sample.odt", await makeOdt());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  const frame = frameOf(page);
  await expect(frame.locator("article > p").first()).toHaveText("1.첫 제목");
  await expect(frame.locator("article > p", { hasText: /^가\)하나$/ })).toBeVisible();
  await expect(frame.locator("article > p", { hasText: /^나\)둘$/ })).toBeVisible();
  await expect(frame.locator('td[colspan="2"]')).toHaveText("합친 칸");
  await expect(frame.locator("footer")).toHaveText(["Page 1 of 2", "Page 2 of 2"]);
  // On the page of its mark, under the text.
  await expect(frame.locator("section.sheet").filter({ has: page.locator("[data-note]") }).locator("aside")).toContainText("각주 내용");
  await expect(frame.locator(".missing")).toHaveCount(1);
  // The text after a right tab ends at the tab stop, 10 cm into the line.
  const end = await frame.locator("article > p", { hasText: "오른쪽" }).evaluate((line) => {
    const range = new Range();
    range.selectNodeContents(line);
    return range.getBoundingClientRect().width / line.getBoundingClientRect().width * 17;
  });
  expect(end).toBeCloseTo(10, 0);

  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["1.첫 제목"]);
  await page.fill("#findInput", "나누어진 한글 문장");
  await expect(page.locator("#findCount")).toHaveText("1/1");
  await frame.getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/odt");
});

test("ODT: long text is split into pages and protected files are explained", async ({ page }) => {
  await open(page, "long.odt", await makeOdt({ text: 150 }));
  await expect(page.locator("#pageCount")).toHaveText(/\/ [4-6]$/);
  const text = await frameOf(page).locator(".flow-body").evaluate((body) => body.textContent.match(/Paragraph \d+\./g));
  expect(text).toEqual(Array.from({ length: 150 }, (_, index) => `Paragraph ${index + 1}.`));
  await page.setInputFiles("#fileInput", { name: "secret.odt", mimeType: "", buffer: await makeOdt({ encrypted: true }) });
  await expect(page.locator("#problemText")).toContainText("This kind of protection");
});

test("EPUB: chapters keep their own styles and links stay inside the book", async ({ page }) => {
  await open(page, "book.epub", await makeEpub());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  await expect(page.locator("#pageInput")).toHaveAttribute("title", "Current chapter");
  const frame = frameOf(page);
  const style = (selector, name) => frame.locator(selector).first().evaluate((element, key) => getComputedStyle(element)[key], name);
  expect(await style("section:nth-child(1) p", "color")).toBe("rgb(255, 0, 0)");
  expect(await style("section:nth-child(2) p", "color")).toBe("rgb(0, 0, 255)");
  expect(await style("section:nth-child(2) p", "fontSize")).toBe("17px");
  expect(await style("section:nth-child(2) h2", "fontSize")).toBe("40px");
  expect(await frame.locator("img").first().evaluate((image) => image.naturalWidth)).toBe(20);
  await expect(frame.locator("section :is(script, meta, link, [onclick])")).toHaveCount(0);

  const inView = () => frame.locator("h2").evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    return top >= 0 && top < innerHeight;
  });
  expect(await inView()).toBe(false);
  await frame.getByText("다음 장으로").click();
  await expect.poll(inView).toBe(true);
  await expect(page.locator("#pageInput")).toHaveValue("2");
  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["첫 장", "둘째 장", "작은 제목"]);
  await page.locator("#outline button").first().click();
  await expect.poll(inView).toBe(false);
  await page.locator("#outline button").last().click();
  await expect.poll(inView).toBe(true);
  await page.fill("#findInput", "한글 문장");
  await expect(page.locator("#findCount")).toHaveText(/\/2$/);

  await expect(page.locator("#linkDialog")).toBeHidden();
  await frame.getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/epub");
});

test("EPUB: copy-protected books are explained", async ({ page }) => {
  await open(page, "book.epub", await makeEpub({ encrypted: true }));
  await expect(page.locator("#problemText")).toContainText("DRM");
});

test("the document frame cannot reach the app or the network", async ({ page }) => {
  await open(page, "sample.docx", await makeDocx());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  const frame = await (await page.locator(".document-frame").elementHandle()).contentFrame();
  expect(await frame.evaluate(async () => {
    const blocked = async (action) => { try { await action(); return false; } catch { return true; } };
    const script = document.createElement("script");
    script.textContent = "window.injected = true";
    document.body.append(script);
    return {
      origin: self.origin,
      parent: await blocked(() => parent.document.title),
      storage: await blocked(() => localStorage.length),
      network: await blocked(() => fetch("/index.html")),
      script: !window.injected,
    };
  })).toEqual({ origin: "null", parent: true, storage: true, network: true, script: true });
});

test("a frame that stays silent is started again", async ({ page }) => {
  await page.addInitScript(() => {
    if (self !== top) return;
    let first = null;
    addEventListener("message", (event) => {
      first ??= event.source;
      if (event.source === first) event.stopImmediatePropagation();
    }, true);
  });
  await open(page, "sample.docx", await makeDocx());
  await expect(page.locator("#pageCount")).toHaveText("/ 2", { timeout: 15000 });
  await expect(page.locator("iframe")).toHaveCount(1);
});

test("a document opened later is not replaced by an earlier one", async ({ page }) => {
  await open(page, "first.docx", await makeDocx());
  await page.setInputFiles("#fileInput", { name: "second.pdf", mimeType: "", buffer: makePdf(["One", "Two", "Three"]) });
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  await page.waitForTimeout(1000);
  await expect(page.locator("#fileName")).toHaveText("second.pdf");
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("PPTX: slides, search, previews and presentation", async ({ page }) => {
  await open(page, "sample.pptx", await makePptx(["Opening 발표", "Middle", "Closing 발표"]));
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  const frame = frameOf(page);
  await expect(frame.locator(".page").first()).toContainText("Opening 발표");

  await page.fill("#findInput", "발표");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await expect(frame.locator(".match-box.current")).toBeVisible();
  await page.press("#findInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("3");

  await page.click("#pagesButton");
  await expect(frame.locator(".thumb")).toHaveCount(3);
  await frame.locator(".thumb").first().click();
  await expect(page.locator("#pageInput")).toHaveValue("1");

  await page.click("#presentButton");
  await expect(frame.locator(".page.shown")).toContainText("Opening");
  await expect(frame.locator(".page.shown .match-box")).toBeHidden();
  await frame.locator(".scroller").press("ArrowRight");
  await expect(frame.locator(".page.shown")).toContainText("Middle");
  await page.evaluate(() => document.exitFullscreen());
  await expect(frame.locator(".page.shown")).toHaveCount(0);
  await expect(page.locator("#pageInput")).toHaveValue("2");
});

test("ODP: slides, shapes, exact search, links between slides and presentation", async ({ page }) => {
  await open(page, "sample.odp", await makeOdp());
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  const frame = frameOf(page);
  const slide = (index) => frame.locator(".page").nth(index);
  await expect(slide(0)).toContainText("Opening 발표");
  // The master's page number belongs on the slide, its empty title does not.
  await expect(slide(0)).toContainText("Slide 1");
  await expect(slide(0)).not.toContainText("Click to add");
  expect(await slide(0).locator(".background").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(0, 51, 102)");
  // An equation puts the top corner of the triangle a quarter of the way across 4 cm.
  const clip = await slide(0).locator('[style*="clip-path"]').first().evaluate((element) => element.style.clipPath);
  expect(clip).toMatch(/M ?37\.8 0 ?L/);
  // Text that is too tall for its box is made smaller.
  const fits = await slide(1).locator(".shrink").evaluate((box) => box.firstElementChild.getBoundingClientRect().height <= box.getBoundingClientRect().height + 1);
  expect(fits).toBe(true);

  await page.fill("#findInput", "발표");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await expect.poll(() => highlights(frame.locator("body"))).toBeGreaterThan(0);
  await page.press("#findInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("3");
  await slide(2).getByText("back to start").click();
  await expect(page.locator("#pageInput")).toHaveValue("1");
  await slide(0).getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/odp");
  await page.locator('#linkDialog button[value="cancel"]').click();

  await page.click("#pagesButton");
  await expect(frame.locator(".thumb .odp")).toHaveCount(3);
  await page.click("#presentButton");
  await expect(frame.locator(".page.shown")).toContainText("Opening");
  await frame.locator(".scroller").press("ArrowRight");
  await expect(frame.locator(".page.shown")).toContainText("Line 1");
});

test("RTF: text, tables, notes, pages and links", async ({ page }) => {
  await open(page, "sample.rtf", makeRtf());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  const frame = frameOf(page);
  await expect(frame.locator("article > p").first()).toHaveText("첫 제목");
  await expect(frame.locator("article > p", { hasText: /^1\.One$/ })).toBeVisible();
  await expect(frame.locator("article > p", { hasText: /^2\.Two$/ })).toBeVisible();
  await expect(frame.locator('td[colspan="2"]')).toHaveText("wide");
  await expect(frame.locator('td[rowspan="2"]')).toHaveText("tall");
  await expect(frame.locator("td table td")).toHaveText("inner");
  await expect(frame.locator("footer")).toHaveText(["Page 1 of 2", "Page 2 of 2"]);
  await expect(frame.locator("section.sheet").filter({ has: page.locator("[data-note]") }).locator("aside")).toContainText("the note");
  expect(await frame.locator("img").evaluate((image) => image.naturalWidth)).toBe(1);
  await expect(frame.locator("body")).not.toContainText("hidden");

  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["첫 제목"]);
  await page.fill("#findInput", "나누어진 한글 문장");
  await expect(page.locator("#findCount")).toHaveText("1/1");
  await frame.getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/rtf");
});

test("printing draws every page and cleans up", async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {
      window.printed = document.querySelectorAll(".print-page canvas").length;
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await open(page, "sample.pdf", makePdf(["One", "Two", "Three"]));
  await page.click("#printButton");
  await expect.poll(() => page.evaluate(() => window.printed)).toBe(3);
  await expect(page.locator(".print-root")).toHaveCount(0);
});

test("unsupported and broken files explain themselves", async ({ page }) => {
  await open(page, "notes.pdf", Buffer.from("plain text"));
  await expect(page.locator("#problemText")).toContainText("not a supported document");
  await page.click("#languageButton");
  await expect(page.locator("#problemText")).toContainText("지원하는 문서가 아닙니다");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await page.reload();
  await expect(page.locator("#openButton")).toHaveText("열기");
  await page.click("#languageButton");
  await expect(page.locator("#openButton")).toHaveText("Open");
  await page.setInputFiles("#fileInput", { name: "a.hwp", mimeType: "", buffer: Buffer.from("HWP Document File V3.00 \x1a broken") });
  // The HWP engine is large, and here it is loaded for the first time.
  await expect(page.locator("#problemDetails")).toBeVisible({ timeout: 20000 });
  await page.setInputFiles("#fileInput", { name: "b.pdf", mimeType: "", buffer: makePdf(["Works"]) });
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
  await expect(page.locator("#problem")).toBeHidden();
});
