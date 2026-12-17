/* ui.js — single APP_TITLE source, status bar, menus, unload warning */
'use strict';

var UI = (function () {

  // ONE place to rename the app.
  var APP_TITLE = 'Paint Lab';

  function applyTitle() {
    document.title = APP_TITLE;
    var el = document.getElementById('app-title');
    if (el) el.textContent = APP_TITLE;
  }

  function setupUnloadWarning(app) {
    window.addEventListener('beforeunload', function (ev) {
      if (app.hasUnsavedChanges()) {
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
    s.textContent = doc ? (doc.width + ' × ' + doc.height + '  ·  ' + doc.layers.length + ' layer' + (doc.layers.length === 1 ? '' : 's')) : '';
  }
  function setZoomLabel(z) {
    document.getElementById('zoom-label').textContent = Math.round(z * 100) + '%';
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
    setHoverLabel: setHoverLabel
  };
})();
