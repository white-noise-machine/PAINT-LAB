/* ui.js — single APP_TITLE source, status bar, menus, unload warning */
'use strict';

var UI = (function () {

  // ONE place to rename the app.
  var APP_TITLE = 'Paint Lab';

  function applyTitle(filename, dirty) {
    var base = filename ? (filename + ' — ' + APP_TITLE) : APP_TITLE;
    var full = dirty ? ('• ' + base) : base;
    document.title = full;
    var el = document.getElementById('app-title');
    if (el) el.textContent = full;
  }

  var _toastTimer = null;
  function flashToast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (_toastTimer) clearTimeout(_toastTimer);
    _toastTimer = setTimeout(function () {
      el.classList.remove('show');
      _toastTimer = setTimeout(function () { el.textContent = ''; }, 250);
    }, 1500);
  }

  function setupUnloadWarning(app) {
    window.addEventListener('beforeunload', function (ev) {
      if (app.hasUnsavedChanges()) {
        // Fire a best-effort snapshot to IndexedDB. The browser gives us a
        // small window during unload; this won't always complete on hard
        // crashes but reliably works on tab close / reload / navigation.
        if (app._unloadSnapshot) app._unloadSnapshot();
        ev.preventDefault();
        ev.returnValue = '';
        return '';
      }
    });
  }

  function setStatusHover(name) {
    var el = document.getElementById('status-hover');
    if (!name) { el.textContent = '—'; return; }
    el.innerHTML = 'Layer: <b></b>';
    el.querySelector('b').textContent = name;
  }
  function setStatusPos(x, y) {
    document.getElementById('status-pos').textContent = Math.floor(x) + ', ' + Math.floor(y);
  }
  function setStatusDoc(doc) {
    var s = document.getElementById('status-doc');
    if (!doc) { s.textContent = ''; return; }
    var txt = doc.width + ' × ' + doc.height + '  ·  ' + doc.layers.length + ' layer' + (doc.layers.length === 1 ? '' : 's');
    if (doc.selection) {
      var bb = Selection.bbox(doc.selection);
      if (bb) txt += '  ·  sel ' + bb.w + ' × ' + bb.h;
    }
    s.textContent = txt;
  }
  var ZOOM_MIN = 0.05, ZOOM_MAX = 64, ZOOM_SLIDER_MAX = 1000;
  function zoomToSlider(z) {
    z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    return Math.round(ZOOM_SLIDER_MAX * Math.log(z / ZOOM_MIN) / Math.log(ZOOM_MAX / ZOOM_MIN));
  }
  function sliderToZoom(v) {
    v = Math.max(0, Math.min(ZOOM_SLIDER_MAX, v));
    return ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, v / ZOOM_SLIDER_MAX);
  }
  function setZoomLabel(z) {
    var pct = Math.round(z * 100) + '%';
    document.getElementById('zoom-label').textContent = pct;
    var sv = document.getElementById('status-zoom-val');
    if (sv) sv.textContent = pct;
    var sl = document.getElementById('status-zoom-slider');
    if (sl && document.activeElement !== sl) sl.value = zoomToSlider(z);
  }

  // Hover label near cursor
  function setHoverLabel(text, sx, sy, vpEl) {
    var el = document.getElementById('hover-label');
    if (!text) { el.style.display = 'none'; return; }
    el.textContent = text;
    el.style.display = 'block';
    var r = vpEl.getBoundingClientRect();
    var pad = 12;
    var left = sx + pad;
    var top = sy + pad;
    if (left + el.offsetWidth > r.width - 4) left = sx - el.offsetWidth - pad;
    if (top + el.offsetHeight > r.height - 4) top = sy - el.offsetHeight - pad;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  return {
    APP_TITLE: APP_TITLE,
    applyTitle: applyTitle,
    setupUnloadWarning: setupUnloadWarning,
    setStatusHover: setStatusHover,
    setStatusPos: setStatusPos,
    setStatusDoc: setStatusDoc,
    setZoomLabel: setZoomLabel,
    sliderToZoom: sliderToZoom,
    zoomToSlider: zoomToSlider,
    setHoverLabel: setHoverLabel,
    flashToast: flashToast
  };
})();
