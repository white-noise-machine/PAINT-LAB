# Paint Lab (working title — flexible)

Browser-based layered image editor. The feature it exists for: click a pixel,
know which layer owns it.

## Ground rules (do not break)
- Work only inside this folder.
- Plain HTML/CSS/JS (ES2020+). No frameworks, no build step, no CDN, no network
  calls at runtime, no PHP/MySQL.
- Classic scripts (no ES modules) so `index.html` also works when opened by
  double-click. Load order matters — see `index.html`.
- Runs at http://localhost/paint_lab/ in current Chrome or Edge.
- Images never leave the machine.
- Desktop only. Mouse + keyboard.

## Rename
`APP_TITLE` is defined once in `js/ui.js`. Change it there and everything
(window title, header, unsaved-changes prompt) follows.

## Architecture
1. **Document state is immutable.** A `Doc` is `{ width, height, layers,
   activeId, selection }`. Edits produce a new `Doc`; old ones stay valid for
   undo.
2. **Layer shape:** `{ id, name, visible, locked, opacity, blend, x, y, canvas }`.
   The canvas has its own `width`/`height` independent of the document — content
   dragged outside the image is kept, not clipped.
3. **Never mutate a committed canvas.** `cloneCanvas(layer.canvas)` first, draw
   on the clone, commit a new layer object referencing the clone. Unchanged
   layers share canvas references across states (structural sharing).
4. **Undo = list of `Doc`s.** One user action = one step. A drag is one step
   (snapshot on mousedown, commit on mouseup). Slider = one step per interaction
   (snapshot on pointerdown, commit on pointerup/change). Changing the active
   layer is NOT an undo step. History is capped by memory, counting each shared
   canvas once.
5. **Compositing:** composite all layers into an offscreen canvas at document
   size, then blit that to the on-screen view. Guarantees blend modes match
   between screen and export.
6. **Hit-test cache:** each committed canvas has its alpha channel cached in a
   `WeakMap` keyed by the canvas. Freed automatically when a canvas is dropped.

## Hit testing rule
Top-down. Skip hidden layers and layers at opacity 0. First pixel with alpha
≥ 10/255 wins. Locked layers CAN be picked, just not moved or edited.

## File layout
- `index.html`, `style.css`
- `js/doc.js` — immutable Doc/Layer construction, history, structural cloning
- `js/render.js` — compositing, viewport (zoom/pan), screen draw
- `js/hittest.js` — alpha caching and pick-at-point
- `js/tools.js` — Pick/Move tool, keyboard nudge, context menu
- `js/layers_panel.js` — layer list UI
- `js/fileio.js` — PNG/JPG/WebP/GIF/BMP open, drag-drop, paste, export,
  OpenRaster read + hand-rolled write
- `js/ui.js` — `APP_TITLE`, status bar, menus, unload warning, wiring
- `js/app.js` — bootstraps and holds the single mutable "current state" ref
- `tests/` — Playwright tests

## Tests
Playwright, Chromium only, dev-only. See `tests/README.md` for `npm install` and
`npx playwright test`. Tests drive the real UI and verify pixels, not just
"no errors thrown".
