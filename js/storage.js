/* =========================================================
   storage.js — onde os dados ficam guardados

   ETAPA 1 (agora): tudo fica no próprio navegador (IndexedDB).
   ETAPA 3 (depois): vamos criar um "SupabaseStore" com estes
   MESMOS métodos, e o resto do app não precisa mudar.

   Métodos que qualquer "store" precisa ter:
     init()                 -> prepara o armazenamento
     loadState()            -> devolve o estado salvo (ou null)
     saveState(state)       -> salva grupos, nomes e lista de arquivos
     putFile(id, blob)      -> guarda o conteúdo de um arquivo
     getBlob(id)            -> devolve o conteúdo de um arquivo (ou null)
     deleteFiles([ids])     -> apaga arquivos
     listFileIds()          -> lista os ids de todos os arquivos guardados
     clearAll()             -> apaga tudo
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var DB_NAME = 'canvas-apresentacoes';
  var DB_VERSION = 1;
  var FILES = 'files';
  var META = 'meta';

  var dbPromise = null;
  var useMemory = false;                       // plano B se o navegador bloquear o IndexedDB
  var memory = { state: null, files: new Map() };

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!('indexedDB' in window) || !window.indexedDB) {
        reject(new Error('IndexedDB indisponível'));
        return;
      }
      var req;
      try {
        req = window.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      req.onsuccess = function () {
        var db = req.result;
        // Se outra aba atualizar a versão do banco, fecha esta conexão com elegância
        db.onversionchange = function () { db.close(); };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error('Falha ao abrir o banco local')); };
      req.onblocked = function () { reject(new Error('Banco local bloqueado por outra aba')); };
    });
    return dbPromise;
  }

  /* Executa uma operação numa transação e espera ela terminar de verdade */
  function run(storeName, mode, action) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, mode);
        var store = tx.objectStore(storeName);
        var result;
        var req = action(store);
        if (req && 'onsuccess' in req) {
          req.onsuccess = function () { result = req.result; };
        }
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error || new Error('Erro no banco local')); };
        tx.onabort = function () { reject(tx.error || new Error('Operação cancelada pelo navegador')); };
      });
    });
  }

  var LocalStore = {
    kind: 'local',
    label: 'Salvo neste navegador',

    init: function () {
      return openDB().then(function () {
        useMemory = false;
        return true;
      }).catch(function (err) {
        console.warn('[storage] IndexedDB indisponível, usando memória temporária:', err);
        useMemory = true;
        return false;
      });
    },

    isPersistent: function () { return !useMemory; },

    loadState: function () {
      if (useMemory) return Promise.resolve(memory.state);
      return run(META, 'readonly', function (s) { return s.get('state'); });
    },

    saveState: function (state) {
      // Cópia "limpa" do estado (sem referências vivas)
      var plain = JSON.parse(JSON.stringify(state));
      if (useMemory) { memory.state = plain; return Promise.resolve(); }
      return run(META, 'readwrite', function (s) { return s.put(plain, 'state'); });
    },

    putFile: function (id, blob) {
      if (useMemory) { memory.files.set(id, blob); return Promise.resolve(); }
      return run(FILES, 'readwrite', function (s) { return s.put({ id: id, blob: blob }); });
    },

    getBlob: function (id) {
      if (useMemory) return Promise.resolve(memory.files.get(id) || null);
      return run(FILES, 'readonly', function (s) { return s.get(id); }).then(function (rec) {
        return rec ? rec.blob : null;
      });
    },

    deleteFiles: function (ids) {
      ids = (ids || []).filter(Boolean);
      if (!ids.length) return Promise.resolve();
      if (useMemory) {
        ids.forEach(function (id) { memory.files.delete(id); });
        return Promise.resolve();
      }
      return run(FILES, 'readwrite', function (s) {
        ids.forEach(function (id) { s.delete(id); });
        return null;
      });
    },

    listFileIds: function () {
      if (useMemory) return Promise.resolve(Array.from(memory.files.keys()));
      return run(FILES, 'readonly', function (s) { return s.getAllKeys(); }).then(function (keys) {
        return keys || [];
      });
    },

    clearAll: function () {
      if (useMemory) {
        memory.state = null;
        memory.files.clear();
        return Promise.resolve();
      }
      return Promise.all([
        run(FILES, 'readwrite', function (s) { return s.clear(); }),
        run(META, 'readwrite', function (s) { return s.clear(); })
      ]);
    },

    /* Pede ao navegador para não apagar os dados sozinho quando o disco enche */
    requestPersist: function () {
      try {
        if (navigator.storage && navigator.storage.persist) {
          return navigator.storage.persisted().then(function (already) {
            return already || navigator.storage.persist();
          }).catch(function () { return false; });
        }
      } catch (e) { /* ignora */ }
      return Promise.resolve(false);
    },

    estimate: function () {
      try {
        if (navigator.storage && navigator.storage.estimate) {
          return navigator.storage.estimate().catch(function () { return null; });
        }
      } catch (e) { /* ignora */ }
      return Promise.resolve(null);
    }
  };

  App.store = LocalStore;
})(window.CanvasApp);