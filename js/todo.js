/* todo.js — simple draggable/resizable to-do panel. Persists to localStorage. */
'use strict';

var Todo = (function () {
  var STORAGE_CONTENT = 'paint_lab.todo.content';
  var STORAGE_LAYOUT = 'paint_lab.todo.layout';
  var DEFAULT_CONTENT = '<ul><li>First thing</li><li>Second thing</li></ul>';
  var _panel = null;
  var _editor = null;
  var _saveTimer = null;

  function _load(key, fallback) {
    try { var v = localStorage.getItem(key); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function _save(key, v) { try { localStorage.setItem(key, v); } catch (e) {} }

  function _loadLayout() {
    try { return JSON.parse(_load(STORAGE_LAYOUT, 'null')) || null; }
    catch (e) { return null; }
  }
  function _saveLayout() {
    if (!_panel) return;
    _save(STORAGE_LAYOUT, JSON.stringify({
      x: _panel.offsetLeft, y: _panel.offsetTop,
      w: _panel.offsetWidth, h: _panel.offsetHeight
    }));
  }

  function _build() {
    _panel = document.createElement('div');
    _panel.id = 'todo-panel';
    _panel.className = 'todo-panel hidden';
    _panel.innerHTML =
      '<div class="todo-head">' +
        '<span class="todo-title">To-Do</span>' +
        '<button class="todo-close" title="Close">×</button>' +
      '</div>' +
      '<div class="todo-body" contenteditable="true" spellcheck="false"></div>' +
      '<div class="todo-resize" title="Resize"></div>';
    document.body.appendChild(_panel);

    _editor = _panel.querySelector('.todo-body');
    _editor.innerHTML = _load(STORAGE_CONTENT, DEFAULT_CONTENT);
    _editor.addEventListener('input', function () {
      clearTimeout(_saveTimer);
      _saveTimer = setTimeout(function () {
        _save(STORAGE_CONTENT, _editor.innerHTML);
      }, 300);
    });
    _editor.addEventListener('blur', function () {
      clearTimeout(_saveTimer);
      _save(STORAGE_CONTENT, _editor.innerHTML);
    });

    _panel.querySelector('.todo-close').addEventListener('click', hide);

    var layout = _loadLayout();
    if (layout) {
      _panel.style.left = layout.x + 'px';
      _panel.style.top = layout.y + 'px';
      _panel.style.width = layout.w + 'px';
      _panel.style.height = layout.h + 'px';
    } else {
      _panel.style.left = '80px';
      _panel.style.top = '80px';
      _panel.style.width = '280px';
      _panel.style.height = '320px';
    }

    _wireDrag(_panel.querySelector('.todo-head'));
    _wireResize(_panel.querySelector('.todo-resize'));
  }

  function _wireDrag(handle) {
    handle.addEventListener('mousedown', function (e) {
      if (e.target.closest('.todo-close')) return;
      e.preventDefault();
      var startX = e.clientX, startY = e.clientY;
      var origL = _panel.offsetLeft, origT = _panel.offsetTop;
      function mm(ev) {
        _panel.style.left = (origL + ev.clientX - startX) + 'px';
        _panel.style.top = (origT + ev.clientY - startY) + 'px';
      }
      function mu() {
        window.removeEventListener('mousemove', mm);
        window.removeEventListener('mouseup', mu);
        _saveLayout();
      }
      window.addEventListener('mousemove', mm);
      window.addEventListener('mouseup', mu);
    });
  }

  function _wireResize(handle) {
    handle.addEventListener('mousedown', function (e) {
      e.preventDefault(); e.stopPropagation();
      var startX = e.clientX, startY = e.clientY;
      var origW = _panel.offsetWidth, origH = _panel.offsetHeight;
      function mm(ev) {
        var w = Math.max(200, origW + ev.clientX - startX);
        var h = Math.max(140, origH + ev.clientY - startY);
        _panel.style.width = w + 'px';
        _panel.style.height = h + 'px';
      }
      function mu() {
        window.removeEventListener('mousemove', mm);
        window.removeEventListener('mouseup', mu);
        _saveLayout();
      }
      window.addEventListener('mousemove', mm);
      window.addEventListener('mouseup', mu);
    });
  }

  function show() {
    if (!_panel) _build();
    _panel.classList.remove('hidden');
  }
  function hide() {
    if (_panel) _panel.classList.add('hidden');
  }
  function toggle() {
    if (!_panel) _build();
    _panel.classList.toggle('hidden');
  }

  function getContent() {
    if (_editor) return _editor.innerHTML;
    return _load(STORAGE_CONTENT, '');
  }
  function setContent(html) {
    _save(STORAGE_CONTENT, html || '');
    if (_editor) _editor.innerHTML = html || '';
  }

  return { show: show, hide: hide, toggle: toggle, getContent: getContent, setContent: setContent };
})();
