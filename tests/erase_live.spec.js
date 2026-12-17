const { test, expect } = require('@playwright/test');
const path = require('path');

test('erase preview via real UI drag', async ({ page }) => {
  page.on('pageerror', e => console.error('PAGE ERROR:', e));
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());
  await page.evaluate(() => {
    const { Doc, App } = PaintLab;
    const c = Doc.makeCanvas(400, 300);
    c.getContext('2d').fillStyle = '#0a0'; c.getContext('2d').fillRect(0, 0, 400, 300);
    App.replaceDoc(Doc.newDoc({ width: 400, height: 300, layers: [Doc.newLayer({ name: 'G', canvas: c })] }),
      { force: true, markSaved: true });
    App._toolsApi.setTool('erase');
    const r = App.viewportEl.getBoundingClientRect();
    App.viewport.setZoom100(App.getDoc(), r.width, r.height);
    App.requestRender();
  });
  const start = await page.evaluate(() => {
    const r = PaintLab.App.viewportEl.getBoundingClientRect();
    const p = PaintLab.App.viewport.docToScreen(100, 100);
    return { x: r.left + p.x, y: r.top + p.y };
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(start.x + i * 8, start.y);
  await page.waitForTimeout(100);
  const maskStats = await page.evaluate(() => {
    const m = PaintLab.App.eraser.strokeMask;
    const d = m.getContext('2d').getImageData(0, 0, m.width, m.height).data;
    let nonzero = 0, nearFull = 0;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] > 0) nonzero++;
      if (d[i] > 200) nearFull++;
    }
    return { total: d.length / 4, nonzero, nearFull, w: m.width, h: m.height };
  });
  await page.screenshot({ path: path.join(__dirname, '_screens', 'erase_mid.png'), fullPage: true });
  await page.mouse.up();
  console.log('mask stats:', JSON.stringify(maskStats));
  // After a 20-radius stroke across ~120px, should touch ~120*40 = ~5000 pixels, not all 120000
  expect(maskStats.nonzero).toBeGreaterThan(500);
  expect(maskStats.nonzero).toBeLessThan(maskStats.total * 0.5);
});
