/* =========================================================
   viewer.js — mostra cada tipo de arquivo
   (PDF página a página, imagem, vídeo, áudio, texto, e um
   cartão elegante para formatos que o navegador não abre)
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  var PDFJS_LOCAL = 'vendor/pdfjs/';
  var PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  var PDF_CACHE_MAX = 6;
  var TEXT_MAX_BYTES = 400 * 1024;

  var urlCache = new Map();     // fileId -> URL temporária (blob:)
  var pdfCache = new Map();     // fileId -> Promise<documento PDF>
    var thumbCache = new Map();   // fileId -> Map(tamanho -> Promise<dataURL | null>)
  var thumbQueue = Promise.resolve();
  var pdfjsPromise = null;
  var pdfjsBase = PDFJS_LOCAL;

  /* ---------- PDF.js (carregado só quando precisa) ---------- */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { s.remove(); reject(new Error('Falha ao carregar ' + src)); };
      document.head.appendChild(s);
    });
  }

  function ensurePdfjs() {
    if (pdfjsPromise) return pdfjsPromise;
    pdfjsPromise = (function () {
      if (window.pdfjsLib) return Promise.resolve();
      return loadScript(PDFJS_LOCAL + 'pdf.min.js').catch(function () {
        pdfjsBase = PDFJS_CDN;                      // plano B: CDN
        return loadScript(PDFJS_CDN + 'pdf.min.js');
      });
    })().then(function () {
      var lib = window.pdfjsLib;
      if (!lib) throw new Error('PDF.js não carregou');
      lib.GlobalWorkerOptions.workerSrc = pdfjsBase + 'pdf.worker.min.js';
      return lib;
    });
    pdfjsPromise.catch(function () { pdfjsPromise = null; });
    return pdfjsPromise;
  }

  /* Fontes extras (só alguns PDFs precisam) vêm da internet */
  function openPdfDocument(lib, data) {
    return lib.getDocument({
      data: data,
      cMapUrl: PDFJS_CDN + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: PDFJS_CDN + 'standard_fonts/',
      isEvalSupported: false
    }).promise;
  }

  function getPdf(fileId) {
    if (pdfCache.has(fileId)) {
      var hit = pdfCache.get(fileId);
      pdfCache.delete(fileId);            // move para o fim (mais recente)
      pdfCache.set(fileId, hit);
      return hit;
    }
    var p = ensurePdfjs().then(function (lib) {
      return App.store.getBlob(fileId).then(function (blob) {
        if (!blob) throw notFoundError();
        return blob.arrayBuffer();
      }).then(function (buf) {
        return openPdfDocument(lib, new Uint8Array(buf));
      });
    });
    pdfCache.set(fileId, p);
    p.catch(function () { if (pdfCache.get(fileId) === p) pdfCache.delete(fileId); });

    while (pdfCache.size > PDF_CACHE_MAX) {
      var oldestKey = pdfCache.keys().next().value;
      var oldest = pdfCache.get(oldestKey);
      pdfCache.delete(oldestKey);
      oldest.then(function (doc) { doc.destroy(); }).catch(function () {});
    }
    return p;
  }

  function notFoundError() {
    var e = new Error('Arquivo não encontrado neste navegador.');
    e.code = 'NOT_FOUND';
    return e;
  }

  /* ---------- URLs temporárias ---------- */
  function getUrl(fileId) {
        // Online: usa o endereço direto do arquivo (vídeo começa a tocar sem baixar tudo)
    if (typeof App.store.publicUrl === 'function') {
      var direct = App.store.publicUrl(fileId);
      if (direct) {
        urlCache.set(fileId, direct);
        return Promise.resolve(direct);
      }
    }
    if (urlCache.has(fileId)) return Promise.resolve(urlCache.get(fileId));
    return App.store.getBlob(fileId).then(function (blob) {
      if (!blob) return null;
      if (urlCache.has(fileId)) return urlCache.get(fileId);
      var url = URL.createObjectURL(blob);
      urlCache.set(fileId, url);
      return url;
    });
  }

  function forget(fileId) {
    if (urlCache.has(fileId)) {
      URL.revokeObjectURL(urlCache.get(fileId));
      urlCache.delete(fileId);
    }
    if (pdfCache.has(fileId)) {
      var p = pdfCache.get(fileId);
      pdfCache.delete(fileId);
      p.then(function (doc) { doc.destroy(); }).catch(function () {});
    }
    thumbCache.delete(fileId);
  }

  /* ---------- Miniaturas (cartões do canvas e capa do grupo) ----------
     size = maior lado em pixels (120 nos cartões, maior na capa) */
  function thumbnail(meta, size) {
    size = size || 120;
    if (meta.kind === 'image') {
      return getUrl(meta.id);              // imagem: usa o próprio arquivo
    }
    if (meta.kind !== 'pdf') return Promise.resolve(null);

    var bySize = thumbCache.get(meta.id);
    if (!bySize) { bySize = new Map(); thumbCache.set(meta.id, bySize); }
    if (bySize.has(size)) return bySize.get(size);

    // Fila: gera uma miniatura de PDF por vez para não travar a tela
    var p = thumbQueue.then(function () {
      return ensurePdfjs().then(function (lib) {
        return App.store.getBlob(meta.id).then(function (blob) {
          if (!blob) return null;
          return blob.arrayBuffer().then(function (buf) {
            return openPdfDocument(lib, new Uint8Array(buf));
          }).then(function (doc) {
            return doc.getPage(1).then(function (page) {
              var base = page.getViewport({ scale: 1 });
              var dpr = size > 200 ? Math.min(window.devicePixelRatio || 1, 2) : 1;
              var scale = (size * dpr) / Math.max(base.width, base.height);
              var vp = page.getViewport({ scale: scale });
              var c = document.createElement('canvas');
              c.width = Math.ceil(vp.width);
              c.height = Math.ceil(vp.height);
              var ctx = c.getContext('2d');
              ctx.fillStyle = '#fff';
              ctx.fillRect(0, 0, c.width, c.height);
              return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () {
                return c.toDataURL('image/jpeg', 0.82);
              });
            }).finally(function () { doc.destroy(); });
          });
        });
      });
    }).catch(function (err) {
      console.warn('[viewer] miniatura de PDF falhou:', err);
      return null;
    });
    thumbQueue = p.then(function () {}, function () {});
    bySize.set(size, p);
    return p;
  }
  /* ---------- Pré-carregamento (deixa a troca de slides instantânea) ---------- */
  function prefetch(meta) {
    if (!meta) return;
    if (meta.kind === 'pdf') {
      getPdf(meta.id).then(function (doc) { return doc.getPage(1); }).catch(function () {});
    } else if (meta.kind === 'image') {
      getUrl(meta.id).then(function (url) {
        if (url) { var img = new Image(); img.src = url; }
      }).catch(function () {});
    }
  }

  /* =========================================================
     Controladores de slide
     Cada controlador tem: el, pages, page, loading, ready (Promise),
     setPage(n), resize(), togglePlay(), destroy()
     ========================================================= */
  function baseController(el) {
    var ctrl = {
      el: el,
      pages: 1,
      page: 1,
      loading: false,
      destroyed: false,
      ready: Promise.resolve(),
      setPage: function () { return Promise.resolve(); },
      resize: function () {},
      togglePlay: function () {},
      destroy: function () { ctrl.destroyed = true; }
    };
    return ctrl;
  }

  function showLoading(el) {
    var d = document.createElement('div');
    d.className = 'slide-loading';
    d.innerHTML = '<div class="spinner" role="status" aria-label="Carregando"></div>';
    el.appendChild(d);
    return d;
  }

  function contentBox(el) {
    var cs = window.getComputedStyle(el);
    var w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    var h = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    return { w: Math.max(w, 50), h: Math.max(h, 50) };
  }

  /* Cartão para arquivos que o navegador não mostra (ou com erro) */
  function renderFallback(el, meta, message, opts) {
    opts = opts || {};
    var info = App.KIND_INFO[meta.kind] || App.KIND_INFO.other;
    var ext = App.fileExt(meta.name).toUpperCase();
    el.innerHTML =
      '<div class="card-slide kind-' + meta.kind + '">' +
        '<div class="file-icon-big">' + App.icon(opts.icon || info.icon) + '</div>' +
        '<h2>' + App.escapeHtml(meta.name) + '</h2>' +
        '<p class="card-sub">' + App.escapeHtml((ext || info.label) + ' · ' + App.formatBytes(meta.size)) + '</p>' +
        '<p class="card-note">' + App.escapeHtml(message) + '</p>' +
        (opts.downloadUrl
          ? '<a class="btn btn-primary" href="' + opts.downloadUrl + '" download="' + App.escapeHtml(meta.name) + '">' + App.icon('download') + 'Baixar arquivo</a>'
          : '') +
      '</div>';
  }

  var UNSUPPORTED_MSG = {
    doc: 'Documentos do Word não abrem direto no navegador. Para apresentar, salve como PDF (Arquivo › Salvar como › PDF) e envie de novo.',
    slides: 'Arquivos do PowerPoint não abrem direto no navegador. Para apresentar com as setas, exporte como PDF (Arquivo › Exportar › PDF) e envie de novo.',
    sheet: 'Planilhas não abrem direto no navegador. Para apresentar, exporte como PDF ou tire um print da parte importante.',
    other: 'Este formato não pode ser exibido no navegador. Prefira PDF, imagem ou vídeo.'
  };

  function pdfController(el, meta, startPage) {
    var ctrl = baseController(el);
    var canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    el.appendChild(canvas);
    var loader = showLoading(el);
    var doc = null;
    var task = null;
    var renderSeq = 0;

    ctrl.loading = true;

    ctrl.setPage = function (n) {
      if (!doc) return Promise.resolve();
      n = Math.max(1, Math.min(doc.numPages, n));
      ctrl.page = n;
      var seq = ++renderSeq;
      if (task) { try { task.cancel(); } catch (e) { /* ignora */ } task = null; }
      return doc.getPage(n).then(function (page) {
        if (ctrl.destroyed || seq !== renderSeq) return;
        var box = contentBox(el);
        var base = page.getViewport({ scale: 1 });
        var fit = Math.min(box.w / base.width, box.h / base.height);
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var vp = page.getViewport({ scale: fit * dpr });
        var off = document.createElement('canvas');
        off.className = 'pdf-canvas';
        off.width = Math.floor(vp.width);
        off.height = Math.floor(vp.height);
        off.style.width = Math.floor(vp.width / dpr) + 'px';
        off.style.height = Math.floor(vp.height / dpr) + 'px';
        var ctx = off.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, off.width, off.height);
        task = page.render({ canvasContext: ctx, viewport: vp });
        return task.promise.then(function () {
          if (ctrl.destroyed || seq !== renderSeq) return;
          el.replaceChild(off, canvas);   // troca sem "piscar"
          canvas = off;
          // aquece a próxima página
          if (n < doc.numPages) doc.getPage(n + 1).catch(function () {});
        }, function (err) {
          if (err && err.name === 'RenderingCancelledException') return;
          throw err;
        });
      });
    };

    ctrl.resize = function () { if (doc) ctrl.setPage(ctrl.page); };

    ctrl.ready = getPdf(meta.id).then(function (d) {
      if (ctrl.destroyed) return;
      doc = d;
      ctrl.pages = d.numPages;
      var start = startPage === 'last' ? d.numPages : (startPage || 1);
      return ctrl.setPage(start);
    }).then(function () {
      ctrl.loading = false;
      loader.remove();
    }, function (err) {
      ctrl.loading = false;
      ctrl.pages = 1;
      ctrl.page = 1;
      var msg = err && err.code === 'NOT_FOUND'
        ? 'Arquivo não encontrado neste navegador. Envie novamente.'
        : (err && err.name === 'PasswordException'
          ? 'Este PDF está protegido por senha. Envie uma versão sem senha.'
          : 'Não foi possível abrir este PDF. Ele pode estar corrompido.');
      return getUrl(meta.id).catch(function () { return null; }).then(function (url) {
        renderFallback(el, meta, msg, { icon: 'alert', downloadUrl: url });
      });
    });

    var baseDestroy = ctrl.destroy;
    ctrl.destroy = function () {
      baseDestroy();
      if (task) { try { task.cancel(); } catch (e) { /* ignora */ } }
    };
    return ctrl;
  }

  function imageController(el, meta) {
    var ctrl = baseController(el);
    ctrl.loading = true;
    var loader = showLoading(el);
    ctrl.ready = getUrl(meta.id).then(function (url) {
      if (!url) {
        renderFallback(el, meta, 'Arquivo não encontrado neste navegador. Envie novamente.', { icon: 'alert' });
        return;
      }
      return new Promise(function (resolve) {
        var img = new Image();
        img.className = 'media';
        img.alt = meta.name;
        img.onload = function () { loader.remove(); resolve(); };
        img.onerror = function () {
          renderFallback(el, meta, 'O navegador não conseguiu exibir esta imagem (formatos como HEIC não são suportados). Converta para JPG ou PNG.', { downloadUrl: url });
          resolve();
        };
        img.src = url;
        el.appendChild(img);
      });
    }).finally(function () { ctrl.loading = false; });
    return ctrl;
  }

  function mediaController(el, meta, tag) {
    var ctrl = baseController(el);
    var media = null;
    ctrl.ready = getUrl(meta.id).then(function (url) {
      if (!url) {
        renderFallback(el, meta, 'Arquivo não encontrado neste navegador. Envie novamente.', { icon: 'alert' });
        return;
      }
      if (tag === 'video') {
        media = document.createElement('video');
        media.className = 'media';
        media.playsInline = true;
        media.preload = 'metadata';
        el.appendChild(media);
      } else {
        el.innerHTML =
          '<div class="card-slide kind-audio">' +
            '<div class="file-icon-big">' + App.icon('audio') + '</div>' +
            '<h2>' + App.escapeHtml(meta.name) + '</h2>' +
            '<p class="card-sub">Áudio · ' + App.escapeHtml(App.formatBytes(meta.size)) + ' — <kbd>Enter</kbd> toca / pausa</p>' +
          '</div>';
        media = document.createElement('audio');
        media.preload = 'metadata';
        el.querySelector('.card-slide').appendChild(media);
      }
      media.controls = true;
      media.tabIndex = -1;
      media.onerror = function () {
        renderFallback(el, meta, 'O navegador não conseguiu reproduzir este arquivo. Prefira MP4 (H.264) para vídeo ou MP3 para áudio.', { downloadUrl: url });
        media = null;
      };
      media.src = url;
    });
    ctrl.togglePlay = function () {
      if (!media) return;
      if (media.paused) { var p = media.play(); if (p && p.catch) p.catch(function () {}); }
      else media.pause();
    };
    var baseDestroy = ctrl.destroy;
    ctrl.destroy = function () {
      baseDestroy();
      if (media) { try { media.pause(); media.removeAttribute('src'); media.load(); } catch (e) { /* ignora */ } }
    };
    return ctrl;
  }

  function textController(el, meta) {
    var ctrl = baseController(el);
    ctrl.ready = App.store.getBlob(meta.id).then(function (blob) {
      if (!blob) {
        renderFallback(el, meta, 'Arquivo não encontrado neste navegador. Envie novamente.', { icon: 'alert' });
        return;
      }
      var cut = blob.size > TEXT_MAX_BYTES;
      return blob.slice(0, TEXT_MAX_BYTES).text().then(function (text) {
        var pre = document.createElement('pre');
        pre.className = 'text-view';
        pre.tabIndex = -1;
        pre.textContent = text + (cut ? '\n\n[… arquivo muito grande, mostrando só o começo]' : '');
        el.appendChild(pre);
      });
    });
    return ctrl;
  }

  function fallbackController(el, meta) {
    var ctrl = baseController(el);
    ctrl.ready = getUrl(meta.id).then(function (url) {
      renderFallback(el, meta, UNSUPPORTED_MSG[meta.kind] || UNSUPPORTED_MSG.other, { downloadUrl: url });
    });
    return ctrl;
  }

  /* Ponto de entrada: monta o arquivo dentro do elemento do slide */
  function mountFile(el, meta, startPage) {
    switch (meta.kind) {
      case 'pdf': return pdfController(el, meta, startPage);
      case 'image': return imageController(el, meta);
      case 'video': return mediaController(el, meta, 'video');
      case 'audio': return mediaController(el, meta, 'audio');
      case 'text': return textController(el, meta);
      default: return fallbackController(el, meta);
    }
  }

  App.viewer = {
    baseController: baseController,
    mountFile: mountFile,
    getUrl: getUrl,
    getPdf: getPdf,
    thumbnail: thumbnail,
    prefetch: prefetch,
    forget: forget
  };
})(window.CanvasApp);