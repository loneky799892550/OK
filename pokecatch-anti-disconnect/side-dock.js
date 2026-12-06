/* Poke'Catch 防掉线助手 —— 游戏页「侧边功能面板」悬浮按钮（v1.139）
 *
 * 玩家要的是：游戏页面右侧常驻一颗小圆钮，点一下从侧边滑出**整套插件面板**
 * （不是原来那种只有几行的悬浮看板），再点关掉。别的网页一律不出现。
 *
 * v1.139 按玩家反馈改三处：
 *   ① 抽屉顶上那条橙色抬头（「防掉线助手 / 侧边面板 / ×」）删掉，iframe 里
 *      本来就有完整标题栏，不再重复一层；
 *   ② 悬浮钮换成插件自己的 logo（icons/logo.png），可拖动，位置记在
 *      chrome.storage.local 的 pcgDockPosV1，刷新页面还在原地；拖动超过 5px
 *      当成拖拽、不会误开面板；
 *   ③ 面板「页面自动化」里新增开关「游戏页侧边面板按钮」（dockOn，默认开），
 *      关掉后游戏页不再画这颗钮，抽屉也立刻收起。
 *
 * 实现要点：
 *   ① 本文件只在 manifest 的三个游戏域名 match 里注入，并且这里再按 hostname
 *      判一次；非游戏页即使别处手误注入也不会画按钮。
 *   ② 面板本体就是扩展自己的 popup.html?side=1，放进 iframe 里。这样设置、
 *      名单、日志跟桌面弹窗完全是同一份代码和数据（chrome.storage 同源），
 *      不会出现「侧栏一套逻辑、弹窗另一套逻辑」的分叉。
 *   ③ 不碰游戏自己的 DOM：按钮 / 抽屉 / 遮罩全挂在一个 fixed 根节点下，
 *      z-index 比悬浮看板高、比排行榜弹窗（2147483000）低。
 */
(function () {
  'use strict';

  var GAME_HOSTS = {
    'pokecatch-online.app': 1,
    'pokecatch-online.netlify.app': 1,
    'pokecatch-online.pages.dev': 1
  };
  if (!GAME_HOSTS[String(location.hostname || '').toLowerCase()]) return;
  if (window.top !== window) return; /* 不进游戏页里的其它 iframe */

  var ROOT_ID = 'pcg-side-dock';
  var CSS_ID = 'pcg-side-dock-css';
  var POS_KEY = 'pcgDockPosV1';
  var root = null;
  var frame = null;
  var scrim = null;
  var btn = null;
  var open = false;
  var enabled = true;
  var drag = null;
  var lastDragAt = 0;

  var CSS = [
    '#' + ROOT_ID + '{position:fixed;inset:0;z-index:2147482200;pointer-events:none;',
    'font:13px/1.4 system-ui,-apple-system,"Microsoft YaHei",sans-serif;}',
    '#' + ROOT_ID + ' *{box-sizing:border-box;}',
    '#' + ROOT_ID + ' .pcg-dock-btn{position:fixed;right:12px;top:50%;transform:translateY(-50%);',
    'width:50px;height:50px;border-radius:50%;border:2px solid rgba(255,255,255,.92);',
    'background:#fff;color:#fff;cursor:grab;pointer-events:auto;display:flex;',
    'align-items:center;justify-content:center;padding:2px;touch-action:none;user-select:none;',
    'box-shadow:0 6px 18px rgba(0,0,0,.38);-webkit-tap-highlight-color:transparent;}',
    '#' + ROOT_ID + ' .pcg-dock-btn img{width:100%;height:100%;display:block;',
    'border-radius:50%;pointer-events:none;user-select:none;}',
    '#' + ROOT_ID + ' .pcg-dock-btn.is-dragging{cursor:grabbing;opacity:.88;',
    'box-shadow:0 10px 26px rgba(0,0,0,.5);}',
    '#' + ROOT_ID + ' .pcg-dock-btn:active{opacity:.92;}',
    '#' + ROOT_ID + '.is-open .pcg-dock-btn,#' + ROOT_ID + '.is-disabled .pcg-dock-btn{display:none;}',
    '#' + ROOT_ID + ' .pcg-dock-scrim{position:fixed;inset:0;pointer-events:auto;',
    'background:rgba(0,0,0,.42);opacity:0;visibility:hidden;transition:opacity .2s,visibility .2s;}',
    '#' + ROOT_ID + '.is-open .pcg-dock-scrim{opacity:1;visibility:visible;}',
    '#' + ROOT_ID + ' .pcg-dock-panel{position:fixed;right:0;top:0;bottom:0;',
    'width:min(420px,100vw);pointer-events:auto;display:flex;flex-direction:column;',
    'background:#1b1f2b;box-shadow:-8px 0 30px rgba(0,0,0,.45);',
    'transform:translateX(102%);transition:transform .24s ease;border-left:1px solid rgba(255,255,255,.14);}',
    '#' + ROOT_ID + '.is-open .pcg-dock-panel{transform:translateX(0);}',
    /* v1.139：抬头整条删掉，只留一枚贴角的小 × 供触屏收起（不占标题行） */
    '#' + ROOT_ID + ' .pcg-dock-x{position:absolute;top:10px;right:10px;z-index:2;',
    'width:30px;height:30px;border:0;border-radius:50%;background:rgba(0,0,0,.46);',
    'color:#fff;font:400 20px/1 inherit;cursor:pointer;padding:0;',
    'display:flex;align-items:center;justify-content:center;',
    '-webkit-tap-highlight-color:transparent;}',
    '#' + ROOT_ID + ' .pcg-dock-frame{flex:1 1 auto;min-height:0;width:100%;border:0;background:#fff;}',
    '@media (max-width:520px){',
    '#' + ROOT_ID + ' .pcg-dock-btn{right:8px;top:auto;bottom:16px;transform:none;width:52px;height:52px;}',
    '#' + ROOT_ID + ' .pcg-dock-panel{width:100vw;}',
    '}'
  ].join('');

  function ensureCss() {
    if (document.getElementById(CSS_ID)) return;
    var s = document.createElement('style');
    s.id = CSS_ID;
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function setOpen(v) {
    open = !!v;
    if (!root) return;
    root.classList.toggle('is-open', open);
    if (open && frame && !frame.src) {
      try {
        frame.src = chrome.runtime.getURL('popup.html?side=1');
      } catch (e) {
        frame.src = 'popup.html?side=1';
      }
    }
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function applyEnabled(v) {
    enabled = !!v;
    if (!root) return;
    root.classList.toggle('is-disabled', !enabled);
    if (!enabled) setOpen(false);
  }

  /* ---------------- 悬浮钮拖动 ---------------- */
  function moveTo(x, y) {
    if (!btn) return;
    var w = btn.offsetWidth || 50;
    var h = btn.offsetHeight || 50;
    var maxX = Math.max(4, (window.innerWidth || 0) - w - 4);
    var maxY = Math.max(4, (window.innerHeight || 0) - h - 4);
    btn.style.left = Math.round(Math.max(4, Math.min(maxX, x))) + 'px';
    btn.style.top = Math.round(Math.max(4, Math.min(maxY, y))) + 'px';
    btn.style.right = 'auto';
    btn.style.bottom = 'auto';
    btn.style.transform = 'none';
  }
  function savePos(x, y) {
    try {
      var o = {};
      o[POS_KEY] = { x: Math.round(x), y: Math.round(y) };
      chrome.storage.local.set(o, function () { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }
  function restorePos() {
    try {
      chrome.storage.local.get([POS_KEY], function (v) {
        var p = v && v[POS_KEY];
        if (p && isFinite(p.x) && isFinite(p.y)) moveTo(Number(p.x), Number(p.y));
      });
    } catch (e) { /* ignore */ }
  }
  function bindDrag() {
    if (!btn) return;
    btn.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      var r = btn.getBoundingClientRect();
      drag = {
        id: ev.pointerId,
        ox: ev.clientX - r.left,
        oy: ev.clientY - r.top,
        sx: ev.clientX,
        sy: ev.clientY,
        moved: false
      };
      try { btn.setPointerCapture(ev.pointerId); } catch (e0) { /* ignore */ }
    });
    btn.addEventListener('pointermove', function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      if (!drag.moved && Math.abs(ev.clientX - drag.sx) + Math.abs(ev.clientY - drag.sy) < 5) return;
      drag.moved = true;
      btn.classList.add('is-dragging');
      moveTo(ev.clientX - drag.ox, ev.clientY - drag.oy);
    });
    function end(ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var moved = drag.moved;
      drag = null;
      btn.classList.remove('is-dragging');
      try { btn.releasePointerCapture(ev.pointerId); } catch (e1) { /* ignore */ }
      if (moved) {
        /* 拖完紧跟的那一次 click 不当成「打开面板」 */
        lastDragAt = Date.now();
        savePos(parseFloat(btn.style.left) || 0, parseFloat(btn.style.top) || 0);
      }
    }
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    window.addEventListener('resize', function () {
      if (btn && btn.style.left) moveTo(parseFloat(btn.style.left) || 0, parseFloat(btn.style.top) || 0);
    });
  }

  function build() {
    if (root || document.getElementById(ROOT_ID)) return;
    ensureCss();

    root = document.createElement('div');
    root.id = ROOT_ID;

    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pcg-dock-btn';
    btn.title = '打开插件功能面板（可拖动）';
    btn.setAttribute('aria-label', '打开插件功能面板');
    btn.setAttribute('aria-expanded', 'false');
    var logo = document.createElement('img');
    logo.alt = '';
    logo.setAttribute('aria-hidden', 'true');
    logo.draggable = false;
    try { logo.src = chrome.runtime.getURL('icons/logo.png'); } catch (e) { logo.src = 'icons/logo.png'; }
    btn.appendChild(logo);
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (Date.now() - lastDragAt < 350) return;
      setOpen(true);
    });
    bindDrag();

    scrim = document.createElement('div');
    scrim.className = 'pcg-dock-scrim';
    scrim.addEventListener('click', function (ev) {
      ev.stopPropagation();
      setOpen(false);
    });

    var panel = document.createElement('div');
    panel.className = 'pcg-dock-panel';
    /* v1.139：原来这里有 .pcg-dock-hd 橙色抬头，iframe 里已有标题栏，删掉。
       只留一枚贴角小 ×，点它 / 点遮罩 / 按 Esc 都能收起。 */
    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'pcg-dock-x';
    x.textContent = '×';
    x.title = '收起面板（Esc）';
    x.setAttribute('aria-label', '收起面板');
    x.addEventListener('click', function (ev) {
      ev.stopPropagation();
      setOpen(false);
    });
    panel.appendChild(x);

    frame = document.createElement('iframe');
    frame.className = 'pcg-dock-frame';
    frame.title = '插件功能面板';
    frame.setAttribute('data-pcg-side-dock', '1');
    /* src 到第一次打开时才设：游戏刚加载时不拉扩展页，省一次初始化 */
    frame.setAttribute('loading', 'lazy');
    panel.appendChild(frame);

    root.appendChild(scrim);
    root.appendChild(panel);
    root.appendChild(btn);
    (document.body || document.documentElement).appendChild(root);
    restorePos();
    applyEnabled(enabled);

    document.addEventListener('keydown', function (ev) {
      if (!open) return;
      if ((ev.key || '') === 'Escape' || (ev.key || '') === 'Esc' || ev.keyCode === 27) {
        setOpen(false);
        try { ev.stopPropagation(); } catch (e0) { /* ignore */ }
      }
    }, true);
  }

  /* 开关在「页面自动化」里：设置写在 storage（sync 优先、无 sync 退 local），
   * 这里跟着 onChanged 即时显隐，不用刷新游戏页。 */
  function readEnabled() {
    try {
      var area = (window.PCG_STORE) || (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync);
      if (area && typeof area.get === 'function') {
        area.get(['dockOn'], function (v) { applyEnabled(!v || v.dockOn !== false); });
        return;
      }
    } catch (e) { /* ignore */ }
    applyEnabled(true);
  }
  try {
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (changes) {
        if (!changes || !changes.dockOn || !('newValue' in changes.dockOn)) return;
        applyEnabled(changes.dockOn.newValue !== false);
      });
    }
  } catch (e) { /* ignore */ }

  readEnabled();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build, { once: true });
  } else {
    build();
  }
})();
