/* autosave.js — IndexedDB snapshot store for crash/reload safety.
 *
 * Not automatic. Call Autosave.snapshot(doc, label) from a manual command
 * (keyboard shortcut) and from beforeunload. The store keeps the newest 3
 * snapshots; older ones are pruned.
 *
 * Canvas pixels are encoded as PNG blobs. A WeakMap keyed by the canvas
 * caches the encoded blob, so repeated snapshots of a doc whose layers are
 * mostly unchanged re-encode only the layers that actually changed. The
 * Doc model shares canvas references across history states, so this is
 * what makes snapshotting cheap.
 */
'use strict';

var Autosave = (function () {

  var DB_NAME = 'paint_lab_autosave';
  var DB_VERSION = 1;
  var STORE = 'snapshots';
  var MAX_SNAPSHOTS = 3;

  var pngCache = new WeakMap(); // canvas -> Promise<Blob>

  function openDB() {
    return new Promise(function (res, rej) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error); };
    });
  }

  function _tx(db, mode) {
    return db.transaction(STORE, mode).objectStore(STORE);
  }

  function _encodeCanvas(canvas) {
    var cached = pngCache.get(canvas);
    if (cached) return cached;
    var p = new Promise(function (res, rej) {
      canvas.toBlob(function (b) {
        if (!b || !b.size) rej(new Error('PNG encode failed'));
        else res(b);
      }, 'image/png');
    });
    pngCache.set(canvas, p);
    return p;
  }

  function _decodeCanvas(blob) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        res(c);
      };
      img.onerror = function (e) { URL.revokeObjectURL(url); rej(e); };
      img.src = url;
    });
  }

  // Build the serializable record from a live Doc. Returns a Promise.
  function _buildRecord(doc, label) {
    var layerBlobs = doc.layers.map(function (L) {
      return _encodeCanvas(L.canvas).then(function (blob) {
        return {
          id: L.id, name: L.name,
          visible: L.visible, locked: L.locked,
          opacity: L.opacity, blend: L.blend,
          x: L.x, y: L.y,
          w: L.canvas.width, h: L.canvas.height,
          png: blob
        };
      });
    });
    var selPromise = null;
    if (doc.selection) {
      selPromise = _encodeCanvas(doc.selection).then(function (blob) {
        return { w: doc.selection.width, h: doc.selection.height, png: blob };
      });
    }
    return Promise.all([Promise.all(layerBlobs), selPromise]).then(function (parts) {
      return {
        savedAt: Date.now(),
        label: label || 'manual',
        width: doc.width,
        height: doc.height,
        activeId: doc.activeId,
        layers: parts[0],
        selection: parts[1]
      };
    });
  }

  function _prune(db) {
    return new Promise(function (res) {
      var store = _tx(db, 'readwrite');
      var items = [];
      store.openCursor().onsuccess = function (ev) {
        var cur = ev.target.result;
        if (cur) { items.push({ id: cur.value.id, savedAt: cur.value.savedAt }); cur.continue(); }
        else {
          items.sort(function (a, b) { return b.savedAt - a.savedAt; });
          var kill = items.slice(MAX_SNAPSHOTS);
          var delStore = _tx(db, 'readwrite');
          kill.forEach(function (k) { delStore.delete(k.id); });
          res();
        }
      };
    });
  }

  // Store a snapshot of the given doc. Returns a Promise.
  function snapshot(doc, label) {
    if (!doc) return Promise.reject(new Error('no doc'));
    return openDB().then(function (db) {
      return _buildRecord(doc, label).then(function (rec) {
        return new Promise(function (res, rej) {
          var req = _tx(db, 'readwrite').add(rec);
          req.onsuccess = function () { rec.id = req.result; res(rec); };
          req.onerror = function () { rej(req.error); };
        });
      }).then(function (rec) {
        return _prune(db).then(function () { return rec; });
      });
    });
  }

  // List saved snapshots, newest first. Each item: { id, savedAt, label,
  // width, height, layerCount }.
  function list() {
    return openDB().then(function (db) {
      return new Promise(function (res) {
        var out = [];
        _tx(db, 'readonly').openCursor().onsuccess = function (ev) {
          var cur = ev.target.result;
          if (cur) {
            var v = cur.value;
            out.push({
              id: v.id, savedAt: v.savedAt, label: v.label,
              width: v.width, height: v.height, layerCount: v.layers.length
            });
            cur.continue();
          } else {
            out.sort(function (a, b) { return b.savedAt - a.savedAt; });
            res(out);
          }
        };
      });
    });
  }

  // Load a snapshot back into a live Doc. Returns a Promise<Doc>.
  function load(id) {
    return openDB().then(function (db) {
      return new Promise(function (res, rej) {
        var req = _tx(db, 'readonly').get(id);
        req.onsuccess = function () {
          var rec = req.result;
          if (!rec) return rej(new Error('snapshot not found'));
          res(rec);
        };
        req.onerror = function () { rej(req.error); };
      });
    }).then(function (rec) {
      var layerPromises = rec.layers.map(function (Lrec) {
        return _decodeCanvas(Lrec.png).then(function (c) {
          return Doc.newLayer({
            id: Lrec.id, name: Lrec.name,
            visible: Lrec.visible, locked: Lrec.locked,
            opacity: Lrec.opacity, blend: Lrec.blend,
            x: Lrec.x, y: Lrec.y,
            canvas: c
          });
        });
      });
      var selPromise = rec.selection
        ? _decodeCanvas(rec.selection.png)
        : Promise.resolve(null);
      return Promise.all([Promise.all(layerPromises), selPromise]).then(function (parts) {
        return Doc.newDoc({
          width: rec.width, height: rec.height,
          layers: parts[0], activeId: rec.activeId,
          selection: parts[1]
        });
      });
    });
  }

  function remove(id) {
    return openDB().then(function (db) {
      return new Promise(function (res, rej) {
        var req = _tx(db, 'readwrite').delete(id);
        req.onsuccess = function () { res(); };
        req.onerror = function () { rej(req.error); };
      });
    });
  }

  // Ask the browser to mark our origin's storage as "please don't evict."
  // Best-effort; silently resolves either way.
  function requestPersist() {
    if (navigator.storage && navigator.storage.persist) {
      return navigator.storage.persist().catch(function () { return false; });
    }
    return Promise.resolve(false);
  }

  return {
    snapshot: snapshot,
    list: list,
    load: load,
    remove: remove,
    requestPersist: requestPersist,
    MAX_SNAPSHOTS: MAX_SNAPSHOTS
  };
})();
