/* doc.js — immutable document model + history
 *
 * A Doc is treated as frozen (shallow-frozen for cheap safety). Edits make a
 * new Doc. Layers are plain objects; their .canvas fields are NEVER mutated
 * once committed — see cloneCanvas() for how to edit.
 */
'use strict';

var Doc = (function () {

  var nextIdN = 1;
  function newId() { return 'L' + (nextIdN++); }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, w | 0);
    c.height = Math.max(1, h | 0);
    return c;
  }

  function cloneCanvas(src) {
    var c = makeCanvas(src.width, src.height);
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  // Create a new layer. If canvas omitted, a transparent one at doc size is made.
  function newLayer(opts) {
    opts = opts || {};
    var canvas = opts.canvas;
    if (!canvas) canvas = makeCanvas(opts.width || 1, opts.height || 1);
    return Object.freeze({
      id: opts.id || newId(),
      name: opts.name || 'Layer',
      visible: opts.visible !== false,
      locked: !!opts.locked,
      opacity: opts.opacity == null ? 1 : opts.opacity,
      blend: opts.blend || 'source-over',
      x: opts.x || 0,
      y: opts.y || 0,
      canvas: canvas
    });
  }

  // Build a doc. layers = bottom to top.
  function newDoc(opts) {
    var layers = (opts.layers || []).slice();
    var activeId = opts.activeId;
    if (!activeId && layers.length) activeId = layers[layers.length - 1].id;
    var d = {
      width: opts.width,
      height: opts.height,
      layers: Object.freeze(layers),
      activeId: activeId,
      selection: opts.selection || null
    };
    return Object.freeze(d);
  }

  // Return doc with layers mapped; new layer objects where fn returns one.
  function mapLayers(doc, fn) {
    var out = doc.layers.map(fn);
    return newDoc({
      width: doc.width, height: doc.height,
      layers: out, activeId: doc.activeId, selection: doc.selection
    });
  }

  function replaceLayer(doc, id, patch) {
    return mapLayers(doc, function (L) {
      if (L.id !== id) return L;
      var merged = Object.assign({}, L, patch);
      // ensure immutable shape re-frozen via newLayer
      return Object.freeze(merged);
    });
  }

  function findLayer(doc, id) {
    for (var i = 0; i < doc.layers.length; i++) if (doc.layers[i].id === id) return doc.layers[i];
    return null;
  }

  function layerIndex(doc, id) {
    for (var i = 0; i < doc.layers.length; i++) if (doc.layers[i].id === id) return i;
    return -1;
  }

  // ---------- history ----------
  // Cap by approximate memory, counting each unique canvas once.
  var HISTORY_BYTES_CAP = 256 * 1024 * 1024; // 256 MB

  function canvasBytes(c) { return (c.width | 0) * (c.height | 0) * 4; }

  function History() {
    this.past = [];
    this.future = [];
  }
  History.prototype.push = function (doc) {
    // doc = NEW committed state. Caller should have the previous current state
    // already in past (via commitFromSnapshot or push(initial) at bootstrap).
    this.past.push(doc);
    this.future.length = 0;
    this._trim();
  };
  History.prototype.current = function () {
    return this.past[this.past.length - 1] || null;
  };
  History.prototype.canUndo = function () { return this.past.length > 1; };
  History.prototype.canRedo = function () { return this.future.length > 0; };
  History.prototype.undo = function () {
    if (!this.canUndo()) return null;
    this.future.push(this.past.pop());
    return this.current();
  };
  History.prototype.redo = function () {
    if (!this.canRedo()) return null;
    var d = this.future.pop();
    this.past.push(d);
    return d;
  };
  History.prototype._trim = function () {
    // measure unique canvases across past+future
    // Always keep at least MIN_UNDO prior states so undo doesn't go permanently
    // dead on large docs that exceed the byte cap in a single state.
    var MIN_UNDO = 10;
    while (this.past.length > MIN_UNDO) {
      var seen = new Set();
      var bytes = 0;
      function tally(doc) {
        for (var i = 0; i < doc.layers.length; i++) {
          var c = doc.layers[i].canvas;
          if (!seen.has(c)) { seen.add(c); bytes += canvasBytes(c); }
        }
      }
      for (var i = 0; i < this.past.length; i++) tally(this.past[i]);
      for (var j = 0; j < this.future.length; j++) tally(this.future[j]);
      if (bytes <= HISTORY_BYTES_CAP) break;
      this.past.shift();
    }
  };

  return {
    newId: newId,
    makeCanvas: makeCanvas,
    cloneCanvas: cloneCanvas,
    newLayer: newLayer,
    newDoc: newDoc,
    mapLayers: mapLayers,
    replaceLayer: replaceLayer,
    findLayer: findLayer,
    layerIndex: layerIndex,
    History: History
  };
})();
