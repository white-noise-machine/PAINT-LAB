/* selection.js — selection mask (doc-sized alpha canvas) + geometry helpers
 *
 * A selection is either null (no selection) or a canvas the size of the doc
 * whose alpha channel is the mask. Values >= 128 are "in" the selection.
 */
'use strict';

var Selection = (function () {

  var THRESHOLD = 128;

  function makeMask(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  function cloneMask(src) {
    var c = makeMask(src.width, src.height);
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  // Returns a new mask canvas filled with a rectangle (replaces whole mask).
  function rect(w, h, x, y, rw, rh) {
    var c = makeMask(w, h);
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(x | 0, y | 0, Math.max(0, rw | 0), Math.max(0, rh | 0));
    return c;
  }

  // Combine current selection with a region canvas using an op.
  // op: 'replace' | 'add' | 'subtract' | 'intersect'
  // region = canvas of same doc size with alpha where you want the region.
  function combine(currentMask, region, op, docW, docH) {
    var out = makeMask(docW, docH);
    var ctx = out.getContext('2d');
    if (op === 'replace' || !currentMask) {
      ctx.drawImage(region, 0, 0);
      return normalize(out);
    }
    ctx.drawImage(currentMask, 0, 0);
    if (op === 'add') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(region, 0, 0);
    } else if (op === 'subtract') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(region, 0, 0);
    } else if (op === 'intersect') {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(region, 0, 0);
    }
    return normalize(out);
  }

  // Legacy "normalize to 0/255" used before feathering existed. Now a no-op
  // so partial-alpha (feathered) masks are preserved. The THRESHOLD constant
  // is still used by consumers that ask "is this pixel in?" (alpha >= 128).
  function normalize(mask) { return mask; }

  // Is there any selected pixel?
  function isEmpty(mask) {
    if (!mask) return true;
    var bb = bbox(mask);
    return !bb;
  }

  // Axis-aligned bounding box of selected pixels, or null if empty.
  var bboxCache = new WeakMap();
  function bbox(mask) {
    if (!mask) return null;
    var cached = bboxCache.get(mask);
    if (cached !== undefined) return cached;
    var w = mask.width, h = mask.height;
    var d = mask.getContext('2d').getImageData(0, 0, w, h).data;
    var minX = w, minY = h, maxX = -1, maxY = -1;
    for (var y = 0; y < h; y++) {
      var row = y * w * 4 + 3;
      for (var x = 0; x < w; x++) {
        if (d[row + x * 4]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    var out = (maxX < 0) ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
    bboxCache.set(mask, out);
    return out;
  }

  // Invert the mask (full doc rect minus current).
  function invert(mask, docW, docH) {
    var out = makeMask(docW, docH);
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, docW, docH);
    if (mask) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(mask, 0, 0);
    }
    return normalize(out);
  }

  // All-selected mask.
  function all(docW, docH) {
    return rect(docW, docH, 0, 0, docW, docH);
  }

  // Build a mask from the connected / full region matching source color at (x, y)
  // using tolerance, against `sampleCanvas` placed at (sampleX, sampleY).
  function fromMagicWand(docW, docH, sampleCanvas, sampleX, sampleY, px, py, tolerance, contiguous) {
    // px, py are doc-space coords
    var out = makeMask(docW, docH);
    var sx = Math.floor(px - sampleX);
    var sy = Math.floor(py - sampleY);
    var sw = sampleCanvas.width, sh = sampleCanvas.height;
    if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) return out;
    var sctx = sampleCanvas.getContext('2d');
    var src = sctx.getImageData(0, 0, sw, sh).data;
    var i0 = (sy * sw + sx) * 4;
    var r0 = src[i0], g0 = src[i0 + 1], b0 = src[i0 + 2], a0 = src[i0 + 3];
    // Per-channel tolerance (paint.net / Photoshop style): every channel must
    // be within `tolerance` of the seed. A seed with alpha 0 (clicked on
    // transparency) only matches other alpha-0 pixels regardless of RGB.
    var tol = tolerance | 0;
    var seedTransparent = a0 === 0;
    function matches(i) {
      var da = src[i + 3] - a0;
      if (da < 0) da = -da;
      if (da > tol) return false;
      if (seedTransparent) return true;
      var dr = src[i] - r0;     if (dr < 0) dr = -dr;     if (dr > tol) return false;
      var dg = src[i + 1] - g0; if (dg < 0) dg = -dg;     if (dg > tol) return false;
      var db = src[i + 2] - b0; if (db < 0) db = -db;     if (db > tol) return false;
      return true;
    }
    var hits = new Uint8Array(sw * sh);
    if (!contiguous) {
      for (var y = 0; y < sh; y++) {
        var ro = y * sw;
        for (var x = 0; x < sw; x++) {
          if (matches((ro + x) * 4)) hits[ro + x] = 1;
        }
      }
    } else {
      // scanline flood fill
      var stack = [[sx, sy]];
      while (stack.length) {
        var pt = stack.pop();
        var cx = pt[0], cy = pt[1];
        if (cx < 0 || cx >= sw || cy < 0 || cy >= sh) continue;
        if (hits[cy * sw + cx]) continue;
        // walk left
        var lx = cx;
        while (lx >= 0 && !hits[cy * sw + lx] && matches((cy * sw + lx) * 4)) lx--;
        lx++;
        // walk right
        var rx = cx;
        while (rx < sw && !hits[cy * sw + rx] && matches((cy * sw + rx) * 4)) rx++;
        rx--;
        for (var k = lx; k <= rx; k++) {
          hits[cy * sw + k] = 1;
          if (cy > 0) {
            var up = (cy - 1) * sw + k;
            if (!hits[up] && matches(up * 4)) stack.push([k, cy - 1]);
          }
          if (cy < sh - 1) {
            var dn = (cy + 1) * sw + k;
            if (!hits[dn] && matches(dn * 4)) stack.push([k, cy + 1]);
          }
        }
      }
    }
    // Paint hits into out at (sampleX, sampleY) offset
    var oCtx = out.getContext('2d');
    var oImg = oCtx.createImageData(sw, sh);
    var od = oImg.data;
    for (var i = 0; i < hits.length; i++) if (hits[i]) od[i * 4 + 3] = 255;
    // place into doc-sized canvas
    var tmp = document.createElement('canvas');
    tmp.width = sw; tmp.height = sh;
    tmp.getContext('2d').putImageData(oImg, 0, 0);
    oCtx.drawImage(tmp, sampleX, sampleY);
    return normalize(out);
  }

  // Is doc-space pixel (x, y) in the selection?
  function contains(mask, x, y) {
    if (!mask) return true; // no selection = everything in
    var ix = Math.floor(x), iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= mask.width || iy >= mask.height) return false;
    var d = mask.getContext('2d').getImageData(ix, iy, 1, 1).data;
    return d[3] > 0;
  }

  // Grow (positive n) or shrink (negative n) the selection by |n| pixels.
  // Implemented as blur-then-threshold: blur with radius ~ |n|/2 and threshold
  // at a low (grow) or high (shrink) alpha. For shrink we grow the inverse
  // and re-invert. Works on any mask shape, preserves holes, and treats
  // partial-alpha (feathered) edges sensibly.
  function grow(mask, n) {
    n = n | 0;
    if (!mask || n === 0) return cloneMask(mask);
    var w = mask.width, h = mask.height;
    if (n > 0) return _dilate(mask, n, w, h);
    return _erode(mask, -n, w, h);
  }
  function _dilate(mask, n, w, h) {
    // Stamp the mask onto 1 + 4*ring offsets per unit distance so every pixel
    // within Chebyshev distance n ends up marked. Fast for small n (< ~30),
    // exact at corners. For larger n fall back to blur+threshold.
    if (n > 10) return _dilateBlur(mask, n, w, h);
    var out = makeMask(w, h);
    var ctx = out.getContext('2d');
    for (var dy = -n; dy <= n; dy++) {
      for (var dx = -n; dx <= n; dx++) {
        if (dx * dx + dy * dy > n * n) continue;
        ctx.drawImage(mask, dx, dy);
      }
    }
    return out;
  }
  function _dilateBlur(mask, n, w, h) {
    var out = makeMask(w, h);
    var ctx = out.getContext('2d');
    ctx.filter = 'blur(' + Math.max(1, (n / 1.5) | 0) + 'px)';
    ctx.drawImage(mask, 0, 0);
    ctx.filter = 'none';
    // Threshold: any alpha ≥ 1 becomes 255 (dilate).
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    for (var i = 3; i < d.length; i += 4) d[i] = d[i] >= 8 ? 255 : 0;
    ctx.putImageData(img, 0, 0);
    return out;
  }
  function _erode(mask, n, w, h) {
    // Erode = invert, dilate, invert.
    var inv = invert(mask, w, h);
    var grown = _dilate(inv, n, w, h);
    return invert(grown, w, h);
  }

  // Feather: blur the mask alpha by `radius` pixels using the browser's
  // built-in CSS filter. Non-destructive — returns a new canvas, leaves the
  // input alone.
  function feather(mask, radius) {
    radius = Math.max(0, radius | 0);
    var out = makeMask(mask.width, mask.height);
    var ctx = out.getContext('2d');
    if (radius > 0) ctx.filter = 'blur(' + radius + 'px)';
    ctx.drawImage(mask, 0, 0);
    ctx.filter = 'none';
    return out;
  }

  return {
    makeMask: makeMask,
    cloneMask: cloneMask,
    rect: rect,
    combine: combine,
    isEmpty: isEmpty,
    bbox: bbox,
    invert: invert,
    all: all,
    fromMagicWand: fromMagicWand,
    contains: contains,
    feather: feather,
    grow: grow,
    THRESHOLD: THRESHOLD
  };
})();
