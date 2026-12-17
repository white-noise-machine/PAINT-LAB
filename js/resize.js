/* resize.js — 8-handle bounding-box resize for a selection / floating piece.
 *
 * Transform state on App:
 *   app.transform = {
 *     origCanvas,          // original pixel data at original size (floating.canvas at start)
 *     origX, origY,        // doc coords of original top-left
 *     origW, origH,        // original dims
 *     x, y, w, h,          // current (live) bbox doc coords
 *     grab: null | 'n'|'s'|'e'|'w'|'nw'|'ne'|'sw'|'se'|'move',
 *     grabStartSx, grabStartSy,
 *     grabStartBox,        // bbox at grab start
 *     keepAspect,          // bool
 *     preDoc               // doc at start-of-transform (for undo)
 *   }
 *
 * On commit, the floating.canvas is resampled from origCanvas to (w, h) using
 * the browser's drawImage at the target size.
 */
'use strict';

var Resize = (function () {

  var HANDLE_SIZE = 8;

  function handlesScreen(app) {
    var t = app.transform; if (!t) return [];
    var vp = app.viewport;
    var p1 = vp.docToScreen(t.x, t.y);
    var p2 = vp.docToScreen(t.x + t.w, t.y + t.h);
    var cx = (p1.x + p2.x) / 2, cy = (p1.y + p2.y) / 2;
    return [
      { name: 'nw', x: p1.x, y: p1.y },
      { name: 'n',  x: cx,   y: p1.y },
      { name: 'ne', x: p2.x, y: p1.y },
      { name: 'e',  x: p2.x, y: cy   },
      { name: 'se', x: p2.x, y: p2.y },
      { name: 's',  x: cx,   y: p2.y },
      { name: 'sw', x: p1.x, y: p2.y },
      { name: 'w',  x: p1.x, y: cy   }
    ];
  }

  function screenRect(app) {
    var t = app.transform;
    var vp = app.viewport;
    var p1 = vp.docToScreen(t.x, t.y);
    var p2 = vp.docToScreen(t.x + t.w, t.y + t.h);
    return { x: p1.x, y: p1.y, w: p2.x - p1.x, h: p2.y - p1.y };
  }

  function hitHandle(app, sx, sy) {
    var hs = handlesScreen(app);
    for (var i = 0; i < hs.length; i++) {
      var h = hs[i];
      if (Math.abs(sx - h.x) <= HANDLE_SIZE && Math.abs(sy - h.y) <= HANDLE_SIZE) return h.name;
    }
    var r = screenRect(app);
    if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) return 'move';
    return null;
  }

  function cursorFor(name) {
    return {
      n: 'ns-resize', s: 'ns-resize',
      e: 'ew-resize', w: 'ew-resize',
      ne: 'nesw-resize', sw: 'nesw-resize',
      nw: 'nwse-resize', se: 'nwse-resize',
      move: 'move'
    }[name] || 'default';
  }

  function onDown(app, cur, ev, p) {
    if (!app.transform) return false;
    var name = hitHandle(app, p.sx, p.sy);
    if (!name) return false;
    var t = app.transform;
    t.grab = name;
    t.grabStartSx = p.sx; t.grabStartSy = p.sy;
    t.grabStartBox = { x: t.x, y: t.y, w: t.w, h: t.h };
    ev.preventDefault();
    return true;
  }

  function onMove(app, cur, ev, p) {
    if (!app.transform) return false;
    var t = app.transform;
    if (!t.grab) {
      var name = hitHandle(app, p.sx, p.sy);
      app.stageEl.style.cursor = name ? cursorFor(name) : 'default';
      return true;  // intercept: don't do hover-pick while transforming
    }
    var ddx = (p.sx - t.grabStartSx) / app.viewport.zoom;
    var ddy = (p.sy - t.grabStartSy) / app.viewport.zoom;
    var b = t.grabStartBox;
    var nx = b.x, ny = b.y, nw = b.w, nh = b.h;
    var g = t.grab;
    if (g === 'move') {
      nx = b.x + Math.round(ddx);
      ny = b.y + Math.round(ddy);
    } else {
      if (g.indexOf('w') >= 0) { nx = b.x + Math.round(ddx); nw = b.w - Math.round(ddx); }
      if (g.indexOf('e') >= 0) { nw = b.w + Math.round(ddx); }
      if (g.indexOf('n') >= 0) { ny = b.y + Math.round(ddy); nh = b.h - Math.round(ddy); }
      if (g.indexOf('s') >= 0) { nh = b.h + Math.round(ddy); }

      // Prevent negative sizes
      if (nw < 1) nw = 1;
      if (nh < 1) nh = 1;

      // Shift = lock aspect ratio (based on original)
      if (ev.shiftKey && g.length === 2) {
        var ar = t.origW / t.origH;
        // Adjust based on which dimension was driven more
        var drivenByX = Math.abs(ddx) * t.origH > Math.abs(ddy) * t.origW;
        if (drivenByX) {
          var tgtH = Math.round(nw / ar);
          if (g.indexOf('n') >= 0) ny = b.y + (b.h - tgtH);
          nh = tgtH;
        } else {
          var tgtW = Math.round(nh * ar);
          if (g.indexOf('w') >= 0) nx = b.x + (b.w - tgtW);
          nw = tgtW;
        }
      }
    }
    t.x = nx; t.y = ny; t.w = nw; t.h = nh;
    _rebuildFloating(app);
    app.requestRender();
    return true;
  }

  function onUp(app) {
    if (!app.transform) return;
    app.transform.grab = null;
  }

  // Resample the original canvas to the current bbox and update floating piece.
  function _rebuildFloating(app) {
    var t = app.transform;
    if (!app.floating) return;
    var w = Math.max(1, t.w), h = Math.max(1, t.h);
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(t.origCanvas, 0, 0, w, h);
    app.floating.canvas = c;
    app.floating.x = t.x;
    app.floating.y = t.y;
  }

  // Draw the bbox + handles.
  function draw(app, stageCanvas) {
    if (!app.transform) return;
    var r = screenRect(app);
    var hs = handlesScreen(app);
    Render.drawResizeHandles(stageCanvas, r, hs);
  }

  return {
    HANDLE_SIZE: HANDLE_SIZE,
    onDown: onDown, onMove: onMove, onUp: onUp,
    draw: draw, _rebuild: _rebuildFloating
  };
})();
