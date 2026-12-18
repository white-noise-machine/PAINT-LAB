/* layers_panel.js — layers list UI with DnD reorder, rename, vis/lock, opacity/blend */
'use strict';

var LayersPanel = (function () {

  var _query = '';
  var _app = null;

  function applyFilter() {
    var list = document.getElementById('layer-list');
    if (list) list.classList.toggle('searching', !!_query);
    var rows = document.querySelectorAll('#layer-list .layer-row');
    var q = _query;
    rows.forEach(function (row) {
      if (!q) { row.classList.remove('search-hit'); return; }
      var nameEl = row.querySelector('.name');
      var name = (nameEl && nameEl.textContent) || '';
      var hit = name.toLowerCase().indexOf(q) !== -1;
      row.classList.toggle('search-hit', hit);
    });
  }

  function initSearch(app) {
    if (_app) return; // once
    _app = app;
    var input = document.getElementById('layer-search');
    var clear = document.getElementById('layer-search-clear');
    var wrap = input && input.parentElement;
    if (!input) return;
    input.addEventListener('input', function () {
      _query = input.value.trim().toLowerCase();
      if (wrap) wrap.classList.toggle('has-query', !!_query);
      applyFilter();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        input.value = ''; _query = '';
        if (wrap) wrap.classList.remove('has-query');
        applyFilter();
        input.blur();
      }
    });
    clear.addEventListener('click', function () {
      input.value = ''; _query = '';
      wrap.classList.remove('has-query');
      applyFilter();
      input.focus();
    });
  }

  function thumbCanvas(layer) {
    var c = document.createElement('canvas');
    c.width = 32; c.height = 24;
    var ctx = c.getContext('2d');
    var sw = layer.canvas.width, sh = layer.canvas.height;
    var r = Math.min(c.width / sw, c.height / sh);
    var dw = sw * r, dh = sh * r;
    ctx.drawImage(layer.canvas, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
    return c;
  }

  function render(app) {
    initSearch(app);
    var list = document.getElementById('layer-list');
    list.innerHTML = '';
    var doc = app.getDoc();
    // top first
    for (var i = doc.layers.length - 1; i >= 0; i--) {
      var L = doc.layers[i];
      var li = document.createElement('li');
      li.className = 'layer-row' + (L.id === doc.activeId ? ' active' : '');
      li.dataset.id = L.id;
      li.draggable = true;

      var vis = document.createElement('button');
      vis.className = 'vis' + (L.visible ? '' : ' off');
      vis.textContent = L.visible ? '●' : '○';
      vis.title = L.visible ? 'Hide' : 'Show';

      var lock = document.createElement('button');
      lock.className = 'lock' + (L.locked ? '' : ' off');
      lock.textContent = L.locked ? '🔒' : '·';
      lock.title = L.locked ? 'Unlock' : 'Lock';

      var tw = document.createElement('div');
      tw.className = 'thumb';
      tw.appendChild(thumbCanvas(L));

      var name = document.createElement('div');
      name.className = 'name';
      name.textContent = L.name;

      li.appendChild(vis); li.appendChild(lock); li.appendChild(tw); li.appendChild(name);
      list.appendChild(li);

      (function (L, li, vis, lock, name) {
        vis.addEventListener('click', function (e) {
          e.stopPropagation();
          app.commit(Doc.replaceLayer(app.getDoc(), L.id, { visible: !L.visible }));
        });
        lock.addEventListener('click', function (e) {
          e.stopPropagation();
          app.commit(Doc.replaceLayer(app.getDoc(), L.id, { locked: !L.locked }));
        });
        function ctrlSelectOpaque(e) {
          e.stopPropagation();
          var mode = 'replace';
          if (e.shiftKey && e.altKey) mode = 'intersect';
          else if (e.shiftKey) mode = 'add';
          else if (e.altKey) mode = 'subtract';
          app.selectOpaque(mode, L.id);
        }
        tw.addEventListener('click', function (e) {
          if (e.ctrlKey || e.metaKey) ctrlSelectOpaque(e);
        });
        li.addEventListener('click', function (e) {
          if (e.ctrlKey || e.metaKey) { ctrlSelectOpaque(e); return; }
          app.setActive(L.id);
        });
        li.addEventListener('mouseenter', function () { app.setHoverLayer(L, 0, 0, true); });
        li.addEventListener('mouseleave', function () { app.setHoverLayer(null, 0, 0); });
        function beginRename(e) {
          e.preventDefault();
          e.stopPropagation();
          name.setAttribute('contenteditable', 'true');
          name.focus();
          document.getSelection().selectAllChildren(name);
        }
        name.addEventListener('dblclick', beginRename);
        li.addEventListener('contextmenu', beginRename);
        name.addEventListener('blur', function () {
          name.removeAttribute('contenteditable');
          var v = name.textContent.trim() || 'Layer';
          if (v !== L.name) app.commit(Doc.replaceLayer(app.getDoc(), L.id, { name: v }));
        });
        name.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); name.blur(); }
          if (e.key === 'Escape') { name.textContent = L.name; name.blur(); }
        });

        // DnD reorder
        li.addEventListener('dragstart', function (e) {
          e.dataTransfer.setData('text/plain', L.id);
          e.dataTransfer.effectAllowed = 'move';
        });
        li.addEventListener('dragover', function (e) {
          e.preventDefault();
          var r = li.getBoundingClientRect();
          var above = (e.clientY - r.top) < r.height / 2;
          li.classList.toggle('drag-over-above', above);
          li.classList.toggle('drag-over-below', !above);
        });
        li.addEventListener('dragleave', function () {
          li.classList.remove('drag-over-above', 'drag-over-below');
        });
        li.addEventListener('drop', function (e) {
          e.preventDefault();
          var srcId = e.dataTransfer.getData('text/plain');
          if (!srcId || srcId === L.id) return;
          var r = li.getBoundingClientRect();
          var above = (e.clientY - r.top) < r.height / 2;
          li.classList.remove('drag-over-above', 'drag-over-below');
          app.reorderLayer(srcId, L.id, above ? 'above' : 'below');
        });
      })(L, li, vis, lock, name);
    }

    // slider / blend reflect active layer
    var active = Doc.findLayer(doc, doc.activeId);
    var op = document.getElementById('opacity-slider');
    var bl = document.getElementById('blend-select');
    if (active) {
      op.value = Math.round(active.opacity * 100);
      bl.value = active.blend;
    }
    applyFilter();
  }

  function scrollActiveIntoView() {
    var row = document.querySelector('.layer-row.active');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  // Put the given layer's name into edit mode with its text pre-selected.
  // Call after the row has been rendered (e.g. after an App.commit tick).
  function beginRename(id) {
    var row = document.querySelector('.layer-row[data-id="' + id + '"]');
    if (!row) return;
    var name = row.querySelector('.name');
    if (!name) return;
    name.setAttribute('contenteditable', 'true');
    name.focus();
    var sel = document.getSelection();
    sel.removeAllRanges();
    var range = document.createRange();
    range.selectNodeContents(name);
    sel.addRange(range);
  }

  return { render: render, scrollActiveIntoView: scrollActiveIntoView, beginRename: beginRename };
})();
