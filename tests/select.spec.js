// @ts-check
const { test, expect } = require('@playwright/test');

async function openApp(page) {
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());
}
async function setupDoc(page, spec) {
  await page.evaluate((spec) => {
    const { Doc, App } = /** @type any */ (window).PaintLab;
    function makeC(w, h, color) {
      const c = Doc.makeCanvas(w, h);
      const ctx = c.getContext('2d');
      ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
      return c;
    }
    const layers = spec.layers.map(L => Doc.newLayer({
      name: L.name, canvas: makeC(L.w, L.h, L.color),
      x: L.x || 0, y: L.y || 0
    }));
    const doc = Doc.newDoc({ width: spec.w, height: spec.h, layers });
    App.replaceDoc(doc, { force: true, markSaved: true });
  }, spec);
}

test('rect select then invert, then deselect', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 200, h: 100,
    layers: [{ name: 'Bg', w: 200, h: 100, color: '#333' }]
  });
  await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    App.commitSelection(Selection.rect(200, 100, 20, 20, 80, 40));
  });
  const bb1 = await page.evaluate(() => PaintLab.Selection.bbox(PaintLab.App.getDoc().selection));
  expect(bb1).toEqual({ x: 20, y: 20, w: 80, h: 40 });

  await page.keyboard.press('Control+i');
  const bb2 = await page.evaluate(() => PaintLab.Selection.bbox(PaintLab.App.getDoc().selection));
  // inverted = everything outside — tight bbox becomes full doc
  expect(bb2).toEqual({ x: 0, y: 0, w: 200, h: 100 });

  await page.keyboard.press('Escape');
  const sel = await page.evaluate(() => PaintLab.App.getDoc().selection);
  expect(sel).toBeNull();
});

test('select-all / deselect / undo through selection changes', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 100, h: 100,
    layers: [{ name: 'Bg', w: 100, h: 100, color: '#444' }]
  });
  await page.keyboard.press('Control+a');
  let bb = await page.evaluate(() => PaintLab.Selection.bbox(PaintLab.App.getDoc().selection));
  expect(bb).toEqual({ x: 0, y: 0, w: 100, h: 100 });
  await page.keyboard.press('Control+d');
  let s = await page.evaluate(() => PaintLab.App.getDoc().selection);
  expect(s).toBeNull();
  await page.keyboard.press('Control+z');
  bb = await page.evaluate(() => PaintLab.Selection.bbox(PaintLab.App.getDoc().selection));
  expect(bb).toEqual({ x: 0, y: 0, w: 100, h: 100 });
});

test('delete key erases selected pixels on active layer', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 100, h: 100,
    layers: [{ name: 'Bg', w: 100, h: 100, color: '#4a0' }]
  });
  await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    App.commitSelection(Selection.rect(100, 100, 10, 10, 30, 30));
  });
  await page.keyboard.press('Delete');
  // Inside the selection should now be transparent
  const inside = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(20, 20, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  expect(inside[3]).toBe(0);
  // Outside intact
  const outside = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(80, 80, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  expect(outside[3]).toBe(255);
  // Undo restores
  await page.keyboard.press('Control+z');
  const restored = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(20, 20, 1, 1).data;
    return d[3];
  });
  expect(restored).toBe(255);
});

test('magic wand (contiguous) selects same-colored region, not detached region', async ({ page }) => {
  await openApp(page);
  // Build a layer with two separate red squares on a white background.
  await page.evaluate(() => {
    const { Doc, App } = PaintLab;
    const c = Doc.makeCanvas(200, 100);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 200, 100);
    ctx.fillStyle = '#f00'; ctx.fillRect(10, 10, 40, 40);
    ctx.fillStyle = '#f00'; ctx.fillRect(120, 10, 40, 40);
    const L = Doc.newLayer({ name: 'Painted', canvas: c });
    App.replaceDoc(Doc.newDoc({ width: 200, height: 100, layers: [L] }), { force: true, markSaved: true });
  });
  // Contiguous flood from inside the left red square
  const sel = await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    const doc = App.getDoc();
    return Selection.fromMagicWand(doc.width, doc.height, doc.layers[0].canvas, 0, 0, 20, 20, 10, true);
  });
  // Validate: pixel at (20,20) IS selected, pixel at (130,20) is NOT.
  const result = await page.evaluate(({ /* can't pass canvas back */ }) => {
    // redo inside the page
    const { Selection, App } = PaintLab;
    const doc = App.getDoc();
    const m = Selection.fromMagicWand(doc.width, doc.height, doc.layers[0].canvas, 0, 0, 20, 20, 10, true);
    return {
      leftIn: Selection.contains(m, 20, 20),
      rightIn: Selection.contains(m, 130, 20),
      whiteIn: Selection.contains(m, 80, 50)
    };
  }, {});
  expect(result.leftIn).toBe(true);
  expect(result.rightIn).toBe(false);
  expect(result.whiteIn).toBe(false);
});

test('magic wand selects transparent area around content (click on empty)', async ({ page }) => {
  await openApp(page);
  // A layer smaller than the doc, offset, with content that leaves a lot of
  // empty area around it in doc space.
  await page.evaluate(() => {
    const { Doc, App } = PaintLab;
    const c = Doc.makeCanvas(100, 100);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f0f'; ctx.fillRect(20, 20, 60, 60);  // magenta square in middle of layer
    const L = Doc.newLayer({ name: 'Island', canvas: c, x: 50, y: 50 });
    App.replaceDoc(Doc.newDoc({ width: 300, height: 200, layers: [L] }), { force: true, markSaved: true });
  });
  // Build the same doc-sized sample Tools.wandDown uses, then flood from a
  // click outside the layer's own canvas (e.g. doc-space 10,10 — way outside
  // the layer at x=50..150).
  const r = await page.evaluate(() => {
    const { Doc, Selection, App, Render } = PaintLab;
    const doc = App.getDoc();
    const sample = document.createElement('canvas');
    sample.width = doc.width; sample.height = doc.height;
    sample.getContext('2d').drawImage(doc.layers[0].canvas, doc.layers[0].x, doc.layers[0].y);
    const mask = Selection.fromMagicWand(doc.width, doc.height, sample, 0, 0, 10, 10, 10, true);
    return {
      cornerIn: Selection.contains(mask, 10, 10),
      // A transparent spot inside the layer's canvas but outside its content
      layerEdgeIn: Selection.contains(mask, 55, 55),
      // The magenta square should NOT be in
      contentIn: Selection.contains(mask, 100, 100)
    };
  });
  expect(r.cornerIn).toBe(true);
  expect(r.layerEdgeIn).toBe(true);
  expect(r.contentIn).toBe(false);
});

test('marching-ants mask follows the floating piece during a Move Pixels drag', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const { Doc, App, Selection, Floating } = PaintLab;
    const c = Doc.makeCanvas(200, 100);
    c.getContext('2d').fillStyle = '#0a0'; c.getContext('2d').fillRect(0, 0, 200, 100);
    const L = Doc.newLayer({ name: 'Fill', canvas: c });
    App.replaceDoc(Doc.newDoc({ width: 200, height: 100, layers: [L] }), { force: true, markSaved: true });
    App.commitSelection(Selection.rect(200, 100, 10, 10, 40, 40));
    const doc = App.getDoc();
    const r = Floating.lift(doc, doc.layers[0], doc.selection);
    App.setDocLive(Doc.replaceLayer(doc, doc.layers[0].id, { canvas: r.newLayerCanvas }));
    App.floating = r.floating;
    App.floating.x = 90; App.floating.y = 30; // moved to (90,30) from origin (10,10)
  });
  // Shifted mask the render path builds
  const bbox = await page.evaluate(() => {
    const { App, Selection } = PaintLab;
    const mask = App.live.selection;
    const f = App.floating;
    const shifted = App._getShiftedMask(mask, f.x - f.originBBox.x, f.y - f.originBBox.y);
    return Selection.bbox(shifted);
  });
  expect(bbox).toEqual({ x: 90, y: 30, w: 40, h: 40 });
});

test('Move Pixels: a second move does NOT pick up pixels underneath', async ({ page }) => {
  await openApp(page);
  // Base: a background layer "Below" with solid blue; an active layer "Top"
  // with a red square. Select the red square, move it, then move it again.
  // Verify second lift doesn't include blue.
  await page.evaluate(() => {
    const { Doc, App } = PaintLab;
    const below = Doc.makeCanvas(200, 100);
    below.getContext('2d').fillStyle = '#00f';
    below.getContext('2d').fillRect(0, 0, 200, 100);
    const top = Doc.makeCanvas(200, 100);
    top.getContext('2d').fillStyle = '#f00';
    top.getContext('2d').fillRect(50, 20, 40, 40);
    const Lb = Doc.newLayer({ name: 'Below', canvas: below });
    const Lt = Doc.newLayer({ name: 'Top', canvas: top });
    App.replaceDoc(Doc.newDoc({
      width: 200, height: 100, layers: [Lb, Lt], activeId: Lt.id
    }), { force: true, markSaved: true });
    App.commitSelection(PaintLab.Selection.rect(200, 100, 50, 20, 40, 40));
  });

  // Begin Move Pixels: simulate lift+move by directly calling the handlers.
  await page.evaluate(() => {
    const { App, Doc, Floating } = PaintLab;
    const doc = App.getDoc();
    const top = doc.layers.find(L => L.name === 'Top');
    const r = Floating.lift(doc, top, doc.selection);
    App.setDocLive(Doc.replaceLayer(doc, top.id, { canvas: r.newLayerCanvas }));
    App.floating = r.floating;
    App.floating.x += 20; App.floating.y += 10;
    App.commitFloatingMove();
  });
  // Now the red square should have moved. Second lift of the SAME mask (which
  // also shifted in commitFloatingMove) must not include blue.
  const secondLift = await page.evaluate(() => {
    const { App, Floating } = PaintLab;
    const doc = App.getDoc();
    const top = doc.layers.find(L => L.name === 'Top');
    const r = Floating.lift(doc, top, doc.selection);
    // The lifted canvas should be solid red (no blue).
    const d = r.floating.canvas.getContext('2d').getImageData(10, 10, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  // Red = 255,0,0,255. Blue would be 0,0,255,255.
  expect(secondLift[0]).toBeGreaterThan(200);
  expect(secondLift[2]).toBeLessThan(60);
  expect(secondLift[3]).toBe(255);
});

test('Move Pixels: original position is empty after move (no holes elsewhere)', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const { Doc, App, Selection, Floating } = PaintLab;
    const c = Doc.makeCanvas(200, 100);
    c.getContext('2d').fillStyle = '#f80';
    c.getContext('2d').fillRect(0, 0, 200, 100);
    const L = Doc.newLayer({ name: 'Fill', canvas: c });
    App.replaceDoc(Doc.newDoc({ width: 200, height: 100, layers: [L] }), { force: true, markSaved: true });
    App.commitSelection(Selection.rect(200, 100, 10, 10, 30, 30));
    const doc = App.getDoc();
    const r = Floating.lift(doc, doc.layers[0], doc.selection);
    App.setDocLive(Doc.replaceLayer(doc, doc.layers[0].id, { canvas: r.newLayerCanvas }));
    App.floating = r.floating;
    App.floating.x = 100; App.floating.y = 50;
    App.commitFloatingMove();
  });
  // Original rect now transparent
  const orig = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(20, 20, 1, 1).data;
    return d[3];
  });
  expect(orig).toBe(0);
  // Destination rect now has the pixels
  const dest = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(110, 60, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  expect(dest[3]).toBe(255);
  // Unmoved pixels untouched
  const other = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(170, 90, 1, 1).data;
    return d[3];
  });
  expect(other).toBe(255);
});

test('resize bbox: dragging SE handle to 2x resamples pixels into 2x region', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const { Doc, App, Selection } = PaintLab;
    const c = Doc.makeCanvas(200, 100);
    c.getContext('2d').fillStyle = '#0c0';
    c.getContext('2d').fillRect(0, 0, 200, 100);
    const L = Doc.newLayer({ name: 'Fill', canvas: c });
    App.replaceDoc(Doc.newDoc({ width: 200, height: 100, layers: [L] }), { force: true, markSaved: true });
    App.commitSelection(Selection.rect(200, 100, 20, 20, 40, 40));
    App.beginTransformFromSelection();
    // Programmatic resize: set new bbox w/h directly on transform
    App.transform.w = 80; App.transform.h = 80;
    PaintLab.Resize._rebuild(App);
    App.commitTransform();
  });
  // Floating ended up at originX/originY = 20/20 with new 80x80. Verify pixel at (60,60) is green.
  const px = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    const d = L.canvas.getContext('2d').getImageData(60, 60, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  expect(px[1]).toBeGreaterThan(150); // green channel present
  expect(px[3]).toBe(255);
});

test('crop to selection shrinks doc and shifts layers', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 200, h: 200,
    layers: [
      { name: 'Bg', w: 200, h: 200, color: '#246' },
      { name: 'Dot', w: 20, h: 20, x: 100, y: 100, color: '#fc0' }
    ]
  });
  await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    App.commitSelection(Selection.rect(200, 200, 90, 90, 40, 40));
    App.cropToSelection();
  });
  const info = await page.evaluate(() => {
    const d = PaintLab.App.getDoc();
    return { w: d.width, h: d.height, dotX: d.layers[1].x, dotY: d.layers[1].y };
  });
  expect(info).toEqual({ w: 40, h: 40, dotX: 10, dotY: 10 });
});

test('copy + internal paste restores at original position', async ({ page }) => {
  await openApp(page);
  await setupDoc(page, {
    w: 200, h: 100,
    layers: [{ name: 'Bg', w: 200, h: 100, color: '#333' }]
  });
  await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    App.commitSelection(Selection.rect(200, 100, 50, 20, 40, 40));
    App.copySelection();   // populates internal clipboard
    // Simulate paste with the same canvas
    App.pasteCanvas(App._internalClipboard.canvas);
  });
  // The new pasted layer should be at (50, 20)
  const pasted = await page.evaluate(() => {
    const d = PaintLab.App.getDoc();
    const L = d.layers[d.layers.length - 1];
    return { name: L.name, x: L.x, y: L.y, w: L.canvas.width, h: L.canvas.height };
  });
  expect(pasted).toMatchObject({ x: 50, y: 20, w: 40, h: 40 });
});
