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

  // Marching ants outline for a selection mask. Drawn directly on the stage
  // canvas AFTER drawStage, in screen space. Only the bbox is stroked — for
  // non-rect masks (wand) this is an approximation of the selection shape.
  // Proper contour tracing is a Stage 3 polish item.
  function drawSelectionOutline(stageCanvas, mask, viewport, dashOffset) {
    if (!mask) return;
    var bb = Selection.bbox(mask);
    if (!bb) return;
    var ctx = stageCanvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var p1 = viewport.docToScreen(bb.x, bb.y);
    var p2 = viewport.docToScreen(bb.x + bb.w, bb.y + bb.h);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#fff';
    ctx.setLineDash([]);
    ctx.strokeRect(p1.x + 0.5, p1.y + 0.5, p2.x - p1.x, p2.y - p1.y);
    ctx.strokeStyle = '#000';
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -(dashOffset || 0);
    ctx.strokeRect(p1.x + 0.5, p1.y + 0.5, p2.x - p1.x, p2.y - p1.y);
    ctx.setLineDash([]);
    ctx.restore();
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
