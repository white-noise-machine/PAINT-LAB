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
    selMode: 'replace', // 'replace' | 'add' | 'subtract'
    // move-pixels drag
    movingFloat: false, movePreDoc: null, moveStartSx: 0, moveStartSy: 0,
    moveStartFx: 0, moveStartFy: 0, moveAltCopy: false,
    // eraser stroke
    erasing: false,
    // brush preview position (for Erase tool)
    brushX: null, brushY: null
  };
  var DRAG_PX = 4;
  var app = null;

  // ---------- public ----------
  function init(_app) {
    app = _app;
    var vp = app.viewportEl;
    var stage = app.stageEl;

    stage.addEventListener('mousemove', onMove);
    stage.addEventListener('mouseleave', function () { app.setHoverLayer(null, 0, 0); });
    stage.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    stage.addEventListener('contextmenu', onContext);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('keydown', _ctrlCursorOn);
    window.addEventListener('keyup', _ctrlCursorOff);
    window.addEventListener('blur', _ctrlCursorOff);

    vp.addEventListener('wheel', onWheel, { passive: false });
    initPan(vp);

    return {
      state: cur,
      setTool: setTool,
      setAutoPick: function (b) { cur.autoPick = !!b; }
    };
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
    s.classList.remove('cur-pick', 'cur-cross', 'cur-wand', 'cur-move', 'cur-ctrl', 'cur-erase');
    switch (cur.tool) {
      case 'pick': s.classList.add('cur-pick'); break;
      case 'rect': s.classList.add('cur-cross'); break;
      case 'wand': s.classList.add('cur-wand'); break;
      case 'move': s.classList.add('cur-move'); break;
      case 'erase': s.classList.add('cur-erase'); break;
    }
  }
  function _ctrlCursorOn(ev) {
    if (ev.key !== 'Control') return;
    if (cur.tool === 'pick') return;  // Pick already picks without Ctrl
    app.stageEl.classList.add('cur-ctrl');
  }
  function _ctrlCursorOff(ev) {
    if (ev && ev.key && ev.key !== 'Control') return;
    app.stageEl.classList.remove('cur-ctrl');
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
    var p = docPtFromEvent(ev);

    if (app.transform) {
      if (Resize.onDown(app, cur, ev, p)) return;
      // Clicking outside the resize bbox commits.
      app.commitTransform();
      return;
    }

    var ctrl = ev.ctrlKey || ev.metaKey;

    // Ctrl+click picks a layer from any tool except clone stamp (Stage 3).
    if (ctrl && cur.tool !== 'pick') {
      var hit = HitTest.pickTop(app.getDoc(), p.x, p.y);
      if (hit) app.setActive(hit.id);
      return;
    }

    if (cur.tool === 'pick') { pickOnDown(ev, p, ctrl); return; }
    if (cur.tool === 'rect') { rectSelectDown(ev, p); return; }
    if (cur.tool === 'wand') { wandDown(ev, p); return; }
    if (cur.tool === 'move') { movePixelsDown(ev, p); return; }
    if (cur.tool === 'erase') { eraseDown(ev, p); return; }
  }

  function onUp(ev) {
    if (ev.button !== 0) return;
    if (cur.dragging) {
      var moved = cur.dragThresholdMet;
      cur.dragging = false;
      if (moved) app.commitDragResult(cur.dragPreDoc);
      cur.dragPreDoc = null; cur.dragLayerId = null; cur.dragThresholdMet = false;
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
      return;
    }
    if (cur.erasing) {
      cur.erasing = false;
      Eraser.commit(app);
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
    cur.selMode = ev.shiftKey ? 'add' : (ev.altKey ? 'subtract' : 'replace');
    ev.preventDefault();
  }

  // ---------- Magic Wand ----------
  function wandDown(ev, p) {
    var doc = app.getDoc();
    var tolerance = parseInt(document.getElementById('wand-tolerance').value, 10) || 32;
    var contig = document.getElementById('wand-contig').checked;
    var sampleAll = document.getElementById('wand-sample-all').checked;
    var mode = ev.shiftKey ? 'add' : (ev.altKey ? 'subtract' : 'replace');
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
    if (!doc.selection) return;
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

    // Ctrl/Meta combinations ALWAYS go to the app, even when a tool-options
    // input has focus. Otherwise typing in Size/Opacity would eat Ctrl+Z.
    if (ev.ctrlKey || ev.metaKey) {
      if (ev.key === 'z' || ev.key === 'Z') {
        if (ev.shiftKey) app.redo(); else app.undo();
        ev.preventDefault(); return;
      }
      if (ev.key === 'y' || ev.key === 'Y') { app.redo(); ev.preventDefault(); return; }
      if (ev.key === 'a' || ev.key === 'A') {
        var d = app.getDoc();
        app.commitSelection(Selection.all(d.width, d.height));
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
      // Paste is handled by window 'paste' event
      return;
    }

    // Non-Ctrl key presses are suppressed while a form input has focus so the
    // user can type into Size / Opacity / etc. without triggering tool shortcuts.
    if (inInput) return;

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

    // Tool shortcuts (single character)
    if (ev.key === 'v' || ev.key === 'V') { setTool('pick'); return; }
    if (ev.key === 's' || ev.key === 'S') { setTool('rect'); return; }
    if (ev.key === 'w' || ev.key === 'W') { setTool('wand'); return; }
    if (ev.key === 'm' || ev.key === 'M') { setTool('move'); return; }
    if (ev.key === 'e' || ev.key === 'E') { setTool('erase'); return; }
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
      if (ev.button === 1 || (ev.button === 0 && app.spaceDown)) {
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
      if (panning && (ev.button === 1 || ev.button === 0)) panning = false;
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
