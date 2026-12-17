/* render.js — compositor, viewport, screen draw */
'use strict';

var Render = (function () {

  // Composite a doc into an offscreen canvas at doc size.
  // Passed-in target canvas is resized/cleared.
  // Optional floating piece is drawn ABOVE its source layer (so moved pixels
  // visually detach while not yet committed).
  function composite(doc, target, floating) {
    if (!target) target = document.createElement('canvas');
    if (target.width !== doc.width) target.width = doc.width;
    if (target.height !== doc.height) target.height = doc.height;
    var ctx = target.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, target.width, target.height);
    for (var i = 0; i < doc.layers.length; i++) {
      var L = doc.layers[i];
      if (!L.visible || L.opacity <= 0) continue;
      ctx.globalAlpha = L.opacity;
      ctx.globalCompositeOperation = L.blend || 'source-over';
      ctx.drawImage(L.canvas, L.x, L.y);
      if (floating && floating.layerId === L.id) {
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(floating.canvas, floating.x, floating.y);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    return target;
  }

  // Viewport math — doc coords <-> screen (viewport inside #viewport).
  function Viewport() {
    this.zoom = 1;
    this.tx = 0; // doc->screen translate, in screen px
    this.ty = 0;
  }
  Viewport.prototype.docToScreen = function (x, y) {
    return { x: x * this.zoom + this.tx, y: y * this.zoom + this.ty };
  };
  Viewport.prototype.screenToDoc = function (x, y) {
    return { x: (x - this.tx) / this.zoom, y: (y - this.ty) / this.zoom };
  };
  Viewport.prototype.fit = function (doc, vw, vh, pad) {
    pad = pad || 20;
    var z = Math.min((vw - pad * 2) / doc.width, (vh - pad * 2) / doc.height);
    if (!isFinite(z) || z <= 0) z = 1;
    this.zoom = z;
    this.tx = (vw - doc.width * z) / 2;
    this.ty = (vh - doc.height * z) / 2;
  };
  Viewport.prototype.setZoom100 = function (doc, vw, vh) {
    this.zoom = 1;
    this.tx = (vw - doc.width) / 2;
    this.ty = (vh - doc.height) / 2;
  };
  Viewport.prototype.zoomAt = function (factor, sx, sy) {
    var before = this.screenToDoc(sx, sy);
    var nz = Math.max(0.05, Math.min(64, this.zoom * factor));
    this.zoom = nz;
    var after = this.docToScreen(before.x, before.y);
    this.tx += sx - after.x;
    this.ty += sy - after.y;
  };

  // Draw a composited doc (or arbitrary canvas) onto the on-screen stage canvas
  // with current viewport.
  function drawStage(stageCanvas, docComposite, viewport, viewportEl) {
    var dpr = window.devicePixelRatio || 1;
    var vw = viewportEl.clientWidth;
    var vh = viewportEl.clientHeight;
    var need_w = Math.round(vw * dpr);
    var need_h = Math.round(vh * dpr);
    if (stageCanvas.width !== need_w) stageCanvas.width = need_w;
    if (stageCanvas.height !== need_h) stageCanvas.height = need_h;
    stageCanvas.style.width = vw + 'px';
    stageCanvas.style.height = vh + 'px';
    stageCanvas.style.left = '0px';
    stageCanvas.style.top = '0px';

    var ctx = stageCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);
    // crisp pixels when zoomed in
    ctx.imageSmoothingEnabled = viewport.zoom < 1;

    ctx.save();
    ctx.translate(viewport.tx, viewport.ty);
    ctx.scale(viewport.zoom, viewport.zoom);
    ctx.drawImage(docComposite, 0, 0);
    ctx.restore();
  }

  // Marching-ants selection outline. Traces every boundary edge of the mask
  // (mask→non-mask transition) in both axes and strokes each as a dashed
  // segment. This correctly outlines holes inside the selection, not just
  // the bounding box.
  //
  // Edges are cached per mask canvas. Each segment is a doc-space line
  // (x1,y1)->(x2,y2) along a pixel boundary — horizontal (y1==y2) or vertical
  // (x1==x2). We batch them into one stroke per color pass.
  function drawSelectionOutline(stageCanvas, mask, viewport, dashOffset) {
    if (!mask) return;
    var bb = Selection.bbox(mask);
    if (!bb) return;
    var segs = _getEdgeSegments(mask);
    if (!segs.length) return;

    var ctx = stageCanvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(viewport.tx, viewport.ty);
    ctx.scale(viewport.zoom, viewport.zoom);

    // Build path once; stroke twice (white under, black dashed over).
    ctx.beginPath();
    for (var i = 0; i < segs.length; i += 4) {
      ctx.moveTo(segs[i], segs[i + 1]);
      ctx.lineTo(segs[i + 2], segs[i + 3]);
    }

    // Use a lineWidth in screen-pixel terms by dividing by zoom.
    var lw = 1 / viewport.zoom;
    ctx.lineWidth = lw;
    ctx.setLineDash([]);
    ctx.strokeStyle = '#fff';
    ctx.stroke();

    ctx.strokeStyle = '#000';
    ctx.setLineDash([4 / viewport.zoom, 4 / viewport.zoom]);
    ctx.lineDashOffset = -(dashOffset || 0) / viewport.zoom;
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.restore();
  }

  var edgeSegCache = new WeakMap();
  function _getEdgeSegments(mask) {
    var cached = edgeSegCache.get(mask);
    if (cached) return cached;
    var w = mask.width, h = mask.height;
    var d = mask.getContext('2d').getImageData(0, 0, w, h).data;
    var segs = [];
    // Horizontal edges: between row y-1 and row y, for y in 0..h.
    // Edge exists at column x if sampling(x, y-1) != sampling(x, y).
    // sampling(x, -1) and sampling(x, h) are treated as "outside" = 0.
    for (var y = 0; y <= h; y++) {
      var x = 0;
      while (x < w) {
        var above = (y > 0) ? d[((y - 1) * w + x) * 4 + 3] > 0 : false;
        var below = (y < h) ? d[(y * w + x) * 4 + 3] > 0 : false;
        if (above === below) { x++; continue; }
        var runStart = x;
        while (x < w) {
          var a = (y > 0) ? d[((y - 1) * w + x) * 4 + 3] > 0 : false;
          var b = (y < h) ? d[(y * w + x) * 4 + 3] > 0 : false;
          if (a === b) break;
          x++;
        }
        segs.push(runStart, y, x, y);
      }
    }
    // Vertical edges: between column x-1 and x, for x in 0..w.
    for (var xv = 0; xv <= w; xv++) {
      var yv = 0;
      while (yv < h) {
        var left = (xv > 0) ? d[(yv * w + (xv - 1)) * 4 + 3] > 0 : false;
        var right = (xv < w) ? d[(yv * w + xv) * 4 + 3] > 0 : false;
        if (left === right) { yv++; continue; }
        var runStart2 = yv;
        while (yv < h) {
          var l = (xv > 0) ? d[(yv * w + (xv - 1)) * 4 + 3] > 0 : false;
          var r = (xv < w) ? d[(yv * w + xv) * 4 + 3] > 0 : false;
          if (l === r) break;
          yv++;
        }
        segs.push(xv, runStart2, xv, yv);
      }
    }
    edgeSegCache.set(mask, segs);
    return segs;
  }

  // Draw an 8-handle resize bbox in screen space.
  // handles = array of {name, x, y} already in screen space.
  function drawResizeHandles(stageCanvas, screenRect, handles) {
    var ctx = stageCanvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // dashed bbox
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#ff8a1e';
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(screenRect.x + 0.5, screenRect.y + 0.5, screenRect.w, screenRect.h);
    ctx.setLineDash([]);
    // handles
    for (var i = 0; i < handles.length; i++) {
      var h = handles[i];
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#ff8a1e';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(h.x - 4, h.y - 4, 8, 8);
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  return {
    composite: composite,
    Viewport: Viewport,
    drawStage: drawStage,
    drawSelectionOutline: drawSelectionOutline,
    drawResizeHandles: drawResizeHandles
  };
})();
