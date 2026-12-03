/* =========================================================
   presenter.js — modo apresentação em tela cheia

   A apresentação é uma "fila" única, montada na ordem estrita:
     Grupo 1 (capa) → blocos na ordem escolhida → arquivos → páginas do PDF
     Grupo 2 (capa) → ...
     ... → Fim
   As setas andam por essa fila sem parar entre grupos.
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var root, stage, els = {};
  var items = [];
  var snap = null;           // cópia do estado no momento em que a apresentação começou
  var idx = 0;
  var ctrl = null;
  var token = 0;
  var isOpen = false;
  var enteredFullscreen = false;
  var idleTimer = null;
  var hintTimer = null;
  var resizeTimer = null;
  var touchStart = null;
  var onCloseCallback = null;

  /* ---------- Monta a fila de itens ---------- */
  function buildItems(state) {
    var list = [];
    var order = App.orderKeys(state.settings);
    var s = state.settings || {};
    state.groups.forEach(function (g, gi) {
      if (s.groupCover) list.push({ type: 'cover', gi: gi });
      order.forEach(function (bk, bi) {
        var files = (g.blocks && g.blocks[bk]) || [];
        if (!files.length) {
          if (!s.skipEmpty) list.push({ type: 'empty', gi: gi, bk: bk, bi: bi });
          return;
        }
        files.forEach(function (f, fi) {
          list.push({ type: 'file', gi: gi, bk: bk, bi: bi, fi: fi, fcount: files.length, file: f });
        });
      });
    });
    list.push({ type: 'end' });
    return list;
  }

  /* ---------- Tela cheia ---------- */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }

  function requestFs() {
    var fn = root.requestFullscreen || root.webkitRequestFullscreen;
    if (!fn) return;
    try {
      var r = fn.call(root);
      if (r && r.catch) r.catch(function () { /* navegador recusou: segue sem tela cheia */ });
    } catch (e) { /* ignora */ }
  }

  function exitFs() {
    if (!fsElement()) return;
    var fn = document.exitFullscreen || document.webkitExitFullscreen;
    try {
      var r = fn && fn.call(document);
      if (r && r.catch) r.catch(function () {});
    } catch (e) { /* ignora */ }
  }

  function onFsChange() {
    var active = fsElement() === root;
    if (active) enteredFullscreen = true;
    els.fs.innerHTML = App.icon(active ? 'minimize' : 'maximize');
    // Esc do navegador sai da tela cheia: fechamos a apresentação junto
    if (isOpen && !active && enteredFullscreen) close();
  }

  /* ---------- Abrir / fechar ---------- */
  function start(opts) {
    opts = opts || {};
    snap = JSON.parse(JSON.stringify(App.getState()));
    items = buildItems(snap);

    var startIdx = 0;
    var gi = opts.groupId ? snap.groups.findIndex(function (g) { return g.id === opts.groupId; }) : -1;

    if (opts.fileId) {
      startIdx = items.findIndex(function (it) { return it.type === 'file' && it.file.id === opts.fileId; });
    } else if (gi >= 0 && opts.blockKey) {
      startIdx = items.findIndex(function (it) { return it.gi === gi && it.bk === opts.blockKey; });
      if (startIdx < 0) {
        // bloco vazio pulado: começa no próximo bloco do grupo
        var order = App.orderKeys(snap.settings);
        var pos = order.indexOf(opts.blockKey);
        startIdx = items.findIndex(function (it) { return it.gi === gi && it.bi > pos; });
      }
    } else if (gi >= 0) {
      startIdx = items.findIndex(function (it) { return it.gi === gi; });
    }
    if (startIdx < 0) startIdx = 0;

    isOpen = true;
    enteredFullscreen = false;
    root.hidden = false;
    root.classList.remove('is-black', 'bar-hidden');
    document.body.classList.add('presenting');
    var toasts = document.getElementById('toasts');
    toasts.innerHTML = '';                                   // limpa avisos da tela de edição
    root.appendChild(toasts);                                // avisos visíveis em tela cheia
    requestFs();
    root.focus({ preventScroll: true });
    go(startIdx, 1, 1);
    showHint();
    wakeCursor();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    var current = items[idx];
    var groupId = current && current.gi != null && snap.groups[current.gi] ? snap.groups[current.gi].id : null;
    token++;
    if (ctrl) { ctrl.destroy(); ctrl = null; }
    stage.querySelectorAll('.slide').forEach(function (s) { s.remove(); });
    exitFs();
    root.hidden = true;
    document.body.classList.remove('presenting');
    document.body.appendChild(document.getElementById('toasts'));
    clearTimeout(idleTimer);
    clearTimeout(hintTimer);
    if (onCloseCallback) onCloseCallback(groupId);
  }

  /* ---------- Navegação ---------- */
  function go(i, page, dir) {
    if (!items.length) return;
    i = Math.max(0, Math.min(items.length - 1, i));
    var myToken = ++token;
    var old = ctrl;
    idx = i;
    var item = items[i];

    var slide = document.createElement('div');
    slide.className = 'slide is-entering';
    slide.style.setProperty('--dir', dir || 1);
    stage.insertBefore(slide, els.prev);

    ctrl = createController(item, slide, page);
    updateBar();

    if (old) {
      old.el.style.setProperty('--dir', dir || 1);
      old.el.classList.add('is-leaving');
      old.destroy();
      setTimeout(function () { old.el.remove(); }, 260);
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { slide.classList.remove('is-entering'); });
    });

    ctrl.ready.then(function () {
      if (myToken !== token) return;
      updateBar();
      prefetchAround(i);
    }).catch(function (err) { console.warn('[presenter]', err); });
  }

  function next() {
    if (!ctrl) return;
    if (ctrl.loading) return;                       // espera o PDF abrir para não pular páginas
    if (ctrl.pages > 1 && ctrl.page < ctrl.pages) {
      ctrl.setPage(ctrl.page + 1).catch(function () {});
      updateBar();
      return;
    }
    if (idx < items.length - 1) go(idx + 1, 1, 1);
  }

  function prev() {
    if (!ctrl) return;
    if (ctrl.loading) return;
    if (ctrl.pages > 1 && ctrl.page > 1) {
      ctrl.setPage(ctrl.page - 1).catch(function () {});
      updateBar();
      return;
    }
    if (idx > 0) go(idx - 1, 'last', -1);
  }

  function groupStart(gi) {
    return items.findIndex(function (it) { return it.gi === gi; });
  }

  function nextGroup() {
    var cur = items[idx];
    var gi = cur.gi == null ? snap.groups.length : cur.gi;
    var target = items.findIndex(function (it) { return it.gi != null && it.gi > gi; });
    if (target < 0) target = items.length - 1;      // depois do último grupo vem o "Fim"
    if (target !== idx) go(target, 1, 1);
  }

  function prevGroup() {
    var cur = items[idx];
    var gi = cur.gi == null ? snap.groups.length : cur.gi;
    var startOfCurrent = groupStart(gi);
    if (cur.type !== 'end' && startOfCurrent >= 0 && startOfCurrent < idx) {
      go(startOfCurrent, 1, -1);                     // volta ao início do grupo atual
      return;
    }
    for (var g = gi - 1; g >= 0; g--) {
      var t = groupStart(g);
      if (t >= 0) { go(t, 1, -1); return; }
    }
  }

  function jumpToBlockNum(num) {
    var cur = items[idx];
    if (cur.gi == null) return;
    var block = App.BLOCKS.find(function (b) { return b.num === num; });
    if (!block) return;
    var target = items.findIndex(function (it) { return it.gi === cur.gi && it.bk === block.key; });
    if (target < 0) {
      App.toast('O bloco ' + num + ' (' + block.title + ') está vazio neste grupo.', 'info', 2500);
      return;
    }
    if (target !== idx) go(target, 1, target > idx ? 1 : -1);
  }

  function prefetchAround(i) {
    var n = items[i + 1];
    if (n && n.type === 'file') App.viewer.prefetch(n.file);
  }

  /* ---------- Slides especiais ---------- */
  function createController(item, el, page) {
    if (item.type === 'file') return App.viewer.mountFile(el, item.file, page);

    var ctrl = App.viewer.baseController(el);
    if (item.type === 'cover') {
      el.innerHTML = coverHtml(item);
      hydrateCover(el, item);
    }
    else if (item.type === 'empty') el.innerHTML = emptyHtml(item);
    else el.innerHTML = endHtml();
    return ctrl;
  }

  var COVER_MAX_FILES = 4;      // quantos arquivos aparecem por bloco na capa
  var COVER_PREVIEW_SIZE = 560; // tamanho da prévia dos PDFs na capa (px)

  function coverHtml(item) {
    var g = snap.groups[item.gi];
    var cells = App.BLOCKS.map(function (b) {
      var files = g.blocks[b.key] || [];
      var shown = files.slice(0, COVER_MAX_FILES);
      var extra = files.length - shown.length;
      var thumbs = shown.map(function (f) {
        var info = App.KIND_INFO[f.kind] || App.KIND_INFO.other;
        return '<div class="mini-thumb kind-' + f.kind + '" data-preview="' + f.id + '" title="' + App.escapeHtml(f.name) + '">' +
          App.icon(info.icon) +
          '<span class="mini-thumb-name">' + App.escapeHtml(f.name) + '</span>' +
        '</div>';
      }).join('');
      return '<div class="mini-cell area-' + b.key + (files.length ? ' has-files' : '') + '">' +
        '<div class="mini-cell-head">' +
          '<span class="mini-badge">' + b.num + '</span>' +
          '<span class="mini-title">' + App.escapeHtml(b.title) + '</span>' +
          (files.length ? '<span class="mini-count">' + files.length + '</span>' : '') +
        '</div>' +
        (files.length
          ? '<div class="mini-thumbs">' + thumbs + '</div>'
          : '<span class="mini-empty">sem arquivos</span>') +
        (extra > 0 ? '<span class="mini-more">+' + extra + '</span>' : '') +
      '</div>';
    }).join('');
    return '<div class="cover">' +
      '<div class="cover-kicker">Grupo ' + (item.gi + 1) + ' de ' + snap.groups.length +
        (snap.title ? ' · ' + App.escapeHtml(snap.title) : '') + '</div>' +
      '<h1 class="cover-title">' + App.escapeHtml(g.name) + '</h1>' +
      '<p class="cover-project">' + App.escapeHtml(g.project || '') + '</p>' +
      '<div class="mini-canvas">' + cells + '</div>' +
    '</div>';
  }

  /* Troca os ícones da capa pelas imagens reais (imagem inteira, PDF = 1ª página) */
  function hydrateCover(el, item) {
    var g = snap.groups[item.gi];
    App.BLOCKS.forEach(function (b) {
      (g.blocks[b.key] || []).slice(0, COVER_MAX_FILES).forEach(function (f) {
        if (f.kind !== 'image' && f.kind !== 'pdf') return;
        App.viewer.thumbnail(f, COVER_PREVIEW_SIZE).then(function (src) {
          if (!src) return;
          var slot = el.querySelector('[data-preview="' + f.id + '"]');
          if (!slot) return;
          var img = new Image();
          img.alt = f.name;
          img.onload = function () {
            slot.innerHTML = '';
            slot.appendChild(img);
            slot.classList.add('has-img');
          };
          img.src = src;
        }).catch(function () { /* fica o ícone */ });
      });
    });
  }

  function emptyHtml(item) {
    var b = App.BLOCK_BY_KEY[item.bk];
    return '<div class="card-slide">' +
      '<div class="big-badge">' + b.num + '</div>' +
      '<h2>' + App.escapeHtml(b.title) + '</h2>' +
      '<p class="card-question">' + App.escapeHtml(b.hint) + '</p>' +
      '<p class="card-note">' + App.icon('inbox') + ' Nenhum arquivo enviado para este bloco.</p>' +
    '</div>';
  }

  function endHtml() {
    var total = items.filter(function (it) { return it.type === 'file'; }).length;
    return '<div class="card-slide">' +
      '<div class="file-icon-big">' + App.icon('flag') + '</div>' +
      '<h2>Fim da apresentação</h2>' +
      '<p class="card-sub">' + App.plural(snap.groups.length, 'grupo', 'grupos') + ' · ' + App.plural(total, 'arquivo apresentado', 'arquivos apresentados') + '</p>' +
      '<p class="card-note"><kbd>←</kbd> voltar · <kbd>Esc</kbd> sair</p>' +
    '</div>';
  }

  /* ---------- Barra superior e progresso ---------- */
  function updateBar() {
    var item = items[idx];
    if (!item) return;
    var g = item.gi != null ? snap.groups[item.gi] : null;
    var orderLen = App.orderKeys(snap.settings).length;

    if (g) {
      els.groupName.innerHTML = App.escapeHtml(g.name) + '<small>' + (item.gi + 1) + '/' + snap.groups.length + '</small>';
      els.project.textContent = g.project || '';
    } else {
      els.groupName.textContent = snap.title || 'Business Model Canvas';
      els.project.textContent = '';
    }

    var parts = [];
    if (item.type === 'cover') {
      els.badge.textContent = '';
      els.blockTitle.textContent = 'Visão geral do canvas';
    } else if (item.type === 'end') {
      els.badge.textContent = '';
      els.blockTitle.textContent = 'Fim';
    } else {
      var b = App.BLOCK_BY_KEY[item.bk];
      els.badge.textContent = b.num;
      els.blockTitle.textContent = b.title;
      parts.push('Bloco ' + (item.bi + 1) + ' de ' + orderLen);
      if (item.type === 'file' && item.fcount > 1) parts.push('Arquivo ' + (item.fi + 1) + '/' + item.fcount);
      if (ctrl && ctrl.pages > 1) parts.push('Pág. ' + ctrl.page + '/' + ctrl.pages);
    }
    els.pos.textContent = parts.join(' · ');
    els.counter.textContent = (idx + 1) + ' / ' + items.length;
    els.progress.style.width = (items.length > 1 ? (idx / (items.length - 1)) * 100 : 100) + '%';
  }

  /* ---------- Dicas, cursor e tela preta ---------- */
  function showHint() {
    els.hint.classList.remove('is-hidden');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { els.hint.classList.add('is-hidden'); }, 4500);
  }

  function wakeCursor() {
    root.classList.remove('is-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { if (isOpen) root.classList.add('is-idle'); }, 2500);
  }

  /* ---------- Teclado ---------- */
  function onKey(e) {
    if (!isOpen) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key;

    // Com a tela preta ligada, qualquer tecla (exceto Esc) só desliga a tela preta
    if (root.classList.contains('is-black') && k !== 'Escape') {
      e.preventDefault();
      root.classList.remove('is-black');
      return;
    }

    switch (k) {
      case 'ArrowRight': case 'PageDown': case ' ': case 'Spacebar':
        e.preventDefault(); next(); break;
      case 'ArrowLeft': case 'PageUp':
        e.preventDefault(); prev(); break;
      case 'ArrowDown':
        e.preventDefault(); nextGroup(); break;
      case 'ArrowUp':
        e.preventDefault(); prevGroup(); break;
      case 'Home': {
        e.preventDefault();
        var cur = items[idx];
        var t = cur.gi != null ? groupStart(cur.gi) : 0;
        if (t >= 0 && t !== idx) go(t, 1, -1);
        break;
      }
      case 'Escape':
        e.preventDefault(); close(); break;
      case 'Enter':
        e.preventDefault(); if (ctrl) ctrl.togglePlay(); break;
      case 'f': case 'F':
        e.preventDefault(); if (fsElement()) { enteredFullscreen = false; exitFs(); } else requestFs(); break;
      case 'h': case 'H':
        e.preventDefault(); root.classList.toggle('bar-hidden'); resizeSoon(); break;
      case 'b': case 'B': case '.':
        e.preventDefault(); root.classList.add('is-black'); break;
      default:
        if (/^[1-9]$/.test(k)) { e.preventDefault(); jumpToBlockNum(parseInt(k, 10)); }
    }
  }

  function resizeSoon() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (ctrl) ctrl.resize(); }, 120);
  }

  /* ---------- Inicialização ---------- */
  function init(opts) {
    onCloseCallback = opts && opts.onClose;
    root = document.getElementById('presenter');
    stage = document.getElementById('pStage');
    els = {
      groupName: document.getElementById('pGroupName'),
      project: document.getElementById('pProject'),
      badge: document.getElementById('pBadge'),
      blockTitle: document.getElementById('pBlockTitle'),
      pos: document.getElementById('pPos'),
      counter: document.getElementById('pCounter'),
      progress: document.getElementById('pProgress'),
      prev: document.getElementById('pPrev'),
      next: document.getElementById('pNext'),
      exit: document.getElementById('pExit'),
      fs: document.getElementById('pFullscreen'),
      hint: document.getElementById('pHint')
    };

    els.prev.innerHTML = App.icon('chevronLeft');
    els.next.innerHTML = App.icon('chevronRight');
    els.exit.innerHTML = App.icon('x');
    els.fs.innerHTML = App.icon('maximize');

    // Botões: após o clique devolvem o foco ao apresentador (para o Espaço não "clicar" de novo)
    function bindBtn(btn, fn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        fn();
        btn.blur();
        root.focus({ preventScroll: true });
      });
    }
    bindBtn(els.prev, prev);
    bindBtn(els.next, next);
    bindBtn(els.exit, close);
    bindBtn(els.fs, function () {
      if (fsElement()) { enteredFullscreen = false; exitFs(); } else requestFs();
    });

    window.addEventListener('keydown', onKey, true);
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    window.addEventListener('resize', function () { if (isOpen) resizeSoon(); });
    root.addEventListener('mousemove', wakeCursor);

    // Deslizar o dedo (tablets / celulares)
    stage.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      touchStart = { x: e.clientX, y: e.clientY };
    });
    stage.addEventListener('pointerup', function (e) {
      if (!touchStart || e.pointerType === 'mouse') return;
      var dx = e.clientX - touchStart.x;
      var dy = e.clientY - touchStart.y;
      touchStart = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) next(); else prev();
      }
    });
  }

  App.presenter = {
    init: init,
    start: start,
    close: close,
    isOpen: function () { return isOpen; }
  };
})(window.CanvasApp);