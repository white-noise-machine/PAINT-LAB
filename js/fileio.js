/* fileio.js — open images, drag-drop, paste, export, OpenRaster read/write
 *
 * Zip writing is hand-rolled (store-only, no deflate — PNG is already
 * compressed). Reading uses the browser's DecompressionStream for the deflate
 * case so .ora files from Krita/GIMP open regardless of their compression.
 */
'use strict';

var FileIO = (function () {

  // ---------- small helpers ----------
  function readFileAsArrayBuffer(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
      r.readAsArrayBuffer(file);
    });
  }
  function readFileAsText(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
      r.readAsText(file);
    });
  }
  function loadImageFromBlob(blob) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); res(img); };
      img.onerror = function (e) { URL.revokeObjectURL(url); rej(e); };
      img.src = url;
    });
  }
  function imageToCanvas(img) {
    var c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
  }

  // ---------- CRC32 (for PNG not needed; for zip local+central) ----------
  var crcTable = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // ---------- ZIP writer (store / level 0 only) ----------
  function buildZip(entries) {
    // entries: [{ name: string, data: Uint8Array }]
    var enc = new TextEncoder();
    var parts = [];
    var centrals = [];
    var offset = 0;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var nameBytes = enc.encode(e.name);
      var data = e.data;
      var crc = crc32(data);

      // Local file header
      var lh = new Uint8Array(30 + nameBytes.length);
      var dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);          // version needed
      dv.setUint16(6, 0, true);           // flags
      dv.setUint16(8, 0, true);           // method: store
      dv.setUint16(10, 0, true);          // mod time
      dv.setUint16(12, 0, true);          // mod date
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true); // comp size
      dv.setUint32(22, data.length, true); // uncomp size
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);          // extra len
      lh.set(nameBytes, 30);
      parts.push(lh);
      parts.push(data);

      // Central dir record (built now, assembled later)
      var cd = new Uint8Array(46 + nameBytes.length);
      var dv2 = new DataView(cd.buffer);
      dv2.setUint32(0, 0x02014b50, true);
      dv2.setUint16(4, 20, true);  // version made by
      dv2.setUint16(6, 20, true);  // version needed
      dv2.setUint16(8, 0, true);   // flags
      dv2.setUint16(10, 0, true);  // method
      dv2.setUint16(12, 0, true);  // time
      dv2.setUint16(14, 0, true);  // date
      dv2.setUint32(16, crc, true);
      dv2.setUint32(20, data.length, true);
      dv2.setUint32(24, data.length, true);
      dv2.setUint16(28, nameBytes.length, true);
      dv2.setUint16(30, 0, true);  // extra len
      dv2.setUint16(32, 0, true);  // comment len
      dv2.setUint16(34, 0, true);  // disk
      dv2.setUint16(36, 0, true);  // internal attr
      dv2.setUint32(38, 0, true);  // external attr
      dv2.setUint32(42, offset, true);  // local header offset
      cd.set(nameBytes, 46);
      centrals.push(cd);

      offset += lh.length + data.length;
    }

    var centralOffset = offset;
    var centralSize = 0;
    for (var j = 0; j < centrals.length; j++) centralSize += centrals[j].length;

    var eocd = new Uint8Array(22);
    var dv3 = new DataView(eocd.buffer);
    dv3.setUint32(0, 0x06054b50, true);
    dv3.setUint16(4, 0, true);
    dv3.setUint16(6, 0, true);
    dv3.setUint16(8, entries.length, true);
    dv3.setUint16(10, entries.length, true);
    dv3.setUint32(12, centralSize, true);
    dv3.setUint32(16, centralOffset, true);
    dv3.setUint16(20, 0, true);

    var total = offset + centralSize + eocd.length;
    var out = new Uint8Array(total);
    var p = 0;
    for (var a = 0; a < parts.length; a++) { out.set(parts[a], p); p += parts[a].length; }
    for (var b = 0; b < centrals.length; b++) { out.set(centrals[b], p); p += centrals[b].length; }
    out.set(eocd, p);
    return out;
  }

  // ---------- ZIP reader ----------
  // Returns Promise<Map<name, Uint8Array>>. Handles store (0) and deflate (8)
  // via DecompressionStream.
  function readZip(ab) {
    var u8 = new Uint8Array(ab);
    var dv = new DataView(u8.buffer);
    // find EOCD (scan last 64k)
    var end = u8.length - 22;
    var minEnd = Math.max(0, u8.length - 65557);
    var eocdPos = -1;
    for (var i = end; i >= minEnd; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocdPos = i; break; }
    }
    if (eocdPos < 0) return Promise.reject(new Error('Not a zip (no EOCD)'));
    var entriesCount = dv.getUint16(eocdPos + 10, true);
    var centralSize = dv.getUint32(eocdPos + 12, true);
    var centralOff = dv.getUint32(eocdPos + 16, true);

    var results = new Map();
    var jobs = [];
    var p = centralOff;
    for (var n = 0; n < entriesCount; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) return Promise.reject(new Error('Bad central dir'));
      var method = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var uncompSize = dv.getUint32(p + 24, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var commentLen = dv.getUint16(p + 32, true);
      var localOff = dv.getUint32(p + 42, true);
      var name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;

      // Read local header to find actual data offset
      var lhNameLen = dv.getUint16(localOff + 26, true);
      var lhExtraLen = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + lhNameLen + lhExtraLen;
      var compData = u8.subarray(dataStart, dataStart + compSize);

      if (method === 0) {
        results.set(name, compData);
      } else if (method === 8) {
        jobs.push((function (name, comp) {
          var ds = new DecompressionStream('deflate-raw');
          var w = ds.writable.getWriter();
          w.write(comp); w.close();
          return new Response(ds.readable).arrayBuffer().then(function (ab) {
            results.set(name, new Uint8Array(ab));
          });
        })(name, compData));
      } else {
        return Promise.reject(new Error('Unsupported zip method ' + method + ' for ' + name));
      }
    }
    return Promise.all(jobs).then(function () { return results; });
  }

  // ---------- canvas -> PNG bytes ----------
  function canvasToPNGBytes(canvas) {
    return new Promise(function (res) {
      canvas.toBlob(function (b) {
        b.arrayBuffer().then(function (ab) { res(new Uint8Array(ab)); });
      }, 'image/png');
    });
  }

  // ---------- OpenRaster writer ----------
  // Spec: mimetype (first, store), stack.xml, data/*.png, Thumbnails/thumbnail.png,
  // mergedimage.png
  function writeOra(doc) {
    var enc = new TextEncoder();
    var entries = [];
    entries.push({ name: 'mimetype', data: enc.encode('image/openraster') });

    // Build stack.xml — layers bottom-first per spec? Spec: topmost layer first.
    var xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
    xml += '<image w="' + doc.width + '" h="' + doc.height + '" version="0.0.3">\n';
    xml += '  <stack>\n';
    // topmost first
    for (var i = doc.layers.length - 1; i >= 0; i--) {
      var L = doc.layers[i];
      var src = 'data/layer' + i + '.png';
      xml += '    <layer name="' + xmlEsc(L.name)
        + '" src="' + src
        + '" x="' + L.x + '" y="' + L.y
        + '" opacity="' + L.opacity.toFixed(4)
        + '" visibility="' + (L.visible ? 'visible' : 'hidden')
        + '" composite-op="' + blendToOra(L.blend)
        + '" />\n';
    }
    xml += '  </stack>\n</image>\n';
    entries.push({ name: 'stack.xml', data: enc.encode(xml) });

    var pngJobs = [];
    for (var j = 0; j < doc.layers.length; j++) {
      (function (idx, canvas) {
        pngJobs.push(canvasToPNGBytes(canvas).then(function (bytes) {
          entries.push({ name: 'data/layer' + idx + '.png', data: bytes });
        }));
      })(j, doc.layers[j].canvas);
    }

    var merged = Render.composite(doc);
    pngJobs.push(canvasToPNGBytes(merged).then(function (bytes) {
      entries.push({ name: 'mergedimage.png', data: bytes });
    }));

    if (typeof Todo !== 'undefined' && Todo.getContent) {
      var todoHtml = Todo.getContent();
      if (todoHtml) {
        entries.push({ name: 'paint_lab/todo.html', data: enc.encode(todoHtml) });
      }
    }

    // thumbnail (max 256)
    var thumb = document.createElement('canvas');
    var r = Math.min(256 / doc.width, 256 / doc.height, 1);
    thumb.width = Math.max(1, Math.round(doc.width * r));
    thumb.height = Math.max(1, Math.round(doc.height * r));
    thumb.getContext('2d').drawImage(merged, 0, 0, thumb.width, thumb.height);
    pngJobs.push(canvasToPNGBytes(thumb).then(function (bytes) {
      entries.push({ name: 'Thumbnails/thumbnail.png', data: bytes });
    }));

    return Promise.all(pngJobs).then(function () {
      // Ensure mimetype stays first — sort keeps it at index 0 because it's
      // already there; re-sort stable.
      entries.sort(function (a, b) {
        if (a.name === 'mimetype') return -1;
        if (b.name === 'mimetype') return 1;
        return 0;
      });
      return buildZip(entries);
    });
  }

  function xmlEsc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c];
    });
  }

  var blendMap = {
    'source-over': 'svg:src-over',
    'multiply': 'svg:multiply',
    'screen': 'svg:screen',
    'overlay': 'svg:overlay',
    'darken': 'svg:darken',
    'lighten': 'svg:lighten',
    'color-dodge': 'svg:color-dodge',
    'color-burn': 'svg:color-burn',
    'hard-light': 'svg:hard-light',
    'soft-light': 'svg:soft-light',
    'difference': 'svg:difference',
    'exclusion': 'svg:exclusion',
    'hue': 'svg:hue',
    'saturation': 'svg:saturation',
    'color': 'svg:color',
    'luminosity': 'svg:luminosity'
  };
  function blendToOra(b) { return blendMap[b] || 'svg:src-over'; }
  function blendFromOra(s) {
    for (var k in blendMap) if (blendMap[k] === s) return k;
    return 'source-over';
  }

  // ---------- OpenRaster reader ----------
  function readOra(ab) {
    return readZip(ab).then(function (files) {
      var xmlBytes = files.get('stack.xml');
      if (!xmlBytes) throw new Error('No stack.xml in .ora');
      var xmlStr = new TextDecoder().decode(xmlBytes);
      var parser = new DOMParser();
      var xdoc = parser.parseFromString(xmlStr, 'application/xml');
      var image = xdoc.querySelector('image');
      var W = parseInt(image.getAttribute('w'), 10) || 1;
      var H = parseInt(image.getAttribute('h'), 10) || 1;
      var nodes = Array.from(xdoc.querySelectorAll('layer'));
      // Reverse so bottom-first (our storage convention)
      nodes.reverse();
      var layerJobs = nodes.map(function (ln) {
        var src = ln.getAttribute('src');
        var bytes = files.get(src);
        if (!bytes) throw new Error('Missing layer: ' + src);
        var blob = new Blob([bytes], { type: 'image/png' });
        return loadImageFromBlob(blob).then(function (img) {
          return Doc.newLayer({
            name: ln.getAttribute('name') || 'Layer',
            canvas: imageToCanvas(img),
            x: parseInt(ln.getAttribute('x'), 10) || 0,
            y: parseInt(ln.getAttribute('y'), 10) || 0,
            opacity: parseFloat(ln.getAttribute('opacity') || '1'),
            visible: (ln.getAttribute('visibility') || 'visible') !== 'hidden',
            blend: blendFromOra(ln.getAttribute('composite-op') || 'svg:src-over')
          });
        });
      });
      return Promise.all(layerJobs).then(function (layers) {
        var todoBytes = files.get('paint_lab/todo.html');
        if (todoBytes && typeof Todo !== 'undefined' && Todo.setContent) {
          Todo.setContent(new TextDecoder().decode(todoBytes));
        }
        return Doc.newDoc({ width: W, height: H, layers: layers });
      });
    });
  }

  // ---------- public open-from-file ----------
  function openFile(file) {
    var name = file.name.toLowerCase();
    if (name.endsWith('.ora')) {
      return readFileAsArrayBuffer(file).then(readOra).then(function (doc) {
        return { kind: 'doc', doc: doc };
      });
    }
    return loadImageFromBlob(file).then(function (img) {
      var canvas = imageToCanvas(img);
      return {
        kind: 'image',
        canvas: canvas,
        layer: Doc.newLayer({ name: file.name.replace(/\.[^.]+$/, '') || 'Image', canvas: canvas })
      };
    });
  }

  // ---------- export ----------
  // Save a blob. Prefers the File System Access API (native Save dialog) when
  // available — needed because some Chromium-derived browsers (e.g. Comet)
  // intercept <a download> clicks on blob: URLs and copy them to the clipboard
  // instead of downloading. Falls back to the legacy <a download> trick.
  // Write a blob to disk.
  // - If `existingHandle` is given and writable, overwrites silently (no dialog).
  // - Otherwise opens the save dialog (via showSaveFilePicker if available) and
  //   returns the new FileSystemFileHandle for callers to retain.
  // Returns Promise<FileSystemFileHandle | null>. null = legacy download path
  // (no handle available) or user cancelled.
  // Accept-types for each format. Kept here so saveAs can pre-pick a handle
  // before the (potentially slow) blob is built — critical because
  // showSaveFilePicker requires a fresh user-activation gesture, and multi-step
  // async blob generation (e.g. OpenRaster PNG-encoding every layer) expires
  // it, triggering the <a download> fallback into the default Downloads folder.
  var ACCEPT = {
    png: [{ description: 'PNG image', accept: { 'image/png': ['.png'] } }],
    jpg: [{ description: 'JPEG image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } }],
    ora: [{ description: 'OpenRaster layered image', accept: { 'application/octet-stream': ['.ora'] } }]
  };
  var DEFAULT_NAME = { png: 'image.png', jpg: 'image.jpg', ora: 'image.ora' };

  // Pick a destination handle while we still have user activation.
  // Resolves to a FileSystemFileHandle, or null if user cancelled or the
  // picker API is unavailable (caller should use the legacy download path).
  function pickSaveHandle(fmt, filename) {
    if (!window.showSaveFilePicker) return Promise.resolve(null);
    return window.showSaveFilePicker({
      suggestedName: filename || DEFAULT_NAME[fmt],
      types: ACCEPT[fmt] || []
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return null;
      console.warn('showSaveFilePicker failed', err);
      return null;
    });
  }

  // Write a blob to an already-picked handle. REFUSES to open the writable
  // if the blob is null/empty — createWritable() truncates the file the
  // moment it opens, so a bad blob would otherwise leave a 0-byte file on
  // disk. Rejecting instead preserves the previous version.
  function writeToHandle(blob, handle) {
    if (!blob || typeof blob.size !== 'number' || blob.size === 0) {
      return Promise.reject(new Error(
        'Refusing to write empty blob (size=' + (blob && blob.size) +
        '). Previous file preserved.'
      ));
    }
    return handle.createWritable().then(function (w) {
      return w.write(blob).then(function () { return w.close(); });
    }).then(function () { return handle; });
  }

  function saveBlob(blob, filename, acceptTypes, existingHandle) {
    if (!blob || !blob.size) {
      return Promise.reject(new Error('Refusing to save empty blob. Previous file preserved.'));
    }
    if (existingHandle && existingHandle.createWritable) {
      return existingHandle.createWritable().then(function (w) {
        return w.write(blob).then(function () { return w.close(); });
      }).then(function () { return existingHandle; })
        .catch(function (err) {
          console.warn('overwrite failed, falling back to picker', err);
          return _pickAndWrite(blob, filename, acceptTypes);
        });
    }
    return _pickAndWrite(blob, filename, acceptTypes);
  }
  function _pickAndWrite(blob, filename, acceptTypes) {
    if (!blob || !blob.size) {
      return Promise.reject(new Error('Refusing to save empty blob.'));
    }
    if (window.showSaveFilePicker) {
      return window.showSaveFilePicker({
        suggestedName: filename,
        types: acceptTypes || []
      }).then(function (handle) {
        return handle.createWritable().then(function (w) {
          return w.write(blob).then(function () { return w.close(); });
        }).then(function () { return handle; });
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return null;
        console.warn('showSaveFilePicker failed, using fallback', err);
        _legacyDownload(blob, filename);
        return null;
      });
    }
    _legacyDownload(blob, filename);
    return Promise.resolve(null);
  }
  function _legacyDownload(blob, filename) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a); a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 2000);  // give the browser time to actually start the download
  }

  function exportPNG(doc, filename, handle) {
    var merged = Render.composite(doc);
    return new Promise(function (res) {
      merged.toBlob(function (b) {
        res(saveBlob(b, filename || 'image.png', [
          { description: 'PNG image', accept: { 'image/png': ['.png'] } }
        ], handle));
      }, 'image/png');
    });
  }
  function exportJPG(doc, filename, handle) {
    var merged = Render.composite(doc);
    var flat = document.createElement('canvas');
    flat.width = doc.width; flat.height = doc.height;
    var ctx = flat.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(merged, 0, 0);
    return new Promise(function (res) {
      flat.toBlob(function (b) {
        res(saveBlob(b, filename || 'image.jpg', [
          { description: 'JPEG image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } }
        ], handle));
      }, 'image/jpeg', 0.92);
    });
  }
  // Build the output blob for a given format. Used by the pick-first save flow.
  // REJECTS if the encoder yields null/empty bytes, so the save path never
  // tries to write a zero-byte file.
  function buildBlob(fmt, doc) {
    function toBlobOr(c, type, quality) {
      return new Promise(function (res, rej) {
        c.toBlob(function (b) {
          if (!b || !b.size) rej(new Error('Encoder returned empty blob for ' + type));
          else res(b);
        }, type, quality);
      });
    }
    if (fmt === 'png') {
      return toBlobOr(Render.composite(doc), 'image/png');
    }
    if (fmt === 'jpg') {
      var m = Render.composite(doc);
      var flat = document.createElement('canvas');
      flat.width = doc.width; flat.height = doc.height;
      var ctx = flat.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, flat.width, flat.height);
      ctx.drawImage(m, 0, 0);
      return toBlobOr(flat, 'image/jpeg', 0.92);
    }
    // ora
    return writeOra(doc).then(function (bytes) {
      if (!bytes || !bytes.length) throw new Error('writeOra produced empty output');
      var blob = new Blob([bytes], { type: 'application/octet-stream' });
      if (!blob.size) throw new Error('OpenRaster blob is empty');
      return blob;
    });
  }

  function saveOra(doc, filename, handle) {
    return writeOra(doc).then(function (bytes) {
      var blob = new Blob([bytes], { type: 'image/openraster' });
      return saveBlob(blob, filename || 'image.ora', [
        { description: 'OpenRaster layered image', accept: { 'image/openraster': ['.ora'] } }
      ], handle);
    });
  }

  return {
    openFile: openFile,
    exportPNG: exportPNG,
    exportJPG: exportJPG,
    saveOra: saveOra,
    pickSaveHandle: pickSaveHandle,
    writeToHandle: writeToHandle,
    buildBlob: buildBlob,
    legacyDownload: _legacyDownload,
    defaultName: function (fmt) { return DEFAULT_NAME[fmt]; },
    writeOra: writeOra,     // exposed for tests
    readOra: readOra,       // exposed for tests
    loadImageFromBlob: loadImageFromBlob,
    imageToCanvas: imageToCanvas
  };
})();
