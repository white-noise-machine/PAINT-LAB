/* app.js — bootstrap, current doc ref, history, orchestration */
'use strict';

(function () {

  var App = {
    history: new Doc.History(),
    live: null,            // current doc (may be in-flight during drag, not committed)
    viewport: new Render.Viewport(),
    composite: document.createElement('canvas'),
    stageEl: document.getElementById('stage'),
    viewportEl: document.getElementById('viewport'),
    hoverLayerId: null,
    flashUntil: 0,
    spaceDown: false,
    savedMark: null,       // doc identity we consider "saved" (null = never)
    saveHandle: null,      // FileSystemFileHandle for silent re-save (Ctrl+S)
    saveFormat: null,      // 'png' | 'jpg' | 'ora' — matches saveHandle
    saveName: null,        // filename last used (shown as suggestion in Save As)
    _sampleUntouched: true,
    _renderQueued: false,
    // Stage 2:
    floating: null,        // see floating.js
    transform: null,       // see resize.js
    liveSelectionRect: null, // {x,y,w,h} during an active rect drag
    _selOffsetX: 0, _selOffsetY: 0, // marching-ants follow during move
    _antsOffset: 0,
    _antsTimer: null,
    _internalClipboard: null, // { canvas, x, y }
    eraser: null
  };

  // ---------- getters/setters ----------
  App.getDoc = function () { return App.live; };
  App.setDocLive = function (doc) {
    App.live = doc;
    UI.setStatusDoc(doc);
    UI.setZoomLabel(App.viewport.zoom);
    App.refreshTitle();
  };
  App.refreshTitle = function () {
    UI.applyTitle(App.saveName, App.hasUnsavedChanges());
  };

  // Commit: push NEW doc into history as a new step.
  App.commit = function (newDoc) {
    App._sampleUntouched = false;
    App.history.push(newDoc);
    App.setDocLive(newDoc);
    LayersPanel.render(App);
    App.requestRender();
  };

  // For drag: history.top was pre-drag; the live doc is post-drag. On mouseup
  // we want pre-drag in past (to undo back to), then post-drag committed.
  App.commitDragResult = function (preDragDoc) {
    // past currently ends with preDragDoc already (or a state that led to it).
    // We just push the live doc.
    App.commit(App.live);
  };

  App.setActive = function (id) {
    if (!id) return;
    // Not an undo step. Patch top-of-history in place.
    var doc = App.history.current();
    if (doc.activeId === id) {
      App.setDocLive(doc);
      LayersPanel.render(App);
      LayersPanel.scrollActiveIntoView();
      App._flashActive();
      return;
    }
    var patched = Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: doc.layers.slice(),
      activeId: id, selection: doc.selection
    });
    App.history.past[App.history.past.length - 1] = patched;
    App.setDocLive(patched);
    LayersPanel.render(App);
    LayersPanel.scrollActiveIntoView();
    App._flashActive();
    App.requestRender();
  };

  App.setHoverLayer = function (layer /*, sx, sy, fromPanel */) {
    App.hoverLayerId = layer ? layer.id : null;
    UI.setStatusHover(layer ? layer.name : null);
    UI.setHoverLabel(null);
    // Highlight in panel
    document.querySelectorAll('.layer-row').forEach(function (row) {
      row.classList.toggle('hover', layer && row.dataset.id === layer.id);
    });
    App.requestRender();
  };

  App.setStatusPos = function (x, y) {
    var doc = App.getDoc();
    if (!doc) return;
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) {
      document.getElementById('status-pos').textContent = '';
    } else {
      UI.setStatusPos(x, y);
    }
  };

  // ---------- rendering ----------
  // Render-only override: when App.raiseLayerPreviewId is set, that layer is
  // composited last (visually on top) without touching the real layer order
  // or history. Used by Ctrl-click on the canvas to peek a layer above others.
  App.raiseLayerPreviewId = null;
  function _applyRaisePreview(doc) {
    var id = App.raiseLayerPreviewId;
    if (!id) return doc;
    var si = Doc.layerIndex(doc, id);
    if (si < 0 || si === doc.layers.length - 1) return doc;
    var layers = doc.layers.slice();
    var src = layers.splice(si, 1)[0];
    layers.push(src);
    return Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: doc.activeId, selection: doc.selection
    });
  }

  App.requestRender = function () {
    if (App._renderQueued) return;
    App._renderQueued = true;
    requestAnimationFrame(function () {
      App._renderQueued = false;
      App._renderNow();
    });
  };
  App._renderNow = function () {
    if (!App.live) return;
    // Erase preview: recomposite with a modified active-layer canvas that has
    // the in-progress stroke knocked out. Only affects the active layer, so
    // layers below show through where its pixels were erased — same semantics
    // as the committed stroke.
    if (App.eraser) {
      var activeId = App.eraser.layerId;
      var strokeMask = App.eraser.strokeMask;
      if (App.live.selection) {
        var tmp = document.createElement('canvas');
        tmp.width = strokeMask.width; tmp.height = strokeMask.height;
        var tctx = tmp.getContext('2d');
        tctx.drawImage(strokeMask, 0, 0);
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(App.live.selection, 0, 0);
        strokeMask = tmp;
      }
      var previewLayers = App.live.layers.map(function (L) {
        if (L.id !== activeId) return L;
        var patched = Doc.cloneCanvas(L.canvas);
        var pctx = patched.getContext('2d');
        pctx.globalCompositeOperation = 'destination-out';
        pctx.drawImage(strokeMask, -L.x, -L.y);
        pctx.globalCompositeOperation = 'source-over';
        return Object.freeze(Object.assign({}, L, { canvas: patched }));
      });
      var previewDoc = Doc.newDoc({
        width: App.live.width, height: App.live.height,
        layers: previewLayers, activeId: App.live.activeId, selection: App.live.selection
      });
      Render.composite(_applyRaisePreview(previewDoc), App.composite, App.floating);
    } else {
      Render.composite(_applyRaisePreview(App.live), App.composite, App.floating);
    }
    Render.drawStage(App.stageEl, App.composite, App.viewport, App.viewportEl);
    // Brush preview circle (erase tool)
    if (App._toolsApi && App._toolsApi.state.tool === 'erase' &&
        App._toolsApi.state.brushX != null) {
      _drawBrushPreview();
    }
    App._updateHoverOverlay();
    // Selection outline — hidden when the user toggles Ctrl+H ("Hide Extras"
    // in Photoshop). The selection itself stays active; only the ants are
    // suppressed. An in-progress drag rect is always shown so the user can
    // see what they're selecting.
    var mask = App.live.selection;
    if (App.liveSelectionRect) {
      // show the in-progress drag rect instead of the committed one
      var r = App.liveSelectionRect;
      var tmp = Selection.rect(App.live.width, App.live.height, r.x, r.y, r.w, r.h);
      Render.drawSelectionOutline(App.stageEl, tmp, App.viewport, App._antsOffset);
    } else if (App.floating && mask && !App.antsHidden) {
      // During a move/transform, shift the original selection mask by the
      // floating piece's displacement so the ants preserve the exact shape
      // (including holes) at its new position.
      var f = App.floating;
      var dx = f.x - f.originBBox.x;
      var dy = f.y - f.originBBox.y;
      var shifted = App._getShiftedMask(mask, dx, dy);
      Render.drawSelectionOutline(App.stageEl, shifted, App.viewport, App._antsOffset);
    } else if (mask && !App.antsHidden) {
      Render.drawSelectionOutline(App.stageEl, mask, App.viewport, App._antsOffset);
    }
    // Resize handles
    if (App.transform) Resize.draw(App, App.stageEl);
    // Selection info readout
    App._updateSelectionInfo();
  };

  // Cache: last (mask, dx, dy) → shifted canvas. Avoids rebuilding on every
  // marching-ants tick while the drag is held still.
  App._shiftedCache = { mask: null, dx: 0, dy: 0, out: null };
  App._getShiftedMask = function (mask, dx, dy) {
    var c = App._shiftedCache;
    if (c.mask === mask && c.dx === dx && c.dy === dy && c.out) return c.out;
    var out = Selection.makeMask(mask.width, mask.height);
    out.getContext('2d').drawImage(mask, dx, dy);
    App._shiftedCache = { mask: mask, dx: dx, dy: dy, out: out };
    return out;
  };

  App._updateSelectionInfo = function () {
    var el = document.getElementById('selection-info');
    if (!el) return;
    var hasSel = !!(App.live && App.live.selection && !Selection.isEmpty(App.live.selection));
    var inv = document.getElementById('btn-invert');
    var ds = document.getElementById('btn-deselect');
    if (inv) inv.disabled = !hasSel && !App.live;  // invert always works (none → all); disable only when no doc
    if (ds) ds.disabled = !hasSel;
    if (App.transform) {
      var t = App.transform;
      el.textContent = 'Resize ' + t.w + '×' + t.h + ' (Enter commit, Esc cancel)';
      return;
    }
    if (App.floating) {
      el.textContent = 'Floating at ' + App.floating.x + ',' + App.floating.y;
      return;
    }
    var m = App.live && App.live.selection;
    if (!m) { el.textContent = ''; return; }
    var bb = Selection.bbox(m);
    if (!bb) { el.textContent = ''; return; }
    el.textContent = 'Sel ' + bb.w + '×' + bb.h + ' @ ' + bb.x + ',' + bb.y;
  };

  // Marching-ants timer
  function _startAnts() {
    if (App._antsTimer) return;
    App._antsTimer = setInterval(function () {
      if (!App.live || !App.live.selection && !App.liveSelectionRect) return;
      App._antsOffset = (App._antsOffset + 1) % 8;
      App.requestRender();
    }, 80);
  }
  _startAnts();

  App.setLiveSelectionRect = function (r) {
    App.liveSelectionRect = r;
  };
  App.setLiveSelectionOffset = function (dx, dy) {
    App._selOffsetX = dx; App._selOffsetY = dy;
  };

  // Commit a new selection mask (an undo step).
  App.commitSelection = function (mask) {
    var doc = App.getDoc();
    var newDoc = Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: doc.layers.slice(),
      activeId: doc.activeId,
      selection: mask
    });
    App.commit(newDoc);
  };

  // Hover overlays removed — layer under cursor is identified via the status
  // bar and right-click menu. The click flash remains to confirm which layer
  // became active.
  App._updateHoverOverlay = function () {
    var overlay = document.getElementById('flash-overlay');
    if (!overlay) return;
    var doc = App.live;
    if (doc && doc.activeId && App.flashUntil > performance.now()) {
      var L = Doc.findLayer(doc, doc.activeId);
      if (L) {
        var b = HitTest.visibleBBox(L);
        if (b) { _drawOverlay(overlay, b); return; }
      }
    }
    overlay.style.display = 'none';
  };
  function _drawBrushPreview() {
    var bx = App._toolsApi.state.brushX, by = App._toolsApi.state.brushY;
    var sizeEl = document.getElementById('erase-size');
    var size = sizeEl ? (parseInt(sizeEl.value, 10) || 20) : 20;
    var r = size / 2;
    var p = App.viewport.docToScreen(bx, by);
    var ctx = App.stageEl.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#fff';
    ctx.beginPath(); ctx.arc(p.x, p.y, r * App.viewport.zoom, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#000';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.arc(p.x, p.y, r * App.viewport.zoom, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  function _drawOverlay(el, bb) {
    var p1 = App.viewport.docToScreen(bb.x, bb.y);
    el.style.display = 'block';
    el.style.left = p1.x + 'px';
    el.style.top = p1.y + 'px';
    el.style.width = (bb.w * App.viewport.zoom) + 'px';
    el.style.height = (bb.h * App.viewport.zoom) + 'px';
  }

  App._flashActive = function () {
    App.flashUntil = performance.now() + 350;
    var overlay = document.getElementById('flash-overlay');
    overlay.classList.remove('flash');
    // reflow to restart animation
    void overlay.offsetWidth;
    overlay.classList.add('flash');
    App.requestRender();
    setTimeout(function () { App.requestRender(); }, 360);
  };

  // ---------- history ----------
  App.undo = function () {
    var d = App.history.undo();
    if (d) { App.setDocLive(d); LayersPanel.render(App); App.requestRender(); }
  };
  App.redo = function () {
    var d = App.history.redo();
    if (d) { App.setDocLive(d); LayersPanel.render(App); App.requestRender(); }
  };

  // ---------- layer ops ----------
  App.nudgeActive = function (dx, dy) {
    var doc = App.getDoc();
    var L = Doc.findLayer(doc, doc.activeId);
    if (!L || L.locked) return;
    var newDoc = Doc.replaceLayer(doc, L.id, { x: L.x + dx, y: L.y + dy });
    App.commit(newDoc);
  };

  // Move a layer to the very top of the stack (end of the layers array =
  // highest z). One undo step. No-op if it's already on top.
  App.moveLayerToTop = function (id) {
    var doc = App.getDoc();
    var si = Doc.layerIndex(doc, id);
    if (si < 0 || si === doc.layers.length - 1) return;
    var layers = doc.layers.slice();
    var src = layers.splice(si, 1)[0];
    layers.push(src);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: doc.activeId, selection: doc.selection
    }));
  };

  App.reorderLayer = function (srcId, targetId, where) {
    var doc = App.getDoc();
    var layers = doc.layers.slice();
    var si = Doc.layerIndex(doc, srcId);
    var ti = Doc.layerIndex(doc, targetId);
    if (si < 0 || ti < 0 || si === ti) return;
    var src = layers.splice(si, 1)[0];
    ti = Doc.layerIndex({ layers: layers }, targetId);
    // panel displays top-first, so "above" means higher z = higher index
    var insertAt = (where === 'above') ? ti + 1 : ti;
    layers.splice(insertAt, 0, src);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: doc.activeId, selection: doc.selection
    }));
  };

  App.addLayer = function () {
    var doc = App.getDoc();
    var c = Doc.makeCanvas(doc.width, doc.height);
    var L = Doc.newLayer({ name: 'Layer ' + (doc.layers.length + 1), canvas: c });
    var layers = doc.layers.slice(); layers.push(L);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: L.id, selection: doc.selection
    }));
  };
  App.duplicateLayer = function () {
    var doc = App.getDoc();
    var L = Doc.findLayer(doc, doc.activeId);
    if (!L) return;
    var dup = Doc.newLayer({
      name: L.name + ' copy',
      canvas: Doc.cloneCanvas(L.canvas),
      x: L.x, y: L.y, opacity: L.opacity, visible: L.visible, blend: L.blend
    });
    var idx = Doc.layerIndex(doc, L.id);
    var layers = doc.layers.slice();
    layers.splice(idx + 1, 0, dup);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: dup.id, selection: doc.selection
    }));
  };
  App.deleteLayer = function () {
    var doc = App.getDoc();
    if (doc.layers.length <= 1) return;
    var idx = Doc.layerIndex(doc, doc.activeId);
    if (idx < 0) return;
    var layers = doc.layers.slice();
    layers.splice(idx, 1);
    var newActive = (layers[idx] || layers[idx - 1] || layers[0]).id;
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: newActive, selection: doc.selection
    }));
  };
  App.mergeDown = function () {
    var doc = App.getDoc();
    var idx = Doc.layerIndex(doc, doc.activeId);
    if (idx <= 0) return;
    var top = doc.layers[idx];
    var bot = doc.layers[idx - 1];
    // Compose top onto a copy of bot. Result layer shares bot's offset but
    // expands canvas if needed.
    // Simplest, correct approach: build result canvas at the union bbox.
    var bx1 = bot.x, by1 = bot.y, bx2 = bot.x + bot.canvas.width, by2 = bot.y + bot.canvas.height;
    var tx1 = top.x, ty1 = top.y, tx2 = top.x + top.canvas.width, ty2 = top.y + top.canvas.height;
    var ux1 = Math.min(bx1, tx1), uy1 = Math.min(by1, ty1);
    var ux2 = Math.max(bx2, tx2), uy2 = Math.max(by2, ty2);
    var merged = Doc.makeCanvas(ux2 - ux1, uy2 - uy1);
    var ctx = merged.getContext('2d');
    ctx.globalAlpha = bot.opacity;
    ctx.globalCompositeOperation = bot.blend || 'source-over';
    ctx.drawImage(bot.canvas, bot.x - ux1, bot.y - uy1);
    ctx.globalAlpha = top.opacity;
    ctx.globalCompositeOperation = top.blend || 'source-over';
    ctx.drawImage(top.canvas, top.x - ux1, top.y - uy1);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    var newL = Doc.newLayer({
      name: bot.name, canvas: merged, x: ux1, y: uy1,
      visible: bot.visible, locked: bot.locked, opacity: 1, blend: 'source-over'
    });
    var layers = doc.layers.slice();
    layers.splice(idx - 1, 2, newL);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: newL.id, selection: doc.selection
    }));
  };

  // ---------- context menu ----------
  App.openLayerContextMenu = function (sx, sy, layers) {
    var menu = document.getElementById('context-menu');
    menu.innerHTML = '';
    if (!layers.length) {
      var li = document.createElement('li');
      li.textContent = '(no layers here)';
      li.style.color = '#888';
      menu.appendChild(li);
    } else {
      layers.forEach(function (L) {
        var li = document.createElement('li');
        var t = document.createElement('div'); t.className = 'thumb';
        var tc = document.createElement('canvas'); tc.width = 28; tc.height = 20;
        var ctx = tc.getContext('2d');
        var r = Math.min(28 / L.canvas.width, 20 / L.canvas.height);
        var dw = L.canvas.width * r, dh = L.canvas.height * r;
        ctx.drawImage(L.canvas, (28 - dw) / 2, (20 - dh) / 2, dw, dh);
        t.appendChild(tc);
        var nm = document.createElement('div'); nm.textContent = L.name;
        li.appendChild(t); li.appendChild(nm);
        li.addEventListener('mouseenter', function () { App.setHoverLayer(L, 0, 0, true); });
        li.addEventListener('mouseleave', function () { App.setHoverLayer(null, 0, 0); });
        li.addEventListener('click', function () {
          App.setActive(L.id);
          hideMenu();
        });
        menu.appendChild(li);
      });
    }
    menu.style.left = sx + 'px';
    menu.style.top = sy + 'px';
    menu.classList.remove('hidden');
    function hideMenu() { menu.classList.add('hidden'); window.removeEventListener('mousedown', outside, true); }
    function outside(ev) { if (!menu.contains(ev.target)) hideMenu(); }
    setTimeout(function () { window.addEventListener('mousedown', outside, true); }, 0);
  };

  // ---------- unsaved changes ----------
  App.hasUnsavedChanges = function () {
    if (App._sampleUntouched) return false;
    return App.history.current() !== App.savedMark;
  };
  App.markSaved = function () { App.savedMark = App.history.current(); };

  // ---------- open / paste ----------
  App.replaceDoc = function (doc, options) {
    options = options || {};
    if (App.hasUnsavedChanges() && !options.force) {
      if (!confirm('Replace current document? Unsaved changes will be lost.')) return false;
    }
    App.history = new Doc.History();
    App.history.push(doc);
    App.savedMark = options.markSaved ? doc : null;
    App._sampleUntouched = false;
    App.saveHandle = null;
    App.saveFormat = options.saveFormat || null;
    App.saveName = options.saveName || null;
    UI.applyTitle(App.saveName);
    App.setDocLive(doc);
    LayersPanel.render(App);
    App._fitView();
    App.requestRender();
    return true;
  };

  App.addLayerFromCanvas = function (canvas, name, x, y) {
    var doc = App.getDoc();
    var L = Doc.newLayer({ name: name || 'Pasted', canvas: canvas, x: x || 0, y: y || 0 });
    var layers = doc.layers.slice(); layers.push(L);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: L.id, selection: doc.selection
    }));
  };

  App._fitView = function () {
    var r = App.viewportEl.getBoundingClientRect();
    App.viewport.fit(App.getDoc(), r.width, r.height);
    UI.setZoomLabel(App.viewport.zoom);
  };

  // ---------- menu wiring ----------
  function wireMenus() {
    document.querySelectorAll('[data-cmd]').forEach(function (btn) {
      var cmd = btn.dataset.cmd;
      btn.addEventListener('click', function () {
        if (btn.classList.contains('disabled')) return;
        runCmd(cmd);
        _closeAllDropdowns();
      });
    });
    document.querySelectorAll('[data-menu]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var key = btn.dataset.menu;
        var dd = document.querySelector('[data-dropdown="' + key + '"]');
        var wasOpen = !dd.classList.contains('hidden');
        _closeAllDropdowns();
        if (!wasOpen) {
          dd.classList.remove('hidden');
          btn.parentElement.classList.add('open');
        }
      });
    });
    document.addEventListener('mousedown', function (e) {
      if (!e.target.closest('.menu-item')) _closeAllDropdowns();
    });
    document.querySelectorAll('[data-tool]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        App._toolsApi.setTool(btn.dataset.tool);
        _updateToolOptions();
        btn.blur();
      });
    });

    document.getElementById('opacity-slider').addEventListener('input', function () {
      // live update without committing each step
      var doc = App.getDoc();
      var L = Doc.findLayer(doc, doc.activeId);
      if (!L) return;
      var v = this.value / 100;
      var updated = Doc.replaceLayer(doc, L.id, { opacity: v });
      App.setDocLive(updated);
      App.requestRender();
    });
    var opBaseline = null;
    document.getElementById('opacity-slider').addEventListener('pointerdown', function () {
      opBaseline = App.history.current();
    });
    document.getElementById('opacity-slider').addEventListener('change', function () {
      // commit against baseline
      if (!opBaseline) return;
      // Replace history top with baseline first if needed, then push live
      App.history.past[App.history.past.length - 1] = opBaseline;
      App.commit(App.live);
      opBaseline = null;
    });

    // Grow/Shrink selection — slider + number input, live preview. One undo
    // step per interaction (baseline captured on pointerdown, committed on
    // pointerup/change). Px vs % is controlled by #grow-unit.
    (function wireGrowSelection() {
      var slider = document.getElementById('grow-slider');
      var num = document.getElementById('grow-amount');
      var unit = document.getElementById('grow-unit');
      var applyBtn = document.getElementById('btn-grow-apply');
      var sourceMask = null;   // mask to grow from (snapshot at interaction start)
      var baseline = null;     // history baseline for one-step commit

      function amountInPx() {
        var v = parseFloat(num.value) || 0;
        if (unit.value === 'px') return Math.round(v);
        var doc = App.getDoc();
        if (!doc || !doc.selection) return 0;
        var bb = Selection.bbox(doc.selection);
        if (!bb) return 0;
        var ref = Math.min(bb.w, bb.h);
        return Math.round(ref * v / 100);
      }
      function previewFromSource(n) {
        if (!sourceMask) return;
        var doc = App.getDoc();
        if (!doc) return;
        var grown = Selection.grow(sourceMask, n);
        var updated = Doc.newDoc({
          width: doc.width, height: doc.height,
          layers: doc.layers.slice(),
          activeId: doc.activeId,
          selection: grown
        });
        App.setDocLive(updated);
        App.requestRender();
      }
      function beginInteraction() {
        var doc = App.getDoc();
        if (!doc || !doc.selection) return false;
        sourceMask = Selection.cloneMask(doc.selection);
        baseline = App.history.current();
        return true;
      }
      function endInteraction() {
        if (!baseline) { sourceMask = null; return; }
        var n = amountInPx();
        if (n === 0) {
          // No change — restore live to baseline and drop it.
          App.setDocLive(baseline);
          App.requestRender();
          baseline = null; sourceMask = null;
          return;
        }
        // Replace history top with baseline, then push live as one step.
        if (App.history.past.length) {
          App.history.past[App.history.past.length - 1] = baseline;
        }
        App.commit(App.live);
        baseline = null; sourceMask = null;
        slider.value = '0';
        num.value = '0';
      }

      // Slider → live preview.
      slider.addEventListener('pointerdown', function () {
        if (!beginInteraction()) return;
        num.value = slider.value; // sync
      });
      slider.addEventListener('input', function () {
        if (!sourceMask) return;
        num.value = slider.value;
        previewFromSource(amountInPx());
      });
      slider.addEventListener('change', function () { endInteraction(); });

      // Number input → live preview as the user types/arrows, commit on blur
      // or Enter. Arrow keys natively step by 1 (or by step=1).
      num.addEventListener('focus', function () {
        if (!sourceMask) beginInteraction();
      });
      num.addEventListener('input', function () {
        if (!sourceMask) return;
        // keep slider in sync when the number is within its range
        var v = parseFloat(num.value);
        if (!isNaN(v)) {
          var clamped = Math.max(-100, Math.min(100, v));
          slider.value = String(clamped);
        }
        previewFromSource(amountInPx());
      });
      num.addEventListener('change', function () { endInteraction(); });
      num.addEventListener('blur', function () { endInteraction(); });
      num.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { num.blur(); }
      });
      // Unit change: reinterpret the same number against the new unit.
      unit.addEventListener('change', function () {
        if (sourceMask) previewFromSource(amountInPx());
      });
      // Apply button is a safety net — same as committing.
      applyBtn.addEventListener('click', function () {
        if (!sourceMask) {
          if (!beginInteraction()) return;
          previewFromSource(amountInPx());
        }
        endInteraction();
      });
    })();

    document.getElementById('blend-select').addEventListener('change', function () {
      var doc = App.getDoc();
      var L = Doc.findLayer(doc, doc.activeId);
      if (!L) return;
      App.commit(Doc.replaceLayer(doc, L.id, { blend: this.value }));
    });

    // drag + drop onto viewport
    ['dragenter', 'dragover'].forEach(function (ev) {
      App.viewportEl.addEventListener(ev, function (e) { e.preventDefault(); });
    });
    App.viewportEl.addEventListener('drop', function (e) {
      e.preventDefault();
      var files = Array.from(e.dataTransfer.files || []);
      if (!files.length) return;
      handleFiles(files, /*asNewDoc*/ !App.getDoc());
    });

    // Paste
    window.addEventListener('paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image/') === 0) {
          var blob = items[i].getAsFile();
          FileIO.loadImageFromBlob(blob).then(function (img) {
            var canvas = FileIO.imageToCanvas(img);
            if (!App.getDoc()) {
              App.replaceDoc(Doc.newDoc({
                width: canvas.width, height: canvas.height,
                layers: [Doc.newLayer({ name: 'Pasted', canvas: canvas })]
              }), { force: true });
              return;
            }
            var doc = App.getDoc();
            if (canvas.width > doc.width || canvas.height > doc.height) {
              if (confirm('Pasted image is larger than canvas. Expand canvas to fit?')) {
                var W = Math.max(doc.width, canvas.width);
                var H = Math.max(doc.height, canvas.height);
                var newL = Doc.newLayer({ name: 'Pasted', canvas: canvas });
                var layers = doc.layers.slice();
                var activeIdx = _findIdx(layers, doc.activeId);
                var insertAt = activeIdx < 0 ? layers.length : activeIdx + 1;
                layers.splice(insertAt, 0, newL);
                App.commit(Doc.newDoc({
                  width: W, height: H,
                  layers: layers,
                  activeId: newL.id, selection: doc.selection
                }));
                LayersPanel.beginRename(newL.id);
                return;
              }
            }
            App.pasteCanvas(canvas);
          });
          e.preventDefault();
          return;
        }
      }
    });

    // Status-bar zoom slider + magnifier buttons
    (function wireZoomSlider() {
      var sl = document.getElementById('status-zoom-slider');
      var zin = document.getElementById('status-zoom-in');
      var zout = document.getElementById('status-zoom-out');
      function applyZoom(nz) {
        var vp = App.viewport;
        var r = App.viewportEl.getBoundingClientRect();
        // Zoom around the viewport center so the slider stays predictable.
        vp.zoomAt(nz / vp.zoom, r.width / 2, r.height / 2);
        UI.setZoomLabel(vp.zoom);
        App.requestRender();
      }
      sl.addEventListener('input', function () {
        applyZoom(UI.sliderToZoom(parseFloat(sl.value)));
      });
      zout.addEventListener('click', function () { applyZoom(App.viewport.zoom / 1.25); });
      zin.addEventListener('click', function () { applyZoom(App.viewport.zoom * 1.25); });
    })();

    // Live labels for erase sliders
    ['erase-hardness', 'erase-opacity', 'bucket-opacity'].forEach(function (id) {
      var inp = document.getElementById(id);
      var lbl = document.getElementById(id + '-val');
      if (inp && lbl) {
        inp.addEventListener('input', function () { lbl.textContent = inp.value; });
      }
    });

    function _updateToolOptions() {
      var cur = App._toolsApi && App._toolsApi.state.tool;
      document.querySelectorAll('#tool-options .opt-group').forEach(function (g) {
        var f = g.dataset.for;
        g.hidden = !(f === 'any' || f === cur);
      });
    }
    App._updateToolOptions = _updateToolOptions;

    // Hidden file input
    var fi = document.getElementById('file-input');
    fi.addEventListener('change', function () {
      var files = Array.from(fi.files || []);
      fi.value = '';
      if (!files.length) return;
      handleFiles(files, /*asNewDoc*/ !App.getDoc() || (files.length === 1));
    });
  }

  function handleFiles(files, asNewDoc) {
    // Rules: dropping on an open doc adds layers. If no doc open, first file
    // becomes the doc (its image dimensions), rest become added layers.
    var chain = Promise.resolve();
    files.forEach(function (file, idx) {
      chain = chain.then(function () {
        return FileIO.openFile(file).then(function (r) {
          if (r.kind === 'doc') {
            App.replaceDoc(r.doc, { markSaved: true, saveName: file.name, saveFormat: 'ora' });
            return;
          }
          // image
          if (!App.getDoc()) {
            App.replaceDoc(Doc.newDoc({
              width: r.canvas.width, height: r.canvas.height,
              layers: [r.layer]
            }), { force: true, saveName: file.name });
          } else {
            App.addLayerFromCanvas(r.canvas, r.layer.name);
          }
        });
      });
    });
    chain.catch(function (err) { alert('Open failed: ' + err.message); });
  }

  function runCmd(cmd) {
    switch (cmd) {
      case 'new': openNewImageDialog(); break;
      case 'todo': Todo.toggle(); break;
      case 'open': document.getElementById('file-input').click(); break;
      case 'paste-sample':
        if (App.hasUnsavedChanges() && !confirm('Replace current document with sample?')) return;
        App.replaceDoc(buildSampleDoc(), { force: true });
        App._sampleUntouched = true; break;
      case 'export-png': saveAs('png'); break;
      case 'export-jpg': saveAs('jpg'); break;
      case 'save-ora':   saveAs('ora'); break;
      case 'save':       quickSave(); break;
      case 'save-as':    saveAs(App.saveFormat || 'ora'); break;
      case 'snapshot':   manualSnapshot(); break;
      case 'snapshots':  openSnapshotsDialog(); break;
      case 'undo': App.undo(); break;
      case 'redo': App.redo(); break;
      case 'zoom-fit': App._fitView(); App.requestRender(); break;
      case 'zoom-100':
        var r = App.viewportEl.getBoundingClientRect();
        App.viewport.setZoom100(App.getDoc(), r.width, r.height);
        UI.setZoomLabel(App.viewport.zoom);
        App.requestRender();
        break;
      case 'layer-add': App.addLayer(); break;
      case 'layer-dup': App.duplicateLayer(); break;
      case 'layer-del': App.deleteLayer(); break;
      case 'layer-merge': App.mergeDown(); break;
      case 'transform': App.beginTransformFromSelection(); break;
      case 'crop': App.cropToSelection(); break;
      case 'invert': {
        var d = App.getDoc();
        App.commitSelection(Selection.invert(d.selection, d.width, d.height));
        break;
      }
      case 'deselect': App.commitSelection(null); break;
      case 'select-opaque': {
        var m = (App._toolsApi && App._toolsApi.getSelMode) ? App._toolsApi.getSelMode(null) : 'replace';
        App.selectOpaque(m);
        break;
      }
      case 'paste-new-layer': pasteFromClipboardAsNewLayer(); break;
      case 'paste': pasteFromClipboardIntoActive(); break;
      case 'cut': App.cutSelection(); break;
      case 'cut-to-new-layer': App.cutSelectionToNewLayer(); break;
      case 'copy-to-new-layer': App.copySelectionToNewLayer(); break;
      case 'copy': App.copySelection(); break;
      case 'copy-merged': App.copyMerged(); break;
      case 'feather': {
        var doc = App.getDoc();
        if (!doc.selection) break;
        var r = parseInt(document.getElementById('feather-radius').value, 10) || 0;
        if (r <= 0) break;
        App.commitSelection(Selection.feather(doc.selection, r));
        break;
      }
    }
  }

  // ---------- save / save-as ----------
  function _defaultName(fmt) {
    return 'image.' + fmt;
  }
  function quickSave() {
    var doc = App.getDoc();
    if (!doc) return;
    if (!App.saveHandle || !App.saveFormat) { saveAs(App.saveFormat || 'ora'); return; }
    var fmt = App.saveFormat;
    var handle = App.saveHandle;
    FileIO.buildBlob(fmt, doc)
      .then(function (blob) { return FileIO.writeToHandle(blob, handle); })
      .then(function () {
        App.markSaved();
        App.refreshTitle();
        UI.flashToast('Saved ' + (App.saveName || _defaultName(fmt)));
      })
      .catch(function (err) {
        console.error('save failed', err);
        UI.flashToast('Save failed — previous file preserved');
        alert('Save failed:\n\n' + (err && err.message ? err.message : err) +
              '\n\nYour previous file on disk has NOT been overwritten. ' +
              'Use Save As… to write a fresh copy.');
      });
  }
  function saveAs(fmt) {
    var doc = App.getDoc();
    if (!doc) return;
    // Only .ora is a true "working file" save that binds future Ctrl+S to the
    // chosen handle. PNG/JPG are one-off exports: they write the flattened
    // image to the picked file, but do NOT change App.saveHandle / saveName /
    // saveFormat and do NOT mark the doc as saved. So a mid-session PNG export
    // can't silently swap your working file out from under you.
    var isExport = (fmt !== 'ora');
    var name = App.saveName && _matchExt(App.saveName, fmt)
      ? App.saveName
      : _defaultName(fmt);
    // Pick the destination FIRST (user-activation is fresh), THEN build the
    // blob. Otherwise multi-step async blob generation (OpenRaster) expires
    // the activation and the picker gets skipped, dumping the file into the
    // default Downloads folder via <a download>.
    FileIO.pickSaveHandle(fmt, name).then(function (handle) {
      if (!handle) {
        // Picker unavailable or user cancelled. If unavailable, fall back to
        // <a download>. If cancelled (also returns null) we can't distinguish
        // cleanly — check by API presence.
        if (!window.showSaveFilePicker) {
          return FileIO.buildBlob(fmt, doc).then(function (blob) {
            FileIO.legacyDownload(blob, name);
            if (!isExport) {
              App.saveFormat = fmt;
              App.saveName = name;
              App.markSaved();
              App.refreshTitle();
            }
            UI.flashToast((isExport ? 'Exported ' : 'Downloaded ') + name);
          });
        }
        return null; // user cancelled
      }
      return FileIO.buildBlob(fmt, doc).then(function (blob) {
        return FileIO.writeToHandle(blob, handle).then(function () {
          if (!isExport) {
            App.saveHandle = handle;
            App.saveFormat = fmt;
            App.saveName = handle.name || name;
            App.markSaved();
            App.refreshTitle();
          }
          UI.flashToast((isExport ? 'Exported ' : 'Saved ') + (handle.name || name));
        });
      });
    }).catch(function (err) {
      console.warn('save-as failed', err);
      UI.flashToast('Save failed');
    });
  }
  function _matchExt(name, fmt) {
    name = name.toLowerCase();
    if (fmt === 'png') return name.endsWith('.png');
    if (fmt === 'jpg') return name.endsWith('.jpg') || name.endsWith('.jpeg');
    if (fmt === 'ora') return name.endsWith('.ora');
    return false;
  }

  // ---------- autosave snapshots (manual + onclose) ----------
  function manualSnapshot(label) {
    var doc = App.getDoc();
    if (!doc) { UI.flashToast('Nothing to snapshot'); return; }
    Autosave.snapshot(doc, label || 'manual').then(function () {
      UI.flashToast('Snapshot saved');
    }).catch(function (err) {
      console.warn('snapshot failed', err);
      UI.flashToast('Snapshot failed');
    });
  }

  // Synchronous-looking snapshot used during beforeunload. IndexedDB writes
  // are async; the browser gives us a small window to finish during unload.
  // Best-effort — may not always complete on a hard crash.
  function unloadSnapshot() {
    var doc = App.getDoc();
    if (!doc) return;
    if (!App.hasUnsavedChanges()) return; // nothing new since last on-disk save
    try { Autosave.snapshot(doc, 'onclose'); } catch (e) { /* best effort */ }
  }

  function _fmtTime(ms) {
    var d = new Date(ms);
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function openSnapshotsDialog() {
    Autosave.list().then(function (items) {
      var overlay = document.createElement('div');
      overlay.className = 'modal';
      var card = document.createElement('div');
      card.className = 'modal-card';
      card.style.minWidth = '420px';
      var head = document.createElement('div');
      head.className = 'modal-head';
      head.textContent = 'Snapshots (newest first, max ' + Autosave.MAX_SNAPSHOTS + ')';
      var body = document.createElement('div');
      body.className = 'modal-body';
      if (!items.length) {
        var empty = document.createElement('div');
        empty.textContent = 'No snapshots yet. Use Snapshot (Ctrl+Alt+S) to take one.';
        body.appendChild(empty);
      } else {
        items.forEach(function (it) {
          var row = document.createElement('div');
          row.className = 'row';
          row.style.justifyContent = 'space-between';
          var info = document.createElement('span');
          info.textContent = _fmtTime(it.savedAt) + ' · ' + it.width + '×' + it.height +
            ' · ' + it.layerCount + ' layer' + (it.layerCount === 1 ? '' : 's') +
            ' · ' + it.label;
          var actions = document.createElement('span');
          var restore = document.createElement('button');
          restore.className = 'opt-btn primary';
          restore.textContent = 'Restore';
          restore.addEventListener('click', function () {
            if (App.hasUnsavedChanges() && !confirm('Discard current unsaved work and restore this snapshot?')) return;
            Autosave.load(it.id).then(function (doc) {
              App.replaceDoc(doc, { force: true });
              App._fitView();
              if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
              UI.flashToast('Snapshot restored');
            }).catch(function (err) {
              alert('Restore failed: ' + err.message);
            });
          });
          var del = document.createElement('button');
          del.className = 'opt-btn';
          del.textContent = 'Delete';
          del.style.marginLeft = '6px';
          del.addEventListener('click', function () {
            if (!confirm('Delete this snapshot?')) return;
            Autosave.remove(it.id).then(function () {
              if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
              openSnapshotsDialog();
            });
          });
          actions.appendChild(restore); actions.appendChild(del);
          row.appendChild(info); row.appendChild(actions);
          body.appendChild(row);
        });
      }
      var foot = document.createElement('div');
      foot.className = 'modal-foot';
      var close = document.createElement('button');
      close.className = 'opt-btn';
      close.textContent = 'Close';
      close.addEventListener('click', function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); });
      foot.appendChild(close);
      card.appendChild(head); card.appendChild(body); card.appendChild(foot);
      overlay.appendChild(card);
      document.body.appendChild(overlay);
    }).catch(function (err) {
      alert('Could not list snapshots: ' + err.message);
    });
  }

  App._manualSnapshot = manualSnapshot;
  App._unloadSnapshot = unloadSnapshot;
  App._openSnapshotsDialog = openSnapshotsDialog;

  function _closeAllDropdowns() {
    document.querySelectorAll('.dropdown').forEach(function (d) { d.classList.add('hidden'); });
    document.querySelectorAll('.menu-item.open').forEach(function (m) { m.classList.remove('open'); });
  }

  // ---------- paste placement ----------
  // If a selection exists, center the pasted canvas on the selection bbox
  // and clip it through the selection mask. Returns { canvas, x, y } in doc
  // space. If no selection, returns null and caller uses its own default
  // position.
  function _pasteWithSelection(doc, canvas) {
    if (!doc.selection) return null;
    var bb = Selection.bbox(doc.selection);
    if (!bb) return null;
    var cx = bb.x + bb.w / 2;
    var cy = bb.y + bb.h / 2;
    var atX = Math.round(cx - canvas.width / 2);
    var atY = Math.round(cy - canvas.height / 2);
    // Clip: draw paste, then mask through the selection (intersected with
    // the paste rect), using destination-in.
    var clipped = Doc.makeCanvas(canvas.width, canvas.height);
    var ctx = clipped.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(doc.selection, -atX, -atY);
    ctx.globalCompositeOperation = 'source-over';
    return { canvas: clipped, x: atX, y: atY };
  }

  // ---------- paste into new layer ----------
  // Inserts the new layer directly ABOVE the currently active layer
  // (immediately on top of it in the layer list). If a selection is active,
  // the paste is centered on the selection and clipped to its shape.
  App.pasteCanvasAsNewLayer = function (canvas, name) {
    var doc = App.getDoc();
    if (!doc) {
      App.replaceDoc(Doc.newDoc({
        width: canvas.width, height: canvas.height,
        layers: [Doc.newLayer({ name: name || 'Pasted', canvas: canvas })]
      }), { force: true });
      return;
    }
    var placed = _pasteWithSelection(doc, canvas);
    var layerCanvas, atX, atY;
    if (placed) {
      layerCanvas = placed.canvas; atX = placed.x; atY = placed.y;
    } else {
      layerCanvas = canvas;
      atX = Math.round((doc.width - canvas.width) / 2);
      atY = Math.round((doc.height - canvas.height) / 2);
    }
    var L = Doc.newLayer({ name: name || 'Pasted', canvas: layerCanvas, x: atX, y: atY });
    var layers = doc.layers.slice();
    var activeIdx = _findIdx(layers, doc.activeId);
    var insertAt = activeIdx < 0 ? layers.length : activeIdx + 1;
    layers.splice(insertAt, 0, L);
    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: L.id, selection: doc.selection
    }));
    LayersPanel.beginRename(L.id);
  };
  function _findIdx(layers, id) {
    for (var i = 0; i < layers.length; i++) if (layers[i].id === id) return i;
    return -1;
  }

  function pasteFromClipboardAsNewLayer() {
    pasteFromClipboard(function (canvas) { App.pasteCanvasAsNewLayer(canvas); });
  }
  function pasteFromClipboardIntoActive() {
    pasteFromClipboard(function (canvas) { App.pasteCanvas(canvas); });
  }
  function pasteFromClipboard(handler) {
    if (!navigator.clipboard || !navigator.clipboard.read) {
      alert('Clipboard read not supported. Press Ctrl+V to paste.');
      return;
    }
    navigator.clipboard.read().then(function (items) {
      for (var i = 0; i < items.length; i++) {
        var types = items[i].types || [];
        for (var j = 0; j < types.length; j++) {
          if (types[j].indexOf('image/') === 0) {
            return items[i].getType(types[j]).then(function (blob) {
              return FileIO.loadImageFromBlob(blob).then(function (img) {
                handler(FileIO.imageToCanvas(img));
              });
            });
          }
        }
      }
      alert('No image on the clipboard.');
    }).catch(function (err) {
      alert('Clipboard read failed: ' + err.message);
    });
  }

  // ---------- new image dialog ----------
  var SWATCHES = [
    'transparent',
    '#ffffff', '#000000', '#808080',
    '#ff3b30', '#ff9500', '#ffcc00',
    '#34c759', '#00c7be', '#007aff',
    '#5856d6', '#af52de', '#ff2d55'
  ];
  var _newDialogState = { bg: '#ffffff' };

  function openNewImageDialog() {
    var dlg = document.getElementById('new-image-dialog');
    var sw = document.getElementById('new-swatches');
    if (!sw.childElementCount) {
      SWATCHES.forEach(function (c) {
        var b = document.createElement('button');
        b.className = 'swatch' + (c === 'transparent' ? ' transparent' : '');
        if (c !== 'transparent') b.style.background = c;
        b.dataset.color = c;
        b.addEventListener('click', function () { _selectBg(c); });
        sw.appendChild(b);
      });
      document.getElementById('new-custom').addEventListener('input', function () {
        _selectBg(this.value);
      });
      document.getElementById('new-transparent').addEventListener('change', function () {
        if (this.checked) _selectBg('transparent');
      });
      document.getElementById('new-cancel').addEventListener('click', closeNewImageDialog);
      document.getElementById('new-create').addEventListener('click', createNewImage);
      dlg.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); closeNewImageDialog(); }
        else if (e.key === 'Enter') { e.preventDefault(); createNewImage(); }
      });
    }
    _selectBg(_newDialogState.bg);
    dlg.classList.remove('hidden');
    document.getElementById('new-w').focus();
    document.getElementById('new-w').select();
  }
  function _selectBg(color) {
    _newDialogState.bg = color;
    document.querySelectorAll('#new-swatches .swatch').forEach(function (b) {
      b.classList.toggle('selected', b.dataset.color === color);
    });
    document.getElementById('new-transparent').checked = (color === 'transparent');
    if (color !== 'transparent' && /^#[0-9a-f]{6}$/i.test(color)) {
      document.getElementById('new-custom').value = color;
    }
  }
  function closeNewImageDialog() {
    document.getElementById('new-image-dialog').classList.add('hidden');
  }
  function createNewImage() {
    var w = parseInt(document.getElementById('new-w').value, 10);
    var h = parseInt(document.getElementById('new-h').value, 10);
    if (!(w > 0) || !(h > 0) || w > 16384 || h > 16384) {
      alert('Width and height must be between 1 and 16384.');
      return;
    }
    if (App.hasUnsavedChanges() &&
        !confirm('Create new image? Unsaved changes will be lost.')) return;
    var bg = _newDialogState.bg;
    var c = Doc.makeCanvas(w, h);
    if (bg !== 'transparent') {
      var ctx = c.getContext('2d');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    }
    var doc = Doc.newDoc({
      width: w, height: h,
      layers: [Doc.newLayer({ name: 'Background', canvas: c })]
    });
    App.replaceDoc(doc, { force: true });
    App._sampleUntouched = false;
    closeNewImageDialog();
  }

  // ---------- select opaque pixels of a layer ----------
  // Build a selection mask from a layer's alpha channel. Layers often sit at
  // an offset (layer.x/y) and have a canvas smaller than the doc — this
  // handles that.  mode: 'replace' (default) | 'add' | 'subtract' | 'intersect'
  App.selectOpaque = function (mode, layerId) {
    var doc = App.getDoc();
    var L = Doc.findLayer(doc, layerId || doc.activeId);
    if (!L) return;
    var region = Selection.makeMask(doc.width, doc.height);
    region.getContext('2d').drawImage(L.canvas, L.x, L.y);
    // Values >= 128 are "in"; normalize() inside combine takes care of the
    // threshold. Here we just pass the alpha canvas through.
    var combined;
    if (mode === 'intersect' && doc.selection) {
      // Selection.combine has no 'intersect' — synthesize it via subtract-of-inverse.
      var inv = Selection.invert(region, doc.width, doc.height);
      combined = Selection.combine(doc.selection, inv, 'subtract', doc.width, doc.height);
    } else {
      combined = Selection.combine(doc.selection, region, mode || 'replace', doc.width, doc.height);
    }
    App.commitSelection(combined);
  };

  // ---------- floating / move pixels ----------
  App.commitFloatingMove = function () {
    if (!App.floating) return;
    var preDoc = App.live;  // live has knocked-out source layer already
    // Stamp floating onto its source layer
    var doc = App.live;
    var L = Doc.findLayer(doc, App.floating.layerId);
    if (!L) { App.floating = null; App.requestRender(); return; }
    // The stamp may land outside L.canvas; grow the canvas and shift L's
    // origin so nothing gets clipped.
    var fx1 = App.floating.x, fy1 = App.floating.y;
    var fx2 = fx1 + App.floating.canvas.width;
    var fy2 = fy1 + App.floating.canvas.height;
    var lx1 = L.x, ly1 = L.y;
    var lx2 = lx1 + L.canvas.width, ly2 = ly1 + L.canvas.height;
    var nx1 = Math.min(lx1, fx1), ny1 = Math.min(ly1, fy1);
    var nx2 = Math.max(lx2, fx2), ny2 = Math.max(ly2, fy2);
    var merged = document.createElement('canvas');
    merged.width = nx2 - nx1; merged.height = ny2 - ny1;
    var mctx = merged.getContext('2d');
    mctx.drawImage(L.canvas, lx1 - nx1, ly1 - ny1);
    mctx.drawImage(App.floating.canvas, fx1 - nx1, fy1 - ny1);
    var newLx = nx1, newLy = ny1;
    // Also shift the selection mask to the floating piece's new position
    var newMask = null;
    if (doc.selection) {
      var dxSel = App.floating.x - App.floating.originBBox.x;
      var dySel = App.floating.y - App.floating.originBBox.y;
      if (dxSel || dySel) {
        newMask = Selection.makeMask(doc.width, doc.height);
        newMask.getContext('2d').drawImage(doc.selection, dxSel, dySel);
      } else {
        newMask = doc.selection;
      }
    }
    App.floating = null;
    App._selOffsetX = 0; App._selOffsetY = 0;
    var afterStamp = Doc.replaceLayer(doc, L.id, { canvas: merged, x: newLx, y: newLy });
    App.commit(Doc.newDoc({
      width: afterStamp.width, height: afterStamp.height,
      layers: afterStamp.layers.slice(),
      activeId: afterStamp.activeId,
      selection: newMask
    }));
  };

  App.cancelFloating = function () {
    // Restore: the preDoc is... we didn't keep it explicitly. Easiest: undo.
    App.floating = null;
    App._selOffsetX = 0; App._selOffsetY = 0;
    App.undo();
  };

  // ---------- transform / resize ----------
  App.beginTransformFromSelection = function () {
    var doc = App.getDoc();
    if (!doc.selection || Selection.isEmpty(doc.selection)) return;
    // Lift into floating (if not already floating)
    if (!App.floating) {
      var L = Doc.findLayer(doc, doc.activeId);
      if (!L || L.locked) return;
      var r = Floating.lift(doc, L, doc.selection);
      if (!r) return;
      App.setDocLive(Doc.replaceLayer(doc, L.id, { canvas: r.newLayerCanvas }));
      App.floating = r.floating;
    }
    var f = App.floating;
    var oc = document.createElement('canvas');
    oc.width = f.canvas.width; oc.height = f.canvas.height;
    oc.getContext('2d').drawImage(f.canvas, 0, 0);
    App.transform = {
      origCanvas: oc,
      origX: f.x, origY: f.y,
      origW: f.canvas.width, origH: f.canvas.height,
      x: f.x, y: f.y, w: f.canvas.width, h: f.canvas.height,
      grab: null,
      grabStartSx: 0, grabStartSy: 0, grabStartBox: null,
      preDoc: App.history.current()
    };
    App.requestRender();
  };

  App.commitTransform = function () {
    if (!App.transform) return;
    var t = App.transform;
    // Replace the live selection with one that matches the transformed bbox
    // so marching ants hug the resized pixels after commit (otherwise the
    // selection — still carrying the pre-transform shape — would appear to
    // "drop" away from the content).
    var live = App.live;
    if (live && live.selection) {
      var newSel = Selection.rect(live.width, live.height, t.x, t.y, t.w, t.h);
      App.setDocLive(Doc.newDoc({
        width: live.width, height: live.height,
        layers: live.layers.slice(), activeId: live.activeId,
        selection: newSel
      }));
      // Keep the floating piece's origin bbox aligned with its current spot so
      // commitFloatingMove's selection-shift step is a no-op (we've already
      // set the final mask).
      if (App.floating) {
        App.floating.originBBox = { x: App.floating.x, y: App.floating.y,
          w: App.floating.canvas.width, h: App.floating.canvas.height };
      }
    }
    App.transform = null;
    App.commitFloatingMove();   // bakes floating into source layer, pushes undo step
    App.stageEl.style.cursor = 'default';
  };

  App.cancelTransform = function () {
    if (!App.transform) return;
    App.transform = null;
    // Restore floating to original
    if (App.floating) App.cancelFloating();
    else App.requestRender();
    App.stageEl.style.cursor = 'default';
  };

  // ---------- delete selected pixels ----------
  App.deleteSelectedPixels = function () {
    var doc = App.getDoc();
    if (!doc.selection) return;
    var L = Doc.findLayer(doc, doc.activeId);
    if (!L || L.locked) return;
    var bb = Selection.bbox(doc.selection);
    if (!bb) return;
    var newC = Doc.cloneCanvas(L.canvas);
    var ctx = newC.getContext('2d');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(doc.selection, -L.x, -L.y);
    ctx.globalCompositeOperation = 'source-over';
    App.commit(Doc.replaceLayer(doc, L.id, { canvas: newC }));
  };

  // ---------- crop to selection ----------
  App.cropToSelection = function () {
    var doc = App.getDoc();
    if (!doc.selection) return;
    var bb = Selection.bbox(doc.selection);
    if (!bb) return;
    // New doc width/height = bb.w / bb.h. Shift every layer by -bb.x/-bb.y.
    var newLayers = doc.layers.map(function (L) {
      return Doc.newLayer({
        id: L.id, name: L.name, canvas: L.canvas,
        x: L.x - bb.x, y: L.y - bb.y,
        visible: L.visible, locked: L.locked, opacity: L.opacity, blend: L.blend
      });
    });
    App.commit(Doc.newDoc({
      width: bb.w, height: bb.h,
      layers: newLayers, activeId: doc.activeId, selection: null
    }));
    App._fitView();
  };

  // ---------- clipboard ----------
  // Copy the pixels within the selection (intersected with active layer) as a
  // PNG blob to the system clipboard. Also stash an "internal" record so a
  // subsequent paste restores original doc position.
  App.copySelection = function () { _copy(/*merged*/ false, /*cut*/ false); };
  App.copyMerged = function () { _copy(/*merged*/ true, /*cut*/ false); };
  App.cutSelection = function () { _copy(/*merged*/ false, /*cut*/ true); };

  // Copy the selected pixels of the active layer into a NEW layer placed
  // directly above it at the same document position. Source layer unchanged.
  App.copySelectionToNewLayer = function () { _selectionToNewLayer(/*cut*/ false); };

  // Cut the selected pixels of the active layer into a NEW layer placed
  // directly above it at the same document position. One undo step.
  App.cutSelectionToNewLayer = function () { _selectionToNewLayer(/*cut*/ true); };

  function _selectionToNewLayer(cut) {
    var doc = App.getDoc();
    if (!doc.selection) return;
    var L = Doc.findLayer(doc, doc.activeId);
    if (!L) return;
    if (cut && L.locked) return;
    var bb = Selection.bbox(doc.selection);
    if (!bb) return;

    // Build the new layer canvas: active layer content clipped to selection,
    // cropped to the selection bbox.
    var piece = Doc.makeCanvas(bb.w, bb.h);
    var pctx = piece.getContext('2d');
    pctx.drawImage(L.canvas, L.x - bb.x, L.y - bb.y);
    pctx.globalCompositeOperation = 'destination-in';
    pctx.drawImage(doc.selection, -bb.x, -bb.y);
    pctx.globalCompositeOperation = 'source-over';

    // If nothing opaque landed in the piece, bail (no-op).
    try {
      var data = pctx.getImageData(0, 0, bb.w, bb.h).data;
      var any = false;
      for (var i = 3; i < data.length; i += 4) { if (data[i] >= 10) { any = true; break; } }
      if (!any) return;
    } catch (e) { /* tainted — proceed */ }

    var newLayer = Doc.newLayer({
      name: L.name + (cut ? ' (cut)' : ' (copy)'),
      canvas: piece, x: bb.x, y: bb.y,
      visible: true, locked: false, opacity: L.opacity, blend: L.blend
    });

    var layers = doc.layers.slice();
    var idx = _findIdx(layers, L.id);
    if (cut) {
      var erased = Doc.cloneCanvas(L.canvas);
      var ectx = erased.getContext('2d');
      ectx.globalCompositeOperation = 'destination-out';
      ectx.drawImage(doc.selection, -L.x, -L.y);
      ectx.globalCompositeOperation = 'source-over';
      layers[idx] = Doc.newLayer({
        id: L.id, name: L.name, canvas: erased,
        x: L.x, y: L.y,
        visible: L.visible, locked: L.locked, opacity: L.opacity, blend: L.blend
      });
    }
    layers.splice(idx + 1, 0, newLayer);

    App.commit(Doc.newDoc({
      width: doc.width, height: doc.height,
      layers: layers, activeId: newLayer.id, selection: doc.selection
    }));
    LayersPanel.beginRename(newLayer.id);
  }

  function _copy(merged, cut) {
    var doc = App.getDoc();
    if (!doc.selection) return;
    var bb = Selection.bbox(doc.selection);
    if (!bb) return;
    var src;
    if (merged) {
      src = Render.composite(doc);
    } else {
      var L = Doc.findLayer(doc, doc.activeId);
      if (!L) return;
      src = document.createElement('canvas');
      src.width = doc.width; src.height = doc.height;
      src.getContext('2d').drawImage(L.canvas, L.x, L.y);
    }
    // Crop to bbox, clipped by selection mask
    var out = document.createElement('canvas');
    out.width = bb.w; out.height = bb.h;
    var octx = out.getContext('2d');
    octx.drawImage(src, -bb.x, -bb.y);
    octx.globalCompositeOperation = 'destination-in';
    octx.drawImage(doc.selection, -bb.x, -bb.y);
    octx.globalCompositeOperation = 'source-over';

    App._internalClipboard = { canvas: out, x: bb.x, y: bb.y };

    out.toBlob(function (blob) {
      if (blob && navigator.clipboard && window.ClipboardItem) {
        try {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
            .catch(function (e) { console.warn('clipboard.write failed', e); });
        } catch (e) { console.warn('ClipboardItem not supported', e); }
      }
      if (cut) App.deleteSelectedPixels();
    }, 'image/png');
  }

  // Internal paste: called from the global 'paste' handler after it reads the
  // system clipboard. Draws the pasted image INTO the active layer. If there
  // is no active layer or it's locked, falls back to pasteCanvasAsNewLayer so
  // the paste still goes somewhere useful.
  App.pasteCanvas = function (canvas) {
    var doc = App.getDoc();
    var active = null;
    for (var i = 0; i < doc.layers.length; i++) {
      if (doc.layers[i].id === doc.activeId) { active = doc.layers[i]; break; }
    }
    if (!active || active.locked) { App.pasteCanvasAsNewLayer(canvas); return; }

    // Position + clipping: selection takes precedence. Otherwise, match the
    // internal clipboard's origin (copy/paste-in-place), else center on doc.
    var pasteCanvas = canvas;
    var atX, atY;
    var placed = _pasteWithSelection(doc, canvas);
    if (placed) {
      pasteCanvas = placed.canvas; atX = placed.x; atY = placed.y;
    } else {
      var inside = App._internalClipboard;
      if (inside && inside.canvas.width === canvas.width && inside.canvas.height === canvas.height
          && _sameCorner(inside.canvas, canvas)) {
        atX = inside.x; atY = inside.y;
      } else {
        atX = Math.max(0, Math.round((doc.width - canvas.width) / 2));
        atY = Math.max(0, Math.round((doc.height - canvas.height) / 2));
      }
    }

    // Grow the active layer canvas to the union of its current content and
    // the paste rect, then composite.
    var oldL = active.x, oldT = active.y;
    var oldR = active.x + active.canvas.width, oldB = active.y + active.canvas.height;
    var newL = Math.min(oldL, atX), newT = Math.min(oldT, atY);
    var newR = Math.max(oldR, atX + pasteCanvas.width), newB = Math.max(oldB, atY + pasteCanvas.height);
    var w = newR - newL, h = newB - newT;
    var merged = Doc.makeCanvas(w, h);
    var mctx = merged.getContext('2d');
    mctx.drawImage(active.canvas, oldL - newL, oldT - newT);
    mctx.drawImage(pasteCanvas, atX - newL, atY - newT);

    App.commit(Doc.replaceLayer(doc, active.id, {
      canvas: merged, x: newL, y: newT
    }));
  };

  function _sameCorner(a, b) {
    try {
      var da = a.getContext('2d').getImageData(0, 0, 1, 1).data;
      var db = b.getContext('2d').getImageData(0, 0, 1, 1).data;
      for (var i = 0; i < 4; i++) if (da[i] !== db[i]) return false;
      // one more sample center
      var cx = (a.width / 2) | 0, cy = (a.height / 2) | 0;
      var ea = a.getContext('2d').getImageData(cx, cy, 1, 1).data;
      var eb = b.getContext('2d').getImageData(cx, cy, 1, 1).data;
      for (var j = 0; j < 4; j++) if (ea[j] !== eb[j]) return false;
      return true;
    } catch (e) { return false; }
  }

  // ---------- sample document ----------
  function buildSampleDoc() {
    var W = 800, H = 600;
    function fill(w, h, drawFn) {
      var c = Doc.makeCanvas(w, h);
      drawFn(c.getContext('2d'), w, h);
      return c;
    }
    var bg = fill(W, H, function (ctx) {
      var g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#1e2a4a'); g.addColorStop(1, '#0a0f1e');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    });
    var sun = fill(260, 260, function (ctx, w, h) {
      var g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,220,120,1)');
      g.addColorStop(0.7, 'rgba(255,160,60,0.6)');
      g.addColorStop(1, 'rgba(255,100,40,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2); ctx.fill();
    });
    var cloud = fill(360, 160, function (ctx, w, h) {
      ctx.fillStyle = 'rgba(230,230,245,0.85)';
      [[80, 100, 60], [140, 70, 55], [210, 90, 65], [270, 110, 50]].forEach(function (c) {
        ctx.beginPath(); ctx.arc(c[0], c[1], c[2], 0, Math.PI * 2); ctx.fill();
      });
    });
    var cloud2 = fill(300, 140, function (ctx, w, h) {
      ctx.fillStyle = 'rgba(200,210,230,0.75)';
      [[60, 90, 50], [120, 60, 45], [180, 80, 55], [230, 95, 40]].forEach(function (c) {
        ctx.beginPath(); ctx.arc(c[0], c[1], c[2], 0, Math.PI * 2); ctx.fill();
      });
    });
    var mountains = fill(W, 260, function (ctx, w, h) {
      ctx.fillStyle = '#2a3b55';
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(0, 150);
      [120, 240, 360, 500, 650, 780].forEach(function (x, i) {
        ctx.lineTo(x - 60, 150 - (i % 2 ? 60 : 110));
        ctx.lineTo(x, 150 - (i % 2 ? 30 : 60));
      });
      ctx.lineTo(w, 180); ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
    });
    var tree = fill(120, 180, function (ctx, w, h) {
      ctx.fillStyle = '#6b3b1a'; ctx.fillRect(w / 2 - 8, h - 50, 16, 50);
      ctx.fillStyle = '#2e6b2e';
      ctx.beginPath(); ctx.arc(w / 2, h - 90, 48, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(w / 2 - 25, h - 60, 32, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(w / 2 + 25, h - 65, 36, 0, Math.PI * 2); ctx.fill();
    });
    var tree2 = fill(140, 200, function (ctx, w, h) {
      ctx.fillStyle = '#5b2f14'; ctx.fillRect(w / 2 - 9, h - 60, 18, 60);
      ctx.fillStyle = '#3a7a3a';
      ctx.beginPath(); ctx.arc(w / 2, h - 110, 60, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(w / 2 - 35, h - 75, 40, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(w / 2 + 35, h - 80, 45, 0, Math.PI * 2); ctx.fill();
    });

    var layers = [
      Doc.newLayer({ name: 'Sky', canvas: bg }),
      Doc.newLayer({ name: 'Sun', canvas: sun, x: 500, y: 60 }),
      Doc.newLayer({ name: 'Cloud A', canvas: cloud, x: 60, y: 90 }),
      Doc.newLayer({ name: 'Cloud B', canvas: cloud2, x: 420, y: 150 }),
      Doc.newLayer({ name: 'Mountains', canvas: mountains, x: 0, y: 260 }),
      Doc.newLayer({ name: 'Tree Left', canvas: tree, x: 90, y: 400 }),
      Doc.newLayer({ name: 'Tree Right', canvas: tree2, x: 600, y: 390 })
    ];
    return Doc.newDoc({ width: W, height: H, layers: layers });
  }

  // ---------- bootstrap ----------
  function boot() {
    UI.applyTitle();
    UI.setupUnloadWarning(App);
    App._toolsApi = Tools.init(App);
    wireMenus();
    App._updateToolOptions();

    var d = buildSampleDoc();
    App.history.push(d);
    App.setDocLive(d);
    LayersPanel.render(App);
    App._fitView();
    App.requestRender();
    App._sampleUntouched = true;

    window.addEventListener('resize', function () { App.requestRender(); });

    // Ask the browser to persist IndexedDB storage, then check for a
    // snapshot from a prior session. If one exists, prompt to restore.
    Autosave.requestPersist();
    Autosave.list().then(function (items) {
      if (!items.length) return;
      var newest = items[0];
      var ago = Math.round((Date.now() - newest.savedAt) / 1000);
      var when = ago < 60 ? ago + 's ago'
        : ago < 3600 ? Math.round(ago / 60) + ' min ago'
        : _fmtTime(newest.savedAt);
      var msg = 'Found an autosaved snapshot (' + when + ', ' +
        newest.width + '×' + newest.height + ', ' +
        newest.layerCount + ' layer' + (newest.layerCount === 1 ? '' : 's') +
        ', ' + newest.label + ').\n\nRestore it?\n\n' +
        'OK = restore the snapshot\nCancel = keep the sample document (you can still open Snapshots… to pick a different one)';
      if (confirm(msg)) {
        Autosave.load(newest.id).then(function (doc) {
          App.replaceDoc(doc, { force: true });
          App._fitView();
          App.requestRender();
          UI.flashToast('Snapshot restored');
        }).catch(function (err) {
          alert('Restore failed: ' + err.message);
        });
      }
    }).catch(function () { /* no DB yet is fine */ });

    // Expose for tests
    window.PaintLab = {
      App: App, Doc: Doc, Render: Render, HitTest: HitTest,
      FileIO: FileIO, UI: UI, LayersPanel: LayersPanel, Tools: Tools,
      Selection: Selection, Floating: Floating, Resize: Resize,
      Eraser: Eraser, Autosave: Autosave
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
