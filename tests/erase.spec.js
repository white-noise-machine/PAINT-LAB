// @ts-check
const { test, expect } = require('@playwright/test');

async function openApp(page) {
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());
}
async function setupSolid(page, color) {
  await page.evaluate((color) => {
    const { Doc, App } = /** @type any */ (window).PaintLab;
    const c = Doc.makeCanvas(200, 100);
    c.getContext('2d').fillStyle = color;
    c.getContext('2d').fillRect(0, 0, 200, 100);
    const L = Doc.newLayer({ name: 'Solid', canvas: c });
    App.replaceDoc(Doc.newDoc({ width: 200, height: 100, layers: [L] }), { force: true, markSaved: true });
  }, color);
}

test('eraser clears pixels on the active layer at full hardness/opacity', async ({ page }) => {
  await openApp(page);
  await setupSolid(page, '#0a0');
  await page.evaluate(() => {
    const { App, Eraser } = PaintLab;
    const s = Eraser.begin(App, 15, 1.0, 1.0);
    Eraser.move(s, 50, 50);
    Eraser.commit(App);
  });
  const px = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(50, 50, 1, 1).data[3];
  });
  expect(px).toBe(0);
  // Distant pixel untouched
  const far = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(150, 90, 1, 1).data[3];
  });
  expect(far).toBe(255);
});

test('eraser respects the current selection', async ({ page }) => {
  await openApp(page);
  await setupSolid(page, '#a05');
  await page.evaluate(() => {
    const { App, Selection, Eraser } = PaintLab;
    App.commitSelection(Selection.rect(200, 100, 10, 10, 40, 40));
    const s = Eraser.begin(App, 20, 1.0, 1.0);
    // stamp at (100, 50) which is well outside the selection — should not erase
    Eraser.move(s, 100, 50);
    Eraser.commit(App);
  });
  const outside = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(100, 50, 1, 1).data[3];
  });
  expect(outside).toBe(255);
  // Erase inside the selection does take effect
  await page.evaluate(() => {
    const { App, Eraser } = PaintLab;
    const s = Eraser.begin(App, 10, 1.0, 1.0);
    Eraser.move(s, 25, 25);
    Eraser.commit(App);
  });
  const inside = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(25, 25, 1, 1).data[3];
  });
  expect(inside).toBe(0);
});

test('one-stroke opacity cap: overlapping dabs do not exceed chosen opacity', async ({ page }) => {
  await openApp(page);
  await setupSolid(page, '#fff');
  // 50% opacity: after a stroke that overlaps itself many times at the same
  // spot, the layer's alpha at that spot should be ~128 (255 - 127), never 0.
  await page.evaluate(() => {
    const { App, Eraser } = PaintLab;
    const s = Eraser.begin(App, 15, 1.0, 0.5);
    for (let i = 0; i < 20; i++) Eraser.move(s, 60, 50);
    Eraser.commit(App);
  });
  const a = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(60, 50, 1, 1).data[3];
  });
  // ~128 (50% erased). Allow a little slack for rounding.
  expect(a).toBeGreaterThan(110);
  expect(a).toBeLessThan(145);
});

test('undo restores the layer after an erase stroke', async ({ page }) => {
  await openApp(page);
  await setupSolid(page, '#09c');
  await page.evaluate(() => {
    const { App, Eraser } = PaintLab;
    const s = Eraser.begin(App, 15, 1.0, 1.0);
    Eraser.move(s, 50, 50);
    Eraser.commit(App);
  });
  await page.keyboard.press('Control+z');
  const a = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(50, 50, 1, 1).data[3];
  });
  expect(a).toBe(255);
});

test('soft hardness produces partial-alpha edge', async ({ page }) => {
  await openApp(page);
  await setupSolid(page, '#fff');
  await page.evaluate(() => {
    const { App, Eraser } = PaintLab;
    const s = Eraser.begin(App, 20, 0.0, 1.0);  // fully soft
    Eraser.move(s, 60, 50);
    Eraser.commit(App);
  });
  const center = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(60, 50, 1, 1).data[3];
  });
  const edge = await page.evaluate(() => {
    const L = PaintLab.App.getDoc().layers[0];
    return L.canvas.getContext('2d').getImageData(75, 50, 1, 1).data[3]; // ~15px from center, near rim (r=20)
  });
  expect(center).toBeLessThan(10);                  // near-fully erased
  expect(edge).toBeGreaterThan(80);                 // partial
  expect(edge).toBeLessThan(230);
});
