/* Poke'Catch 防掉线助手 —— 外观主题（唯一数据源）
 *
 * Chrome 不向普通扩展暴露工具栏/窗口的 RGB 色（theme.getCurrent 是 Firefox 的 API），
 * 所以这里用浏览器原生的两条通道来贴合浏览器背景：
 *   1. CSS 系统色 Canvas / CanvasText —— popup 的 body 直接取浏览器窗口底色；
 *   2. prefers-color-scheme + color-scheme —— 明暗切换，滚动条、输入框、单选框等
 *      原生控件由浏览器自己画，颜色天然和浏览器一致。
 * 另外提供「跟随浏览器 / 浅色 / 深色」三态手动覆盖，偏好存扩展自己的存储。
 *
 * 同一份文件被 popup.html 和 content_scripts（隔离世界）加载：
 *   - 扩展页：用 localStorage 同步缓存，首帧不闪白/闪黑；
 *   - 游戏页：绝不碰页面 localStorage（避免污染游戏域名），只读扩展存储。
 */
(function (root) {
  'use strict';

  var STORE_KEY = 'pcgThemeV1';
  var MODES = ['auto', 'light', 'dark'];
  var MODE_TEXT = { auto: '跟随浏览器', light: '浅色', dark: '深色' };
  var MODE_ICON = { auto: '◐', light: '☀', dark: '☾' };

  var doc = root.document;
  var isExtPage = false;
  try { isExtPage = /^chrome-extension:/.test(root.location.protocol); } catch (e) { /* ignore */ }

  var mode = 'auto';
  var listeners = [];

  function norm(v) {
    return MODES.indexOf(v) >= 0 ? v : 'auto';
  }

  function systemDark() {
    try {
      return !!(root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) {
      return false;
    }
  }

  function scheme() {
    return mode === 'auto' ? (systemDark() ? 'dark' : 'light') : mode;
  }

  function readSync() {
    if (!isExtPage) return 'auto';
    try { return norm(root.localStorage.getItem(STORE_KEY)); } catch (e) { return 'auto'; }
  }

  function readStore(cb) {
    try {
      if (!root.chrome || !chrome.storage || !chrome.storage.local) { cb(); return; }
      chrome.storage.local.get(STORE_KEY, function (o) {
        void (root.chrome.runtime && root.chrome.runtime.lastError);
        var v = o && o[STORE_KEY];
        if (v) {
          mode = norm(v);
          if (isExtPage) {
            try { root.localStorage.setItem(STORE_KEY, mode); } catch (e2) { /* ignore */ }
          }
        }
        cb();
      });
    } catch (e) { cb(); }
  }

  function paintButton() {
    if (!isExtPage || !doc || typeof doc.getElementById !== 'function') return;
    var btn = doc.getElementById('theme-btn');
    if (!btn) return;
    var m = mode;
    btn.setAttribute('data-mode', m);
    btn.textContent = MODE_ICON[m];
    btn.title = '外观：' + MODE_TEXT[m] + '（点击切换）';
    btn.setAttribute('aria-label', btn.title);
  }

  function paint() {
    var sc = scheme();
    var el = doc && doc.documentElement;
    // 只改扩展自己的页面，不给游戏页 <html> 挂属性
    if (el && isExtPage) {
      el.setAttribute('data-scheme', sc);
      el.setAttribute('data-theme-mode', mode);
      try { if (el.style) el.style.colorScheme = sc; } catch (e) { /* 非浏览器环境 */ }
    }
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](sc, mode); } catch (e) { /* ignore */ }
    }
    if (isExtPage) paintButton();
  }

  function set(m) {
    mode = norm(m);
    if (isExtPage) {
      try { root.localStorage.setItem(STORE_KEY, mode); } catch (e) { /* ignore */ }
    }
    try {
      var out = {};
      out[STORE_KEY] = mode;
      chrome.storage.local.set(out, function () {
        void (root.chrome.runtime && root.chrome.runtime.lastError);
      });
    } catch (e) { /* 存储不可用时本次会话内仍生效 */ }
    paint();
  }

  function cycle() {
    set(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  /* 游戏页内注入的悬浮面板（Shadow DOM）用的配色。
   * 这些颜色直接写到 host 的 inline style 上，Shadow DOM 和普通 DOM 两种降级路径都能继承。
   * dark / light 两组的键必须完全一致，tools/verify.mjs 会检查。 */
  var VARS = {
    /* v1.102 / v1.103：游戏页内的悬浮面板（培育屋看板、伤害统计、图鉴/道具/地下通道……）
     * 全部换成插件面板那一套「暖橘」皮肤 —— 页面底色用奶油/暖墨，卡片用白/深一档，
     * 数值强调色用橘，选中页签橘底白字。两套键必须完全一致。 */
    dark: {
      'pnl-bg1': '#3a2f29',
      'pnl-bg2': '#231d1b',
      'pnl-bg3': '#191413',
      'pnl-border': 'rgba(255,255,255,.12)',
      'pnl-shadow': 'rgba(0,0,0,.55)',
      'pnl-text': '#fff7f3',
      'hd-bg': 'rgba(255,122,69,.24)',
      'hd-line': 'rgba(255,255,255,.10)',
      'tabs-bg': 'rgba(0,0,0,.32)',
      'tabs-line': 'rgba(255,255,255,.10)',
      'card-bg': 'rgba(255,255,255,.055)',
      'cell-line': 'rgba(255,255,255,.09)',
      /* v1.104：分段开关（监测 / 预测、招式伤害 / 总伤害 / 承伤）——
       * 槽=tabs-bg+tabs-line，未选中字=tb-text，选中=橘色渐变+白字。 */
      'tb-text': '#d6c6be',
      'tb-hover': '#fff3ec',
      'tb-on-bg': '#ff7a45',
      'tb-on-text': '#ffffff',
      'tb-on-shadow': 'rgba(0,0,0,.35)',
      'orange': '#ff7a45',
      'grad-orange': 'linear-gradient(135deg,#ff9a60,#f0602c)',
      'sub-text': '#e6d8d2',
      'gold': '#ffb07a',
      'warn': '#ffa06a',
      'fold-bg': 'rgba(0,0,0,.26)',
      'fold-text': '#fff3ec',
      'cls-bg': '#c0392b',
      'row-top1': 'rgba(255,122,69,.28)',
      'row-top2': 'rgba(255,122,69,.02)',
      'row-cur': 'rgba(96,165,250,.22)',
      'cur-text': '#7ee2a3',
      'cur-wash': 'rgba(70,180,110,.18)',
      'cur-line': 'rgba(126,226,163,.45)',
      'row-line': 'rgba(255,255,255,.08)',
      'spr-no': '#2a2320',
      'lv-text': 'rgba(255,247,243,.62)',
      'mvn-text': '#f2e8e2',
      'mvn-dim': 'rgba(255,247,243,.45)',
      'bar-bg': '#2a2320',
      'num-dim': 'rgba(255,247,243,.40)',
      'num-sep': 'rgba(255,255,255,.18)',
      'ft-line': 'rgba(255,255,255,.10)',
      'ft-text': 'rgba(255,247,243,.60)',
      'dot': '#3ddc84',
      'empty': 'rgba(255,247,243,.45)'
    },
    light: {
      'pnl-bg1': '#fffdfb',
      'pnl-bg2': '#fff6ef',
      'pnl-bg3': '#ffe9db',
      'pnl-border': 'rgba(150,80,45,.16)',
      'pnl-shadow': 'rgba(150,70,30,.16)',
      'pnl-text': '#2a201c',
      'hd-bg': 'rgba(242,98,47,.14)',
      'hd-line': 'rgba(150,80,45,.14)',
      'tabs-bg': '#f4e6dc',
      'tabs-line': 'rgba(150,80,45,.16)',
      'card-bg': '#ffffff',
      'cell-line': 'rgba(150,80,45,.14)',
      /* v1.104：浅色下未选中的页签用深一点的暖棕，别再用发灰的淡色 */
      'tb-text': '#8a6f60',
      'tb-hover': '#402f27',
      'tb-on-bg': '#f2622f',
      'tb-on-text': '#ffffff',
      'tb-on-shadow': 'rgba(242,98,47,.30)',
      'orange': '#f2622f',
      'grad-orange': 'linear-gradient(135deg,#ff9a60,#ee5a28)',
      'sub-text': '#4a3a33',
      'gold': '#d9541f',
      'warn': '#d9541f',
      'fold-bg': '#ffffff',
      'fold-text': '#7a625a',
      'cls-bg': '#c0392b',
      'row-top1': 'rgba(242,98,47,.16)',
      'row-top2': 'rgba(242,98,47,.01)',
      'row-cur': 'rgba(59,130,246,.14)',
      'cur-text': '#2f8f4e',
      'cur-wash': 'rgba(70,180,110,.16)',
      'cur-line': 'rgba(70,180,110,.45)',
      'row-line': 'rgba(150,80,45,.12)',
      'spr-no': '#f7e6da',
      'lv-text': 'rgba(90,70,60,.66)',
      'mvn-text': '#4a3a33',
      'mvn-dim': 'rgba(90,70,60,.45)',
      'bar-bg': '#f2ddcf',
      'num-dim': 'rgba(90,70,60,.45)',
      'num-sep': 'rgba(150,80,45,.28)',
      'ft-line': 'rgba(150,80,45,.14)',
      'ft-text': 'rgba(90,70,60,.66)',
      'dot': '#2f8f4e',
      'empty': 'rgba(90,70,60,.45)'
    }
  };

  function applyHost(host) {
    if (!host || !host.style) return;
    var sc = scheme();
    var v = VARS[sc] || VARS.dark;
    for (var k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k)) {
        host.style.setProperty('--pcg-' + k, v[k]);
      }
    }
    host.style.colorScheme = sc;
    try { host.setAttribute('data-pcg-scheme', sc); } catch (e) { /* ignore */ }
  }

  var API = {
    MODES: MODES,
    MODE_TEXT: MODE_TEXT,
    MODE_ICON: MODE_ICON,
    STORE_KEY: STORE_KEY,
    VARS: VARS,
    mode: function () { return mode; },
    scheme: scheme,
    set: set,
    cycle: cycle,
    onChange: onChange,
    applyHost: applyHost,
    paint: paint
  };

  root.PCG_THEME = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;

  // 首帧：同步缓存立即生效，避免浅色浏览器里先闪一下深色
  mode = readSync();
  paint();
  readStore(paint);

  // 系统/浏览器主题在 popup 开着的时候切换，也要立即跟上
  try {
    if (root.matchMedia) {
      var mq = root.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', function () { if (mode === 'auto') paint(); });
      else if (mq.addListener) mq.addListener(function () { if (mode === 'auto') paint(); });
    }
  } catch (e) { /* ignore */ }

  // 其它上下文（popup ↔ 游戏页）改了主题，这里跟着刷新
  try {
    if (root.chrome && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes[STORE_KEY]) return;
        var v = norm(changes[STORE_KEY].newValue);
        if (v === mode) return;
        mode = v;
        if (isExtPage) {
          try { root.localStorage.setItem(STORE_KEY, mode); } catch (e) { /* ignore */ }
        }
        paint();
      });
    }
  } catch (e) { /* ignore */ }

  if (isExtPage && doc && doc.addEventListener) {
    var bindButton = function () {
      var btn = doc.getElementById('theme-btn');
      if (!btn || btn.__pcgThemeBound) return;
      btn.__pcgThemeBound = true;
      btn.addEventListener('click', cycle);
      paintButton();
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bindButton);
    else bindButton();
  }
})(typeof window !== 'undefined' ? window : this);
