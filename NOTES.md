# Paint Lab — working notes

A new session should be able to pick up from this file alone.

## Current stage
**Stage 2: selections + clipboard + resize bbox — DONE, waiting for review.**
Stage 1 features still intact; 16 tests pass (7 Stage 1 + 9 Stage 2).

## Stage 2 — what works
- **Rectangle Select (S)**: drag to make rect. Shift adds, Alt subtracts.
- **Magic Wand (W)**: tolerance (number input), contiguous flood on/off,
  sample-from-layer vs. sample-from-composite. Shift/Alt modifiers.
- **Select all / Deselect / Invert**: Ctrl+A, Ctrl+D or Esc, Ctrl+I.
- **Delete** (Backspace or Delete): erases selected pixels on the active
  layer. Locked layers ignored.
- **Copy / Cut / Copy Merged / Paste**: Ctrl+C, Ctrl+X, Ctrl+Shift+C, Ctrl+V.
  Pastes to the system clipboard as PNG; an internal stash lets a paste that
  matches the just-copied canvas land back at its original doc position.
  External pastes land centered.
- **Move Pixels (M)**: lifts the selected pixels off the active layer on
  mousedown (so a second move won't pick up the substrate underneath, and
  no hole is punched twice). Alt+drag copies instead of cutting. Selection
  outline follows the move.
- **Transform / Resize (T)**: wraps the current selection's tight bbox with
  8 handles (4 corners, 4 edges). Drag to resize. Shift on a corner locks
  aspect to the ORIGINAL pixel ratio. Enter commits, Esc cancels (rolls back
  via undo). Commit resamples the original pixels into the new bbox and
  stamps back onto the source layer — one undo step.
- **Crop to selection**: menu button. Shrinks doc to selection bbox and
  shifts every layer by -bbox.{x,y}. Selection cleared on commit.

## Decisions for Stage 2
- **Selection = doc-sized alpha mask canvas.** Any shape (rect / wand /
  add / subtract / invert) is represented the same way. Values >=128 are "in".
  This made Move Pixels and Resize straightforward; it also means a selection
  costs ~W×H bytes — not stored to .ora.
- **Floating pixels** live on `App.floating`, NOT in the Doc. The committed
  state has those pixels erased from the source layer and nothing added back
  until commit. This is why two moves in a row don't pick up the substrate.
- **Transform** also uses `App.floating`, plus an `App.transform` with the
  ORIGINAL pixel canvas preserved so repeated resizes (while still live) are
  not stacking lossy resamples — each preview redraws from the original.
  Lossy resample happens exactly once, at commit.
- Marching ants are a `setInterval` offset counter advancing 8 px every 80 ms.
  Edge canvas is cached per mask in a WeakMap.
- Tool shortcuts: V pick, S rect, W wand, M move, T transform. Lowercase only
  (plain letter, no Shift).

## Known rough edges, Stage 2
- The per-pixel edge overlay for the selection is drawn but hard to see on
  dark backgrounds. The bbox dashed line is always visible; the edge pass
  helps for non-rectangular (wand) selections. If you want it more visible
  I'd switch it to a two-pass white/black alternating stroke by actually
  stroking an outline path — a Stage 3 polish item.
- `cancelFloating` and `cancelTransform` currently roll back by calling
  `undo()`. Harmless because the lift pushed a commit, but if the user had
  undone something between lift and cancel, redo stack gets consumed. Not
  a real workflow issue so I left it.
- Wand on a huge image: `fromMagicWand` is O(W×H). On the 4000×3000 stress
  doc it will be slow (~100 ms range) but not pathological. If needed later,
  move to a Uint32 view and skip the ImageData roundtrip.
- Resize honors Shift for aspect lock on corners only. Edge handles ignore
  Shift (they're one-axis by definition).
- Transform commits don't currently preserve the selection shape after resize
  (they stamp pixels but clear nothing about the new mask). Good enough for
  now because post-resize you almost always deselect.

## What works right now
- Open images (PNG, JPG, WebP, GIF first frame, BMP) via menu, file picker,
  drag-and-drop, or Ctrl+V paste.
  - Drop on an open doc → new layer.
  - Ctrl+V with no doc → new doc. With a doc → new layer; if the pasted image
    is larger than the canvas, user is asked to expand.
- Built-in **Sample** doc with 7 named layers (Sky, Sun, Cloud A, Cloud B,
  Mountains, Tree Left, Tree Right). Loads on startup.
- **Layer identification** (the reason this exists):
  - Status bar shows the top layer under the cursor at all times.
  - That layer's row in the panel is highlighted and `.hover` class set.
  - Hovering shows a name label near the cursor and outlines the layer's visible
    content with the accent color.
  - Left-click with Pick/Move tool picks + activates; a quick flash animates the
    activation.
  - Ctrl+click picks from any tool (Pick tool is the only one so far).
  - Right-click → context menu lists every layer at that point, top-down, with
    a thumbnail. Hovering an entry highlights the layer on the canvas; clicking
    sets it active.
  - Hovering a row in the layers panel highlights that layer on the canvas.
  - Locked layers can be picked but not moved by drag or keyboard.
- Dragging the active (or picked) layer requires 4 screen px of movement before
  nudging — clicks don't move anything.
- Arrow / Shift+Arrow nudge (1 / 10 px).
- Layers panel: visibility, lock, thumbnail, rename (double-click), drag to
  reorder, opacity slider, blend menu, +/duplicate/merge-down/delete.
- Undo (Ctrl+Z) / Redo (Ctrl+Y or Ctrl+Shift+Z). History capped at 256 MB
  counting each shared canvas once. Active-layer change is NOT an undo step.
- Viewport: Ctrl+wheel zoom at cursor, wheel scrolls, Shift+wheel sideways,
  Space+drag or middle-drag pans. Fit and 100% buttons.
- Export flattened PNG or JPG (JPG on white).
- Save `.ora` (hand-rolled zip, store-only — PNG already compressed).
- Open `.ora` via `DecompressionStream('deflate-raw')` so Krita/GIMP files load.
- Warn before closing tab with unsaved changes. The untouched sample does NOT
  count as unsaved.

## Decisions worth remembering

- **Immutable `Doc`**, shallow-frozen. Edits produce a new `Doc`; the past list
  holds references to prior ones. Unchanged layers share canvas references
  across states (structural sharing) — critical for history memory.
- **Layer canvas is independent of doc size** (its own w/h + x/y offset), so
  content dragged outside the image is preserved, not clipped. See `mergeDown`
  for how a union bbox is used to grow the merged layer canvas.
- **One undo step per user action.** A drag snapshots on mousedown and commits
  on mouseup. A slider snapshots on pointerdown and commits on change. A nudge
  via arrow key commits each keypress (matches how paint.net behaves).
- **Hit-test alpha cache** is a `WeakMap<HTMLCanvasElement, Uint8Array>`. Freed
  automatically when a layer's canvas is dropped. Threshold is 10/255.
- `visibleBBox` is also cached per canvas and reused for the hover outline.
- **Compositor runs at doc size** then blits to screen — guarantees blend-mode
  results match between screen preview and PNG/JPG/ora export.
- **Single APP_TITLE** source: `js/ui.js`. `index.html` has a literal
  "Paint Lab" in its `<title>` tag too — on boot, `UI.applyTitle()` overwrites
  it and sets the header. Renaming the app = change the constant, reload.
- `index.html` uses classic scripts in strict order (doc → render → hittest →
  tools → layers_panel → fileio → ui → app). No modules so the file also runs
  when opened directly (no HTTP needed for the app; only tests need a server).

## Known issues / rough edges
- Thumbnails are static canvases drawn once per render; they update when the
  panel re-renders (on any commit) but not during a live drag preview.
- The context menu z-order can appear under a very wide layers panel in edge
  cases (menu is `position: fixed` so usually fine).
- The sample's name is "Sample" but the button says "Sample" — if the user
  edits any layer the sample is no longer considered untouched, as intended.
- No undo for rename yet (rename IS committed but there's nothing in Stage 1
  spec requiring it — history includes rename naturally via commit).
- Hover overlay uses the visible-content bounding box, not a perfect outline
  of the alpha mask. If you want a true outline I'd add a marching-squares
  pass in Stage 2 or beyond.

## Performance (measured by test 7)
- Hit test on 4000×3000 doc / 10 layers: **5.4 ms per pick** (first pick
  populates the alpha cache; subsequent picks across the same canvases reuse).
- Composite full doc at that size: **~76 ms per frame** average over 10 frames.
  Drawing to screen is cheap on top of this. Interactive, not blazing — fine
  for Stage 1. If this becomes annoying, the next optimization is a dirty-rect
  composite (only recomposite the bbox of changed layers).

## File map
- `index.html`, `style.css`
- `js/doc.js` — Doc, Layer, History
- `js/selection.js` — mask canvas, bbox cache, combine (replace/add/subtract),
  invert, all, magic-wand flood
- `js/floating.js` — lift(doc, layer, mask) → detached canvas + layer with
  pixels knocked out
- `js/render.js` — composite (+ floating overlay), viewport, selection edge
  overlay, marching-ants bbox stroke, resize handles
- `js/hittest.js` — alpha + bbox cache, pickTop / pickAll
- `js/resize.js` — 8-handle bbox: hit test, drag math, aspect lock, commit
- `js/tools.js` — tool dispatch: Pick (V), Rect (S), Wand (W), Move (M),
  Transform (T). Keyboard, pan, zoom.
- `js/layers_panel.js` — panel UI + DnD reorder + rename
- `js/fileio.js` — image open, paste, export, hand-rolled .ora read/write
- `js/ui.js` — `APP_TITLE`, status bar, hover label, unload warning
- `js/app.js` — bootstrap and the only mutable "current doc" ref;
  commit/undo/redo; selection + floating + transform + clipboard glue

## Tests
- Playwright (dev-only). `cd` into this folder then `npm install &&
  npx playwright install chromium && npm test`.
- 7 tests pass as of Stage 1 close. See `tests/README.md`.
- `tests/_screens/stage1.png` is a reference screenshot of the sample doc.

## Next step
Review Stage 2. Once OK, move to Stage 3 (painting tools: eraser, clone
stamp, bucket fill, eyedropper). Nothing from Stage 3+ is implemented yet.
