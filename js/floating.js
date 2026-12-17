/* floating.js — ephemeral floating-pixel layer used by Move Pixels and Resize
 *
 * When the user starts moving or resizing a selection, we LIFT the selected
 * pixels off the active layer into an in-memory "floating" piece. The source
 * layer gets those pixels erased. On commit, the floating piece is drawn back
 * onto the active layer (possibly at a new position / size) and a single undo
 * step is pushed covering the whole transaction.
 *
 * This is why a second move doesn't pick up substrate: the pixels are already
 * detached, and the gap is already present in the source layer.
 *
 * State lives on App. It is NOT inside Doc. A floating piece renders on top of
 * the compositor output as an overlay (Render handles it).
 */
'use strict';

var Floating = (function () {

  // { layerId, canvas, x, y, mask, originBBox, preDoc, mode }
  //   layerId: which committed layer this came from
  //   canvas:  the lifted pixel data (same size as its originBBox)
  //   x, y:    doc-space top-left of the floating canvas (initially originBBox.x/y)
  //   mask:    optional alpha mask (same size as canvas) — subset of canvas that's "selected"
  //            Used to redraw the selection mask after commit.
  //   originBBox: {x,y,w,h} where it was lifted from (so we can restore on cancel)
  //   preDoc:  Doc snapshot before lift (for undo)
  //   mode:    'move' | 'resize'

  // Lift: build floating piece from active layer within doc-selection mask.
  // Returns { floating, newLayer } or null if nothing to lift.
  function lift(doc, layer, selectionMask) {
    var bb;
    if (selectionMask) {
      bb = Selection.bbox(selectionMask);
      if (!bb) return null;
    } else {
      // no selection — treat as whole layer visible bbox? For Move Pixels the spec
      // says "selected pixels", so if no selection we shouldn't lift.
      return null;
    }
    // Build a canvas sized to the bbox, containing the layer's pixels intersected
    // with the selection, placed at (bb.x, bb.y).
    var lifted = document.createElement('canvas');
    lifted.width = bb.w; lifted.height = bb.h;
    var lctx = lifted.getContext('2d');
    // Draw layer shifted so (bb.x, bb.y) -> (0, 0)
    lctx.drawImage(layer.canvas, layer.x - bb.x, layer.y - bb.y);
    // Clip by selection mask portion (also shifted)
    lctx.globalCompositeOperation = 'destination-in';
    // draw the selection mask region at origin
    var tmp = document.createElement('canvas');
    tmp.width = bb.w; tmp.height = bb.h;
    tmp.getContext('2d').drawImage(selectionMask, -bb.x, -bb.y);
    lctx.drawImage(tmp, 0, 0);
    lctx.globalCompositeOperation = 'source-over';

    // Erase those pixels from the layer: clone the layer's canvas and knock
    // out via destination-out using the lifted shape (which already represents
    // the exact alpha removed).
    var newLayerCanvas = Doc.cloneCanvas(layer.canvas);
    var elc = newLayerCanvas.getContext('2d');
    elc.globalCompositeOperation = 'destination-out';
    elc.drawImage(lifted, bb.x - layer.x, bb.y - layer.y);
    elc.globalCompositeOperation = 'source-over';

    return {
      floating: {
        layerId: layer.id,
        canvas: lifted,
        x: bb.x,
        y: bb.y,
        originBBox: { x: bb.x, y: bb.y, w: bb.w, h: bb.h },
        maskLocal: tmp   // alpha mask over lifted, same size
      },
      newLayerCanvas: newLayerCanvas
    };
  }

  // Draw a floating piece onto a composite canvas (used by Render.composite).
  function drawInto(ctx, floating) {
    if (!floating) return;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(floating.canvas, floating.x, floating.y);
    ctx.restore();
  }

  return { lift: lift, drawInto: drawInto };
})();
