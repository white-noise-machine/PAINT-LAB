// @ts-check
const { test, expect } = require('@playwright/test');
const path = require('path');

test('ants follow mid-drag of Move Pixels', async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());

  // Prep: simple doc, rect selection, switch to Move Pixels tool, 100% zoom
  await page.evaluate(() => {
    const { Doc, App, Selection } = PaintLab;
    const c = Doc.makeCanvas(400, 300);
    c.getContext('2d').fillStyle = '#0a0';
    c.getContext('2d').fillRect(0, 0, 400, 300);
    const L = Doc.newLayer({ name: 'Green', canvas: c });
    App.replaceDoc(Doc.newDoc({ width: 400, height: 300, layers: [L] }), { force: true, markSaved: true });
    App.commitSelection(Selection.rect(400, 300, 50, 50, 80, 80));
    App._toolsApi.setTool('move');
    const r = App.viewportEl.getBoundingClientRect();
    App.viewport.setZoom100(App.getDoc(), r.width, r.height);
    App.requestRender();
  });

  // Mouse: press at (90, 90) doc = selection center, drag to (200, 90)
  const start = await page.evaluate(() => {
    const r = PaintLab.App.viewportEl.getBoundingClientRect();
    const p = PaintLab.App.viewport.docToScreen(90, 90);
    return { x: r.left + p.x, y: r.top + p.y };
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(start.x + i * 8, start.y);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(__dirname, '_screens', 'mid_drag.png'), fullPage: true });
  // Hold mid-drag so we can inspect state
  const midState = await page.evaluate(() => {
    const { App, Selection } = PaintLab;
    const f = App.floating;
    if (!f) return { floating: false };
    const mask = App.live.selection;
    const shifted = App._getShiftedMask(mask, f.x - f.originBBox.x, f.y - f.originBBox.y);
    return {
      floating: true,
      fx: f.x, fy: f.y,
      origBBoxX: f.originBBox.x,
      floatingLayerId: f.layerId,
      liveLayerIds: App.live.layers.map(L => L.id),
      shiftedBBox: Selection.bbox(shifted)
    };
  });
  await page.mouse.up();

  console.log('mid-drag state:', JSON.stringify(midState));
  expect(midState.floating).toBe(true);
  expect(midState.fx).toBeGreaterThan(midState.origBBoxX);
  expect(midState.shiftedBBox.x).toBe(midState.origBBoxX + (midState.fx - midState.origBBoxX));
});
