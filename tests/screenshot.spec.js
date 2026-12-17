const { test } = require('@playwright/test');
const path = require('path');

test('screenshot stage2: sample + rect selection active', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());
  // Switch to rect tool, make a selection to show marching ants + tool options
  await page.keyboard.press('s');
  await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    const d = App.getDoc();
    App.commitSelection(Selection.rect(d.width, d.height, 220, 190, 360, 240));
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(__dirname, '_screens', 'stage2.png'), fullPage: true });
  if (errors.length) throw new Error('page errors: ' + errors.join('\n'));
});

test('screenshot stage2: resize handles visible on active transform', async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForFunction(() => !!(window).PaintLab && !!(window).PaintLab.App.getDoc());
  await page.evaluate(() => {
    const { Selection, App } = PaintLab;
    const d = App.getDoc();
    // Select the Sun area then begin transform
    const sun = d.layers.find(L => L.name === 'Sun');
    App.setActive(sun.id);
    App.commitSelection(Selection.rect(d.width, d.height, 500, 60, 260, 260));
    App.beginTransformFromSelection();
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(__dirname, '_screens', 'stage2_resize.png'), fullPage: true });
});
