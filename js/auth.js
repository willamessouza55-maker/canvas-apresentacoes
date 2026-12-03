/* =========================================================
   auth.js — senhas do professor e dos grupos

   Papéis:
     professor (admin) → edita tudo e define a senha de cada grupo
     grupo             → edita só o próprio grupo (arquivos e nome do negócio)
     visitante         → só vê e apresenta

   Dois "motores" com as mesmas funções:
     • LocalBackend  → modo local: a senha é conferida no navegador
                       (evita mexer sem querer, mas não segura quem abre o DevTools)
     • RemoteBackend → modo online: quem confere a senha é o servidor (Supabase)
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var SESSION_KEY = 'canvas-apresentacoes:sessao';
  var MIN_LENGTH = 4;

  var backend = null;
  var listeners = [];
  var saveFn = function () {};
  var dlg = null;

  function findGroup(id) {
    return App.getState().groups.find(function (g) { return g.id === id; }) || null;
  }

  /* =========================================================
     Motor LOCAL (hash SHA-256 com "sal", guardado junto do estado)
     ========================================================= */
  function toHex(buffer) {
    return Array.prototype.map.call(new Uint8Array(buffer), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  function sha256(text) {
    if (!window.crypto || !window.crypto.subtle) {
      return Promise.reject(new Error('Este navegador não permite criptografia nesta página. Abra pelo Live Server (http://127.0.0.1:5500).'));
    }
    return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(toHex);
  }

  function makeSecret(password) {
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    var salt = toHex(b);
    return sha256(salt + ':' + password).then(function (hash) { return { salt: salt, hash: hash }; });
  }

  function matches(secret, password) {
    if (!secret || !secret.salt) return Promise.resolve(false);
    return sha256(secret.salt + ':' + password).then(function (hash) { return hash === secret.hash; });
  }

  var LocalBackend = {
    session: { role: 'viewer', groupId: null },

    security: function () {
      var s = App.getState();
      if (!s.security || typeof s.security !== 'object') s.security = { admin: null, groups: {} };
      if (!s.security.groups) s.security.groups = {};
      return s.security;
    },

    setSession: function (role, groupId) {
      this.session = { role: role, groupId: groupId || null };
      try { window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session)); } catch (e) { /* ignora */ }
    },

    init: function () {
      try {
        var raw = window.sessionStorage.getItem(SESSION_KEY);
        if (raw) this.session = JSON.parse(raw) || this.session;
      } catch (e) { /* ignora */ }
      var s = this.session;
      var ok = (s.role === 'admin' && this.hasAdmin()) ||
               (s.role === 'group' && !!findGroup(s.groupId) && this.groupHasPassword(s.groupId));
      if (!ok) this.session = { role: 'viewer', groupId: null };
      return Promise.resolve();
    },

    refresh: function () { return Promise.resolve(false); },
    hasAdmin: function () { return !!this.security().admin; },
    groupHasPassword: function (id) { return !!this.security().groups[id]; },
    role: function () { return this.session.role; },
    groupId: function () { return this.session.groupId; },
    isAdmin: function () { return !this.hasAdmin() || this.session.role === 'admin'; },   // sem senha: modo aberto

    createAdmin: function (pw) {
      var self = this;
      return makeSecret(pw).then(function (secret) {
        self.security().admin = secret;
        saveFn();
        self.setSession('admin');
        return true;
      });
    },
    changeAdmin: function (pw) { return this.createAdmin(pw); },

    unlockAdmin: function (pw) {
      var self = this;
      return matches(this.security().admin, pw).then(function (ok) {
        if (ok) self.setSession('admin');
        return ok;
      });
    },

    unlockGroup: function (id, pw) {
      var self = this;
      return matches(this.security().groups[id], pw).then(function (ok) {
        if (ok) self.setSession('group', id);
        return ok;
      });
    },

    setGroupPassword: function (id, pw) {
      var self = this;
      return makeSecret(pw).then(function (secret) {
        self.security().groups[id] = secret;
        saveFn();
        return true;
      });
    },

    clearGroupPassword: function (id) {
      delete this.security().groups[id];
      if (this.session.role === 'group' && this.session.groupId === id) this.setSession('viewer');
      saveFn();
      return Promise.resolve(true);
    },

    logout: function () { this.setSession('viewer'); return Promise.resolve(); },

    forgetGroup: function (id) {
      delete this.security().groups[id];
      if (this.session.role === 'group' && this.session.groupId === id) this.setSession('viewer');
    }
  };

  /* =========================================================
     Motor ONLINE (o servidor confere a senha — ver supabase/01-banco.sql)
     ========================================================= */
  var RemoteBackend = {
    access: { admin: false, group_id: null, has_admin_password: false, groups_with_password: [] },

    rpc: function (name, params) {
      var client = App.store.client();
      return client.rpc(name, params || {}).then(function (res) {
        if (res.error) throw new Error(res.error.message || 'Erro no servidor');
        return res.data;
      });
    },

    /* Lê do servidor quem eu sou; devolve true se algo mudou */
    refresh: function () {
      var self = this;
      var before = JSON.stringify(this.access);
      return this.rpc('my_access').then(function (data) {
        if (data) self.access = data;
        return JSON.stringify(self.access) !== before;
      }).catch(function (err) {
        console.warn('[auth] my_access falhou:', err);
        return false;
      });
    },

    init: function () { return this.refresh(); },

    hasAdmin: function () { return !!this.access.has_admin_password; },
    groupHasPassword: function (id) { return (this.access.groups_with_password || []).indexOf(id) >= 0; },
    role: function () { return this.access.admin ? 'admin' : (this.access.group_id ? 'group' : 'viewer'); },
    groupId: function () { return this.access.group_id || null; },
    isAdmin: function () { return !!this.access.admin; },

    /* Ações que precisam de um "usuário" no servidor: cria o login invisível antes */
    call: function (name, params) {
      var self = this;
      return App.store.ensureUser().then(function () {
        return self.rpc(name, params);
      }).then(function (result) {
        return self.refresh().then(function () { return result; });
      });
    },

    createAdmin: function (pw) { return this.call('create_admin_password', { p_password: pw }); },
    changeAdmin: function (pw) { return this.call('change_admin_password', { p_password: pw }); },
    unlockAdmin: function (pw) { return this.call('unlock_admin', { p_password: pw }); },
    unlockGroup: function (id, pw) { return this.call('unlock_group', { p_group_id: id, p_password: pw }); },
    setGroupPassword: function (id, pw) { return this.call('set_group_password', { p_group_id: id, p_password: pw }); },
    clearGroupPassword: function (id) { return this.call('clear_group_password', { p_group_id: id }); },
    logout: function () { return this.call('logout'); },
    forgetGroup: function () { /* o banco apaga junto com o grupo */ }
  };

  /* ---------- Perguntas que o resto do app faz ---------- */
  function hasAdmin() { return backend.hasAdmin(); }
  function isAdmin() { return backend.isAdmin(); }
  function groupHasPassword(id) { return backend.groupHasPassword(id); }
  function canEditGroup(id) {
    return isAdmin() || (backend.role() === 'group' && backend.groupId() === id);
  }

  function notify() {
    listeners.forEach(function (fn) {
      try { fn(); } catch (e) { console.error(e); }
    });
  }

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
        showError('');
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
      confirm: true,
      validate: function (pw) {
        var job = changing ? backend.changeAdmin(pw) : backend.createAdmin(pw);
        return job.then(function (ok) {
          return ok ? null : 'Já existe uma senha de professor. Feche e use "Entrar como professor".';
        });
      }
    }).then(function (res) {
      if (!res) return false;
      notify();
      App.toast(changing ? 'Senha do professor trocada.' : 'Senha do professor criada. Você está no modo professor.');
      return true;
    });
  }

  function loginAdmin() {
    if (!hasAdmin()) return setupAdmin();
    return askPassword({
      title: 'Entrar como professor',
      message: 'Digite a senha do professor para editar todos os grupos.',
      submitLabel: 'Entrar',
      validate: function (pw) {
        return backend.unlockAdmin(pw).then(function (ok) { return ok ? null : 'Senha incorreta.'; });
      }
    }).then(function (res) {
      if (!res) return false;
      notify();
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
        return backend.unlockGroup(groupId, pw).then(function (ok) { return ok ? null : 'Senha incorreta.'; });
      }
    }).then(function (res) {
      if (!res) return false;
      notify();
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
    var removed = false;
    return askPassword({
      title: (has ? 'Trocar senha — ' : 'Definir senha — ') + g.name,
      message: 'Passe esta senha só para os alunos do ' + g.name + '. Anote: por segurança ela não pode ser vista depois, só trocada.',
      submitLabel: 'Salvar senha',
      confirm: true,
      removeLabel: has ? 'Remover senha' : '',
      validate: function (pw) {
        return backend.setGroupPassword(groupId, pw).then(function () { return null; });
      }
    }).then(function (res) {
      if (!res) return false;
      if (res.remove) {
        removed = true;
        return backend.clearGroupPassword(groupId);
      }
      return true;
    }).then(function (ok) {
      if (!ok) return false;
      notify();
      App.toast(removed
        ? 'Senha removida. Agora só o professor edita "' + g.name + '".'
        : 'Senha do "' + g.name + '" salva.');
      return true;
    }).catch(function (err) {
      App.toast(err.message || String(err), 'error', 6000);
      return false;
    });
  }

  function logout() {
    return backend.logout().then(function () {
      notify();
      App.toast('Você saiu. Modo somente visualização.');
    }).catch(function (err) {
      App.toast(err.message || String(err), 'error', 6000);
    });
  }

  /* ---------- Botão de status no cabeçalho ---------- */
  function renderStatus() {
    var btn = document.getElementById('btnAuth');
    if (!btn) return;
    var role = backend.role();
    if (!hasAdmin()) {
      btn.className = 'btn btn-warn auth-status';
      btn.innerHTML = App.icon('unlock') + '<span>Criar senha do professor</span>';
      btn.title = 'Ainda não existe senha de professor';
    } else if (role === 'admin') {
      btn.className = 'btn btn-ghost auth-status is-admin';
      btn.innerHTML = App.icon('shield') + '<span>Professor</span><small>Sair</small>';
      btn.title = 'Você está no modo professor. Clique para sair.';
    } else if (role === 'group') {
      var g = findGroup(backend.groupId());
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
    if (backend.role() === 'viewer') { loginAdmin(); return; }
    logout();
  }

  /* ---------- Início ---------- */
  function init(opts) {
    opts = opts || {};
    if (typeof opts.save === 'function') saveFn = opts.save;
    if (typeof opts.onChange === 'function') listeners.push(opts.onChange);
    backend = App.store.kind === 'supabase' ? RemoteBackend : LocalBackend;
    var btn = document.getElementById('btnAuth');
    if (btn) btn.addEventListener('click', onStatusClick);
    return backend.init();
  }

  App.auth = {
    init: init,
    hasAdmin: hasAdmin,
    isAdmin: isAdmin,
    canEditGroup: canEditGroup,
    groupHasPassword: groupHasPassword,
    role: function () { return backend.role(); },
    groupId: function () { return backend.groupId(); },
    refresh: function () { return backend.refresh(); },
    setupAdmin: setupAdmin,
    loginAdmin: loginAdmin,
    loginGroup: loginGroup,
    setGroupPassword: setGroupPassword,
    logout: logout,
    forgetGroup: function (id) { backend.forgetGroup(id); },
    renderStatus: renderStatus
  };
})(window.CanvasApp);