/* =========================================================
   app.js — tela de edição: grupos (abas), canvas, uploads
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var state = null;
  var saveTimer = null;
  var pickTarget = null;          // { groupId, blockKey } do botão "Adicionar arquivos"
  var tabHoverTimer = null;
  var dragFileId = null;
  var dragGroupId = null;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  App.getState = function () { return state; };

  /* =========================================================
     Estado
     ========================================================= */
  function newGroup(name) {
    var blocks = {};
    App.BLOCKS.forEach(function (b) { blocks[b.key] = []; });
    return { id: App.uid(), name: name, project: '', blocks: blocks };
  }

  function defaultState() {
    var groups = [];
    for (var i = 1; i <= App.DEFAULT_GROUP_COUNT; i++) groups.push(newGroup('Grupo ' + i));
    return {
      v: 1,
      title: '',
      settings: Object.assign({}, App.DEFAULT_SETTINGS),
      activeGroupId: groups[0].id,
      groups: groups,
      security: { admin: null, groups: {} }
    };
  }

  /* Garante que um estado salvo (ou antigo) tenha todos os campos */
  function normalize(s) {
    if (!s || !Array.isArray(s.groups) || !s.groups.length) return null;
    s.v = 1;
    s.title = typeof s.title === 'string' ? s.title : '';
    s.settings = Object.assign({}, App.DEFAULT_SETTINGS, s.settings || {});
    if (!App.ORDERS[s.settings.order]) s.settings.order = App.DEFAULT_SETTINGS.order;
    if (!s.security || typeof s.security !== 'object') s.security = { admin: null, groups: {} };
    if (!s.security.groups) s.security.groups = {};
    s.groups.forEach(function (g, i) {
      g.id = g.id || App.uid();
      g.name = typeof g.name === 'string' && g.name.trim() ? g.name : 'Grupo ' + (i + 1);
      g.project = typeof g.project === 'string' ? g.project : '';
      g.blocks = g.blocks || {};
      App.BLOCKS.forEach(function (b) {
        if (!Array.isArray(g.blocks[b.key])) g.blocks[b.key] = [];
        g.blocks[b.key] = g.blocks[b.key].filter(function (f) { return f && f.id; });
        g.blocks[b.key].forEach(function (f) {
          f.kind = f.kind || App.fileKind(f.name, f.type);
        });
      });
    });
    if (!s.groups.some(function (g) { return g.id === s.activeGroupId; })) s.activeGroupId = s.groups[0].id;
    return s;
  }

  function activeGroup() {
    return state.groups.find(function (g) { return g.id === state.activeGroupId; }) || state.groups[0];
  }

  function groupById(id) {
    return state.groups.find(function (g) { return g.id === id; }) || null;
  }

  function findFile(fileId) {
    for (var gi = 0; gi < state.groups.length; gi++) {
      var g = state.groups[gi];
      for (var k in g.blocks) {
        var i = g.blocks[k].findIndex(function (f) { return f.id === fileId; });
        if (i >= 0) return { group: g, blockKey: k, index: i, meta: g.blocks[k][i] };
      }
    }
    return null;
  }

  function groupFileCount(g) {
    return App.BLOCKS.reduce(function (n, b) { return n + (g.blocks[b.key] || []).length; }, 0);
  }

  function allFileIds() {
    var ids = [];
    state.groups.forEach(function (g) {
      App.BLOCKS.forEach(function (b) { (g.blocks[b.key] || []).forEach(function (f) { ids.push(f.id); }); });
    });
    return ids;
  }

  /* ---------- Permissões (quem pode editar o quê) ---------- */
  function isAdmin() { return App.auth.isAdmin(); }
  function canEdit(groupId) { return App.auth.canEditGroup(groupId); }

  var lastDeniedAt = 0;
  function denied(message) {
    var now = Date.now();
    if (now - lastDeniedAt < 2500) return;      // evita repetir o aviso enquanto arrasta
    lastDeniedAt = now;
    App.toast(message || 'Este grupo está bloqueado. Clique em "Desbloquear para editar".', 'warn', 4000);
  }

  /* ---------- Salvamento ---------- */
  function setSaveStatus(kind, text) {
    var el = $('#saveStatus');
    el.classList.toggle('is-saving', kind === 'saving');
    el.classList.toggle('is-error', kind === 'error');
    el.textContent = text;
  }

  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    setSaveStatus('saving', 'Salvando…');
    return App.store.saveState(state).then(function () {
      setSaveStatus('ok', App.store.isPersistent() ? App.store.label : 'Não salvo (modo temporário)');
    }).catch(function (err) {
      console.error(err);
      setSaveStatus('error', 'Erro ao salvar');
      App.toast('Não foi possível salvar: ' + (err && err.message ? err.message : err), 'error', 7000);
      if (isOnline()) refreshFromServer(true);       // volta a mostrar o que está de fato no servidor
    });
  }

  function saveSoon() {
    setSaveStatus('saving', 'Salvando…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }

  /* ---------- Modo online: buscar novidades do servidor ---------- */
  var SYNC_EVERY_MS = 20000;
  var refreshing = false;
  var busyUploads = 0;

  function isOnline() { return App.store.kind === 'supabase'; }

  /* Não atualiza a tela no meio de uma ação do usuário */
  function userIsBusy() {
    return !!saveTimer || busyUploads > 0 || App.presenter.isOpen() ||
      !!document.querySelector('dialog[open], .is-dragging, .block.is-over') ||
      (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName));
  }

  function refreshFromServer(force) {
    if (!isOnline() || refreshing) return Promise.resolve();
    if (!force && userIsBusy()) return Promise.resolve();
    refreshing = true;
    return Promise.all([App.store.loadState(), App.auth.refresh()]).then(function (res) {
      var fresh = normalize(res[0]);
      if (fresh) {
        var keep = state.activeGroupId;
        state = fresh;
        if (groupById(keep)) state.activeGroupId = keep;
      }
      renderAll();
    }).catch(function (err) {
      console.warn('[sync]', err);
    }).then(function () {
      refreshing = false;
    });
  }

  /* Antes de apresentar, pega a versão mais nova (no máximo 2,5 s de espera) */
  function present(opts) {
    if (!isOnline()) { App.presenter.start(opts); return; }
    var timeout = new Promise(function (resolve) { setTimeout(resolve, 2500); });
    Promise.race([refreshFromServer(true), timeout]).then(function () { App.presenter.start(opts); });
  }

  function startSync() {
    if (!isOnline()) return;
    setInterval(function () { if (!document.hidden) refreshFromServer(false); }, SYNC_EVERY_MS);
    window.addEventListener('focus', function () { refreshFromServer(false); });
  }

  /* =========================================================
     Avisos (toasts)
     ========================================================= */
  App.toast = function (message, type, duration, action) {
    var box = document.getElementById('toasts');
    var t = document.createElement('div');
    t.className = 'toast' + (type === 'warn' ? ' is-warn' : type === 'error' ? ' is-error' : '');
    var span = document.createElement('span');
    span.textContent = message;
    t.appendChild(span);
    var timer;
    function dismiss() {
      clearTimeout(timer);
      t.classList.add('is-leaving');
      setTimeout(function () { t.remove(); }, 220);
    }
    if (action) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', function () { action.onClick(); dismiss(); });
      t.appendChild(btn);
    }
    box.appendChild(t);
    while (box.children.length > 3) box.firstChild.remove();
    timer = setTimeout(dismiss, duration || 3200);
    return dismiss;
  };

  /* =========================================================
     Renderização
     ========================================================= */
  function setBtn(id, icon, label) {
    var el = document.getElementById(id);
    el.innerHTML = App.icon(icon) + (label ? '<span>' + label + '</span>' : '');
  }

  function renderAll() {
    var admin = isAdmin();
    var title = $('#eventTitle');
    title.value = state.title;
    title.readOnly = !admin;
    title.placeholder = admin ? 'Nome da turma ou evento (clique para editar)' : '';
    $('#btnSettings').hidden = !admin;
    App.auth.renderStatus();
    renderTabs();
    renderBoard();
  }

  function renderTabs() {
    var admin = isAdmin();
    var html = state.groups.map(function (g, i) {
      var count = groupFileCount(g);
      var active = g.id === state.activeGroupId;
      var mine = !admin && canEdit(g.id);
      return '<button type="button" class="tab' + (active ? ' is-active' : '') + '" role="tab" aria-selected="' + active + '" draggable="' + admin + '" data-group-id="' + g.id + '"' + (admin ? ' title="Arraste para mudar a ordem"' : '') + '>' +
        '<span class="tab-index">' + (i + 1) + '</span>' +
        '<span class="tab-name">' + App.escapeHtml(g.name) + '</span>' +
        (mine ? '<span class="tab-mine" title="Você pode editar este grupo">' + App.icon('pencil') + '</span>' : '') +
        (count ? '<span class="tab-count" title="' + App.plural(count, 'arquivo', 'arquivos') + '">' + count + '</span>' : '') +
      '</button>';
    }).join('');
    if (admin) {
      html += '<button type="button" class="tab tab-add" id="btnAddGroup" title="Adicionar grupo">' + App.icon('plus') + '<span>Grupo</span></button>';
    }
    $('#tabs').innerHTML = html;
    var activeTab = $('.tab.is-active');
    if (activeTab && activeTab.scrollIntoView) activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderBoard() {
    var g = activeGroup();
    var admin = isAdmin();
    var editable = canEdit(g.id);
    var nameInput = $('#groupName');
    var projectInput = $('#projectName');
    if (document.activeElement !== nameInput) nameInput.value = g.name;
    if (document.activeElement !== projectInput) projectInput.value = g.project;
    nameInput.readOnly = !admin;
    projectInput.readOnly = !editable;
    projectInput.placeholder = editable ? 'Nome do negócio / projeto do grupo' : '';
    $('#btnDeleteGroup').hidden = !admin;
    $('#btnDeleteGroup').disabled = state.groups.length <= 1;
    renderGroupAccess(g, admin, editable);

    var canvas = $('#canvas');
    canvas.classList.toggle('is-locked', !editable);
    canvas.innerHTML = App.BLOCKS.map(function (b) { return blockHtml(g, b, editable); }).join('');
    hydrateThumbs();
  }

  /* Aviso e botão de acesso do grupo (senha / desbloquear) */
  function renderGroupAccess(g, admin, editable) {
    var note = $('#groupAccessNote');
    var btn = $('#btnGroupAccess');
    var hasPw = App.auth.groupHasPassword(g.id);

    if (admin) {
      btn.hidden = false;
      setBtn('btnGroupAccess', 'key', hasPw ? 'Trocar senha do grupo' : 'Definir senha do grupo');
      btn.dataset.action = 'set-password';
      if (!App.auth.hasAdmin()) {
        note.className = 'group-access-note is-warn';
        note.innerHTML = App.icon('unlock') + 'App sem senha: qualquer pessoa pode editar tudo';
      } else if (hasPw) {
        note.className = 'group-access-note is-ok';
        note.innerHTML = App.icon('key') + 'Grupo com senha — os alunos editam com ela';
      } else {
        note.className = 'group-access-note is-warn';
        note.innerHTML = App.icon('lock') + 'Grupo sem senha — só o professor edita';
      }
    } else if (editable) {
      btn.hidden = true;
      note.className = 'group-access-note is-ok';
      note.innerHTML = App.icon('pencil') + 'Você está editando este grupo';
    } else {
      btn.hidden = false;
      setBtn('btnGroupAccess', 'lock', 'Desbloquear para editar');
      btn.dataset.action = 'unlock';
      note.className = 'group-access-note';
      note.innerHTML = App.icon('lock') + 'Somente visualização';
    }
  }

  function blockHtml(g, b, editable) {
    var files = g.blocks[b.key] || [];
    return '<section class="block area-' + b.key + '" data-block="' + b.key + '">' +
      '<header class="block-head">' +
        '<span class="badge">' + b.num + '</span>' +
        '<h3 class="block-title">' + App.escapeHtml(b.title) + '</h3>' +
        '<button type="button" class="block-play" data-action="play-block" title="Apresentar a partir deste bloco">' + App.icon('play') + '</button>' +
        '<span class="block-icon">' + App.icon(b.icon) + '</span>' +
      '</header>' +
      (files.length
        ? '<ul class="file-list">' + files.map(function (f) { return chipHtml(f, editable); }).join('') + '</ul>'
        : '<p class="block-hint">' + App.escapeHtml(b.hint) + '</p>') +
      (editable
        ? '<div class="dropzone">' +
            '<button type="button" class="btn-link" data-action="pick">' + App.icon('upload') + 'Adicionar arquivos</button>' +
            '<span>ou arraste aqui</span>' +
          '</div>'
        : '') +
    '</section>';
  }

  function chipHtml(f, editable) {
    var info = App.KIND_INFO[f.kind] || App.KIND_INFO.other;
    var ext = App.fileExt(f.name).toUpperCase();
    return '<li class="chip kind-' + f.kind + '" draggable="' + !!editable + '" data-file-id="' + f.id + '" title="' + App.escapeHtml(f.name) + '">' +
      '<button type="button" class="chip-main" data-action="open-file" title="Apresentar este arquivo">' +
        '<span class="chip-thumb" data-thumb="' + f.id + '">' + App.icon(info.icon) + '</span>' +
        '<span class="chip-text">' +
          '<span class="chip-name">' + App.escapeHtml(f.name) + '</span>' +
          '<span class="chip-meta">' + App.escapeHtml((ext || info.label) + ' · ' + App.formatBytes(f.size)) + '</span>' +
        '</span>' +
      '</button>' +
      (editable
        ? '<button type="button" class="chip-remove" data-action="remove-file" title="Remover arquivo" aria-label="Remover ' + App.escapeHtml(f.name) + '">' + App.icon('x') + '</button>'
        : '') +
    '</li>';
  }

  function hydrateThumbs() {
    var g = activeGroup();
    App.BLOCKS.forEach(function (b) {
      (g.blocks[b.key] || []).forEach(function (f) {
        if (f.kind !== 'image' && f.kind !== 'pdf') return;
        App.viewer.thumbnail(f).then(function (src) {
          if (!src) return;
          var slot = document.querySelector('[data-thumb="' + f.id + '"]');
          if (!slot) return;
          var img = new Image();
          img.alt = '';
          img.onload = function () { slot.innerHTML = ''; slot.appendChild(img); };
          img.src = src;
        }).catch(function () {});
      });
    });
  }

  /* =========================================================
     Ações: grupos
     ========================================================= */
  function selectGroup(id) {
    if (!groupById(id) || id === state.activeGroupId) return;
    state.activeGroupId = id;
    saveSoon();
    renderTabs();
    renderBoard();
  }

  function addGroup() {
    if (!isAdmin()) return;
    var n = state.groups.length + 1;
    var name = 'Grupo ' + n;
    while (state.groups.some(function (g) { return g.name === name; })) { n++; name = 'Grupo ' + n; }
    var g = newGroup(name);
    state.groups.push(g);
    state.activeGroupId = g.id;
    saveNow();
    renderTabs();
    renderBoard();
    $('#groupName').focus();
    $('#groupName').select();
  }

  function deleteGroup() {
    if (!isAdmin() || state.groups.length <= 1) return;
    var g = activeGroup();
    var count = groupFileCount(g);
    var msg = 'Excluir "' + g.name + '"' + (count ? ' e ' + App.plural(count, 'arquivo', 'arquivos') : '') + '?\nIsso não pode ser desfeito.';
    if (!window.confirm(msg)) return;

    var ids = [];
    App.BLOCKS.forEach(function (b) { g.blocks[b.key].forEach(function (f) { ids.push(f.id); }); });
    var i = state.groups.indexOf(g);
    state.groups.splice(i, 1);
    App.auth.forgetGroup(g.id);
    state.activeGroupId = state.groups[Math.min(i, state.groups.length - 1)].id;
    ids.forEach(App.viewer.forget);
    App.store.deleteFiles(ids).catch(function (err) { console.warn(err); });
    saveNow();
    renderTabs();
    renderBoard();
    App.toast('"' + g.name + '" excluído.');
  }

  function moveGroup(groupId, targetId, after) {
    if (!isAdmin()) return;
    var from = state.groups.findIndex(function (g) { return g.id === groupId; });
    if (from < 0 || groupId === targetId) return;
    var g = state.groups.splice(from, 1)[0];
    var to = state.groups.findIndex(function (x) { return x.id === targetId; });
    if (to < 0) { state.groups.splice(from, 0, g); return; }
    state.groups.splice(after ? to + 1 : to, 0, g);
    saveNow();
    renderTabs();
  }

  /* =========================================================
     Ações: arquivos
     ========================================================= */
  function isQuotaError(err) {
    return err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''));
  }

  function addFiles(groupId, blockKey, fileList) {
    var g = groupById(groupId);
    var files = Array.prototype.slice.call(fileList || []);
    if (!g || !files.length) return Promise.resolve();
    if (!canEdit(groupId)) { denied(); return Promise.resolve(); }
    var block = App.BLOCK_BY_KEY[blockKey];
    var added = 0;
    busyUploads++;
    setSaveStatus('saving', isOnline() ? 'Enviando arquivos…' : 'Guardando arquivos…');

    return files.reduce(function (chain, file) {
      return chain.then(function () {
        var meta = {
          id: App.uid(),
          name: file.name || 'arquivo',
          type: file.type || '',
          size: file.size || 0,
          kind: App.fileKind(file.name, file.type),
          addedAt: Date.now()
        };
        return App.store.putFile(meta.id, file, { groupId: g.id }).then(function () {
          g.blocks[blockKey].push(meta);
          added++;
        }).catch(function (err) {
          console.error(err);
          App.toast(isQuotaError(err)
            ? 'Sem espaço no navegador para "' + meta.name + '". Remova arquivos grandes ou use a versão online.'
            : 'Não foi possível guardar "' + meta.name + '": ' + (err && err.message ? err.message : err), 'error', 7000);
        });
      });
    }, Promise.resolve()).then(function () {
      busyUploads--;
      saveNow();
      if (added) {
        App.toast(App.plural(added, 'arquivo adicionado', 'arquivos adicionados') + ' em ' + block.title + ' (' + g.name + ').');
        App.store.requestPersist();
      }
      renderTabs();
      if (g.id === state.activeGroupId) renderBoard();
    });
  }

  function removeFile(fileId) {
    var loc = findFile(fileId);
    if (!loc) return;
    if (!canEdit(loc.group.id)) { denied(); return; }
    loc.group.blocks[loc.blockKey].splice(loc.index, 1);
    saveNow();
    renderTabs();
    renderBoard();

    // O conteúdo só é apagado de verdade depois de alguns segundos (dá tempo de desfazer)
    var timer = setTimeout(function () {
      App.viewer.forget(fileId);
      App.store.deleteFiles([fileId]).catch(function (err) { console.warn(err); });
    }, 8000);

    App.toast('"' + loc.meta.name + '" removido.', 'info', 8000, {
      label: 'Desfazer',
      onClick: function () {
        clearTimeout(timer);
        var list = loc.group.blocks[loc.blockKey];
        if (!groupById(loc.group.id)) return;
        list.splice(Math.min(loc.index, list.length), 0, loc.meta);
        saveNow();
        renderTabs();
        renderBoard();
      }
    });
  }

  function moveFile(fileId, toBlock, beforeId) {
    var loc = findFile(fileId);
    var g = activeGroup();
    if (!loc || !g.blocks[toBlock]) return;
    if (beforeId === fileId) return;
    if (!canEdit(loc.group.id) || !canEdit(g.id)) { denied(); return; }
    loc.group.blocks[loc.blockKey].splice(loc.index, 1);
    var list = g.blocks[toBlock];
    var at = beforeId ? list.findIndex(function (f) { return f.id === beforeId; }) : -1;
    if (at < 0) list.push(loc.meta); else list.splice(at, 0, loc.meta);
    saveNow();
    renderTabs();
    renderBoard();
  }

  /* Remove do banco arquivos "órfãos" (ex.: página fechada antes de expirar o Desfazer) */
  function collectGarbage() {
    App.store.listFileIds().then(function (stored) {
      var used = new Set(allFileIds());
      var orphans = stored.filter(function (id) { return !used.has(id); });
      if (orphans.length) return App.store.deleteFiles(orphans);
    }).catch(function (err) { console.warn('[gc]', err); });
  }

  /* =========================================================
     Arrastar e soltar
     ========================================================= */
  function dtHas(e, type) {
    var types = e.dataTransfer && e.dataTransfer.types;
    if (!types) return false;
    return Array.prototype.indexOf.call(types, type) >= 0;
  }

  function clearDropMarks() {
    $$('.block.is-over').forEach(function (el) { el.classList.remove('is-over'); });
    $$('.chip.drop-before').forEach(function (el) { el.classList.remove('drop-before'); });
    $$('.tab.drop-before, .tab.drop-after, .tab.is-file-hover').forEach(function (el) {
      el.classList.remove('drop-before', 'drop-after', 'is-file-hover');
    });
  }

  /* Separa arquivos de pastas (pastas não são suportadas) */
  function filesFromDrop(e) {
    var dt = e.dataTransfer;
    var out = [];
    var skippedFolders = 0;
    if (dt.items && dt.items.length) {
      Array.prototype.forEach.call(dt.items, function (item) {
        if (item.kind !== 'file') return;
        var entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
        if (entry && entry.isDirectory) { skippedFolders++; return; }
        var f = item.getAsFile();
        if (f) out.push(f);
      });
    } else {
      out = Array.prototype.slice.call(dt.files || []);
    }
    if (skippedFolders) App.toast('Pastas não são aceitas — arraste os arquivos de dentro da pasta.', 'warn', 5000);
    return out;
  }

  function bindCanvasDnD() {
    var canvas = $('#canvas');

    canvas.addEventListener('dragstart', function (e) {
      var chip = e.target.closest && e.target.closest('.chip');
      if (!chip) return;
      if (!canEdit(state.activeGroupId)) { e.preventDefault(); return; }
      dragFileId = chip.dataset.fileId;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-canvas-file', dragFileId);
      e.dataTransfer.setData('text/plain', '');
      chip.classList.add('is-dragging');
    });

    canvas.addEventListener('dragend', function () {
      dragFileId = null;
      $$('.chip.is-dragging').forEach(function (el) { el.classList.remove('is-dragging'); });
      clearDropMarks();
    });

    canvas.addEventListener('dragover', function (e) {
      var block = e.target.closest && e.target.closest('.block');
      if (!block) return;
      var external = dtHas(e, 'Files');
      var internal = dtHas(e, 'application/x-canvas-file');
      if (!external && !internal) return;
      e.preventDefault();
      if (!canEdit(state.activeGroupId)) {        // grupo bloqueado: não aceita
        e.dataTransfer.dropEffect = 'none';
        denied();
        return;
      }
      e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
      if (!block.classList.contains('is-over')) {
        clearDropMarks();
        block.classList.add('is-over');
      }
      $$('.chip.drop-before').forEach(function (el) { el.classList.remove('drop-before'); });
      var chip = internal && e.target.closest('.chip');
      if (chip && chip.dataset.fileId !== dragFileId) chip.classList.add('drop-before');
    });

    canvas.addEventListener('dragleave', function (e) {
      var block = e.target.closest && e.target.closest('.block');
      if (block && !block.contains(e.relatedTarget)) block.classList.remove('is-over');
    });

    canvas.addEventListener('drop', function (e) {
      var block = e.target.closest && e.target.closest('.block');
      if (!block) return;
      e.preventDefault();
      if (!canEdit(state.activeGroupId)) { clearDropMarks(); denied(); return; }
      var blockKey = block.dataset.block;
      var internalId = e.dataTransfer.getData('application/x-canvas-file');
      var chip = e.target.closest('.chip');
      clearDropMarks();
      if (internalId) {
        moveFile(internalId, blockKey, chip ? chip.dataset.fileId : null);
        return;
      }
      var files = filesFromDrop(e);
      if (files.length) addFiles(state.activeGroupId, blockKey, files);
    });
  }

  function bindTabsDnD() {
    var tabs = $('#tabs');

    tabs.addEventListener('dragstart', function (e) {
      var tab = e.target.closest && e.target.closest('.tab[data-group-id]');
      if (!tab) return;
      if (!isAdmin()) { e.preventDefault(); return; }
      dragGroupId = tab.dataset.groupId;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-canvas-tab', dragGroupId);
      e.dataTransfer.setData('text/plain', '');
      tab.classList.add('is-dragging');
    });

    tabs.addEventListener('dragend', function () {
      dragGroupId = null;
      $$('.tab.is-dragging').forEach(function (el) { el.classList.remove('is-dragging'); });
      clearDropMarks();
    });

    tabs.addEventListener('dragover', function (e) {
      var tab = e.target.closest && e.target.closest('.tab[data-group-id]');
      if (!tab) return;

      // Arrastando uma aba: mostra onde ela vai cair
      if (dtHas(e, 'application/x-canvas-tab')) {
        e.preventDefault();
        var r = tab.getBoundingClientRect();
        var after = e.clientX > r.left + r.width / 2;
        $$('.tab.drop-before, .tab.drop-after').forEach(function (el) { el.classList.remove('drop-before', 'drop-after'); });
        if (tab.dataset.groupId !== dragGroupId) tab.classList.add(after ? 'drop-after' : 'drop-before');
        return;
      }

      // Arrastando arquivos sobre uma aba: depois de um instante, abre aquele grupo
      if (dtHas(e, 'Files') || dtHas(e, 'application/x-canvas-file')) {
        if (!canEdit(tab.dataset.groupId)) return;   // só abre grupos que a pessoa pode editar
        if (tab.classList.contains('is-file-hover')) return;
        clearDropMarks();
        tab.classList.add('is-file-hover');
        clearTimeout(tabHoverTimer);
        var id = tab.dataset.groupId;
        tabHoverTimer = setTimeout(function () {
          if (tab.classList.contains('is-file-hover')) selectGroup(id);
        }, 550);
      }
    });

    tabs.addEventListener('dragleave', function (e) {
      var tab = e.target.closest && e.target.closest('.tab');
      if (tab && !tab.contains(e.relatedTarget)) {
        tab.classList.remove('drop-before', 'drop-after', 'is-file-hover');
        clearTimeout(tabHoverTimer);
      }
    });

    tabs.addEventListener('drop', function (e) {
      var tab = e.target.closest && e.target.closest('.tab[data-group-id]');
      var draggedId = e.dataTransfer.getData('application/x-canvas-tab');
      if (!tab || !draggedId) return;
      e.preventDefault();
      var r = tab.getBoundingClientRect();
      var after = e.clientX > r.left + r.width / 2;
      clearDropMarks();
      moveGroup(draggedId, tab.dataset.groupId, after);
    });
  }

  /* =========================================================
     Configurações
     ========================================================= */
  function renderOrderOptions() {
    var html = Object.keys(App.ORDERS).map(function (key) {
      var o = App.ORDERS[key];
      var seq = o.keys.map(function (k) { return App.BLOCK_BY_KEY[k].title; }).join(' → ');
      return '<label class="radio">' +
        '<input type="radio" name="order" value="' + key + '">' +
        '<span><strong>' + App.escapeHtml(o.label) + '</strong> — ' + App.escapeHtml(o.description) +
        '<small>' + App.escapeHtml(seq) + '</small></span>' +
      '</label>';
    }).join('');
    $('#orderOptions').innerHTML = html;
  }

  function openSettings() {
    if (!isAdmin()) return;
    var form = $('#settingsForm');
    $$('input[name="order"]', form).forEach(function (r) { r.checked = r.value === state.settings.order; });
    form.elements.groupCover.checked = !!state.settings.groupCover;
    form.elements.skipEmpty.checked = !!state.settings.skipEmpty;
    updateStorageInfo();
    var dlg = $('#settingsDialog');
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  function updateStorageInfo() {
    var total = 0;
    var count = 0;
    state.groups.forEach(function (g) {
      App.BLOCKS.forEach(function (b) { g.blocks[b.key].forEach(function (f) { total += f.size || 0; count++; }); });
    });
    var base = App.plural(count, 'arquivo', 'arquivos') + ' (' + App.formatBytes(total) + ') ' +
      (isOnline() ? 'guardados online (limite do plano grátis: 1 GB no total e 50 MB por arquivo).' : 'guardados neste navegador.');
    if (!App.store.isPersistent()) {
      $('#storageInfo').textContent = base + ' Atenção: este navegador não permite salvar — os dados somem ao fechar a página.';
      return;
    }
    $('#storageInfo').textContent = base;
    App.store.estimate().then(function (est) {
      if (est && est.quota) {
        $('#storageInfo').textContent = base + ' Espaço disponível para o app: ~' + App.formatBytes(Math.max(0, est.quota - (est.usage || 0))) + '.';
      }
    });
  }

  function bindSettings() {
    var form = $('#settingsForm');
    form.addEventListener('change', function (e) {
      if (!isAdmin()) return;
      var t = e.target;
      if (t.name === 'order') state.settings.order = t.value;
      else if (t.name === 'groupCover') state.settings.groupCover = t.checked;
      else if (t.name === 'skipEmpty') state.settings.skipEmpty = t.checked;
      else return;
      saveNow();
    });

    $('#btnAdminPassword').addEventListener('click', function () { App.auth.setupAdmin(); });

    $('#btnResetAll').addEventListener('click', function () {
      if (!isAdmin()) return;
      if (!window.confirm('Apagar TODOS os grupos e arquivos deste navegador?\nIsso não pode ser desfeito.')) return;
      allFileIds().forEach(App.viewer.forget);
      App.store.clearAll().then(function () {
        state = defaultState();
        return saveNow();
      }).then(function () {
        $('#settingsDialog').close();
        renderAll();
        App.toast('Tudo apagado. Começando do zero com 7 grupos.');
      });
    });
  }

  /* =========================================================
     Eventos da tela
     ========================================================= */
  function bindUI() {
    setBtn('btnSettings', 'settings', 'Configurações');
    setBtn('btnPresentAll', 'play', 'Apresentar tudo');
    setBtn('btnPresentGroup', 'play', 'Apresentar a partir deste grupo');
    setBtn('btnDeleteGroup', 'trash', 'Excluir grupo');
    setBtn('btnResetAll', 'trash', 'Apagar todos os dados');
    setBtn('btnAdminPassword', 'shield', 'Trocar senha do professor');
    $('#btnCloseSettings').innerHTML = App.icon('x');

    $('#btnPresentAll').addEventListener('click', function () { present({}); });
    $('#btnPresentGroup').addEventListener('click', function () { present({ groupId: state.activeGroupId }); });
    $('#btnDeleteGroup').addEventListener('click', deleteGroup);
    $('#btnGroupAccess').addEventListener('click', function (e) {
      var g = activeGroup();
      if (e.currentTarget.dataset.action === 'set-password') App.auth.setGroupPassword(g.id);
      else App.auth.loginGroup(g.id);
    });
    $('#btnSettings').addEventListener('click', openSettings);

    $('#eventTitle').addEventListener('input', function (e) {
      if (!isAdmin()) return;
      state.title = e.target.value;
      saveSoon();
    });
    $('#groupName').addEventListener('input', function (e) {
      if (!isAdmin()) return;
      activeGroup().name = e.target.value;
      saveSoon();
      renderTabs();
    });
    $('#groupName').addEventListener('blur', function (e) {
      if (isAdmin() && !e.target.value.trim()) {
        var i = state.groups.indexOf(activeGroup());
        activeGroup().name = 'Grupo ' + (i + 1);
        e.target.value = activeGroup().name;
        saveSoon();
        renderTabs();
      }
    });
    $('#projectName').addEventListener('input', function (e) {
      if (!canEdit(state.activeGroupId)) return;
      activeGroup().project = e.target.value;
      saveSoon();
    });
    [$('#eventTitle'), $('#groupName'), $('#projectName')].forEach(function (inp) {
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); });
    });

    // Abas
    $('#tabs').addEventListener('click', function (e) {
      if (e.target.closest('#btnAddGroup')) { addGroup(); return; }
      var tab = e.target.closest('.tab[data-group-id]');
      if (tab) selectGroup(tab.dataset.groupId);
    });
    $('#tabs').addEventListener('dblclick', function (e) {
      if (isAdmin() && e.target.closest('.tab[data-group-id]')) { $('#groupName').focus(); $('#groupName').select(); }
    });

    // Canvas (clique)
    $('#canvas').addEventListener('click', function (e) {
      var actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      var block = actionEl.closest('.block');
      var blockKey = block && block.dataset.block;
      var chip = actionEl.closest('.chip');
      switch (actionEl.dataset.action) {
        case 'pick':
          if (!canEdit(state.activeGroupId)) { denied(); break; }
          pickTarget = { groupId: state.activeGroupId, blockKey: blockKey };
          $('#filePicker').click();
          break;
        case 'play-block':
          present({ groupId: state.activeGroupId, blockKey: blockKey });
          break;
        case 'open-file':
          present({ groupId: state.activeGroupId, fileId: chip.dataset.fileId });
          break;
        case 'remove-file':
          removeFile(chip.dataset.fileId);
          break;
      }
    });

    $('#filePicker').addEventListener('change', function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = '';
      if (pickTarget && files.length) addFiles(pickTarget.groupId, pickTarget.blockKey, files);
      pickTarget = null;
    });

    // Evita que o navegador abra o arquivo se ele for solto fora de um bloco
    window.addEventListener('dragover', function (e) {
      if (dtHas(e, 'Files') && !(e.target.closest && e.target.closest('.block'))) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
      }
    });
    window.addEventListener('drop', function (e) {
      if (!(e.target.closest && e.target.closest('.block'))) {
        e.preventDefault();
        clearDropMarks();
      }
    });

    bindCanvasDnD();
    bindTabsDnD();
    bindSettings();

    window.addEventListener('pagehide', function () { if (saveTimer) saveNow(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && saveTimer) saveNow();
    });
  }

  /* =========================================================
     Início
     ========================================================= */
  function init() {
    renderOrderOptions();
    var connected = false;

    App.store.init().then(function (ok) {
      connected = ok;
      return App.store.loadState().catch(function (err) {
        console.warn('[app] não foi possível ler o estado salvo, começando do zero', err);
        return null;
      });
    }).then(function (saved) {
      state = normalize(saved) || defaultState();
      return App.auth.init({ save: saveNow, onChange: renderAll });
    }).then(function () {
      App.presenter.init({
        onClose: function (groupId) {
          if (groupId && groupById(groupId)) {
            state.activeGroupId = groupId;
            saveSoon();
          }
          renderTabs();
          renderBoard();
        }
      });
      bindUI();
      renderAll();

      if (isOnline()) {
        setSaveStatus(connected ? 'ok' : 'error', connected ? App.store.label : 'Sem conexão');
        startSync();
      } else {
        saveNow();
        collectGarbage();
      }

      if (!connected) {
        App.toast(App.store.initError ||
          'Este navegador está bloqueando o armazenamento local: o que você enviar some ao fechar a página.', 'warn', 10000);
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window.CanvasApp);