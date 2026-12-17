/* hittest.js — alpha channel caching and pick-at-point */
'use strict';

var HitTest = (function () {

  // alpha cache: WeakMap<HTMLCanvasElement, Uint8Array> of size w*h
  var alphaCache = new WeakMap();

  function alphaOf(canvas) {
    var a = alphaCache.get(canvas);
    if (a) return a;
    var w = canvas.width, h = canvas.height;
    if (w === 0 || h === 0) {
      a = new Uint8Array(0);
      alphaCache.set(canvas, a);
      return a;
    }
    var ctx = canvas.getContext('2d');
    var data = ctx.getImageData(0, 0, w, h).data;
    a = new Uint8Array(w * h);
    for (var i = 0, j = 3; i < a.length; i++, j += 4) a[i] = data[j];
    alphaCache.set(canvas, a);
    return a;
  }

  // Alpha at doc-space (x, y) through a given layer. Returns 0 if out of bounds
  // or layer hidden/opacity 0.
  function alphaAt(layer, x, y) {
    if (!layer.visible || layer.opacity <= 0) return 0;
    var lx = Math.floor(x - layer.x);
    var ly = Math.floor(y - layer.y);
    if (lx < 0 || ly < 0 || lx >= layer.canvas.width || ly >= layer.canvas.height) return 0;
    var a = alphaOf(layer.canvas);
    return a[ly * layer.canvas.width + lx];
  }

  var THRESHOLD = 10; // alpha / 255

  // Top-down pick — first layer with alpha >= 10. Returns layer or null.
  function pickTop(doc, x, y) {
    for (var i = doc.layers.length - 1; i >= 0; i--) {
      var L = doc.layers[i];
      if (alphaAt(L, x, y) >= THRESHOLD) return L;
    }
    return null;
  }

  // All layers with a hit, top-down.
  function pickAll(doc, x, y) {
    var out = [];
    for (var i = doc.layers.length - 1; i >= 0; i--) {
      var L = doc.layers[i];
      if (alphaAt(L, x, y) >= THRESHOLD) out.push(L);
    }
    return out;
  }

  // Doc-space bounding box of a layer's visible (alpha>=threshold) content.
  // Used for hover outline. Cached on the canvas.
  var bboxCache = new WeakMap();
  function visibleBBox(layer) {
    var c = layer.canvas;
    var cached = bboxCache.get(c);
    if (!cached) {
      var a = alphaOf(c);
      var w = c.width, h = c.height;
      var minX = w, minY = h, maxX = -1, maxY = -1;
      for (var y = 0; y < h; y++) {
        var row = y * w;
        for (var x = 0; x < w; x++) {
          if (a[row + x] >= THRESHOLD) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      cached = (maxX < 0) ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
      bboxCache.set(c, cached);
    }
    if (!cached) return null;
    return { x: cached.x + layer.x, y: cached.y + layer.y, w: cached.w, h: cached.h };
  }

  return {
    alphaOf: alphaOf,
    alphaAt: alphaAt,
    pickTop: pickTop,
    pickAll: pickAll,
    visibleBBox: visibleBBox,
    THRESHOLD: THRESHOLD
  };
})();
