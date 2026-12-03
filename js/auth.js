/* =========================================================
   auth.js — senhas do professor e dos grupos

   Papéis:
     professor (admin) → edita tudo e define a senha de cada grupo
     grupo             → edita só o próprio grupo (arquivos e nome do negócio)
     visitante         → só vê e apresenta

   IMPORTANTE: nesta versão local a senha é conferida no próprio
   navegador. Isso evita que um aluno mexa no grupo do outro sem
   querer, mas não segura quem abre o DevTools. Na Etapa 3
   (Supabase) quem confere a senha passa a ser o servidor.
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var SESSION_KEY = 'canvas-apresentacoes:sessao';
  var MIN_LENGTH = 4;
  var VIEWER = { role: 'viewer', groupId: null };

  var session = VIEWER;
  var listeners = [];
  var saveFn = function () {};
  var dlg = null;

  /* ---------- Hash SHA-256 com "sal" (a senha em si nunca é guardada) ---------- */
  function toHex(buffer) {
    return Array.prototype.map.call(new Uint8Array(buffer), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  function randomSalt() {
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    return toHex(b);
  }

  function sha256(text) {
    if (!window.crypto || !window.crypto.subtle) {
      return Promise.reject(new Error('Este navegador não permite criptografia nesta página. Abra pelo Live Server (http://127.0.0.1:5500).'));
    }
    return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(toHex);
  }

  function makeSecret(password) {
    var salt = randomSalt();
    return sha256(salt + ':' + password).then(function (hash) {
      return { salt: salt, hash: hash };
    });
  }

  function matches(secret, password) {
    if (!secret || !secret.salt) return Promise.resolve(false);
    return sha256(secret.salt + ':' + password).then(function (hash) {
      return hash === secret.hash;
    });
  }

  /* ---------- Dados de segurança (ficam junto do estado do app) ---------- */
  function security() {
    var s = App.getState();
    if (!s.security || typeof s.security !== 'object') s.security = { admin: null, groups: {} };
    if (!s.security.groups) s.security.groups = {};
    return s.security;
  }

  function findGroup(id) {
    return App.getState().groups.find(function (g) { return g.id === id; }) || null;
  }

  /* ---------- Sessão (vale só para esta aba do navegador) ---------- */
  function loadSession() {
    try {
      var raw = window.sessionStorage.getItem(SESSION_KEY);
      if (raw) session = JSON.parse(raw) || VIEWER;
    } catch (e) { session = VIEWER; }
    validateSession();
  }

  function saveSession() {
    try { window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) { /* fica só na memória */ }
  }

  function validateSession() {
    var ok = false;
    if (session && session.role === 'admin') ok = hasAdmin();
    else if (session && session.role === 'group') ok = !!findGroup(session.groupId) && groupHasPassword(session.groupId);
    if (!ok) session = VIEWER;
  }

  function setSession(role, groupId) {
    session = { role: role, groupId: groupId || null };
    saveSession();
    notify();
  }

  function notify() {
    listeners.forEach(function (fn) {
      try { fn(session); } catch (e) { console.error(e); }
    });
  }

  /* ---------- Perguntas que o resto do app faz ---------- */
  function hasAdmin() { return !!security().admin; }

  /* Sem senha de professor criada, o app fica aberto (modo de configuração) */
  function isAdmin() { return !hasAdmin() || session.role === 'admin'; }

  function canEditGroup(groupId) {
    return isAdmin() || (session.role === 'group' && session.groupId === groupId);
  }

  function groupHasPassword(groupId) { return !!security().groups[groupId]; }

  /* ---------- Janela de senha ---------- */
  function ensureDialog() {
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.className = 'dialog auth-dialog';
    dlg.innerHTML =
      '<form method="dialog" class="dialog-body">' +
        '<header class="dialog-head">' +
          '<h2 data-el="title"></h2>' +
          '<button type="button" class="icon-btn" data-el="close" aria-label="Fechar">' + App.icon('x') + '</button>' +
        '</header>' +
        '<p class="auth-message" data-el="message"></p>' +
        '<label class="auth-field"><span data-el="label1">Senha</span><input type="password" data-el="pw1"></label>' +
        '<label class="auth-field" data-el="row2"><span>Repita a senha</span><input type="password" data-el="pw2" autocomplete="new-password"></label>' +
        '<p class="auth-error" data-el="error" role="alert"></p>' +
        '<div class="auth-actions">' +
          '<button type="button" class="btn btn-ghost btn-danger-text" data-el="remove"></button>' +
          '<span class="auth-spacer"></span>' +
          '<button type="button" class="btn btn-ghost" data-el="cancel">Cancelar</button>' +
          '<button type="submit" class="btn btn-primary" data-el="submit"></button>' +
        '</div>' +
      '</form>';
    document.body.appendChild(dlg);
    return dlg;
  }

  /* opts: { title, message, submitLabel, confirm (pede 2 vezes), removeLabel,
            validate(senha) -> Promise<mensagem de erro | null> }
     Devolve: { password } | { remove: true } | null (cancelou) */
  function askPassword(opts) {
    var d = ensureDialog();
    var el = function (name) { return d.querySelector('[data-el="' + name + '"]'); };
    var form = d.querySelector('form');

    el('title').textContent = opts.title;
    el('message').textContent = opts.message || '';
    el('label1').textContent = opts.confirm ? 'Nova senha' : 'Senha';
    el('row2').hidden = !opts.confirm;
    el('pw1').value = '';
    el('pw2').value = '';
    el('pw1').autocomplete = opts.confirm ? 'new-password' : 'current-password';
    el('error').textContent = '';
    el('submit').textContent = opts.submitLabel || 'Entrar';
    el('submit').disabled = false;
    el('remove').hidden = !opts.removeLabel;
    el('remove').textContent = opts.removeLabel || '';

    return new Promise(function (resolve) {
      var done = false;

      function finish(result) {
        if (done) return;
        done = true;
        form.removeEventListener('submit', onSubmit);
        el('cancel').removeEventListener('click', onCancel);
        el('close').removeEventListener('click', onCancel);
        el('remove').removeEventListener('click', onRemove);
        d.removeEventListener('cancel', onCancel);
        if (d.open) d.close();
        resolve(result);
      }

      function showError(msg) { el('error').textContent = msg; }

      function onSubmit(e) {
        e.preventDefault();
        var pw = el('pw1').value;
        if (opts.confirm) {
          if (pw.length < MIN_LENGTH) { showError('A senha precisa ter pelo menos ' + MIN_LENGTH + ' caracteres.'); return; }
          if (pw !== el('pw2').value) { showError('As duas senhas não estão iguais.'); return; }
        } else if (!pw) {
          showError('Digite a senha.');
          return;
        }
        el('submit').disabled = true;
        Promise.resolve(opts.validate ? opts.validate(pw) : null).then(function (err) {
          el('submit').disabled = false;
          if (err) {
            showError(err);
            el('pw1').select();
            return;
          }
          finish({ password: pw });
        }, function (err) {
          el('submit').disabled = false;
          showError(err && err.message ? err.message : String(err));
        });
      }

      function onCancel() { finish(null); }
      function onRemove() { finish({ remove: true }); }

      form.addEventListener('submit', onSubmit);
      el('cancel').addEventListener('click', onCancel);
      el('close').addEventListener('click', onCancel);
      el('remove').addEventListener('click', onRemove);
      d.addEventListener('cancel', onCancel);      // tecla Esc

      if (typeof d.showModal === 'function') d.showModal();
      else d.setAttribute('open', '');
      setTimeout(function () { el('pw1').focus(); }, 30);
    });
  }

  /* ---------- Fluxos ---------- */
  function setupAdmin() {
    var changing = hasAdmin();
    if (changing && !isAdmin()) return Promise.resolve(false);
    return askPassword({
      title: changing ? 'Trocar senha do professor' : 'Criar senha do professor',
      message: 'Com a senha do professor, só você cria, renomeia, reordena e exclui grupos, muda as configurações e define a senha de cada grupo.',
      submitLabel: 'Salvar senha',
      confirm: true
    }).then(function (res) {
      if (!res || res.remove) return false;
      return makeSecret(res.password).then(function (secret) {
        security().admin = secret;
        saveFn();
        setSession('admin');
        App.toast(changing ? 'Senha do professor trocada.' : 'Senha do professor criada. Você está no modo professor.');
        return true;
      });
    }).catch(function (err) {
      App.toast(err.message || String(err), 'error', 6000);
      return false;
    });
  }

  function loginAdmin() {
    if (!hasAdmin()) return setupAdmin();
    return askPassword({
      title: 'Entrar como professor',
      message: 'Digite a senha do professor para editar todos os grupos.',
      submitLabel: 'Entrar',
      validate: function (pw) {
        return matches(security().admin, pw).then(function (ok) { return ok ? null : 'Senha incorreta.'; });
      }
    }).then(function (res) {
      if (!res) return false;
      setSession('admin');
      App.toast('Modo professor ativado.');
      return true;
    });
  }

  function loginGroup(groupId) {
    var g = findGroup(groupId);
    if (!g) return Promise.resolve(false);
    if (!groupHasPassword(groupId)) {
      App.toast('"' + g.name + '" ainda não tem senha. Peça ao professor para definir.', 'warn', 5000);
      return Promise.resolve(false);
    }
    return askPassword({
      title: 'Editar ' + g.name,
      message: 'Digite a senha do grupo para enviar e organizar os arquivos' + (g.project ? ' de ' + g.project : '') + '.',
      submitLabel: 'Desbloquear',
      validate: function (pw) {
        return matches(security().groups[groupId], pw).then(function (ok) { return ok ? null : 'Senha incorreta.'; });
      }
    }).then(function (res) {
      if (!res) return false;
      setSession('group', groupId);
      App.toast('Pronto! Agora você pode editar "' + g.name + '".');
      return true;
    });
  }

  function setGroupPassword(groupId) {
    var g = findGroup(groupId);
    if (!g || !isAdmin()) return Promise.resolve(false);

    // Senha de grupo só faz sentido se o professor já tiver a dele
    if (!hasAdmin()) {
      App.toast('Primeiro crie a senha do professor.', 'info', 4000);
      return setupAdmin().then(function (ok) { return ok ? setGroupPassword(groupId) : false; });
    }

    var has = groupHasPassword(groupId);
    return askPassword({
      title: (has ? 'Trocar senha — ' : 'Definir senha — ') + g.name,
      message: 'Passe esta senha só para os alunos do ' + g.name + '. Anote: por segurança ela não pode ser vista depois, só trocada.',
      submitLabel: 'Salvar senha',
      confirm: true,
      removeLabel: has ? 'Remover senha' : ''
    }).then(function (res) {
      if (!res) return false;
      if (res.remove) {
        delete security().groups[groupId];
        if (session.role === 'group' && session.groupId === groupId) session = VIEWER;
        saveFn();
        saveSession();
        notify();
        App.toast('Senha removida. Agora só o professor edita "' + g.name + '".');
        return true;
      }
      return makeSecret(res.password).then(function (secret) {
        security().groups[groupId] = secret;
        saveFn();
        notify();
        App.toast('Senha do "' + g.name + '" salva.');
        return true;
      });
    }).catch(function (err) {
      App.toast(err.message || String(err), 'error', 6000);
      return false;
    });
  }

  function logout() {
    setSession('viewer');
    App.toast('Você saiu. Modo somente visualização.');
  }

  /* Chamado quando um grupo é excluído */
  function forgetGroup(groupId) {
    delete security().groups[groupId];
    if (session.role === 'group' && session.groupId === groupId) {
      session = VIEWER;
      saveSession();
    }
  }

  /* ---------- Botão de status no cabeçalho ---------- */
  function renderStatus() {
    var btn = document.getElementById('btnAuth');
    if (!btn) return;
    if (!hasAdmin()) {
      btn.className = 'btn btn-warn auth-status';
      btn.innerHTML = App.icon('unlock') + '<span>Criar senha do professor</span>';
      btn.title = 'Ainda sem senha: qualquer pessoa pode editar tudo';
    } else if (session.role === 'admin') {
      btn.className = 'btn btn-ghost auth-status is-admin';
      btn.innerHTML = App.icon('shield') + '<span>Professor</span><small>Sair</small>';
      btn.title = 'Você está no modo professor. Clique para sair.';
    } else if (session.role === 'group') {
      var g = findGroup(session.groupId);
      btn.className = 'btn btn-ghost auth-status is-group';
      btn.innerHTML = App.icon('pencil') + '<span>Editando: ' + App.escapeHtml(g ? g.name : '') + '</span><small>Sair</small>';
      btn.title = 'Você está editando só este grupo. Clique para sair.';
    } else {
      btn.className = 'btn btn-ghost auth-status is-viewer';
      btn.innerHTML = App.icon('lock') + '<span>Somente visualização</span>';
      btn.title = 'Clique para entrar como professor';
    }
  }

  function onStatusClick() {
    if (!hasAdmin()) { setupAdmin(); return; }
    if (session.role === 'viewer') { loginAdmin(); return; }
    logout();
  }

  /* ---------- Início ---------- */
  function init(opts) {
    opts = opts || {};
    if (typeof opts.save === 'function') saveFn = opts.save;
    if (typeof opts.onChange === 'function') listeners.push(opts.onChange);
    loadSession();
    var btn = document.getElementById('btnAuth');
    if (btn) btn.addEventListener('click', onStatusClick);
  }

  App.auth = {
    init: init,
    hasAdmin: hasAdmin,
    isAdmin: isAdmin,
    canEditGroup: canEditGroup,
    groupHasPassword: groupHasPassword,
    role: function () { return session.role; },
    groupId: function () { return session.groupId; },
    setupAdmin: setupAdmin,
    loginAdmin: loginAdmin,
    loginGroup: loginGroup,
    setGroupPassword: setGroupPassword,
    logout: logout,
    forgetGroup: forgetGroup,
    renderStatus: renderStatus
  };
})(window.CanvasApp);