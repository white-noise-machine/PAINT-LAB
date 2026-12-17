/* eraser.js — brush-based eraser (Stage 3)
 *
 * One-stroke-max-opacity invariant: dabs within a single stroke paint into a
 * per-stroke "mask of removal" that saturates at the chosen opacity. At commit
 * (mouseup), that mask is applied to the active layer's canvas via
 * destination-out, producing a single undo step.
 *
 * Hardness: 0..1 — 1 = hard edge, 0 = fully soft (radial falloff from center
 * to zero at the rim).
 *
 * Selection: the stroke mask is intersected with the doc's selection (if any)
 * before being applied, so erasing only affects pixels inside the selection.
 */
'use strict';

var Eraser = (function () {

  // state held on App.eraser during an active stroke.
  // {
  //   layerId, preDoc,
  //   strokeMask,           // doc-sized canvas, alpha 0..255 = how much we
  //                         // have "promised to erase" so far within this stroke
  //   maxAlpha,             // (opacity * 255) — strokeMask alpha is capped here
  //   lastX, lastY          // previous stamp center, for interpolating between
  //                         // mouse events so fast drags don't leave gaps
  // }

  // Build a radial-gradient brush stamp canvas sized (2r x 2r). The RGB is
  // irrelevant; alpha carries the stamp shape.
  var stampCache = new Map();  // key = `${r}|${h}` → canvas
  function getStamp(radius, hardness) {
    radius = Math.max(1, radius | 0);
    hardness = Math.max(0, Math.min(1, hardness));
    var key = radius + '|' + hardness.toFixed(2);
    var c = stampCache.get(key);
    if (c) return c;
    var d = radius * 2;
    c = document.createElement('canvas');
    c.width = d; c.height = d;
    var ctx = c.getContext('2d');
    // hardness h: inner solid radius = h * radius; outer rim = radius. Keep
    // inner strictly less than outer so the gradient is valid.
    var inner = Math.min(radius - 0.5, Math.max(0, hardness * radius));
    var g = ctx.createRadialGradient(radius, radius, inner, radius, radius, radius);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(radius, radius, radius, 0, Math.PI * 2);
    ctx.fill();
    stampCache.set(key, c);
    if (stampCache.size > 32) {
      // simple LRU-ish eviction
      var firstKey = stampCache.keys().next().value;
      if (firstKey !== key) stampCache.delete(firstKey);
    }
    return c;
  }

  // Start a new stroke on the active layer.
  function begin(app, radius, hardness, opacity) {
    var doc = app.getDoc();
    var layer = Doc.findLayer(doc, doc.activeId);
    if (!layer || layer.locked) return null;
    var mask = document.createElement('canvas');
    mask.width = doc.width; mask.height = doc.height;
    app.eraser = {
      layerId: layer.id,
      preDoc: doc,
      radius: radius, hardness: hardness,
      strokeMask: mask,
      maxAlpha: Math.round(opacity * 255),
      lastX: null, lastY: null
    };
    return app.eraser;
  }

  // Stamp a single dab at doc-space (x, y) into the stroke mask.
  function _stampOnce(state, x, y) {
    var stamp = getStamp(state.radius, state.hardness);
    var r = state.radius;
    // Paint stamp into a temp scratch sized to the stamp, clipped to maxAlpha.
    // Approach: draw the stamp onto strokeMask using 'lighter' blending into a
    // *clamped* scratch, then transfer scratch -> strokeMask with 'max' via
    // compositing. Simpler and good-enough: draw stamp at alpha=maxAlpha onto
    // a scratch, then composite scratch over strokeMask using 'source-over'
    // ONLY where strokeMask alpha < stamp alpha. Since built-in Canvas blending
    // doesn't offer "max alpha," we use a two-canvas trick:
    //   scratch = max(stamp, currentMask within stamp bbox)
    //   then write scratch back to strokeMask.
    var sx = Math.round(x - r), sy = Math.round(y - r);
    var w = stamp.width, h = stamp.height;
    var mctx = state.strokeMask.getContext('2d');

    // Pull current strokeMask alpha for the bbox
    var curImg;
    try {
      curImg = mctx.getImageData(sx, sy, w, h);
    } catch (e) { return; }
    // Pull stamp alpha (scaled by maxAlpha/255)
    var sctx = stamp.getContext('2d');
    var stampImg = sctx.getImageData(0, 0, w, h);
    var cd = curImg.data, sd = stampImg.data;
    var cap = state.maxAlpha;
    for (var i = 3; i < sd.length; i += 4) {
      var stampA = Math.round(sd[i] * cap / 255);
      if (stampA > cd[i]) cd[i] = stampA;
    }
    mctx.putImageData(curImg, sx, sy);
  }

  // Move from last stamp to (x, y), stamping every ~radius/4 pixels so there
  // are no gaps on fast drags.
  function move(state, x, y) {
    if (state.lastX == null) {
      _stampOnce(state, x, y);
      state.lastX = x; state.lastY = y;
      return;
    }
    var dx = x - state.lastX, dy = y - state.lastY;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var step = Math.max(1, state.radius * 0.25);
    var n = Math.max(1, Math.ceil(dist / step));
    for (var i = 1; i <= n; i++) {
      var t = i / n;
      _stampOnce(state, state.lastX + dx * t, state.lastY + dy * t);
    }
    state.lastX = x; state.lastY = y;
  }

  // Finish the stroke: apply strokeMask (intersected with selection) to the
  // layer's canvas as destination-out. Returns the new doc (one undo step).
  function commit(app) {
    var state = app.eraser;
    if (!state) return;
    var preDoc = state.preDoc;
    var layer = Doc.findLayer(preDoc, state.layerId);
    if (!layer) { app.eraser = null; return; }
    var newCanvas = Doc.cloneCanvas(layer.canvas);
    var ctx = newCanvas.getContext('2d');
    // Intersect with selection if present
    var mask = state.strokeMask;
    if (preDoc.selection) {
      var inter = document.createElement('canvas');
      inter.width = mask.width; inter.height = mask.height;
      var ictx = inter.getContext('2d');
      ictx.drawImage(mask, 0, 0);
      ictx.globalCompositeOperation = 'destination-in';
      ictx.drawImage(preDoc.selection, 0, 0);
      mask = inter;
    }
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(mask, -layer.x, -layer.y);
    ctx.globalCompositeOperation = 'source-over';
    app.eraser = null;
    app.commit(Doc.replaceLayer(preDoc, layer.id, { canvas: newCanvas }));
  }

  function cancel(app) { app.eraser = null; }

  // Live preview: draw the current stroke mask onto the composite so the user
  // sees what's about to be erased before commit.
  function drawPreview(targetCtx, state, layer) {
    if (!state) return;
    // Preview = knock out stamp pixels from the composite within layer bounds
    targetCtx.save();
    targetCtx.globalCompositeOperation = 'destination-out';
    targetCtx.drawImage(state.strokeMask, 0, 0);
    targetCtx.restore();
  }

  return {
    begin: begin, move: move, commit: commit, cancel: cancel,
    getStamp: getStamp,
    drawPreview: drawPreview
  };
})();
