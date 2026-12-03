/* =========================================================
   config.js — definições fixas do app
   (os 9 blocos, as ordens de apresentação, ícones e utilidades)
   ========================================================= */
window.CanvasApp = window.CanvasApp || {};

(function (App) {
  'use strict';

  /* ---------- Os 9 blocos (num = número do modelo) ---------- */
  App.BLOCKS = [
    { key: 'parcerias',      num: 8, title: 'Parcerias Chave',      icon: 'link',    hint: 'Quem são os parceiros e fornecedores essenciais para o negócio?' },
    { key: 'atividades',     num: 7, title: 'Atividades Chave',     icon: 'wrench',  hint: 'Quais atividades o negócio precisa executar muito bem?' },
    { key: 'recursos',       num: 6, title: 'Recursos Chave',       icon: 'factory', hint: 'Quais recursos (físicos, humanos, financeiros, intelectuais) são indispensáveis?' },
    { key: 'proposta',       num: 2, title: 'Proposta de Valor',    icon: 'gift',    hint: 'Que valor entregamos? Qual problema do cliente resolvemos?' },
    { key: 'relacionamento', num: 4, title: 'Relacionamento',       icon: 'heart',   hint: 'Como conquistamos, mantemos e fazemos o cliente crescer?' },
    { key: 'canais',         num: 3, title: 'Canais',               icon: 'truck',   hint: 'Por quais canais o cliente nos conhece, compra e recebe?' },
    { key: 'segmentos',      num: 1, title: 'Segmento de Clientes', icon: 'users',   hint: 'Para quem estamos criando valor? Quem são os clientes mais importantes?' },
    { key: 'custos',         num: 9, title: 'Estrutura de Custos',  icon: 'tag',     hint: 'Quais são os custos mais importantes do modelo de negócio?' },
    { key: 'receitas',       num: 5, title: 'Fontes de Receita',    icon: 'dollar',  hint: 'Por qual valor os clientes estão dispostos a pagar? Como pagam?' }
  ];

  App.BLOCK_BY_KEY = {};
  App.BLOCKS.forEach(function (b) { App.BLOCK_BY_KEY[b.key] = b; });

  /* ---------- Ordens possíveis na apresentação ----------
     A primeira é a padrão: 01 → 09, como os números do modelo */
  App.ORDERS = {
    numerica: {
      label: 'Numérica do modelo',
      description: '01 → 09, seguindo os números dos círculos (padrão)',
      keys: ['segmentos', 'proposta', 'canais', 'relacionamento', 'receitas', 'recursos', 'atividades', 'parcerias', 'custos']
    },
    leitura: {
      label: 'Leitura',
      description: 'esquerda → direita, de cima para baixo (como o canvas é lido na tela)',
      keys: ['parcerias', 'atividades', 'proposta', 'relacionamento', 'segmentos', 'recursos', 'canais', 'custos', 'receitas']
    }
  };

  App.DEFAULT_SETTINGS = { order: 'numerica', skipEmpty: false, groupCover: true };
  App.DEFAULT_GROUP_COUNT = 7;

  App.orderKeys = function (settings) {
    var o = App.ORDERS[settings && settings.order] || App.ORDERS[App.DEFAULT_SETTINGS.order];
    return o.keys.slice();
  };

  /* ---------- Tipos de arquivo ---------- */
  App.KIND_INFO = {
    pdf:    { label: 'PDF',          icon: 'filePdf' },
    image:  { label: 'Imagem',       icon: 'image' },
    video:  { label: 'Vídeo',        icon: 'video' },
    audio:  { label: 'Áudio',        icon: 'audio' },
    text:   { label: 'Texto',        icon: 'fileText' },
    doc:    { label: 'Documento',    icon: 'fileText' },
    slides: { label: 'Apresentação', icon: 'slides' },
    sheet:  { label: 'Planilha',     icon: 'sheet' },
    other:  { label: 'Arquivo',      icon: 'file' }
  };

  var EXT = {
    pdf: ['pdf'],
    image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico', 'heic', 'heif'],
    video: ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv'],
    audio: ['mp3', 'wav', 'm4a', 'aac', 'oga', 'ogg', 'flac', 'opus'],
    text: ['txt', 'md', 'csv', 'json'],
    doc: ['doc', 'docx', 'odt', 'rtf', 'pages'],
    slides: ['ppt', 'pptx', 'odp', 'key', 'pps', 'ppsx'],
    sheet: ['xls', 'xlsx', 'ods', 'numbers']
  };

  App.fileExt = function (name) {
    var m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  };

  App.fileKind = function (name, mime) {
    var ext = App.fileExt(name);
    mime = (mime || '').toLowerCase();
    if (mime === 'application/pdf' || EXT.pdf.indexOf(ext) >= 0) return 'pdf';
    for (var kind in EXT) {
      if (EXT[kind].indexOf(ext) >= 0) return kind;
    }
    if (mime.indexOf('image/') === 0) return 'image';
    if (mime.indexOf('video/') === 0) return 'video';
    if (mime.indexOf('audio/') === 0) return 'audio';
    if (mime.indexOf('text/') === 0) return 'text';
    return 'other';
  };

  App.formatBytes = function (bytes) {
    if (!bytes && bytes !== 0) return '';
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = 0;
    var n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    var digits = (i === 0 || n >= 100) ? 0 : 1;
    return n.toLocaleString('pt-BR', { maximumFractionDigits: digits, minimumFractionDigits: 0 }) + ' ' + units[i];
  };

  /* UUID v4 (o mesmo formato que o Supabase usa nas chaves) */
  App.uid = function () {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      try { return window.crypto.randomUUID(); } catch (e) { /* cai no plano B */ }
    }
    var b = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(b);
    else for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };

  App.escapeHtml = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  App.plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };

  /* ---------- Ícones (SVG em linha, estilo traço) ---------- */
  var FILE_BASE = '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>';

  var ICONS = {
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    factory: '<path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M17 18h1"/><path d="M12 18h1"/><path d="M7 18h1"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C9.5 3 11 5.5 12 8c1-2.5 2.5-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    tag: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.41l8.7 8.71a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1.2" fill="currentColor"/>',
    dollar: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 0 0 4H8"/><path d="M12 18V6"/>',

    play: '<polygon points="6 3 20 12 6 21 6 3" fill="currentColor"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    settings: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    file: FILE_BASE,
    filePdf: FILE_BASE + '<path d="M8 13h2.5a1.5 1.5 0 0 1 0 3H8v-3z"/><path d="M8 16v2"/><path d="M14 13v5"/><path d="M14 13h2"/><path d="M14 15.5h1.5"/>',
    fileText: FILE_BASE + '<path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
    video: '<path d="m22 8-6 4 6 4V8Z"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    slides: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>',
    sheet: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
       alert: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    pencil: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>'
  };

  App.icon = function (name, extraClass) {
    return '<svg class="icon' + (extraClass ? ' ' + extraClass : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (ICONS[name] || ICONS.file) + '</svg>';
  };
})(window.CanvasApp);