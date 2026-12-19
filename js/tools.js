/* tools.js — tools: Pick/Move (V), Rect Select (S), Magic Wand (W),
 * Move Pixels (M). Also handles pan/zoom/keyboard shortcuts.
 *
 * Tool state is held in `cur.tool`. App hosts: viewportEl, stageEl, viewport,
 * getDoc(), commit(), setActive(), setDocLive(), requestRender(), undo/redo,
 * floating (nullable), transform (nullable), selection combine helpers.
 */
'use strict';

var Tools = (function () {

  var cur = {
    tool: 'pick',
    autoPick: true,
    // drag state for Pick/Move
    dragging: false, dragStartSx: 0, dragStartSy: 0,
    dragLayerId: null, dragStartX: 0, dragStartY: 0,
    dragPreDoc: null, dragThresholdMet: false,
    // selection drag
    selDragging: false, selStartX: 0, selStartY: 0, selCurX: 0, selCurY: 0,
    selMode: 'replace', // 'replace' | 'add' | 'subtract' | 'intersect'
    defaultSelMode: 'replace', // sticky mode from the toolbar buttons
    // move-pixels drag
    movingFloat: false, movePreDoc: null, moveStartSx: 0, moveStartSy: 0,
    moveStartFx: 0, moveStartFy: 0, moveAltCopy: false,
    // eraser stroke
    erasing: false,
    // brush preview position (for Erase tool)
    brushX: null, brushY: null,
    // zoom-tool drag rect (screen-space)
    zoomDragging: false, zoomStartSx: 0, zoomStartSy: 0,
    zoomCurSx: 0, zoomCurSy: 0, zoomOut: false, zoomMoved: false
  };
  var DRAG_PX = 4;
  var app = null;

  // ---------- public ----------
  function init(_app) {
    app = _app;
    var vp = app.viewportEl;
    var stage = app.stageEl;

    stage.addEventListener('mousemove', onMove);
    stage.addEventListener('mouseleave', function () { app.setHoverLayer(null, 0, 0); _clearRaisePreview(); });
    stage.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    stage.addEventListener('contextmenu', onContext);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('keydown', _ctrlCursorOn);
    window.addEventListener('keyup', _ctrlCursorOff);
    window.addEventListener('blur', _ctrlCursorOff);
    window.addEventListener('blur', _clearRaisePreview);

    vp.addEventListener('wheel', onWheel, { passive: false });
    initPan(vp);

    // Selection-mode toolbar buttons
    document.querySelectorAll('.sel-mode-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        cur.defaultSelMode = b.dataset.selmode;
        document.querySelectorAll('.sel-mode-btn').forEach(function (x) {
          x.classList.toggle('active', x === b);
        });
      });
    });

    return {
      state: cur,
      setTool: setTool,
      setAutoPick: function (b) { cur.autoPick = !!b; },
      getSelMode: resolveSelMode
    };
  }

  // Resolve the effective selection combine mode: Shift/Alt at click time
  // override the sticky toolbar mode. intersect = Shift + Alt.
  function resolveSelMode(ev) {
    if (ev && (ev.shiftKey || ev.altKey)) {
      if (ev.shiftKey && ev.altKey) return 'intersect';
      if (ev.shiftKey) return 'add';
      if (ev.altKey) return 'subtract';
    }
    return cur.defaultSelMode || 'replace';
  }

  function setTool(name) {
    if (!name) return;
    if (app.transform) app.commitTransform();
    cur.tool = name;
    document.querySelectorAll('[data-tool]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tool === name);
    });
    _applyCursor();
  }

  function _applyCursor() {
    var s = app.stageEl;
    s.classList.remove('cur-pick', 'cur-cross', 'cur-wand', 'cur-move', 'cur-ctrl', 'cur-erase', 'cur-bucket', 'cur-hand', 'cur-zoom-in', 'cur-zoom-out');
    switch (cur.tool) {
      case 'pick': s.classList.add('cur-pick'); break;
      case 'rect': s.classList.add('cur-cross'); break;
      case 'wand': s.classList.add('cur-wand'); break;
      case 'move': s.classList.add('cur-move'); break;
      case 'erase': s.classList.add('cur-erase'); break;
      case 'bucket': s.classList.add('cur-bucket'); break;
      case 'hand': s.classList.add('cur-hand'); break;
      case 'zoom': s.classList.add('cur-zoom-in'); break;
    }
  }
  function _maybeRestoreTempMoveAfterDrag(ev) {
    // If a temp-Move drag just ended and Ctrl has already been released
    // (so the keyup's restore was skipped mid-drag), restore the tool now.
    if (cur.tempMoveFromTool && !(ev && ev.ctrlKey)) {
      var prev = cur.tempMoveFromTool;
      cur.tempMoveFromTool = null;
      setTool(prev);
    }
  }
  function _ctrlCursorOn(ev) {
    if ((ev.key === 'Alt' || ev.key === 'Control' || ev.key === 'Meta') && cur.tool === 'zoom') {
      app.stageEl.classList.remove('cur-zoom-in');
      app.stageEl.classList.add('cur-zoom-out');
      return;
    }
    if (ev.key !== 'Control') return;
    // Temp-Move: while Ctrl is held, any non-pick tool swaps to pick (Move),
    // so the user can grab and drag from any tool. Released Ctrl restores.
    // The temporary swap is suppressed if a drag/erase/transform is active.
    if (cur.tool !== 'pick' && !cur.dragging && !cur.selDragging &&
        !cur.movingFloat && !cur.erasing && !cur.zoomDragging && !app.transform) {
      cur.tempMoveFromTool = cur.tool;
      setTool('pick');
    }
  }
  function _ctrlCursorOff(ev) {
    if (ev && (ev.key === 'Alt' || ev.key === 'Control' || ev.key === 'Meta') && cur.tool === 'zoom') {
      app.stageEl.classList.remove('cur-zoom-out');
      app.stageEl.classList.add('cur-zoom-in');
      return;
    }
    if (ev && ev.key && ev.key !== 'Control') return;
    // Restore previously-active tool if we swapped for temp-Move.
    if (cur.tempMoveFromTool && !cur.dragging && !cur.movingFloat) {
      setTool(cur.tempMoveFromTool);
      cur.tempMoveFromTool = null;
    }
  }

  // ---------- coordinates ----------
  function docPtFromEvent(ev) {
    var r = app.viewportEl.getBoundingClientRect();
    var sx = ev.clientX - r.left;
    var sy = ev.clientY - r.top;
    var p = app.viewport.screenToDoc(sx, sy);
    return { sx: sx, sy: sy, x: p.x, y: p.y };
  }

  // ---------- mouse ----------
  function onMove(ev) {
    var p = docPtFromEvent(ev);
    app.setStatusPos(p.x, p.y);

    // Transform / resize hover + drag
    if (app.transform && Resize.onMove(app, cur, ev, p)) return;

    if (cur.dragging) {
      moveActiveLayerDrag(p);
      return;
    }
    if (cur.selDragging) {
      cur.selCurX = p.x; cur.selCurY = p.y;
      app.setLiveSelectionRect(_normRect(cur.selStartX, cur.selStartY, p.x, p.y));
      app.requestRender();
      return;
    }
    if (cur.movingFloat) {
      moveFloatingDrag(p);
      return;
    }
    if (cur.erasing) {
      Eraser.move(app.eraser, p.x, p.y);
      cur.brushX = p.x; cur.brushY = p.y;
      app.requestRender();
      return;
    }
    if (cur.zoomDragging) {
      cur.zoomCurSx = p.sx; cur.zoomCurSy = p.sy;
      var dxz = p.sx - cur.zoomStartSx, dyz = p.sy - cur.zoomStartSy;
      if (!cur.zoomMoved && Math.abs(dxz) + Math.abs(dyz) > DRAG_PX) cur.zoomMoved = true;
      _drawZoomMarquee();
      return;
    }
    // If a Ctrl longpress is armed and the user moves past the threshold,
    // cancel it: the gesture becomes a Move drag instead of a raise.
    if (cur.ctrlPress && !cur.ctrlPress.fired) {
      var dCx = p.sx - cur.ctrlPress.startSx;
      var dCy = p.sy - cur.ctrlPress.startSy;
      if (Math.abs(dCx) + Math.abs(dCy) > DRAG_PX) {
        _cancelCtrlLongpress();
        // Start a Move drag from here, using the stored start point so the
        // drag feels continuous (without this the layer wouldn't start
        // moving until the next mousemove).
        _beginMoveFromCtrlDrag(ev, p);
      }
    }
    if (cur.tool === 'erase') {
      cur.brushX = p.x; cur.brushY = p.y;
      app.requestRender();
    }

    // Hover: layer under cursor (status bar always updates)
    var doc = app.getDoc();
    var L = HitTest.pickTop(doc, p.x, p.y);
    app.setHoverLayer(L, p.sx, p.sy);
  }

  function onDown(ev) {
    if (ev.button !== 0) return;
    if (app.spaceDown) return;
    if (cur.tool === 'hand') return;  // let initPan handle it
    var p = docPtFromEvent(ev);

    if (app.transform) {
      if (Resize.onDown(app, cur, ev, p)) return;
      // Clicking outside the resize bbox commits.
      app.commitTransform();
      return;
    }

    var ctrl = ev.ctrlKey || ev.metaKey;

    // Ctrl-held click on the canvas (all tools except Zoom, where Ctrl is
    // the zoom-out modifier): arms a longpress timer. Three outcomes:
    //  - Hold still for LONGPRESS_MS → raise the layer under the cursor
    //    (render-only; cycles through overlapping layers on repeated
    //    longpresses at the same spot). Ctrl+Shift longpress promotes to
    //    top for real (one undo step).
    //  - Release before the timer and without moving → quick pick: set the
    //    topmost layer under the cursor active.
    //  - Move past the drag threshold → cancel the longpress, fall through
    //    to the Move-drag path.
    if (ctrl && cur.tool !== 'zoom') {
      _armCtrlLongpress(ev, p);
      ev.preventDefault();
      return;
    }

    if (cur.tool === 'pick' || cur.tool === 'move') {
      // Unified Move tool: if a selection is present, drag the selected
      // pixels (floating piece); otherwise drag the whole layer.
      var curDoc = app.getDoc();
      if (curDoc && curDoc.selection) { movePixelsDown(ev, p); }
      else { pickOnDown(ev, p, ctrl); }
      return;
    }
    if (cur.tool === 'rect') { rectSelectDown(ev, p); return; }
    if (cur.tool === 'wand') { wandDown(ev, p); return; }
    if (cur.tool === 'erase') { eraseDown(ev, p); return; }
    if (cur.tool === 'bucket') { bucketDown(ev, p); return; }
    if (cur.tool === 'zoom') { zoomDown(ev, p); return; }
  }

  function onUp(ev) {
    if (ev.button !== 0) return;
    // Resolve a pending Ctrl longpress: fired → leave the preview up;
    // didn't fire → quick-pick the top layer at mousedown spot.
    if (cur.ctrlPress) {
      var cp = cur.ctrlPress;
      if (!cp.fired) {
        var hit = HitTest.pickTop(app.getDoc(), cp.docX, cp.docY);
        if (hit) app.setActive(hit.id);
      }
      _cancelCtrlLongpress();
      return;
    }
    if (cur.dragging) {
      var moved = cur.dragThresholdMet;
      cur.dragging = false;
      if (moved) app.commitDragResult(cur.dragPreDoc);
      cur.dragPreDoc = null; cur.dragLayerId = null; cur.dragThresholdMet = false;
      _maybeRestoreTempMoveAfterDrag(ev);
      return;
    }
    if (cur.selDragging) {
      cur.selDragging = false;
      var r = _normRect(cur.selStartX, cur.selStartY, cur.selCurX, cur.selCurY);
      app.setLiveSelectionRect(null);
      if (r.w < 1 || r.h < 1) {
        // treat as deselect if truly click
        if (cur.selMode === 'replace') app.commitSelection(null);
      } else {
        var doc = app.getDoc();
        var region = Selection.rect(doc.width, doc.height, r.x, r.y, r.w, r.h);
        var combined = Selection.combine(doc.selection, region, cur.selMode, doc.width, doc.height);
        app.commitSelection(combined);
      }
      return;
    }
    if (cur.movingFloat) {
      cur.movingFloat = false;
      app.commitFloatingMove();
      _maybeRestoreTempMoveAfterDrag(ev);
      return;
    }
    if (cur.erasing) {
      cur.erasing = false;
      Eraser.commit(app);
      return;
    }
    if (cur.zoomDragging) {
      cur.zoomDragging = false;
      _clearZoomMarquee();
      zoomCommit(ev);
      return;
    }
  }

  // ---------- Eraser ----------
  function eraseDown(ev, p) {
    var size = parseInt(document.getElementById('erase-size').value, 10) || 20;
    var hardness = (parseInt(document.getElementById('erase-hardness').value, 10) || 100) / 100;
    var opacity = (parseInt(document.getElementById('erase-opacity').value, 10) || 100) / 100;
    var state = Eraser.begin(app, Math.max(1, Math.floor(size / 2)), hardness, opacity);
    if (!state) return;
    cur.erasing = true;
    Eraser.move(state, p.x, p.y);
    cur.brushX = p.x; cur.brushY = p.y;
    app.requestRender();
    ev.preventDefault();
  }

  // ---------- Zoom tool ----------
  function zoomDown(ev, p) {
    cur.zoomDragging = true;
    cur.zoomMoved = false;
    cur.zoomStartSx = p.sx; cur.zoomStartSy = p.sy;
    cur.zoomCurSx = p.sx; cur.zoomCurSy = p.sy;
    cur.zoomOut = !!(ev.altKey || ev.ctrlKey || ev.metaKey);
    ev.preventDefault();
  }
  function zoomCommit(ev) {
    var r = app.viewportEl.getBoundingClientRect();
    if (cur.zoomMoved) {
      // Zoom to drag rect: center the viewport on it and set zoom = fit.
      var sx1 = Math.min(cur.zoomStartSx, cur.zoomCurSx);
      var sy1 = Math.min(cur.zoomStartSy, cur.zoomCurSy);
      var sx2 = Math.max(cur.zoomStartSx, cur.zoomCurSx);
      var sy2 = Math.max(cur.zoomStartSy, cur.zoomCurSy);
      var sw = Math.max(1, sx2 - sx1), sh = Math.max(1, sy2 - sy1);
      var d1 = app.viewport.screenToDoc(sx1, sy1);
      var d2 = app.viewport.screenToDoc(sx2, sy2);
      var dw = Math.max(0.001, d2.x - d1.x), dh = Math.max(0.001, d2.y - d1.y);
      var nz = Math.min(r.width / dw, r.height / dh);
      nz = Math.max(0.05, Math.min(64, nz));
      app.viewport.zoom = nz;
      // Center on the rect's doc center
      var cxDoc = (d1.x + d2.x) / 2, cyDoc = (d1.y + d2.y) / 2;
      app.viewport.tx = r.width / 2 - cxDoc * nz;
      app.viewport.ty = r.height / 2 - cyDoc * nz;
    } else {
      // Click: zoom in (or out with Alt), anchored at the click point.
      var f = cur.zoomOut ? 1 / 2 : 2;
      app.viewport.zoomAt(f, cur.zoomStartSx, cur.zoomStartSy);
    }
    UI.setZoomLabel(app.viewport.zoom);
    app.requestRender();
  }
  // Draw a transient marquee rectangle on the stage overlay. We piggyback on
  // the selection-outline infrastructure by using a dedicated DOM element so
  // we don't have to fight the compositing path.
  var _zoomMarqueeEl = null;
  function _ensureZoomMarquee() {
    if (_zoomMarqueeEl) return _zoomMarqueeEl;
    _zoomMarqueeEl = document.createElement('div');
    _zoomMarqueeEl.id = 'zoom-marquee';
    _zoomMarqueeEl.style.cssText = 'position:absolute;border:1px dashed #fff;' +
      'background:rgba(255,255,255,0.08);pointer-events:none;z-index:50;' +
      'box-shadow:0 0 0 1px rgba(0,0,0,0.6) inset;display:none';
    app.viewportEl.appendChild(_zoomMarqueeEl);
    return _zoomMarqueeEl;
  }
  function _drawZoomMarquee() {
    var el = _ensureZoomMarquee();
    var x = Math.min(cur.zoomStartSx, cur.zoomCurSx);
    var y = Math.min(cur.zoomStartSy, cur.zoomCurSy);
    var w = Math.abs(cur.zoomCurSx - cur.zoomStartSx);
    var h = Math.abs(cur.zoomCurSy - cur.zoomStartSy);
    el.style.left = x + 'px'; el.style.top = y + 'px';
    el.style.width = w + 'px'; el.style.height = h + 'px';
    el.style.display = 'block';
  }
  function _clearZoomMarquee() {
    if (_zoomMarqueeEl) _zoomMarqueeEl.style.display = 'none';
  }

  // ---------- Paint Bucket ----------
  function bucketDown(ev, p) {
    var doc = app.getDoc();
    if (p.x < 0 || p.y < 0 || p.x >= doc.width || p.y >= doc.height) return;
    var layer = Doc.findLayer(doc, doc.activeId);
    if (!layer || layer.locked) return;
    var color = document.getElementById('bucket-color').value || '#000000';
    var tolerance = parseInt(document.getElementById('bucket-tolerance').value, 10) || 0;
    var opacity = (parseInt(document.getElementById('bucket-opacity').value, 10) || 100) / 100;
    var contig = document.getElementById('bucket-contig').checked;
    var sampleAll = document.getElementById('bucket-sample-all').checked;

    // Build a doc-sized sample canvas (same strategy as the magic wand) so
    // clicks on transparent padding around a layer still fill its empty area.
    var sample = document.createElement('canvas');
    sample.width = doc.width; sample.height = doc.height;
    var sctx = sample.getContext('2d');
    if (sampleAll) {
      sctx.drawImage(Render.composite(doc), 0, 0);
    } else {
      sctx.drawImage(layer.canvas, layer.x, layer.y);
    }

    var region = Selection.fromMagicWand(doc.width, doc.height, sample, 0, 0,
      p.x, p.y, tolerance, contig);
    if (!region) return;

    // Intersect fill region with the doc selection if present.
    var fillMask = region;
    if (doc.selection) {
      var inter = document.createElement('canvas');
      inter.width = doc.width; inter.height = doc.height;
      var ictx = inter.getContext('2d');
      ictx.drawImage(region, 0, 0);
      ictx.globalCompositeOperation = 'destination-in';
      ictx.drawImage(doc.selection, 0, 0);
      fillMask = inter;
    }

    // Paint the color through the mask into a clone of the layer's canvas.
    var newCanvas = Doc.cloneCanvas(layer.canvas);
    var ctx = newCanvas.getContext('2d');
    // Build a layer-sized paint canvas = color * mask, then draw onto layer.
    var paint = document.createElement('canvas');
    paint.width = layer.canvas.width; paint.height = layer.canvas.height;
    var pctx = paint.getContext('2d');
    pctx.fillStyle = color;
    pctx.fillRect(0, 0, paint.width, paint.height);
    pctx.globalCompositeOperation = 'destination-in';
    pctx.drawImage(fillMask, -layer.x, -layer.y);
    ctx.globalAlpha = opacity;
    ctx.drawImage(paint, 0, 0);
    ctx.globalAlpha = 1;

    app.commit(Doc.replaceLayer(doc, layer.id, { canvas: newCanvas }));
    ev.preventDefault();
  }

  // ---------- Pick/Move tool ----------
  function pickOnDown(ev, p, ctrl) {
    var doc = app.getDoc();
    var pickHere = HitTest.pickTop(doc, p.x, p.y);
    if (ctrl) {
      if (pickHere) app.setActive(pickHere.id);
      return;
    }
    var targetId;
    if (cur.autoPick) {
      if (!pickHere) return;
      targetId = pickHere.id;
      if (targetId !== doc.activeId) app.setActive(targetId);
    } else {
      targetId = doc.activeId;
      if (!targetId) return;
    }
    var layer = Doc.findLayer(app.getDoc(), targetId);
    if (!layer) return;
    cur.dragging = true;
    cur.dragThresholdMet = false;
    cur.dragStartSx = p.sx; cur.dragStartSy = p.sy;
    cur.dragLayerId = targetId;
    cur.dragStartX = layer.x; cur.dragStartY = layer.y;
    cur.dragPreDoc = app.getDoc();
    ev.preventDefault();
  }
  function moveActiveLayerDrag(p) {
    var dxs = p.sx - cur.dragStartSx;
    var dys = p.sy - cur.dragStartSy;
    if (!cur.dragThresholdMet) {
      if (Math.abs(dxs) < DRAG_PX && Math.abs(dys) < DRAG_PX) return;
      cur.dragThresholdMet = true;
    }
    var ddx = Math.round(dxs / app.viewport.zoom);
    var ddy = Math.round(dys / app.viewport.zoom);
    var doc = cur.dragPreDoc;
    var layer = Doc.findLayer(doc, cur.dragLayerId);
    if (!layer || layer.locked) return;
    var newDoc = Doc.replaceLayer(doc, layer.id, {
      x: cur.dragStartX + ddx, y: cur.dragStartY + ddy
    });
    app.setDocLive(newDoc);
    app.requestRender();
  }

  // ---------- Rect Select ----------
  function rectSelectDown(ev, p) {
    cur.selDragging = true;
    cur.selStartX = p.x; cur.selStartY = p.y;
    cur.selCurX = p.x; cur.selCurY = p.y;
    cur.selMode = resolveSelMode(ev);
    ev.preventDefault();
  }

  // ---------- Magic Wand ----------
  function wandDown(ev, p) {
    var doc = app.getDoc();
    var tolerance = parseInt(document.getElementById('wand-tolerance').value, 10) || 32;
    var contig = document.getElementById('wand-contig').checked;
    var sampleAll = document.getElementById('wand-sample-all').checked;
    var mode = resolveSelMode(ev);
    // Build a doc-sized sample so clicks outside the layer's own canvas rect
    // still work: transparent padding is selectable, so the wand can pick the
    // "empty space" around a layer's content.
    var sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = doc.width; sampleCanvas.height = doc.height;
    var sctx = sampleCanvas.getContext('2d');
    if (sampleAll) {
      sctx.drawImage(Render.composite(doc), 0, 0);
    } else {
      var layer = Doc.findLayer(doc, doc.activeId);
      if (!layer) return;
      sctx.drawImage(layer.canvas, layer.x, layer.y);
    }
    // Click outside the doc: do nothing.
    if (p.x < 0 || p.y < 0 || p.x >= doc.width || p.y >= doc.height) return;
    var region = Selection.fromMagicWand(doc.width, doc.height, sampleCanvas, 0, 0,
      p.x, p.y, tolerance, contig);
    var combined = Selection.combine(doc.selection, region, mode, doc.width, doc.height);
    app.commitSelection(combined);
  }

  // ---------- Move Pixels ----------
  function movePixelsDown(ev, p) {
    var doc = app.getDoc();
    // If there's a selection, the Move tool always moves the lifted
    // selection — the user does not need to click INSIDE the selection
    // (matches Photoshop). Without a selection, moves the whole active
    // layer.
    if (!app.floating && !doc.selection) {
      pickOnDown(ev, p, false);
      return;
    }
    // If there's already a floating piece, drag it further; else lift.
    if (!app.floating) {
      var layer = Doc.findLayer(doc, doc.activeId);
      if (!layer || layer.locked) return;
      var r = Floating.lift(doc, layer, doc.selection);
      if (!r) return;
      var newLayer = Doc.replaceLayer(doc, layer.id, { canvas: r.newLayerCanvas });
      // Keep the floating piece OUT of history until commit. Set the layer
      // with pixels knocked out as the "live" doc; preDoc remembers pre-lift.
      cur.movePreDoc = doc;
      app.floating = r.floating;
      app.setDocLive(newLayer);
    } else {
      cur.movePreDoc = doc;
    }
    cur.movingFloat = true;
    cur.moveStartSx = p.sx; cur.moveStartSy = p.sy;
    cur.moveStartFx = app.floating.x; cur.moveStartFy = app.floating.y;
    cur.moveAltCopy = !!ev.altKey;
    // Alt-copy: also re-stamp the lifted pixels back into the source layer so
    // the moved copy is a duplicate, not a cut.
    if (cur.moveAltCopy) {
      var doc2 = app.getDoc();
      var L = Doc.findLayer(doc2, app.floating.layerId);
      if (L) {
        var patched = Doc.cloneCanvas(L.canvas);
        patched.getContext('2d').drawImage(app.floating.canvas,
          app.floating.originBBox.x - L.x, app.floating.originBBox.y - L.y);
        app.setDocLive(Doc.replaceLayer(doc2, L.id, { canvas: patched }));
      }
    }
    ev.preventDefault();
    app.requestRender();
  }
  function moveFloatingDrag(p) {
    var dxs = p.sx - cur.moveStartSx;
    var dys = p.sy - cur.moveStartSy;
    var ddx = Math.round(dxs / app.viewport.zoom);
    var ddy = Math.round(dys / app.viewport.zoom);
    app.floating.x = cur.moveStartFx + ddx;
    app.floating.y = cur.moveStartFy + ddy;
    // also move the selection mask so the marching ants follow
    app.setLiveSelectionOffset(app.floating.x - app.floating.originBBox.x,
                               app.floating.y - app.floating.originBBox.y);
    app.requestRender();
  }

  // ---------- Right-click: layer context list ----------
  function onContext(ev) {
    ev.preventDefault();
    var p = docPtFromEvent(ev);
    var doc = app.getDoc();
    var hits = HitTest.pickAll(doc, p.x, p.y);
    app.openLayerContextMenu(ev.clientX, ev.clientY, hits);
  }

  // ---------- keyboard ----------
  function onKeyDown(ev) {
    var t = ev.target;
    var inInput = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
                        t.isContentEditable);

    // The layer-search field is a full shortcut sink: all keys go to it,
    // including Ctrl combos (so Ctrl+A select-all-text works inside it).
    // Esc is handled by the search field itself to clear + blur.
    if (t && t.id === 'layer-search') return;

    // Ctrl/Meta combinations ALWAYS go to the app, even when a tool-options
    // input has focus. Otherwise typing in Size/Opacity would eat Ctrl+Z.
    if (ev.ctrlKey || ev.metaKey) {
      if (ev.key === 'z' || ev.key === 'Z') {
        if (ev.shiftKey) app.redo(); else app.undo();
        ev.preventDefault(); return;
      }
      if (ev.key === 'y' || ev.key === 'Y') { app.redo(); ev.preventDefault(); return; }
      if (ev.key === 'a' || ev.key === 'A') {
        if (ev.shiftKey) {
          app.selectOpaque('replace');
        } else {
          var d = app.getDoc();
          app.commitSelection(Selection.all(d.width, d.height));
        }
        ev.preventDefault(); return;
      }
      if (ev.key === 'd' || ev.key === 'D') {
        app.commitSelection(null);
        ev.preventDefault(); return;
      }
      if (ev.key === 'i' || ev.key === 'I') {
        var d2 = app.getDoc();
        app.commitSelection(Selection.invert(d2.selection, d2.width, d2.height));
        ev.preventDefault(); return;
      }
      if (ev.key === 'c' || ev.key === 'C') {
        if (ev.shiftKey) app.copyMerged(); else app.copySelection();
        ev.preventDefault(); return;
      }
      if (ev.key === 'x' || ev.key === 'X') {
        app.cutSelection(); ev.preventDefault(); return;
      }
      if (ev.shiftKey && (ev.key === 'v' || ev.key === 'V')) {
        document.querySelector('[data-cmd="paste-new-layer"]').click();
        ev.preventDefault(); return;
      }
      if (ev.key === 'j' || ev.key === 'J') {
        if (ev.shiftKey) app.cutSelectionToNewLayer();
        else app.copySelectionToNewLayer();
        ev.preventDefault(); return;
      }
      if (ev.shiftKey && (ev.key === 'h' || ev.key === 'H')) {
        app.antsHidden = !app.antsHidden;
        app.requestRender();
        if (typeof UI !== 'undefined' && UI.flashToast) {
          UI.flashToast(app.antsHidden ? 'Selection edges hidden' : 'Selection edges shown');
        }
        ev.preventDefault(); return;
      }
      if (ev.key === 's' || ev.key === 'S') {
        if (ev.altKey) {
          document.querySelector('[data-cmd="snapshot"]').click();
        } else {
          document.querySelector(ev.shiftKey ? '[data-cmd="save-as"]' : '[data-cmd="save"]').click();
        }
        ev.preventDefault(); return;
      }
      if (ev.key === 'o' || ev.key === 'O') {
        document.querySelector('[data-cmd="open"]').click();
        ev.preventDefault(); return;
      }
      // Paste is handled by window 'paste' event
      return;
    }

    // Single-letter tool switches should work even when a tool-options field
    // (Size, Opacity, Tol, etc.) has focus — otherwise the user gets "dead"
    // shortcut keys until they click back into the canvas. Blur the input
    // and run the switch. Number/color inputs don't accept these letters as
    // meaningful input, so we don't lose typing.
    var TOOL_KEYS = { v:1, V:1, s:1, S:1, w:1, W:1, m:1, M:1, e:1, E:1,
                      k:1, K:1, h:1, H:1, t:1, T:1, z:1, Z:1 };
    var canSwitch = inInput && TOOL_KEYS[ev.key] && !ev.shiftKey && !ev.altKey &&
                    !t.isContentEditable && t.tagName !== 'TEXTAREA';
    if (canSwitch) {
      t.blur();
      // fall through to the tool-switch branch below
    } else if (inInput) {
      return;
    }

    if (ev.key === ' ') { app.spaceDown = true; app.stageEl.classList.add('panning'); ev.preventDefault(); return; }
    if (ev.key === 'Escape') {
      if (app.transform) { app.cancelTransform(); ev.preventDefault(); return; }
      if (app.floating) { app.cancelFloating(); ev.preventDefault(); return; }
      app.commitSelection(null); ev.preventDefault(); return;
    }
    if (ev.key === 'Enter') {
      if (app.transform) { app.commitTransform(); ev.preventDefault(); return; }
      if (app.floating) { app.commitFloatingMove(); ev.preventDefault(); return; }
    }
    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      app.deleteSelectedPixels(); ev.preventDefault(); return;
    }
    if (ev.key === 'F2') {
      var d3 = app.getDoc();
      if (d3 && d3.activeId) LayersPanel.beginRename(d3.activeId);
      ev.preventDefault(); return;
    }

    // Tool shortcuts (single character)
    if (ev.key === 'v' || ev.key === 'V') { setTool('pick'); return; }
    if (ev.key === 's' || ev.key === 'S') { setTool('rect'); return; }
    if (ev.key === 'w' || ev.key === 'W') { setTool('wand'); return; }
    if (ev.key === 'm' || ev.key === 'M') { setTool('pick'); return; }
    if (ev.key === 'e' || ev.key === 'E') { setTool('erase'); return; }
    if (ev.key === 'k' || ev.key === 'K') { setTool('bucket'); return; }
    if (ev.key === 'h' || ev.key === 'H') { setTool('hand'); return; }
    if (ev.key === 'z' || ev.key === 'Z') { setTool('zoom'); return; }
    if (ev.key === 't' || ev.key === 'T') { app.beginTransformFromSelection(); return; }
    if (cur.tool === 'erase' && (ev.key === '[' || ev.key === ']')) {
      var inp = document.getElementById('erase-size');
      var v = parseInt(inp.value, 10) || 20;
      v = Math.max(1, Math.min(500, v + (ev.key === ']' ? 2 : -2)));
      inp.value = v;
      app.requestRender();
      ev.preventDefault();
      return;
    }

    var dx = 0, dy = 0;
    if (ev.key === 'ArrowLeft') dx = -1;
    else if (ev.key === 'ArrowRight') dx = 1;
    else if (ev.key === 'ArrowUp') dy = -1;
    else if (ev.key === 'ArrowDown') dy = 1;
    if (dx || dy) {
      if (ev.shiftKey) { dx *= 10; dy *= 10; }
      app.nudgeActive(dx, dy);
      ev.preventDefault();
    }
  }
  function onKeyUp(ev) {
    if (ev.key === ' ') { app.spaceDown = false; app.stageEl.classList.remove('panning'); }
    if (cur.raisePreviewActive && (ev.key === 'Control' || ev.key === 'Meta' || !(ev.ctrlKey || ev.metaKey))) {
      _clearRaisePreview();
    }
    // Ctrl released before the longpress fired → cancel the pending raise.
    if (cur.ctrlPress && (ev.key === 'Control' || ev.key === 'Meta')) {
      _cancelCtrlLongpress();
    }
  }
  function _clearRaisePreview() {
    if (!cur.raisePreviewActive) return;
    cur.raisePreviewActive = false;
    cur.raiseCycle = null;
    app.raiseLayerPreviewId = null;
    app.requestRender();
  }

  // ---------- Ctrl longpress: raise-layer trigger ----------
  //
  // Ctrl+mousedown arms a timer. If the user holds still until it fires,
  // the layer under the cursor is raised (render-only) — a repeated
  // longpress at the same spot cycles through overlapping layers. Ctrl+
  // Shift+longpress promotes to the top for real. Any mouse movement past
  // the drag threshold OR a mouseup before the timer fires cancels: a
  // mouseup before the timer with no movement does a quick pick (sets
  // the top layer active).
  var LONGPRESS_MS = 400;
  cur.ctrlPress = null; // { startSx, startSy, timer, shift, docX, docY }

  function _armCtrlLongpress(ev, p) {
    _cancelCtrlLongpress();
    var startSx = p.sx, startSy = p.sy;
    var shift = !!ev.shiftKey;
    var docX = p.x, docY = p.y;
    cur.ctrlPress = {
      startSx: startSx, startSy: startSy,
      docX: docX, docY: docY,
      shift: shift,
      fired: false,
      timer: setTimeout(function () {
        if (!cur.ctrlPress) return;
        cur.ctrlPress.fired = true;
        _fireLongpressRaise(cur.ctrlPress.docX, cur.ctrlPress.docY, cur.ctrlPress.shift);
      }, LONGPRESS_MS)
    };
  }
  function _cancelCtrlLongpress() {
    if (!cur.ctrlPress) return;
    if (cur.ctrlPress.timer) clearTimeout(cur.ctrlPress.timer);
    cur.ctrlPress = null;
  }
  function _beginMoveFromCtrlDrag(ev, p) {
    var curDoc = app.getDoc();
    if (curDoc && curDoc.selection) { movePixelsDown(ev, p); }
    else { pickOnDown(ev, p, false); }
  }
  function _fireLongpressRaise(x, y, shift) {
    var hits = HitTest.pickAll(app.getDoc(), x, y);
    if (!hits.length) { _clearRaisePreview(); return; }
    var px = Math.round(x), py = Math.round(y);
    var CYCLE_TOL = 3;
    var rc = cur.raiseCycle;
    var sameSpot = rc && Math.abs(rc.x - px) <= CYCLE_TOL && Math.abs(rc.y - py) <= CYCLE_TOL;
    var idx = sameSpot ? (rc.index + 1) % hits.length : 0;
    var target = hits[idx];
    cur.raiseCycle = { x: px, y: py, index: idx };
    app.setActive(target.id);
    if (shift) {
      app.moveLayerToTop(target.id);
      _clearRaisePreview();
    } else {
      app.raiseLayerPreviewId = target.id;
      cur.raisePreviewActive = true;
      app.requestRender();
    }
  }

  // ---------- pan / zoom ----------
  function onWheel(ev) {
    ev.preventDefault();
    var r = app.viewportEl.getBoundingClientRect();
    var sx = ev.clientX - r.left;
    var sy = ev.clientY - r.top;
    if (ev.ctrlKey || ev.metaKey) {
      var f = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
      app.viewport.zoomAt(f, sx, sy);
      UI.setZoomLabel(app.viewport.zoom);
    } else if (ev.shiftKey) {
      app.viewport.tx -= ev.deltaY;
    } else {
      app.viewport.tx -= ev.deltaX;
      app.viewport.ty -= ev.deltaY;
    }
    app.requestRender();
  }
  function initPan(vp) {
    var panning = false, px = 0, py = 0, tx = 0, ty = 0;
    vp.addEventListener('mousedown', function (ev) {
      if (ev.button === 1 || (ev.button === 0 && (app.spaceDown || cur.tool === 'hand'))) {
        app.stageEl.classList.add('panning');
        panning = true; px = ev.clientX; py = ev.clientY;
        tx = app.viewport.tx; ty = app.viewport.ty;
        ev.preventDefault();
      }
    });
    window.addEventListener('mousemove', function (ev) {
      if (!panning) return;
      app.viewport.tx = tx + (ev.clientX - px);
      app.viewport.ty = ty + (ev.clientY - py);
      app.requestRender();
    });
    window.addEventListener('mouseup', function (ev) {
      if (panning && (ev.button === 1 || ev.button === 0)) {
        panning = false;
        if (!app.spaceDown) app.stageEl.classList.remove('panning');
        // Belt-and-suspenders: whatever else happens on this mouseup, if we
        // were panning with the Hand tool, Hand stays selected.
        if (cur.tool === 'hand') {
          document.querySelectorAll('[data-tool]').forEach(function (b) {
            b.classList.toggle('active', b.dataset.tool === 'hand');
          });
        }
      }
    });
  }

  function _normRect(x1, y1, x2, y2) {
    var x = Math.round(Math.min(x1, x2));
    var y = Math.round(Math.min(y1, y2));
    var w = Math.round(Math.abs(x2 - x1));
    var h = Math.round(Math.abs(y2 - y1));
    return { x: x, y: y, w: w, h: h };
  }

  return { init: init };
})();
