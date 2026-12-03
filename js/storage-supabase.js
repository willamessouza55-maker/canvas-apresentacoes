/* =========================================================
   storage-supabase.js — guarda tudo no banco online (Supabase)

   Tem os MESMOS métodos do LocalStore (storage.js). Se o arquivo
   supabase-config.js tiver url e chave, este passa a ser o
   App.store; se não tiver, o app continua 100% no navegador.

   Como salva: o app entrega o estado inteiro; aqui comparamos com a
   última versão confirmada pelo servidor e enviamos SÓ o que mudou.
   Assim um grupo nunca sobrescreve o trabalho de outro grupo.
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var cfg = App.SUPABASE || {};
  if (!cfg.url || !cfg.key || /COLE_AQUI/.test(cfg.key)) return;   // sem configuração: modo local

  var BUCKET = cfg.bucket || 'canvas-files';
  var MAX_BYTES = 50 * 1024 * 1024;                  // limite do plano grátis do Supabase
  var ACTIVE_KEY = 'canvas-apresentacoes:grupo-ativo';

  var client = null;
  var synced = emptySnapshot();     // última versão confirmada pelo servidor
  var paths = new Map();            // id do arquivo -> caminho no Storage
  var queue = Promise.resolve();    // leituras e gravações, uma de cada vez

  App.localStore = App.store;       // guarda o LocalStore (útil para importar dados antigos)

  /* ---------- Utilidades ---------- */
  function friendly(err, what) {
    var msg = (err && (err.message || err.error_description || err.error)) || String(err);
    if (/row-level security|permission denied|violates|sem permissão/i.test(msg)) {
      return 'Sem permissão para ' + (what || 'fazer isso') + '. Desbloqueie o grupo com a senha.';
    }
    if (/failed to fetch|networkerror|network request failed|load failed/i.test(msg)) {
      return 'Sem conexão com a internet.';
    }
    if (/exceeded the maximum allowed size|payload too large|entity too large/i.test(msg)) {
      return 'Arquivo maior que o limite de 50 MB.';
    }
    return msg;
  }

  function fail(err, what) {
    var e = new Error(friendly(err, what));
    e.cause = err;
    return e;
  }

  function check(res, what) {
    if (res && res.error) throw fail(res.error, what);
    return res ? res.data : null;
  }

  /* Atualizações e exclusões bloqueadas pelo banco não dão erro: só afetam 0 linhas */
  function checkRows(res, expected, what) {
    var data = check(res, what) || [];
    if (data.length < expected) throw fail({ message: 'sem permissão' }, what);
    return data;
  }

  function serial(fn) {
    var job = queue.then(fn);
    queue = job.catch(function () {});
    return job;
  }

  function readActive() {
    try { return window.localStorage.getItem(ACTIVE_KEY) || null; } catch (e) { return null; }
  }

  function writeActive(id) {
    try { if (id) window.localStorage.setItem(ACTIVE_KEY, id); } catch (e) { /* ignora */ }
  }

  /* ---------- Login invisível (usuário anônimo do Supabase) ---------- */
  function ensureUser() {
    return client.auth.getSession().then(function (res) {
      if (res.data && res.data.session) return res.data.session;
      return client.auth.signInAnonymously().then(function (r) {
        if (r.error) {
          if (/anonymous/i.test(r.error.message || '')) {
            throw new Error('O login anônimo está desligado no Supabase (Authentication › Sign In / Providers).');
          }
          throw fail(r.error, 'entrar');
        }
        return r.data.session;
      });
    });
  }

  /* ---------- "Foto" do estado, para comparar o que mudou ---------- */
  function emptySnapshot() {
    return { settings: null, groups: {}, files: {} };
  }

  function snapshot(state) {
    var s = state.settings || {};
    var snap = {
      settings: {
        title: state.title || '',
        order_mode: s.order || 'numerica',
        skip_empty: !!s.skipEmpty,
        group_cover: s.groupCover !== false
      },
      groups: {},
      files: {}
    };
    state.groups.forEach(function (g, gi) {
      snap.groups[g.id] = { position: gi, name: g.name, project: g.project || '' };
      App.BLOCKS.forEach(function (b) {
        (g.blocks[b.key] || []).forEach(function (f, fi) {
          snap.files[f.id] = {
            group_id: g.id,
            block_key: b.key,
            position: fi,
            name: f.name,
            mime: f.type || '',
            size: f.size || 0,
            kind: f.kind || 'other'
          };
        });
      });
    });
    return snap;
  }

  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  /* ---------- Envia para o servidor só as diferenças ---------- */
  function pushDiff(prev, next) {
    var steps = [];
    var newGroups = [], changedGroups = [], removedGroups = [];
    var upsertFiles = [], removedFiles = [];

    Object.keys(next.groups).forEach(function (id) {
      if (!prev.groups[id]) newGroups.push(id);
      else if (!same(prev.groups[id], next.groups[id])) changedGroups.push(id);
    });
    Object.keys(prev.groups).forEach(function (id) { if (!next.groups[id]) removedGroups.push(id); });

    Object.keys(next.files).forEach(function (id) {
      if (!prev.files[id] || !same(prev.files[id], next.files[id])) upsertFiles.push(id);
    });
    Object.keys(prev.files).forEach(function (id) {
      // arquivos de grupos excluídos somem junto com o grupo (cascade)
      if (!next.files[id] && next.groups[prev.files[id].group_id]) removedFiles.push(id);
    });

    if (prev.settings && !same(prev.settings, next.settings)) {
      steps.push(function () {
        return client.from('app_settings').update(next.settings).eq('id', 1).select('id')
          .then(function (res) { checkRows(res, 1, 'mudar as configurações'); });
      });
    }

    if (newGroups.length) {
      steps.push(function () {
        var rows = newGroups.map(function (id) { return Object.assign({ id: id }, next.groups[id]); });
        return client.from('groups').insert(rows)
          .then(function (res) { check(res, 'criar grupos'); });
      });
    }

    changedGroups.forEach(function (id) {
      steps.push(function () {
        return client.from('groups').update(next.groups[id]).eq('id', id).select('id')
          .then(function (res) { checkRows(res, 1, 'alterar este grupo'); });
      });
    });

    if (removedFiles.length) {
      steps.push(function () {
        return client.from('files').delete().in('id', removedFiles).select('id')
          .then(function (res) { checkRows(res, removedFiles.length, 'remover arquivos'); });
      });
    }

    if (upsertFiles.length) {
      steps.push(function () {
        var rows = upsertFiles.map(function (id) {
          return Object.assign({ id: id, storage_path: paths.get(id) || '' }, next.files[id]);
        });
        return client.from('files').upsert(rows, { onConflict: 'id' })
          .then(function (res) { check(res, 'salvar arquivos neste grupo'); });
      });
    }

    if (removedGroups.length) {
      steps.push(function () {
        return client.from('groups').delete().in('id', removedGroups).select('id')
          .then(function (res) { checkRows(res, removedGroups.length, 'excluir grupos'); });
      });
    }

    if (!steps.length) return Promise.resolve();
    return ensureUser().then(function () {
      return steps.reduce(function (chain, step) { return chain.then(step); }, Promise.resolve());
    });
  }

  /* ---------- Leitura do servidor ---------- */
  function fetchState() {
    return Promise.all([
      client.from('app_settings').select('*').eq('id', 1).maybeSingle(),
      client.from('groups').select('*').order('position', { ascending: true }),
      client.from('files').select('*').order('position', { ascending: true })
    ]).then(function (res) {
      var settings = check(res[0], 'ler as configurações') || {};
      var groups = check(res[1], 'ler os grupos') || [];
      var files = check(res[2], 'ler os arquivos') || [];
      var blocksById = {};

      var state = {
        v: 1,
        title: settings.title || '',
        settings: {
          order: settings.order_mode || 'numerica',
          skipEmpty: !!settings.skip_empty,
          groupCover: settings.group_cover !== false
        },
        activeGroupId: readActive(),
        groups: groups.map(function (g) {
          var blocks = {};
          App.BLOCKS.forEach(function (b) { blocks[b.key] = []; });
          blocksById[g.id] = blocks;
          return { id: g.id, name: g.name, project: g.project || '', blocks: blocks };
        })
      };

      files.forEach(function (f) {
        var blocks = blocksById[f.group_id];
        if (!blocks || !blocks[f.block_key]) return;
        paths.set(f.id, f.storage_path);
        blocks[f.block_key].push({
          id: f.id,
          name: f.name,
          type: f.mime || '',
          size: Number(f.size) || 0,
          kind: f.kind || App.fileKind(f.name, f.mime),
          addedAt: Date.parse(f.created_at) || 0
        });
      });

      synced = snapshot(state);
      return state;
    });
  }

  function publicUrl(fileId) {
    var path = paths.get(fileId);
    if (!path || !client) return null;
    return client.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  /* =========================================================
     O "store" online — mesmos métodos do LocalStore
     ========================================================= */
  var SupabaseStore = {
    kind: 'supabase',
    label: 'Salvo online',
    initError: null,

    init: function () {
      if (!window.supabase || typeof window.supabase.createClient !== 'function') {
        SupabaseStore.initError = 'Não foi possível carregar a biblioteca do Supabase (vendor/supabase/supabase.js).';
        return Promise.resolve(false);
      }
      client = window.supabase.createClient(cfg.url, cfg.key, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'canvas-apresentacoes-auth' }
      });
      return client.from('groups').select('id').limit(1).then(function (res) {
        if (res.error) {
          SupabaseStore.initError = 'Não foi possível conectar ao banco online: ' + friendly(res.error);
          return false;
        }
        return true;
      }, function (err) {
        SupabaseStore.initError = 'Não foi possível conectar ao banco online: ' + friendly(err);
        return false;
      });
    },

    isPersistent: function () { return true; },

    loadState: function () { return serial(fetchState); },

    saveState: function (state) {
      writeActive(state.activeGroupId);
      var next = snapshot(state);
      return serial(function () {
        return pushDiff(synced, next).then(function () { synced = next; });
      });
    },

    putFile: function (id, blob, info) {
      var groupId = info && info.groupId;
      if (!groupId) return Promise.reject(new Error('Grupo do arquivo não informado.'));
      if (blob.size > MAX_BYTES) {
        var big = new Error('"' + (blob.name || 'arquivo') + '" tem ' + App.formatBytes(blob.size) + ' — o limite é 50 MB por arquivo.');
        big.code = 'TOO_BIG';
        return Promise.reject(big);
      }
      var path = groupId + '/' + id;
      return ensureUser().then(function () {
        return client.storage.from(BUCKET).upload(path, blob, {
          contentType: blob.type || 'application/octet-stream',
          cacheControl: '31536000',
          upsert: false
        });
      }).then(function (res) {
        check(res, 'enviar arquivos para este grupo');
        paths.set(id, path);
      });
    },

    getBlob: function (id) {
      var url = publicUrl(id);
      if (!url) return Promise.resolve(null);
      return fetch(url).then(function (r) { return r.ok ? r.blob() : null; }).catch(function () { return null; });
    },

    /* Endereço direto do arquivo (o viewer usa para imagem e vídeo, sem baixar tudo antes) */
    publicUrl: publicUrl,

    deleteFiles: function (ids) {
      var list = (ids || []).map(function (id) { return paths.get(id); }).filter(Boolean);
      if (!list.length) return Promise.resolve();
      return ensureUser().then(function () {
        return client.storage.from(BUCKET).remove(list);
      }).then(function (res) {
        if (res && res.error) console.warn('[storage-supabase] não removeu do Storage:', res.error.message);
        ids.forEach(function (id) { paths.delete(id); });
      });
    },

    /* A limpeza de "órfãos" fica com o servidor; aqui não listamos nada */
    listFileIds: function () { return Promise.resolve([]); },

    clearAll: function () {
      return serial(function () {
        var all = Array.from(paths.values());
        return ensureUser().then(function () {
          return all.length ? client.storage.from(BUCKET).remove(all) : null;
        }).then(function () {
          return client.from('groups').delete().not('id', 'is', null).select('id');
        }).then(function (res) {
          check(res, 'apagar os grupos');
          paths.clear();
          synced = emptySnapshot();
          synced.settings = {};          // força salvar as configurações de novo
        });
      });
    },

    requestPersist: function () { return Promise.resolve(true); },
    estimate: function () { return Promise.resolve(null); },

    /* Usado pelo auth.js */
    client: function () { return client; },
    ensureUser: ensureUser
  };

  App.store = SupabaseStore;
})(window.CanvasApp);