// @ts-check
const { test, expect } = require('@playwright/test');

async function openApp(page) {
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());
}

/** Build a controlled test doc from inside the page. */
async function setupDoc(page, spec) {
  await page.evaluate((spec) => {
    const { Doc, App } = /** @type any */ (window).PaintLab;
    function makeC(w, h, color, filled) {
      const c = Doc.makeCanvas(w, h);
      const ctx = c.getContext('2d');
      if (filled) { ctx.fillStyle = color; ctx.fillRect(0, 0, w, h); }
      return c;
    }
    const layers = spec.layers.map(L => Doc.newLayer({
      name: L.name,
      canvas: makeC(L.w, L.h, L.color, true),
      x: L.x || 0, y: L.y || 0,
      visible: L.visible !== false,
      opacity: L.opacity == null ? 1 : L.opacity
    }));
    const doc = Doc.newDoc({ width: spec.w, height: spec.h, layers });
    App.replaceDoc(doc, { force: true, markSaved: true });
  }, spec);
}

test('hit-test: picks top layer at a point, skips hidden, respects opacity 0', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 400, h: 300,
    layers: [
      { name: 'A', w: 400, h: 300, color: '#f00' },
      { name: 'B', w: 200, h: 200, x: 50, y: 50, color: '#0f0' },
      { name: 'C', w: 100, h: 100, x: 150, y: 100, color: '#00f', visible: false },
      { name: 'D', w: 100, h: 100, x: 250, y: 150, color: '#ff0', opacity: 0 }
    ]
  });
  // Point only A covers
  let name = await page.evaluate(() => {
    const L = PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 10, 10);
    return L && L.name;
  });
  expect(name).toBe('A');
  // Point under B
  name = await page.evaluate(() => PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 100, 100).name);
  expect(name).toBe('B');
  // Point under invisible C — should skip C, go to B (which does cover it) or A
  name = await page.evaluate(() => PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 180, 130).name);
  expect(name).toBe('B');
  // Point only D would cover, but D is opacity 0 — skip to A
  name = await page.evaluate(() => PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 300, 200).name);
  expect(name).toBe('A');
});

test('hit-test: moving a layer moves its hit region', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 400, h: 300,
    layers: [
      { name: 'Bg', w: 400, h: 300, color: '#333' },
      { name: 'Box', w: 100, h: 100, x: 10, y: 10, color: '#0af' }
    ]
  });
  let name = await page.evaluate(() => PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 50, 50).name);
  expect(name).toBe('Box');
  await page.evaluate(() => {
    const { Doc, App } = PaintLab;
    const doc = App.getDoc();
    const box = doc.layers.find(L => L.name === 'Box');
    App.commit(Doc.replaceLayer(doc, box.id, { x: 200, y: 150 }));
  });
  name = await page.evaluate(() => PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 50, 50).name);
  expect(name).toBe('Bg');
  name = await page.evaluate(() => PaintLab.HitTest.pickTop(PaintLab.App.getDoc(), 220, 170).name);
  expect(name).toBe('Box');
});

test('click vs. drag: a click under threshold must not nudge the layer', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 400, h: 300,
    layers: [
      { name: 'Bg', w: 400, h: 300, color: '#222' },
      { name: 'Box', w: 100, h: 100, x: 100, y: 100, color: '#fa0' }
    ]
  });

  const before = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers.find(L => L.name === 'Box');
    return { x: L.x, y: L.y };
  });

  // Bring stage to a known screen point. Use 100% zoom centered.
  await page.evaluate(() => {
    const r = PaintLab.App.viewportEl.getBoundingClientRect();
    PaintLab.App.viewport.setZoom100(PaintLab.App.getDoc(), r.width, r.height);
    PaintLab.App.requestRender();
  });

  // Click (move 2 px — under the 4 px threshold).
  const screenPt = await page.evaluate(() => {
    const { App } = PaintLab;
    const r = App.viewportEl.getBoundingClientRect();
    const p = App.viewport.docToScreen(150, 150);
    return { x: r.left + p.x, y: r.top + p.y };
  });
  await page.mouse.move(screenPt.x, screenPt.y);
  await page.mouse.down();
  await page.mouse.move(screenPt.x + 2, screenPt.y + 1);
  await page.mouse.up();

  const after = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers.find(L => L.name === 'Box');
    return { x: L.x, y: L.y };
  });
  expect(after).toEqual(before);
});

test('drag past threshold moves the picked layer', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 400, h: 300,
    layers: [
      { name: 'Bg', w: 400, h: 300, color: '#222' },
      { name: 'Box', w: 100, h: 100, x: 100, y: 100, color: '#fa0' }
    ]
  });
  await page.evaluate(() => {
    const r = PaintLab.App.viewportEl.getBoundingClientRect();
    PaintLab.App.viewport.setZoom100(PaintLab.App.getDoc(), r.width, r.height);
    PaintLab.App.requestRender();
  });
  const screenPt = await page.evaluate(() => {
    const { App } = PaintLab;
    const r = App.viewportEl.getBoundingClientRect();
    const p = App.viewport.docToScreen(150, 150);
    return { x: r.left + p.x, y: r.top + p.y };
  });
  await page.mouse.move(screenPt.x, screenPt.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(screenPt.x + i * 3, screenPt.y);
  }
  await page.mouse.up();
  const box = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers.find(L => L.name === 'Box');
    return { x: L.x, y: L.y };
  });
  // Moved ~30 doc px right (zoom=1)
  expect(box.x).toBeGreaterThan(120);
  expect(box.y).toBe(100);
});

test('undo/redo returns to pre-drag position', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 400, h: 300,
    layers: [
      { name: 'Bg', w: 400, h: 300, color: '#222' },
      { name: 'Box', w: 100, h: 100, x: 100, y: 100, color: '#fa0' }
    ]
  });
  // Nudge with keyboard = one undo step
  await page.evaluate(() => PaintLab.App.setActive(PaintLab.App.getDoc().layers.find(L => L.name === 'Box').id));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  let x = await page.evaluate(() => PaintLab.App.getDoc().layers.find(L => L.name === 'Box').x);
  expect(x).toBe(102);
  await page.keyboard.press('Control+z');
  x = await page.evaluate(() => PaintLab.App.getDoc().layers.find(L => L.name === 'Box').x);
  expect(x).toBe(101);
  await page.keyboard.press('Control+z');
  x = await page.evaluate(() => PaintLab.App.getDoc().layers.find(L => L.name === 'Box').x);
  expect(x).toBe(100);
  await page.keyboard.press('Control+y');
  x = await page.evaluate(() => PaintLab.App.getDoc().layers.find(L => L.name === 'Box').x);
  expect(x).toBe(101);
});

test('.ora save+reload round-trip preserves layers', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 320, h: 200,
    layers: [
      { name: 'Bg', w: 320, h: 200, color: '#124' },
      { name: 'Red', w: 80, h: 80, x: 40, y: 40, color: '#e22', opacity: 0.8 },
      { name: 'Blue', w: 60, h: 60, x: 180, y: 90, color: '#28e', visible: false }
    ]
  });

  const roundTrip = await page.evaluate(async () => {
    const { FileIO, App } = PaintLab;
    const bytes = await FileIO.writeOra(App.getDoc());
    // Pass through readOra via ArrayBuffer
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const doc2 = await FileIO.readOra(ab);
    return {
      w: doc2.width, h: doc2.height,
      layers: doc2.layers.map(L => ({
        name: L.name, x: L.x, y: L.y, w: L.canvas.width, h: L.canvas.height,
        visible: L.visible, opacity: Math.round(L.opacity * 100) / 100, blend: L.blend
      }))
    };
  });

  expect(roundTrip.w).toBe(320);
  expect(roundTrip.h).toBe(200);
  expect(roundTrip.layers).toHaveLength(3);
  expect(roundTrip.layers[0]).toMatchObject({ name: 'Bg', x: 0, y: 0, w: 320, h: 200, visible: true });
  expect(roundTrip.layers[1]).toMatchObject({ name: 'Red', x: 40, y: 40, w: 80, h: 80, visible: true, opacity: 0.8 });
  expect(roundTrip.layers[2]).toMatchObject({ name: 'Blue', x: 180, y: 90, w: 60, h: 60, visible: false });
});

test('perf: hover + drag on 4000x3000 with 10 layers stays interactive', async ({ page }) => {
  await openApp(page);
  // Build 10 layers inside the page.
  await page.evaluate(() => {
    const { Doc, App } = PaintLab;
    const W = 4000, H = 3000;
    const layers = [];
    for (let i = 0; i < 10; i++) {
      const c = Doc.makeCanvas(W, H);
      const ctx = c.getContext('2d');
      ctx.fillStyle = `hsl(${i * 36},70%,50%)`;
      ctx.fillRect(i * 300, i * 200, 800, 600);
      layers.push(Doc.newLayer({ name: 'L' + i, canvas: c }));
    }
    App.replaceDoc(Doc.newDoc({ width: W, height: H, layers }), { force: true, markSaved: true });
  });

  // Measure 60 hover hit tests
  const hoverMs = await page.evaluate(() => {
    const t0 = performance.now();
    const doc = PaintLab.App.getDoc();
    for (let i = 0; i < 60; i++) {
      PaintLab.HitTest.pickTop(doc, (i * 67) % doc.width, (i * 131) % doc.height);
    }
    return performance.now() - t0;
  });

  // Measure composite + draw times
  const renderMs = await page.evaluate(() => {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) PaintLab.Render.composite(PaintLab.App.getDoc(), PaintLab.App.composite);
    return (performance.now() - t0) / 10;
  });

  console.log(`[perf] 60 hover picks: ${hoverMs.toFixed(1)}ms  (${(hoverMs / 60).toFixed(2)} ms/pick)`);
  console.log(`[perf] composite 4000x3000 x 10 layers: avg ${renderMs.toFixed(1)}ms/frame`);
  // Soft bound — these are reported, not strictly asserted. Still catches regressions if abysmal.
  expect(hoverMs).toBeLessThan(2000);
  expect(renderMs).toBeLessThan(500);
});
