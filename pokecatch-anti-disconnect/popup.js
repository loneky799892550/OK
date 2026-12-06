/* Poke'Catch 防掉线助手 —— popup 逻辑 */
'use strict';

// 默认设置、消息类型、域名规则统一来自 defaults.js（popup.html 先加载它）
var CFG = window.PCG_CONFIG || null;
var DEFAULT_SETTINGS = Object.assign({}, (CFG && CFG.DEFAULTS) || {});
var MSG = (CFG && CFG.MSG) || {};

var settings = Object.assign({}, DEFAULT_SETTINGS, { feedItems: {} });

/* 第八十九批：手机浏览器（Kiwi / Edge Canary）上 chrome.storage.sync 可能不存在，
 * 统一走 defaults.js 给的兼容层；下面的调用点一律用 SYNC。 */
var SYNC = window.PCG_STORE || (chrome.storage && chrome.storage.sync) ||
  (chrome.storage && chrome.storage.local) ||
  { get: function (d, cb) { if (cb) cb({}); }, set: function (o, cb) { if (cb) cb(); },
    remove: function (k, cb) { if (cb) cb(); } };

/* v1.112：游戏新域名 https://pokecatch-online.app/ —— 判定与「数游戏标签页」都改成
 * 优先用 defaults.js 那张表（CFG.GAME_PATTERNS / CFG.GAME_URL_RE），这样以后官方再换
 * 地址只需要改 defaults.js 一处；这里的字面量只是 defaults 没加载时的兜底，三个域名都留着。 */
var GAME_URL_RE = (CFG && CFG.GAME_URL_RE) ||
  /^https:\/\/pokecatch-online\.(app|netlify\.app|pages\.dev)\//;
var GAME_PATTERNS = (CFG && CFG.GAME_PATTERNS) || [
  'https://pokecatch-online.app/*',
  'https://pokecatch-online.netlify.app/*',
  'https://pokecatch-online.pages.dev/*'
];

var currentTabId = null;
var isGameTab = false;
var pageReady = false;
var pollTimer = null;
var refreshing = false;
var lastUserEdit = 0;
/* v1.72：定点循环下拉的「配置指纹」。renderOrb 每秒都会被 refresh 调用，
 * 旧版每次都无条件清空并重建四个 <select> 的 <option>，导致正在展开的下拉被
 * 强制收起（闪烁）、选中项被弹回默认值。只有配置真的变化时才重建一次。 */
var ORB_UI_SIG = '';

/* ===== 第八十九批：手机浏览器（Kiwi / Edge Canary）适配 =====
 *
 * 手机上有两个桌面没有的坑：
 *   ① 扩展弹窗又窄又会在切换标签页时自动关掉 —— 边玩游戏边调设置根本没法用，
 *      所以给一颗「全屏」键，把同一套界面放到标签页里打开（popup.html?tab=1）；
 *   ② 全屏面板自己也是个标签页，而「当前活动标签页」在那一刻就是它自己 ——
 *      直接问 active tab 只能拿到扩展页。所以要退回「最近用过的那个游戏标签页」。
 */
var TAB_MODE = (function () {
  try { return /(?:^|[?&])tab=1(?:&|$)/.test(String(location.search || '')); } catch (e) { return false; }
})();
/* v1.138：游戏页那颗悬浮钮点开后，用 iframe 载入 popup.html?side=1。
 * 侧栏里仍是同一份界面和逻辑，只是 body.mode-side 把宽度交给 iframe。 */
var SIDE_MODE = (function () {
  try { return /(?:^|[?&])side=1(?:&|$)/.test(String(location.search || '')); } catch (e) { return false; }
})();

/* 手机 / 触摸屏：UI 上有些文案和默认动作要跟着变 */
var IS_MOBILE = !!(window.PCG_MOBILE && window.PCG_MOBILE.isMobile());
/* 「最近用过的游戏标签页」缓存：全屏模式下每 1 秒轮询一次，不必每次都去扫全部标签页 */
var sourceTab = TAB_MODE && /[?&]sourceTab=(\d+)(?:&|$)/.exec(location.search);
var lastGameTabId = sourceTab ? Number(sourceTab[1]) : null;
/* 空态只画一次：1 秒轮询里反复重建同一块空白列表会让展开的面板跳动 */
var blankShown = { dex: '', nursery: '', market: '', item: '' };
var emptyReason = '';
/* v1.134：页面脚本比插件旧（更新完没刷新游戏页）/ 页面里 buildState 抛错的原话。
 * 这两个都只用来「说清到底卡在哪」，不参与任何判定。 */
var pageStale = false;
var pageVer = '';
var pageBootError = '';

function $(sel) {
  return document.querySelector(sel);
}

function queryActiveTab() {
  return new Promise(function (resolve) {
    try {
      function select(t) {
        resolve(!chrome.runtime.lastError && t && typeof t.id === 'number' && GAME_URL_RE.test(t.url || '') ? t : null);
      }
      if (SIDE_MODE) chrome.tabs.getCurrent(select);
      else if (TAB_MODE) findGameTab().then(resolve);
      else chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) { select(tabs && tabs[0]); });
    } catch (e) {
      resolve(null);
    }
  });
}

/* 找「最近用过的游戏标签页」：手机上玩家通常只开一个游戏页，
 * 但全屏面板是它自己的标签页，所以按 lastAccessed 排一下取最新的那个。 */
function findGameTab() {
  return new Promise(function (resolve) {
    try {
      if (!chrome.tabs || !chrome.tabs.query) { resolve(null); return; }
      chrome.tabs.query({ url: GAME_PATTERNS, currentWindow: true }, function (tabs) {
        if (chrome.runtime.lastError) { resolve(null); return; }
        var list = (tabs || []).filter(function (t) {
          return t && typeof t.id === 'number' && GAME_URL_RE.test(String(t.url || ''));
        });
        if (!list.length) { lastGameTabId = null; resolve(null); return; }
        var pinned = list.find(function (t) { return t.id === lastGameTabId; });
        if (pinned) { resolve(pinned); return; }
        list.sort(function (a, b) {
          return (Number(b.lastAccessed) || 0) - (Number(a.lastAccessed) || 0);
        });
        lastGameTabId = list[0].id;
        resolve(list[0]);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

/* 「全屏」键：把同一个界面在标签页里打开（手机上强烈推荐） */
function openTabMode() {
  var url = 'popup.html?tab=1' + (isGameTab && currentTabId !== null ? '&sourceTab=' + currentTabId : '');
  try { url = chrome.runtime.getURL(url); } catch (e) { /* 保留相对路径 */ }
  try {
    chrome.tabs.create({ url: url }, function () {
      void chrome.runtime.lastError;
      /* 从弹窗点出去之后弹窗自己会关；面板已经在标签页里了，这边主动关一下更干脆 */
      try { window.close(); } catch (e2) { /* ignore */ }
    });
    return true;
  } catch (e3) {
    return false;
  }
}

function getSettings() {
  return new Promise(function (resolve) {
    try {
      // 读原始存储（不带默认值），否则 DEFAULT_SETTINGS 里的迁移标记会让迁移永远跳过
      SYNC.get(null, function (raw) {
        void chrome.runtime.lastError;
        var v = raw || {};
        /* 第一百二十批：存储是空的（移除插件重装）时绝不写迁移默认值 ——
         * 那会把「空配置」信号冲掉，内容脚本的自动恢复就永远不触发。 */
        var emptyStore = !Object.keys(v).length;
        var s = Object.assign({}, DEFAULT_SETTINGS, v);
        s.feedItems = Object.assign({}, s.feedItems || {});
        /* 第一百零八批：「沉浸通关模式」改回默认关。cfgV 4 只搬一次 ——
         * 老存档里第 100 批强制打开的 autoModal 统一关掉，之后玩家自己打开就不会再被改回去。 */
        if (!(Number(v.cfgV) >= 4)) {
          s.autoModal = false;
          s.cfgV = 4;
          if (!emptyStore) { try { SYNC.set({ autoModal: false, cfgV: 4 }); } catch (e4) { /* ignore */ } }
        }
        /* 第一百一十八批：吃树果相关自动化全部默认关。cfgV 5 只搬一次 ——
         * 老存档里勾好的果实统一清掉，之后玩家自己打开开关就不会再被改回去。
         * 第一百一十九批：总闸 autoFeed 已删除，迁移里不再写这个键。
         * v1.105：传说追踪的 legAutoFeed（顺手喂果子）整条功能删除，迁移里也不再写。
         * v1.145：图鉴捕捉的 dexAutoFeed 参数删除，迁移里同样不再写。 */
        if (!(Number(v.cfgV) >= 5)) {
          s.feedItems = {};
          s.cfgV = 5;
          if (!emptyStore) {
            try {
              SYNC.set({
                feedItems: {}, cfgV: 5
              });
            } catch (e5) { /* ignore */ }
          }
        }
        /* v1.89：收藏功能里的所有开关默认关。cfgV 6 只搬一次 —— 老存档里这几个
         * 开关还开着，升级后统一关掉一次，之后玩家自己打开不会再被改回去。
         * v1.110：favTidyOn / rankOn 两个键随「按钮自定义」整卡删除，迁移里不再写。 */
        if (!(Number(v.cfgV) >= 6)) {
          s.favOn = false;
          s.favPinOn = false;
          s.favFilterOn = false;
          s.cfgV = 6;
          if (!emptyStore) {
            try {
              SYNC.set({
                favOn: false, favPinOn: false, favFilterOn: false,
                cfgV: 6
              });
            } catch (e6) { /* ignore */ }
          }
        }
        /* 第一百一十三批：玩家要求「最小化也保持在线」默认关（面板标红提示风险）。
         * cfgV 7 只搬一次 —— 老存档里默认开着，升级后统一关一次。 */
        if (!(Number(v.cfgV) >= 7)) {
          s.keepVisible = false;
          s.cfgV = 7;
          if (!emptyStore) { try { SYNC.set({ keepVisible: false, cfgV: 7 }); } catch (e7) { /* ignore */ } }
        }
        /* v1.183:图鉴「未捕捉」筛选整条功能已删除(玩家要求),这条迁移不用再跑了。 */
        if (!(Number(v.cfgV) >= 9)) {
          s.cfgV = 9;
          if (!emptyStore) { try { SYNC.set({ cfgV: 9 }); } catch (e8) { /* ignore */ } }
        }
        /* 第一百一十三批：玩家要求删掉全部收藏功能。favOn / favPinOn / favFilterOn
         * 三个老开关永久失效（面板里已经没有入口），老存档里还开着也一律按关处理，
         * 收藏星 / ☆ 收藏 按钮 / 只看收藏 / 收藏置顶 / 自定义筛选全部停用。
         * 这里只改内存，不往存储回写，玩家原来那份收藏数据一个字都不动。 */
        s.favOn = false;
        s.favPinOn = false;
        s.favFilterOn = false;
        /* v1.132：地下通道「派遣奖励检查间隔」整项删除（玩家要求：只在探险完成时去看一次，
         * 不再按固定间隔轮询）。老存档里残留的 ugCheckSec / ugSecV 不再读、也不再搬。 */
        /* 第五十五批：六张任务卡的「游戏页内悬浮看板」曾改成默认关。
         * 第六十三批：改回默认开 —— 只搬一次：hudV < 3 的老存档统一打开
         * 图鉴捕捉 / 传说追踪 / 联盟刷钱 / 定点循环 这四张卡的看板
         * （地下通道 ugHud 不在「自动化任务」这六张卡里，维持原值）。
         * 之后玩家自己关掉就不会再被改回去。 */
        if (!(Number(v.hudV) >= 3)) {
          s.dexHud = true; s.legHud = true; s.farmHud = true; s.orbHud = true;
          /* v1.173:特殊捕捉的看板开关是新键,老存档没有就默认开。 */
          if (s.spHud == null) s.spHud = true;
          s.hudV = 3;
          if (!emptyStore) {
            try {
              SYNC.set({
                dexHud: true, legHud: true, farmHud: true, orbHud: true, hudV: 3
              });
            } catch (e4) { /* ignore */ }
          }
        }
        resolve(s);
      });
    } catch (e) {
      resolve(Object.assign({}, DEFAULT_SETTINGS, { feedItems: {} }));
    }
  });
}

function requestTab(msg, timeout) {
  var id = currentTabId;
  return new Promise(function (resolve) {
    function done(status, value) { clearTimeout(timer); resolve({ status: status, value: value }); }
    var timer = timeout && setTimeout(function () { done('timeout'); }, timeout);
    if (id === null) { done('no-target'); return; }
    try {
      // manifest 的游戏脚本只注入顶层。侧栏 iframe 是发送者，不是接收目标。
      chrome.tabs.sendMessage(id, msg, { frameId: 0 }, function (value) {
        var err = chrome.runtime.lastError;
        if (err) done(/Receiving end does not exist/i.test(err.message) ? 'no-receiver' : 'channel-error');
        else done(value == null ? 'empty' : 'ok', value);
      });
    } catch (e) { done('channel-error'); }
  });
}

async function sendToTab(msg) {
  var r = await requestTab(msg, /^(pcg-get-pency|pcg-orb-state|pcg-road-limit)$/.test(msg.type) ? 2500 : 0);
  return r.status === 'ok' ? r.value : null;
}

function setPill(text, cls) {
  var pill = $('#pill');
  var t = String(text == null ? '' : text);
  var cn = 'pill' + (cls ? ' ' + cls : '');
  if (pill.textContent !== t) pill.textContent = t;
  if (pill.className !== cn) pill.className = cn;
}

/* 第五十二批：刷新游戏页只剩标题栏一颗图标。
 * 需要刷新（插件刚装 / 更新过、页面里还是旧脚本）时给它描一圈金色，
 * 免得「待刷新」这句话删掉之后玩家不知道说的是哪颗键。 */
function setReloadAsk(on) {
  var btn = $('#reload');
  if (!btn) return;
  var need = !!on;
  if (btn.classList) btn.classList.toggle('ask', need);
  var t = need ? '插件刚安装或更新过，点这里刷新游戏页' : '刷新游戏页';
  if (btn.title !== t) btn.title = t;
  if (btn.setAttribute) btn.setAttribute('aria-label', t);
}

/* v1.147：游戏页脚本版本落后提示。扩展更新后，游戏标签页不刷新的话旧脚本
 * 还在跑——新消息它不认识、新功能全不生效，玩家看到的就是「XX 功能坏了」。
 * 面板用 pcg-tab-version 握手：旧脚本答不上来 / 版本号对不上就挂一条常驻提示。 */
var STALE_NOTE = '';
var hintLast = '';
function setHint(text) {
  hintLast = String(text == null ? '' : text);
  var hint = $('#hint');
  var t = hintLast + (STALE_NOTE ? (hintLast ? '　·　' : '') + STALE_NOTE : '');
  var hide = !t;
  var body = hide ? '' : t;
  if (hint.hidden !== hide) hint.hidden = hide;
  if (hint.textContent !== body) hint.textContent = body;
}
function setStaleNote(t) {
  var next = String(t || '');
  if (STALE_NOTE === next) return;
  STALE_NOTE = next;
  setHint(hintLast);
}
var linkStatus = { empty: '空回执', timeout: '响应超时', 'no-receiver': '没有接收端',
  'channel-error': '消息通道异常', invalid: '回执格式不符', 'no-target': '没有目标页' };
async function diagnoseState(status) {
  var ping = await requestTab({ type: 'pcg-tab-version' }, 1500);
  var v = ping.value && ping.value.version;
  var mine = chrome.runtime.getManifest().version;
  pageVer = typeof v === 'string' ? v : '';
  pageStale = !!(mine && pageVer && pageVer !== mine);
  setStaleNote(pageStale ? '版本不符：游戏页 v' + pageVer + '，扩展 v' + mine : '');
  return '游戏状态：' + linkStatus[status] + '；版本握手：' + (pageVer ? 'v' + pageVer : linkStatus[ping.status] || '未返回版本号');
}

/* 连接状态：简单一条说明；真正的数据读取由各功能面板自己负责。 */
var lastStateForDiag = null;

/* 第一百二十三批：长时间挂机真正吃流量的是「同时开着几个游戏标签页」——
 * 每个标签页都有自己的游戏连接 + 插件定时器，两个就是两份。这里每 5 秒数一次，
 * 多开时在面板顶部提示玩家只留一个（不关他的页面，只提示）。 */
/* v1.112：旧的两个地址 + 新域名都在 GAME_PATTERNS 里（来自 defaults.js） */
var GAME_TAB_PATTERNS = GAME_PATTERNS;
var MULTI_TAB_N = 0;
function countGameTabs() {
  try {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ url: GAME_TAB_PATTERNS }, function (tabs) {
      void chrome.runtime.lastError;
      MULTI_TAB_N = (tabs || []).length;
    });
  } catch (e) { /* ignore */ }
}
function multiTabHint() {
  if (MULTI_TAB_N <= 1) return '';
  return '检测到 ' + MULTI_TAB_N + ' 个游戏标签页同时开着：每个标签页都会各跑一份游戏连接和插件定时器，挂机流量和服务器压力成倍增加，建议只留 1 个。';
}

function disconnectedText() { return '未连接游戏页'; }

function reloadGamePage() {
  if (currentTabId === null) return false;
  try { chrome.tabs.reload(currentTabId); } catch (e) { /* ignore */ }
  /* 弹窗里刷新完就没必要留着（关掉更干净）；全屏面板是个正常标签页，
   * 关掉反而把玩家正在调的设置一起关了 —— 那边不关。 */
  if (!TAB_MODE) { try { window.close(); } catch (e4) { /* ignore */ } }
  return true;
}

function fmtDuration(ms) {
  if (!ms || ms < 0) return '—';
  var s = Math.floor(ms / 1000);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var sec = s % 60;
  if (h > 0) return h + ' 小时 ' + m + ' 分';
  if (m > 0) return m + ' 分 ' + sec + ' 秒';
  return sec + ' 秒';
}

function fmtTime(ts) {
  try {
    var d = new Date(ts);
    return d.toTimeString().slice(0, 8);
  } catch (e) {
    return '--:--:--';
  }
}

/* ---------------- 事件日志：分级 / 模块 / 去重 / 筛选 ---------------- */
var logLevel = 'all';
var lastEvents = [];
var logSig = '';

var MOD_NAME = {
  core: '核心', conn: '连接', feed: '喂食', ug: '地下', leg: '神兽',
  raid: '团体战', dmg: '伤害', ui: '界面', stab: '排名', farm: '联盟刷钱',
  fav: '收藏', battle: '战斗', probe: '兼容', runtime: '运行时', dex: '图鉴',
  nursery: '培育屋', market: '黑市', item: '稀有道具', shiny: '闪光',
  hud: '看板'
};
var LEVEL_NAME = { debug: '调试', info: '提示', ok: '成功', warn: '警告', error: '错误' };

function eventSig(list) {
  return logLevel + '|' + list.map(function (e) {
    return (e.id || (e.t + '-' + e.m)) + ':' + (e.n || 1) + ':' + e.t;
  }).join(',');
}

function renderLog(events) {
  lastEvents = events || [];
  var ul = $('#log');
  if (!ul) return;

  var list = lastEvents.filter(function (e) {
    return logLevel === 'all' || (e.level || 'info') === logLevel;
  }).slice().reverse().slice(0, 60);

  var cnt = $('#log-count');
  if (cnt) cnt.textContent = lastEvents.length + ' 条' + (logLevel === 'all' ? '' : ' · 已筛选');

  // 面板每秒拉一次状态，内容没变就不重建 DOM，避免闪烁和滚动位置跳动
  var sig = eventSig(list);
  if (sig === logSig) return;
  logSig = sig;

  ul.textContent = '';
  if (!list.length) {
    var li = document.createElement('li');
    li.className = 'empty';
    li.textContent = lastEvents.length ? '这个级别下没有事件' : '还没有事件';
    ul.appendChild(li);
    return;
  }

  list.forEach(function (ev) {
    var level = LEVEL_NAME[ev.level] ? ev.level : 'info';
    var item = document.createElement('li');
    item.className = 'lv-' + level;

    var time = document.createElement('time');
    time.textContent = fmtTime(ev.t);

    var lv = document.createElement('span');
    lv.className = 'lv';
    lv.textContent = LEVEL_NAME[level];

    var msg = document.createElement('span');
    msg.className = 'msg';
    var mod = document.createElement('i');
    mod.className = 'mod';
    mod.textContent = MOD_NAME[ev.mod] || ev.mod || '核心';
    msg.appendChild(mod);
    msg.appendChild(document.createTextNode(String(ev.m == null ? '' : ev.m)));

    item.appendChild(time);
    item.appendChild(lv);
    item.appendChild(msg);

    if (Number(ev.n) > 1) {
      var n = document.createElement('span');
      n.className = 'n';
      n.textContent = 'x' + ev.n;
      item.appendChild(n);
    }
    ul.appendChild(item);
  });
}

/* 第二十批：功能卡片统一规范
 * 1) 标题行最右边 = 运行状态徽标（.brief）：绿=运行中 / 金=等待中 / 灰=未启动 / 红=未连接
 * 2) 展开后第一行 = 功能描述（.pane-hint），第二行 = 运行状态（.run），再往下才是各种选项
 * 所有写入都先比对再落笔：一秒一次的轮询不能改动 DOM，否则整块 UI 会跟着读秒闪。 */
var RUN_TEXT = { on: '运行中', wait: '等待中', off: '未启动', err: '未连接', idle: '手动执行' };

/* 第二十二批：「保留重复」读到状态后把「开启 X/Y」记在这里，轮询每秒刷新时别把它冲掉 */
var kdSum = '';

function setBrief(sel, text, st) {
  var el = $(sel);
  var t = String(text == null ? '' : text);
  var s = st || 'off';
  if (el && el.textContent !== t) el.textContent = t;
  if (el && el.getAttribute('data-state') !== s) el.setAttribute('data-state', s);
}

/* 运行状态行：data-state 决定配色，.rst 是状态标签，.rt 是「正在做什么」 */
function runLine(id, st, label, detail) {
  var el = $(id);
  if (!el) return;
  var s = st || 'off';
  var lb = label || RUN_TEXT[s] || '未启动';
  var d = String(detail == null ? '' : detail);
  if (el.getAttribute('data-state') !== s) el.setAttribute('data-state', s);
  var chip = el.querySelector('.rst');
  if (chip && chip.textContent !== lb) chip.textContent = lb;
  var rt = el.querySelector('.rt');
  if (rt) {
    if (rt.textContent !== d) rt.textContent = d;
    var hide = !d;
    if (rt.hidden !== hide) rt.hidden = hide;
  }
}

/* 第三十二批：「自动化任务」这一栏就是这五张互斥卡片，一键关闭＝把它们一次全停。
 * 停止指令发出去互不干扰（互斥本来就只有一个在跑，其余的会直接回「没在跑」）。 */
var AUTO_STOP_LIST = [
  ['DEX_STOP', 'pcg-dex-stop'],
  ['LEG_STOP', 'pcg-leg-stop'],
  ['ITEM_STOP', 'pcg-item-stop'],
  ['FARM_STOP', 'pcg-farm-stop'],
  /* 第五十八批:定点循环也在这栏里,一键关闭照样要停 */
  ['ORB_STOP', 'pcg-orb-stop'],
  /* v1.179:路闪指定捕捉 / 路闪提前暂停也归这一栏(它们同样占页面节奏) */
  ['ROAD_HUNT_STOP', 'pcg-roadhunt-stop'],
  ['ROAD_GEAR_PAUSE_STOP', 'pcg-roadgear-pause-stop']
];
/* 定点循环的状态来自另一条消息(orb.js),单独记一下,供「一键关闭」判断 */
var AUTO_ORB_ON = false;
function autoAnyRunning(state) {
  var s = state || {};
  return !!(
    (s.dex && s.dex.running) ||
    (s.leg && s.leg.armed) ||
    (s.items && s.items.running) ||
    (s.farm && s.farm.on) ||
    (s.roadHunt && s.roadHunt.armed) ||
    (s.roadGear && s.roadGear.pause && s.roadGear.pause.on) ||
    AUTO_ORB_ON
  );
}
/* 这一栏里有东西在跑就把按钮点亮（红色实心），没有就按下去变灰 */
var AUTO_LAST_STATE = null;
function syncAutoStopAll(state) {
  if (state) AUTO_LAST_STATE = state;
  var b = $('#auto-stop-all');
  if (!b || b.getAttribute('data-busy') === '1') return;
  var on = autoAnyRunning(AUTO_LAST_STATE);
  if (b.disabled !== !on) b.disabled = !on;
  var tip = on ? '把这五张卡片一次全关掉' : '这一栏现在没有在跑的功能';
  if (b.title !== tip) b.title = tip;
}

/* 第二十批：数「这一组里开了几项」，给「运行中 · N 项」用 */
function countKeys(keys) {
  var on = 0;
  keys.forEach(function (k) { if (settings[k]) on++; });
  return on;
}

/* 兼容性探针结果：状态栏一枚徽标 + 可展开的逐项明细 */
var probeSig = '';

function renderProbe(probe) {
  var pill = $('#compat-pill');
  var box = $('#compat-detail');
  if (!pill) return;

  if (!probe || !probe.checks || !probe.checks.length) {
    probeSig = '';
    pill.hidden = true;
    if (box) box.hidden = true;
    return;
  }
  pill.hidden = false;
  pill.setAttribute('data-level', probe.level || 'wait');
  pill.textContent = '兼容性 ' + probe.ok + '/' + (probe.ok + probe.failed);
  pill.title = probe.note || '';
  if (!box) return;

  var sig = JSON.stringify([probe.at, probe.level, probe.ok, probe.failed, probe.note,
    probe.build, probe.saveDiag && probe.saveDiag.brief,
    probe.checks.map(function (c) { return [c.key, c.state, c.detail]; })]);
  if (sig === probeSig) return;
  probeSig = sig;

  var frag = document.createDocumentFragment();
  var note = document.createElement('p');
  note.className = 'cnote';
  note.textContent = (probe.note || '') +
    (probe.build ? ' · 游戏构建 ' + String(probe.build).slice(0, 12) : '');
  frag.appendChild(note);

  probe.checks.forEach(function (c) {
    var row = document.createElement('div');
    row.className = 'ci ' + (c.state || 'na');
    var b = document.createElement('b');
    b.textContent = c.label;
    var i = document.createElement('i');
    i.textContent = c.state === 'ok' ? '正常' : (c.state === 'miss' ? '未通过' : '未检测到');
    // 存档那一项即使通过也要显示来源与规模，方便确认「到底读到哪份存档」
    if (c.detail && (c.state !== 'ok' || c.key === 'save')) i.textContent += ' · ' + c.detail;
    row.appendChild(b);
    row.appendChild(i);
    frag.appendChild(row);
  });

  /* 一键复制存档诊断：真实页面里读不到存档时，把这份结果贴给开发者就能定位 */
  if (probe.saveDiag) {
    var cp = document.createElement('button');
    cp.type = 'button';
    cp.className = 'tiny compat-copy';
    cp.textContent = '复制存档诊断';
    cp.addEventListener('click', function () {
      var d = probe.saveDiag || {};
      var text = [
        'Poke\'Catch 防掉线助手 ' + ((CFG && CFG.VERSION) || ''),
        '存档：' + (d.brief || '未知'),
        '来源：' + (d.src || '-') + ' / 键：' + (d.key || '-'),
        '字节：' + (d.bytes || 0) + ' · 宝可梦 ' + (d.mons || 0) +
          ' 只 · 图鉴 ' + (d.dex || 0),
        '页面内存快照：' + (d.mainAt ? new Date(d.mainAt).toLocaleString() : '无'),
        '主存档键：' + (d.primary || '-'),
        '本域键：' + (d.keys || []).join(', ')
      ].join('\n');
      var done = function () {
        var old = '复制存档诊断';
        cp.textContent = '已复制';
        setTimeout(function () { cp.textContent = old; }, 1500);
      };
      var fallback = function () {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          done();
        } catch (e) { /* ignore */ }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    });
    frag.appendChild(cp);
  }
  box.textContent = '';
  box.appendChild(frag);
}

/* ---------------- 地下通道 ---------------- */
// 手动派出后，把结果保留 8 秒，别被每秒一次的状态刷新立刻盖掉
var manualMsg = { at: 0, text: '' };
var manualRaid = { at: 0, text: '' };

function durText(sec) {
  if (!(sec > 0)) return '';
  var h = Math.floor(sec / 3600);
  var m = Math.floor((sec % 3600) / 60);
  var s = sec % 60;
  if (h > 0) return h + ' 小时 ' + m + ' 分 ' + s + ' 秒';
  if (m > 0) return m + ' 分 ' + s + ' 秒';
  return s + ' 秒';
}

function raidPityText(p) {
  if (!p) return '';
  if (p.ready) return '大师球就绪';
  if (p.n > 0) return '大师球 ' + p.n + '/' + (p.max || 200);
  return '';
}

function raidBossName(id) {
  var nm = (window.PCG_STAB && PCG_STAB.nm) ? PCG_STAB.nm[id] : '';
  return nm || ('No.' + id);
}

// 4 个地区的异色 + 自己的进度（1.9.55）：游戏每天只画抽到的那个地区，
// 这里把四个地区都列出来，知道的显示名字，不知道的写「？？？」。
function renderRaidBoard(raid) {
  var board = raid.board;
  var el = $('#raid-note');
  var box = $('#raid-list');
  var sum = $('#raid-sum');
  var stopBtn = $('#raid-stop');
  if (stopBtn) stopBtn.disabled = !raid.on;

  if (sum) {
    sum.textContent = '今天（' + board.day + '）已捕获 ' + board.caught + ' / ' + board.total +
      ' 个地区 · 累计捕获 ' + (board.cleared || 0) + ' 次';
  }
  if (el) {
    if (manualRaid.at && Date.now() - manualRaid.at < 8000) {
      el.textContent = manualRaid.text;
    } else {
      var drawnZh = '';
      board.regions.forEach(function (r) { if (r.key === board.drawn) drawnZh = r.region; });
      if (drawnZh) {
        el.textContent = '今天抽到：' + drawnZh + ' · 只有这个地区的异色能打，其余三个进不去';
      } else if (board.open >= board.total) {
        el.textContent = '四个地区今天都能打（抽签还没开启），想刷哪个刷哪个';
      } else if (board.open > 0) {
        el.textContent = '今天能打 ' + board.open + ' 个地区；抽到的是哪个还没读到，让它抽一次签就会记下来';
      } else {
        el.textContent = '今天哪个地区能打还没读到：打开一次团体战页，或让它抽一次签，就会记下来';
      }
    }
  }

  var sig = board.day + '|' + board.drawn + '|' + board.caught + '|' + (board.open || 0) + '|' + board.regions.map(function (r) {
    return r.key + ':' + r.boss + ':' + (r.done ? 1 : 0) + (r.running ? 2 : 0) + (r.catchable ? 4 : 0) +
      (r.locked ? 8 : 0) + ':' + r.tries + ':' + (r.pity ? r.pity.n + '/' + r.pity.max : 0);
  }).join('|');
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;

  box.innerHTML = board.regions.map(function (r) {
    var cls = r.done ? 'done' : r.locked ? 'locked' : r.running ? 'run' : r.catchable ? 'free' : 'off';
    var bits = [];
    if (r.locked) bits.push(r.lockMsg ? ('未解锁 · ' + r.lockMsg) : '未解锁 · 先通关该地区联盟');
    else if (r.done) bits.push('今天已捕获');
    else if (r.running) bits.push('进行中');
    else if (r.catchable) bits.push('今天可抓');
    else if (board.open === 0 && !r.onPage) bits.push('还没读到这个地区');
    else bits.push('今天没抽到 · 进不去');
    if (r.tries > 0) bits.push('今日挑战 ' + r.tries + ' 次');
    var pity = raidPityText(r.pity);
    if (pity) bits.push(pity);
    return '<li class="' + cls + '"><b>' + r.region + '</b><em>' + (r.boss ? raidBossName(r.boss) : '？？？') +
      ' · ' + bits.join(' · ') + '</em></li>';
  }).join('');
}

function renderRaid(raid) {
  /* 第二十批：第二行运行状态 + 右上角徽标 */
  var raidOn = !!(raid && raid.on);
  runLine('#raid-phase', raidOn ? 'on' : 'off', null,
    raidOn ? (raid.why || '连战中，一轮打完自动接着打') : '点「开始连战」启动');
  setBrief('#brief-raid', raidOn ? '运行中' : '未启动', raidOn ? 'on' : 'off');
  if (raid && raid.board && raid.board.regions && raid.board.regions.length) {
    renderRaidBoard(raid);
    return;
  }
  var el = $('#raid-note');
  var box = $('#raid-list');
  var sum = $('#raid-sum');
  if (!el || !box) return;
  var raidStopBtn = $('#raid-stop');
  if (raidStopBtn) raidStopBtn.disabled = !(raid && raid.on);

  if (sum) {
    /* v1.95：和「今日团体战」同一套本地秒表 —— 巴黎 0 点刷新，自己走秒 */
    var left = raid ? rddLeftSec() : 0;
    sum.textContent = left > 0
      ? ('新团体战：还有 ' + durText(left) + ' 后刷新')
      : '新团体战：—';
  }

  if (manualRaid.at && Date.now() - manualRaid.at < 8000) {
    el.textContent = manualRaid.text;
  } else if (!raid) {
    el.textContent = '—';
  } else if (raid.note) {
    el.textContent = raid.note + ' · ' + (raid.why || '');
  } else {
    el.textContent = raid.why || '—';
  }

  var cards = (raid && raid.cards) || [];
  if (!cards.length) {
    if (box.dataset.empty !== '1') {
      box.innerHTML = '<li class="empty">打开一次异色团体战页就能读到 4 个地区</li>';
      box.dataset.empty = '1';
      box.dataset.sig = '';
    }
    return;
  }
  box.dataset.empty = '0';

  var sig = cards.map(function (c) {
    var p = c.pity || {};
    return c.key + ':' + c.name + ':' + (c.done ? 1 : 0) + (c.locked ? 2 : 0) + (c.running ? 4 : 0) +
      ':' + (c.status || '') + ':' + (c.tries || 0) + ':' + (p.n || 0) + ':' + (p.ready ? 1 : 0);
  }).join('|');
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;

  box.innerHTML = cards.map(function (c) {
    var cls = c.done ? 'done' : c.locked ? 'locked' : c.running ? 'run' : 'free';
    var nm = c.name && c.name !== '???' ? c.name : '？？？';
    var parts = [];

    if (c.locked) {
      parts.push(c.lockMsg ? ('未解锁 · ' + c.lockMsg) : '未解锁 · 先通关该地区联盟');
    } else {
      var statusHasN = /\d/.test(c.status || '');
      if (c.tries > 0 && !(c.running && statusHasN)) parts.push('第 ' + c.tries + ' 次');
      if (c.done) parts.push('已捕获');
      else if (c.running) parts.push(c.status ? c.status.replace(/^[^\u4e00-\u9fa5A-Za-z]+/, '') : '进行中');
      else parts.push(c.status || '今日团体战');
      var pity = raidPityText(c.pity);
      if (pity) parts.push(pity);
    }

    return '<li class="' + cls + '"><b>' + c.region + '</b><em>' + nm + ' · ' + parts.join(' · ') + '</em></li>';
  }).join('');
}

// 距离回来的时间：不到一分钟写「马上」，超过写「X 小时 Y 分」，后面挂具体钟点
function ugEtaText(end) {
  var ms = Number(end) || 0;
  if (!ms) return '';
  var left = ms - Date.now();
  var d = new Date(ms);
  var hh = d.getHours();
  var mi = d.getMinutes();
  var clock = (hh < 10 ? '0' : '') + hh + ':' + (mi < 10 ? '0' : '') + mi;
  if (left <= 0) return '已经该回来了（' + clock + '）';
  var mins = Math.round(left / 60000);
  if (mins < 1) return '马上回来（' + clock + '）';
  var txt;
  if (mins < 60) txt = mins + ' 分钟';
  else txt = Math.floor(mins / 60) + ' 小时 ' + (mins % 60) + ' 分';
  return '还剩 ' + txt + '（' + clock + ' 回来）';
}

function ugSlotText(s) {
  if (!s) return '—';
  var kind = s.kind;
  if (kind === 'running') {
    var base = s.floor ? ('探险中 · 第 ' + s.floor + ' 层') : '探险中';
    var eta = ugEtaText(s.end);
    return eta ? (base + ' · ' + eta) : base;
  }
  if (kind === 'done') return s.ko ? '跑完了 · 全员倒下，待领取' : '跑完了 · 待领取';
  if (kind === 'empty') {
    var full = s.full || 0;
    return full ? ('空闲 · 已选 ' + full + '/3') : '空闲 · 可派遣';
  }
  if (kind === 'ready') return '已选好 3 只 · 待按当前主题重选';
  if (kind === 'blocked') return '派不出去' + (s.why ? '（' + s.why + '）' : '');
  if (kind === 'locked') return '未解锁 · ' + (s.cost || '碎片');
  return '—';
}

function ugSlotClass(s) {
  if (!s) return '';
  if (s.kind === 'running') return 'run';
  if (s.kind === 'done') return 'done';
  if (s.kind === 'empty' || s.kind === 'ready') return 'free';
  if (s.kind === 'locked') return 'locked';
  return '';
}

// 颜色 → 半透明底色，主题徽标用
function ugTint(hex) {
  var h = String(hex || '').replace('#', '');
  if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
  if (h.length !== 6) return '';
  var r = parseInt(h.slice(0, 2), 16);
  var g = parseInt(h.slice(2, 4), 16);
  var b = parseInt(h.slice(4, 6), 16);
  return 'color:' + hex + ';border-color:' + hex + '66;background:rgba(' + r + ',' + g + ',' + b + ',.14)';
}

function ugEscText(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
  });
}

/* v1.154：槽位里派了哪三只 —— 立绘 + 名字 + 等级 + 等阶 + 属性。
 * 数据由 content.js 的 ugSlotsInfo() 补进 slot.mons：在跑 / 跑完读存档
 * under.slots[].team，已选好待出发读 eventTeams['under:<槽位号>']。 */
var UG_RANK_TXT = ['', 'I', 'II', 'III', 'IV', 'V'];
function ugTypeHtml(types) {
  var stab = window.PCG_STAB || {};
  var out = '';
  (types || []).forEach(function (k) {
    var c = (stab.color && stab.color[k]) || '';
    var n = (stab.tzh && stab.tzh[k]) || k;
    out += '<i class="ug-ty"' + (c ? ' style="color:' + c + ';border-color:' + c + '55"' : '') + '>' +
      ugEscText(n) + '</i>';
  });
  return out;
}
function ugTeamHtml(s) {
  var list = (s && s.mons) || [];
  if (!list.length) return '';
  var rows = list.map(function (m) {
    var rk = UG_RANK_TXT[Math.max(0, Math.min(5, Number(m.rank) || 0))];
    return '<li' + (m.shiny ? ' class="sh"' : '') + '>' +
      monArtHtml(m.id, m.shiny, 'ug-mon-art') +
      '<em>' + ugEscText(m.name) + '</em>' +
      '<span class="lv">Lv.' + (Number(m.lv) || 0) + '</span>' +
      (rk ? '<span class="rk">' + rk + '</span>' : '') +
      '<b class="ty">' + ugTypeHtml(m.types) + '</b>' +
      '</li>';
  });
  return '<ul class="ug-team">' + rows.join('') + '</ul>';
}

// 槽位上的「主题 + 属性」徽标：主题用游戏自己那套配色，属性用图鉴属性色
function ugThemeHtml(s) {
  var th = s && s.theme;
  if (!th) return '';
  var out = '';
  if (th.name) {
    out += '<i class="ug-th"' + (th.color ? ' style="' + ugTint(th.color) + '"' : '') + '>' +
      (th.icon ? th.icon + ' ' : '') + ugEscText(th.name) + '</i>';
  }
  var stab = window.PCG_STAB || {};
  (th.types || []).forEach(function (k) {
    var c = (stab.color && stab.color[k]) || '';
    var n = (stab.tzh && stab.tzh[k]) || k;
    out += '<i class="ug-ty"' + (c ? ' style="color:' + c + ';border-color:' + c + '55"' : '') + '>' +
      ugEscText(n) + '</i>';
  });
  return out ? '<span class="ug-meta">' + out + '</span>' : '';
}

/* 第三十五批：「今天还剩 N / M 次 · 最近一批 12 分钟后回来」不再单占一行，
 * 直接拼进下面那条运行状态栏的同一句里，状态栏一句读完（renderUg 取这个变量）。
 * 第五十五批：去掉「（每只每天一次）」这个括号说明。 */
var ugFeedTxt = '';
/* 第五十五批：状态栏「未启动」那句严格按「今天还剩 N / M 次 · 点「一键派遣」开始」写，
 * 不带「每只每天一次」，也不塞「最近一批 …」；后者仍留在运行中的那一句里。 */
var ugCountTxt = '';

function ugCountText(info) {
  if (!info || !(info.left >= 0)) return '';
  return '今天还剩 ' + info.left + ' / ' + info.perDay + ' 次';
}

function ugFeedText(info) {
  if (!info) return '';
  if (!(info.left >= 0)) {
    return info.source === 'save' ? '今天次数：打开一次地下通道页才读得到' : '';
  }
  /* 时钟（几点回来）槽位那几行已经写了，这里只留还剩多久，一句话放得下
     第二十四批：把「还剩 12 分钟」改成「12 分钟后回来」，跟前面那句连读不别扭 */
  var eta = String(ugEtaText(info.nextEnd) || '').replace(/（[^）]*）\s*$/, '').trim();
  var etaTxt = '';
  if (eta) {
    etaTxt = /^还剩\s*/.test(eta)
      ? ('最近一批 ' + eta.replace(/^还剩\s*/, '') + '后回来')
      : ('最近一批' + eta);
  }
  return ugCountText(info) + (etaTxt ? ' · ' + etaTxt : '');
}

/* v1.163：地下通道与「探险结果预览」合并成一栏——槽位列表不再自己渲染一列，
 * 改成把这几样交给 underground-ui.js 的槽位卡直接取用（同一个槽位只画一次）：
 *   · slotText(slot)  一句话状态（探险中 / 空闲可派遣 / 未解锁 · 价格）
 *   · themeHtml(slot) 主题徽标 + 三个属性
 *   · teamHtml(slot)  那三只（立绘 · 名字 · 等级 · 等阶 · 属性）
 *   · bind(box)       给卡里的立绘挂兜底图源
 * 这里只负责算状态栏那句「今天还剩 N / M 次 · 最近一批 …」。 */
function renderUgSlots(ug) {
  var info = (ug && ug.slots) || null;

  /* 第三十五批：这句不再自己占一行，算好交给 renderUg 拼进状态栏那句 */
  var feed = ugFeedText(info);
  if (ugFeedTxt !== feed) ugFeedTxt = feed;
  var cnt = ugCountText(info);
  if (ugCountTxt !== cnt) ugCountTxt = cnt;
}

window.PCG_UG_VIEW = {
  slotText: ugSlotText,
  slotClass: ugSlotClass,
  themeHtml: ugThemeHtml,
  teamHtml: ugTeamHtml,
  bind: bindMonArt
};

// 起点层数：固定档位，不从游戏里读；没解锁就由游戏页那边按已解锁的最高层派
var UG_FROM_STEPS = [1, 25, 50, 75, 100];   // 游戏里能选的起点就这五档
function renderUgFrom(ug) {
  var sel = $('#ug-from');
  if (!sel) return;
  // 本地面板里的设置才是准的：游戏页那边要晚一步才收到新值，
  // 拿它的 want 会把你刚选的层数刷回「跟随游戏」
  var want = parseInt(settings.ugFrom, 10);
  if (!isFinite(want)) want = parseInt((ug && ug.from && ug.from.want), 10) || 0;
  if (want < 1) want = 0;

  var list = UG_FROM_STEPS.slice();
  if (want && list.indexOf(want) < 0) list.push(want);   // 老版本存下的其它层数也要能显示

  // 只有「选项清单」变了才重建 innerHTML：重建会把浏览器原生选中的项打回第一项，
  // 而这时候下拉还拿着焦点，下面那句 sel.value 又会被跳过——于是刚选的层数看不见
  var listSig = list.join(',');
  var rebuilt = false;
  if (sel.getAttribute('data-list') !== listSig) {
    var html = '<option value="0">跟随游戏</option>';
    list.forEach(function (n) {
      html += '<option value="' + n + '">第 ' + n + ' 层</option>';
    });
    sel.innerHTML = html;
    sel.setAttribute('data-list', listSig);
    rebuilt = true;
  }
  if (rebuilt || document.activeElement !== sel) sel.value = String(want);

  var em = $('#ug-from-em');
  if (!em) return;
  // 第二十二批：这句话每秒都会被算一遍，值没变就别写，免得整行跟着读秒闪
  var emText = want
    ? '派队前会把起点改到第 ' + want + ' 层；这层还没解锁就按已解锁的最高层派'
    : '用游戏里每个槽位自己选的起点';
  if (em.textContent !== emText) em.textContent = emText;
}

function renderUg(state) {
  var el = $('#ug-phase');
  if (!el) return;
  renderUgSlots(state && state.ug);
  renderUgFrom(state && state.ug);

  // 两个按钮的可用状态跟「手动提示」无关，先摆好
  var cur = state && state.ug;
  var btnNow = $('#ug-now');
  if (btnNow) {
    btnNow.disabled = !!(cur && cur.done);
    btnNow.classList.toggle('off', !!(cur && cur.done));
  }
  var btnStop = $('#ug-stop');
  if (btnStop) btnStop.disabled = !(cur && cur.on && !cur.done);

  if (manualMsg.at && Date.now() - manualMsg.at < 8000) {
    runLine('#ug-phase', 'wait', null, manualMsg.text);
    return;
  }
  if (!state || !state.ug) {
    runLine('#ug-phase', 'err', null, isGameTab ? '正在读取…' : '打开游戏页面后可用');
    setBrief('#brief-ug', isGameTab ? '读取中' : '未连接', isGameTab ? 'wait' : 'err');
    return;
  }
  var ug = state.ug;
  /* 第二十四批：状态栏只留「正在做什么」——原来尾巴上那截「（派出 N 次 · 领奖 N 次）」
     跟下面的槽位列表重复，已经删掉；「N 分钟后重试」还留在同一句里，今日次数在第二段（.rx） */
  /* 第三十二批：没在跑的时候，状态栏那句直接写「今天还剩 N / M 次…点「一键派遣」开始」，
     读不到次数才退回「还没开启，点「一键派遣」开始」。
     第三十五批：次数和「最近一批 …」已经并成一处（ugFeedTxt），点「一键派遣」跟在它后面。 */
  var startHint = ugCountTxt ? (ugCountTxt + ' · 点「一键派遣」开始') : '还没开启，点「一键派遣」开始';
  var ugWhy = String(ug.why || '');
  /* 内容脚本给的默认那句「还没开启…」换成带次数的说法；其它的原因（等刷新 / 缺槽位 …）照原样留着 */
  if (!ug.on && (!ugWhy || ugWhy === '还没开启，点「一键派遣」开始')) ugWhy = startHint;
  var head = (ug.state === 'switching' || ug.state === 'working')
    ? '正在操作地下通道…'
    : (ugWhy || (ug.on ? '待命' : startHint));

  if (ug.done) {
    /* v1.129：按玩家要求，次数用完**就自动关闭功能**，不再挂一句「等待中 · 等刷新」。
     * 这里只是如实告诉玩家为什么现在是停着的，点不点亮都以「有没有次数」为准。 */
    runLine('#ug-phase', 'off', null, '今天的探险次数用完了，自动派遣已关闭（巴黎 0 点刷新后再点「一键派遣」）');
    setBrief('#brief-ug', '今天已用完', 'off');
    return;
  }
  var line = head;
  if (ug.note && ug.note !== head) line += ' · ' + ug.note;
  if (ug.waitSec > 0 && ug.on) line += ' · ' + Math.max(1, Math.ceil(ug.waitSec / 60)) + ' 分钟后重试';
  /* 第三十五批：在跑（或另有原因 / 提示）时，把「今天还剩 … · 最近一批 …」续在同一句后面；
     startHint 里已经带着它的时候不重复。 */
  /* 第五十五批：没启动时那句就到「点「一键派遣」开始」为止，别再续「最近一批 …」 */
  if (ugFeedTxt && ug.on && line.indexOf(ugFeedTxt) < 0) line += ' · ' + ugFeedTxt;
  runLine('#ug-phase', ug.on ? 'on' : 'off', null, line);
  setBrief('#brief-ug', ug.on ? ('运行中 · 派出 ' + (ug.sends || 0) + ' 次') : '未启动',
    ug.on ? 'on' : 'off');
}

/* ---------------- 路闪(野外闪光)预测 v1.176 ---------------- */
/* 游戏 v0.5.184 起野外闪光按账号序号 k 定死:
 *   fixedRoll("wild", k) < shinyRate(地区) × 树果加成
 * 三档加成(无 / 一种 / 两种同时)的命中合并成一条清单,
 * 每行「再过 N 场 k= X → 至少需要的加成类型」。只读存档、不操作游戏。 */
var ROAD_LIMIT = 20;
var roadSig = '';
/* 页面侧的 moduleState 不支持传参,「显示几个位置」单独发一条消息设置,
 * 下一次 pcg-get-state 就按新的 limit 出清单。 */
var roadLimitSent = 0;
async function pushRoadLimit() {
  if (!isGameTab || currentTabId === null) return;
  if (roadLimitSent === ROAD_LIMIT) return;
  roadLimitSent = ROAD_LIMIT;
  try { await sendToTab({ type: 'pcg-road-limit', limit: ROAD_LIMIT }); } catch (e) { /* ignore */ }
}

function roadComma(n) { return Number(n).toLocaleString('en-US'); }
/* v1.180 修复:renderRoadHunt() 里六处 num(...) 用的是一个从来没定义过的全局函数
 * (popup.js 里唯一那个 `var num` 是图鉴努力值那段函数内的局部变量,作用域够不到)。
 * 于是只要路闪捕捉模块有状态、走到「加成 N 档」这一行就抛 ReferenceError,
 * 把整条 refresh() 渲染链**从中间掐断** —— 排在它后面的今日团体战 / 晶洞序列预测
 * 等卡片全都不会执行,永远停在 popup.html 里的静态占位
 * (「正在从游戏实时读取今日团体战数据...」/「还没读到存档」)。
 * 玩家看到的就是「读取不到游戏存档」,其实存档好好的,是渲染链断了。
 * 这里补上这个取值兜底,顺带把非数字(undefined/NaN/null)统一压成 fallback。 */
function num(v, dflt) {
  var n = Number(v);
  return (typeof v !== 'undefined' && v !== null && v !== '' && isFinite(n)) ? n : dflt;
}
/* 状态栏里的加成类型文案:tier 0/1/2 */
var ROAD_TYPE_TEXT = [
  '无加成(不吃加成也闪)',
  '一种加成(异色果 或 图鉴集齐)',
  '两种加成(异色果+图鉴齐)'
];
var ROAD_TYPE_SHORT = ['无加成', '一种加成', '两种加成'];

/* 一行 = 一个会闪光的 k。版式照「化石闪光线报」:
 * 左边「再过 N 场 k= X →」,右边贴加成徽章,最近一颗淡绿底。 */
function roadRows(list) {
  if (!list || !list.length) return '<li class="rs-empty">这一段没扫到命中,把「显示」调大一点再试</li>';
  return list.map(function (it, i) {
    var t = Number(it && it.tier);
    if (!(t === 0 || t === 1 || t === 2)) t = 0;
    /* v1.188:徽章只写真会生效的加成,不再一律并列「异色果 / 图鉴集齐」——
     * 否则玩家看到「异色果 图鉴集齐 任一」会以为自己两样都吃到了。 */
    var badges;
    if (t === 0) {
      badges = '<em class="rs-badge b0">无加成</em>';
    } else if (t === 1) {
      badges = '<em class="rs-badge b1">异色果</em><small>或</small><em class="rs-badge b2">图鉴集齐</em><small>任一</small>';
    } else {
      badges = '<em class="rs-badge b3">异色果 + 图鉴集齐</em><small>同时</small>';
    }
    return '<li class="rs-row' + (i === 0 ? ' next' : '') + '">' +
      '<span class="rs-row-l">再过 <b>' + roadComma(it.gap) + '</b> 场 <i>k=</i> <b>' +
        roadComma(it.k) + '</b> <em class="rs-arrow">→</em></span>' +
      '<span class="rs-row-r">' + badges + '</span></li>';
  }).join('');
}

function renderRoad(state) {
  var el = $('#rs-status');
  if (!el) return;
  var setText = function (id, v) { var n = $('#' + id); if (n) n.textContent = v; };
  var d = state && state.road;
  if (!d || !d.ready) {
    var why = (d && d.why) || (isGameTab ? '正在读取...' : '打开游戏页面后可用');
    el.textContent = why;
    ['rs-dex-note', 'rs-next-gap', 'rs-next-type', 'rs-cur-k']
      .forEach(function (id) { setText(id, '—'); });
    var list = $('#rs-list');
    if (list) list.innerHTML = '<li class="rs-empty">' + why + '</li>';
    $('#brief-road').textContent = isGameTab ? '读取中' : '未连接';
    roadSig = '';
    return;
  }
  var merged = (d.merged || []).slice(0, ROAD_LIMIT);
  var sig = JSON.stringify([d.base, d.from, merged]);
  if (sig === roadSig) return;
  roadSig = sig;

  var nx = (d.next && d.next.merged) || (merged.length ? merged[0] : null);
  var gap = nx && nx.gap != null ? nx.gap : null;
  var tier = nx ? Number(nx.tier) : 0;
  if (!(tier === 0 || tier === 1 || tier === 2)) tier = 0;
  var k = Number(d.base);

  el.textContent = '';
  setText('rs-next-gap', gap != null ? ('再过 ' + roadComma(gap) + ' 场') : '—');
  setText('rs-next-type', '加成类型：' + (gap != null ? ROAD_TYPE_TEXT[tier] : '—'));
  setText('rs-cur-k', roadComma(k));
  var listEl = $('#rs-list');
  if (listEl) listEl.innerHTML = roadRows(merged);

  var done = (d.completeRegions || []).map(function (r) { return r.label; });
  var bits = ['无加成 1/2,048 · 一种加成 1/1,024 · 两种加成 1/512'];
  if (done.length) bits.push('图鉴已集齐(异色×2):' + done.join('、'));
  else bits.push('还没有集齐图鉴的地区(集齐后该地区 异色×2)');
  /* v1.188:把「当前所在地区的图鉴状态」直接写成游戏图鉴页的口径,
   * 例如「合众 异色×2」/「合众 差 12 只」,不用玩家自己去图鉴页对。 */
  if (d.curRegion && d.curRegionLabel) {
    bits.push('当前地区:' + d.curRegionLabel +
      (d.curRegionMult === 2 ? ' 异色×2' : (d.curRegionLeft != null ? ' 差 ' + d.curRegionLeft + ' 只' : '')));
  }
  if (gap != null) bits.push('最近一颗需 ' + ROAD_TYPE_SHORT[tier]);
  setText('rs-dex-note', bits.join(' · '));

  $('#brief-road').textContent = gap != null
    ? ('下一颗再过 ' + roadComma(gap) + ' 场 · ' + ROAD_TYPE_SHORT[tier])
    : '暂无命中';
}

/* ---------------- v1.177:指定路闪捕捉 ---------------- */
var RH_BADGE = { idle: '未开启', wait: '等待 k', hunting: '捕捉中', won: '已完成', error: '出错' };
function rhuntText(n, d) {
  var el = $('#' + n); if (el) el.textContent = String(d == null ? '' : d);
}
/* v1.187:路闪面板的宝可梦卡 —— 与「图鉴捕捉」清单同款外观
 * (头像 / 名字 / 图鉴号 · 地区 / 出没地点与概率 / 状态徽标),
 * 数据取自路闪状态包(目标 + 自适应定位结果),不额外请求游戏页。 */
function rhuntCardHtml(d) {
  if (!d || !d.targetId) return '';
  var reg = String(d.region || '');
  var regLabel = (window.PCG_DEX_DATA && PCG_DEX_DATA.regionLabel)
    ? (PCG_DEX_DATA.regionLabel(reg) || '') : reg;
  var meta = (GUI && GUI.status) ? GUI.status('ready-cond') : null;
  var badge = meta
    ? '<span class="dx-badge" style="--dxc:' + meta.color + '">' +
        '<img class="dx-ico" src="' + GUI.icon(meta.asset) + '" alt="">' + nsEsc(meta.zh) + '</span>'
    : '<span class="dx-badge">路闪目标</span>';
  var where = '';
  if (d.chapterLabel) {
    where = nsEsc(d.chapterLabel) + (d.stepLabel ? (' · ' + nsEsc(d.stepLabel)) : '');
    if (d.laneIndex) where += ' <b>第 ' + d.laneIndex + ' 片</b>';
  } else {
    where = '自适应定位中…';
  }
  if (d.lanePct) where += ' · 出没 <b>' + (Math.round(num(d.lanePct, 0) * 10000) / 100) + '%</b>';
  /* 明细两行:跟图鉴捕捉卡一样用「· 」引文块,一条一行摆事实 */
  var facts = [];
  if (d.aimK != null) {
    facts.push('瞄准 K ' + roadComma(d.aimK) + (d.aimGap != null ? '(还差 ' + roadComma(d.aimGap) + ' 场)' : ''));
  }
  if (d.costK != null) facts.push('走到目标草丛 ' + num(d.costK, 0) + ' 场 · 提前 ' + num(d.lead, 0) + ' 场触发');
  if (!d.armed && d.phase !== 'hunting') facts.push('未开启捕捉,填好目标后点「开始路闪捕捉」');
  var why = facts.map(function (t) { return '<li>' + nsEsc(t) + '</li>'; }).join('');
  return '<li class="dx-card st-ready-cond" style="--dxc:' +
      (meta ? meta.color : 'var(--line)') + '">' +
    '<div class="dx-head">' +
      '<span class="dx-name">' + monArtHtml(d.targetId, false) + nsEsc(d.targetName || ('#' + d.targetId)) +
        ' <small>#' + d.targetId + ' · ' + nsEsc(regLabel) + '</small></span>' +
      badge +
    '</div>' +
    '<div class="dx-where">' + where + '</div>' +
    (why ? '<ul class="dx-why">' + why + '</ul>' : '') + '</li>';
}

function renderRoadHunt(state) {
  var badge = $('#rhunt-badge');
  if (!badge) return;
  var d = state && state.roadHunt;
  if (!d) {
    badge.textContent = '未连接';
    badge.className = 'rhunt-badge';
    rhuntText('rhunt-status', isGameTab ? '正在读取...' : '打开游戏页面后可用');
    var cardOff0 = $('#rhunt-card'); if (cardOff0) cardOff0.hidden = true;
    return;
  }
  /* 输入框只有第一次 / 配置变了才回填,避免打字时被刷掉
   * v1.179:提前量 0 = 自适应,下拉里第一项就是它 */
  var tgt = $('#rhunt-target'), lead = $('#rhunt-lead');
  if (tgt && document.activeElement !== tgt && tgt.value !== (d.target || '')) tgt.value = d.target || '';
  var leadVal = (d.autoLead ? 0 : num(d.lead, 0));
  if (lead && document.activeElement !== lead && String(lead.value) !== String(leadVal)) {
    lead.value = String(leadVal);
    if (lead.value !== String(leadVal)) lead.value = '0';   // 没有这个 option 就落回自适应
  }
  /* v1.188:补果开关回填 */
  var feedBox = $('#rhunt-feed');
  if (feedBox && document.activeElement !== feedBox && typeof d.feedBefore === 'boolean') {
    feedBox.checked = d.feedBefore;
  }

  var phase = d.phase || 'idle';
  badge.textContent = d.armed ? (RH_BADGE[phase] || phase) : (phase === 'won' ? '已完成' : '未开启');
  badge.className = 'rhunt-badge' + (d.armed ? (phase === 'hunting' ? ' busy' : (phase === 'won' ? ' won' : ' on')) : (phase === 'won' ? ' won' : ''));
  /* v1.188:状态行只留一句结论 —— 不武装时提示填目标,武装时报还差几场,别的都进卡片 */
  var line = d.note || '等待填写目标宝可梦';
  if (d.armed && d.aimK != null && d.aimGap != null && phase !== 'won') {
    line = '瞄准 k=' + roadComma(d.aimK) + ',还差 ' + roadComma(d.aimGap) + ' 场 · ' +
      ROAD_TYPE_SHORT[num(d.aimTier, 0) ? num(d.aimTier, 0) : 0];
    if (d.feedPlan === 'need') line += ' · 出发补果';
  }
  rhuntText('rhunt-status', line);

  /* v1.187:填好目标就显示一张「图鉴捕捉」同款宝可梦卡 */
  var cardBox = $('#rhunt-card');
  if (cardBox) {
    var html = rhuntCardHtml(d);
    if (html) {
      cardBox.hidden = false;
      if (cardBox._rhSig !== html) { cardBox._rhSig = html; cardBox.innerHTML = html; bindMonArt(cardBox); }
    } else {
      cardBox.hidden = true;
      if (cardBox._rhSig) { cardBox._rhSig = ''; cardBox.innerHTML = ''; }
    }
  }

  var loot = $('#rhunt-loot');
  if (loot) {
    var L = d.loot;
    if (L && L.id) {
      loot.hidden = false;
      var sub = [];
      if (L.level) sub.push('Lv.' + L.level);
      if (L.gender) sub.push(L.gender);
      if (L.nature) sub.push(L.nature);
      if (L.ability) sub.push(L.ability);
      loot.innerHTML = '<div>✨ 战利品:<b>' + escHtml(L.name) + '</b> #' + L.id +
        '(闪光)</div>' + (sub.length ? '<div class="rl-sub">' + escHtml(sub.join(' · ')) + '</div>' : '');
    } else loot.hidden = true;
  }
}

/* ---------------- v1.179:路闪辅助(自适应定位 + 提前暂停) ---------------- */
var RG_BADGE = { idle: '未开启', wait: '等待 k', ready: '快到点', firing: '切换中', fired: '已暂停', error: '出错' };
function renderRoadGear(state) {
  var badge = $('#rgear-badge');
  if (!badge) return;
  var g = state && state.roadGear;
  if (!g) {
    badge.textContent = '未连接';
    badge.className = 'rhunt-badge';
    rhuntText('rgear-status', isGameTab ? '正在读取...' : '打开游戏页面后可用');
    return;
  }
  var p = g.pause || {};
  var phase = p.phase || 'idle';
  badge.textContent = p.on ? (RG_BADGE[phase] || phase) : (phase === 'fired' ? '已暂停' : '未开启');
  badge.className = 'rhunt-badge' + (p.on
    ? (phase === 'firing' ? ' busy' : (phase === 'fired' ? ' won' : ' on'))
    : (phase === 'fired' ? ' won' : ''));
  var st = $('#rgear-status');
  if (st) {
    st.textContent = p.on
      ? ('提前 ' + num(p.lead, 30) + ' 场 · ' + (p.note || '等 k 接近'))
      : '到达提前场次时自动暂停,等你自己点闪光';
  }
  var hud = $('#rgear-hud');
  if (hud && document.activeElement !== hud && g.cfg && typeof g.cfg.hud === 'boolean') {
    hud.checked = g.cfg.hud;
  }
  var lead = $('#rgear-lead');
  if (lead && document.activeElement !== lead && g.cfg && p.lead != null &&
      String(lead.value) !== String(p.lead)) {
    lead.value = String(p.lead);
    if (lead.value !== String(p.lead)) lead.value = '30';
  }
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  });
}

/* ---------------- 传说追踪 ---------------- */
/* v1.143：多选取到的队列 + 排序方式。
 * pick = 勾选先后；asc / desc = 按图鉴号排。捕捉顺序永远取这里的返回值。 */
var LEG_ORD_MARK = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
function legSortMode() {
  var m = settings.legSort;
  return (m === 'asc' || m === 'desc') ? m : 'pick';
}
function legSortLabel(m) {
  return m === 'asc' ? '图鉴号↑' : (m === 'desc' ? '图鉴号↓' : '勾选顺序');
}
function legSelectedIds() {
  var valid = {}, out = [], seen = {};
  LEG_FALLBACK.forEach(function (p) { valid[p.id] = 1; });
  var raw = settings.legendaryIds;
  if (!Array.isArray(raw)) raw = [];
  raw.forEach(function (x) {
    var n = parseInt(x, 10);
    if (!valid[n] || seen[n]) return;
    seen[n] = 1;
    out.push(n);
  });
  if (!out.length && settings.legendaryId) {
    var old = parseInt(settings.legendaryId, 10);
    if (valid[old]) out.push(old);
  }
  return out;
}
function legQueueIds() {
  var ids = legSelectedIds().slice();
  var mode = legSortMode();
  if (mode === 'asc') ids.sort(function (a, b) { return a - b; });
  else if (mode === 'desc') ids.sort(function (a, b) { return b - a; });
  return ids;
}
function legPaintOrder(ids) {
  var line = $('#leg-order');
  if (!line) return;
  var names = {};
  LEG_FALLBACK.forEach(function (p) { names[p.id] = p.name; });
  var txt = (ids || []).length ? ('捕捉顺序：' + ids.map(function (id, i) {
    return (LEG_ORD_MARK[i] || ('(' + (i + 1) + ')')) + (names[id] || id);
  }).join(' → ')) : '';
  if (line.textContent !== txt) line.textContent = txt;
  if (line.hidden !== !txt) line.hidden = !txt;
}

var LEG_FALLBACK = [
  { id: 243, name: '雷公', types: ['electric'] },
  { id: 244, name: '炎帝', types: ['fire'] },
  { id: 245, name: '水君', types: ['water'] },
  { id: 380, name: '拉帝亚斯', types: ['dragon', 'psychic'] },
  { id: 381, name: '拉帝欧斯', types: ['dragon', 'psychic'] },
  { id: 481, name: '艾姆利多', types: ['psychic'] },
  { id: 641, name: '龙卷云', types: ['flying'] },
  { id: 642, name: '雷电云', types: ['electric', 'flying'] }
];

// 属性名牌：名字和颜色照游戏里的（游戏 TYPES 表 + 卡片上的 span.type）
var TYPE_ZH = {
  normal: '一般', fire: '火', water: '水', grass: '草', electric: '电', ice: '冰',
  fighting: '格斗', poison: '毒', ground: '地面', flying: '飞行', psychic: '超',
  bug: '虫', rock: '岩石', ghost: '幽灵', dragon: '龙', dark: '恶', steel: '钢', fairy: '妖'
};
var TYPE_COLOR = {
  normal: '#A8A77A', fire: '#EE8130', water: '#6390F0', grass: '#7AC74C',
  electric: '#F7D02C', ice: '#96D9D6', fighting: '#C22E28', poison: '#A33EA1',
  ground: '#E2BF65', flying: '#A98FF3', psychic: '#F95587', bug: '#A6B91A',
  rock: '#B6A136', ghost: '#735797', dragon: '#6F35FC', dark: '#705746',
  steel: '#B7B7CE', fairy: '#D685AD'
};

// 游戏里长这样：<span class="type" style="background:#EE8130">火</span>
function legTypeBadges(types) {
  var box = document.createElement('span');
  box.className = 'leg-types';
  (types || []).forEach(function (t) {
    var sp = document.createElement('span');
    sp.className = 'ty';
    sp.setAttribute('data-type', t);
    sp.style.background = TYPE_COLOR[t] || '#777';
    sp.textContent = TYPE_ZH[t] || t;
    sp.title = TYPE_ZH[t] || t;
    box.appendChild(sp);
  });
  return box;
}

function legClock(sec) {
  var s = Math.max(0, Math.round(Number(sec) || 0));
  var m = Math.floor(s / 60);
  return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
}

function legRowSmall(p) {
  if (p.got) return '已获得';
  if (p.locked) return '未解锁';
  var txt = p.where ? '第 ' + p.where + ' 章' : '野外';
  var left = p.until ? p.until - Date.now() : 0;
  if (left > 0 && left < 24 * 3600 * 1000) txt += ' · 剩 ' + legClock(left / 1000);
  return txt;
}

function legStatText(leg) {
  var s = (leg && leg.stats) || { win: 0, lose: 0 };
  var win = s.win || 0;
  var lose = s.lose || 0;
  return '挑战 ' + (win + lose) + ' 次 · 击败它 ' + win + ' 次 · 被击败 ' + lose + ' 次';
}

// 被击败次数 > 0 时单独加粗标红，别混在灰字里看不到
function legStatNode(leg) {
  var s = (leg && leg.stats) || { win: 0, lose: 0 };
  var win = Number(s.win) || 0;
  var lose = Number(s.lose) || 0;
  var frag = document.createDocumentFragment();
  frag.appendChild(document.createTextNode('挑战 ' + (win + lose) + ' 次 · 击败它 ' + win + ' 次 · '));
  var b = document.createElement('b');
  b.className = 'leg-lose' + (lose > 0 ? ' hot' : '');
  b.textContent = '被击败 ' + lose + ' 次';
  frag.appendChild(b);
  return frag;
}

function buildLegRow(p, checked, ord, cur) {
  var li = document.createElement('li');
  li.setAttribute('data-id', String(p.id || 0));
  if (checked) li.className += ' on';
  if (cur) li.className += ' cur';
  if (p.locked) li.className += ' locked';
  if (p.got) li.className += ' got';

  var label = document.createElement('label');
  var cbx = document.createElement('span');
  cbx.className = 'cbx';
  var box = document.createElement('input');
  box.type = 'checkbox';
  box.name = 'leg-pick';
  box.value = String(p.id);
  box.checked = !!checked;
  // 已捕获 / 还没解锁的：不给选（点了也没反应）
  if (p.got) box.disabled = true;     // 图鉴里已经有了，不用再追
  if (p.locked) box.disabled = true;  // 这个地区还没通关联盟，它根本不会出现
  var mark = document.createElement('b');
  mark.className = 'ord';
  mark.textContent = ord ? String(ord) : '';
  cbx.appendChild(box);
  cbx.appendChild(mark);

  var nameWrap = document.createElement('span');
  nameWrap.className = 'leg-name';

  /* 第一百一十一批：每只神兽名字前挂一枚游戏原生小立绘 */
  nameWrap.appendChild(monArtNode(p.id, false, 'mon-art-s'));
  var b = document.createElement('b');
  b.textContent = p.name;
  nameWrap.appendChild(b);
  if (p.types && p.types.length) nameWrap.appendChild(legTypeBadges(p.types));

  var small = document.createElement('small');
  small.textContent = legRowSmall(p);

  label.appendChild(cbx);
  label.appendChild(nameWrap);
  label.appendChild(small);
  li.appendChild(label);
  return li;
}

var legManual = { at: 0, text: '' };

var LEG_SHORT = {
  idle: '点「立即前往」开始追踪',
  running: '挑战中，它换章节就跟着换',
  fighting: '正在和它战斗，这轮打完再去追',
  done: '图鉴里已经有了',
  lost: '现在没在野外'
};
function legStatusShort(leg) {
  return (leg && LEG_SHORT[leg.status]) || (leg && leg.why) || '追踪中';
}

// 战绩只挂在「正在追的那只」名字后面，不挂在列表行里
/* 第二十二批：状态条和「正在追的那只」并成一块——#leg-cur 自己就是状态条，
 * 左边一枚状态标签（未启动 / 追踪中 / 读取中 / 未连接），右边是名字 + 属性 + 战绩 */
/* 第一百一十一批：「正在追的那只」也挂立绘；只在目标变了才换节点，
 * 免得面板每秒刷新都重新拉一次图。 */
var legCurArtId = -1;
function setLegCurArt(id) {
  var n = Number(id) || 0;
  if (n === legCurArtId) return;
  legCurArtId = n;
  var wrap = document.querySelector('#leg-cur .leg-cur-nm');
  if (!wrap) return;
  var old = wrap.querySelector('img.mon-art');
  if (old) old.parentNode.removeChild(old);
  if (!n) return;
  var img = monArtNode(n, false, 'mon-art-s');
  wrap.insertBefore(img, wrap.firstChild);
  bindMonArt(wrap);
}

function legChip(st, label) {
  var cur = $('#leg-cur');
  if (!cur) return;
  var s = st || 'off';
  if (cur.getAttribute('data-state') !== s) cur.setAttribute('data-state', s);
  var chip = cur.querySelector('.rst');
  if (chip && chip.textContent !== label) chip.textContent = label;
}

function renderLeg(state) {
  var ul = $('#leg-list');
  if (!ul) return;
  var leg = (state && state.leg) || null;
  // 「选中」≠「在追」：只有点过「立即前往」才算真的在追
  var armed = !!(leg && leg.armed);
  var legStopBtn = $('#leg-stop');
  if (legStopBtn) legStopBtn.disabled = !armed;
  var picks = leg && leg.picks && leg.picks.length ? leg.picks : LEG_FALLBACK;
  var target = Number(settings.legendaryId) || Number(leg && leg.target) || 0;
  /* v1.143：多选队列与排序。列表按排序方式画，序号写进勾选框，
   * 上面再用一行纯文字写清「捕捉顺序」，样式丢了也看得懂。 */
  var mode = legSortMode();
  var queue = legQueueIds();
  var ordMap = {}, sel = {};
  queue.forEach(function (id, i) { ordMap[id] = i + 1; sel[id] = 1; });
  legPaintOrder(queue);
  var sortBtn = $('#leg-sort');
  if (sortBtn) {
    var label = '排序：' + legSortLabel(mode);
    if (sortBtn.textContent !== label) sortBtn.textContent = label;
  }
  if (ul.getAttribute('data-locked') !== (armed ? '1' : '0')) {
    ul.setAttribute('data-locked', armed ? '1' : '0');
  }
  if (mode !== 'pick') {
    picks = picks.slice().sort(function (a, b) {
      return mode === 'asc' ? (a.id - b.id) : (b.id - a.id);
    });
  }

  // 正在追的那只，单独放一条显眼的
  var cur = $('#leg-cur');
  var curName = $('#leg-cur-name');
  var curSub = $('#leg-cur-sub');
  var pick = null;
  for (var i = 0; i < picks.length; i++) {
    if (picks[i].id === target) { pick = picks[i]; break; }
  }

  /* 第二十二批：原来上面还有一条 .run，说的就是这里「正在追的那只 + 一句进度」，
   * 两块重复，已并成一块（状态标签 + 名字 + 属性 + 战绩 + 进度） */
  if (!isGameTab) {
    legChip('err', '未连接');
    setBrief('#brief-leg', '未连接', 'err');
  } else if (!leg) {
    legChip('wait', '读取中');
    setBrief('#brief-leg', '读取中', 'wait');
  } else if (armed && pick) {
    legChip('on', '追踪中');
    setBrief('#brief-leg', '运行中 · ' + pick.name, 'on');
  } else {
    legChip('off', '未启动');
    setBrief('#brief-leg', '未启动', 'off');
  }

  if (cur && curName && curSub) {
    if (target && pick && armed) {
      cur.classList.add('on');
      // 名字后面直接跟「这一只自己」的挑战记录
      curName.textContent = pick.name;
      setLegCurArt(pick.id);
      var tyEl = $('#leg-cur-types');
      if (!tyEl) {
        tyEl = document.createElement('span');
        tyEl.id = 'leg-cur-types';
        curName.parentNode.insertBefore(tyEl, curName.nextSibling);
      }
      tyEl.textContent = '';
      tyEl.appendChild(legTypeBadges(pick.types));
      var statEl = $('#leg-cur-stat');
      if (!statEl) {
        statEl = document.createElement('span');
        statEl.id = 'leg-cur-stat';
        statEl.className = 'leg-cur-stat';
        var nmRow = cur.querySelector('.leg-cur-nm') || curName;
        nmRow.parentNode.insertBefore(statEl, nmRow.nextSibling);
      }
      statEl.textContent = '';
      statEl.appendChild(document.createTextNode('（'));
      statEl.appendChild(legStatNode(leg));
      statEl.appendChild(document.createTextNode('）'));
      if (legManual.at && Date.now() - legManual.at < 6000) curSub.textContent = legManual.text;
      else if (!isGameTab) curSub.textContent = '打开游戏页面后可用';
      else if (!leg) curSub.textContent = '正在读取…';
      else {
        curSub.textContent = legStatusShort(leg);
      }
    } else {
      cur.classList.remove('on');
      /* 第二十四批：不写「没在追」——左边标签已经说了未启动，这里只留名字位空着（CSS 收起整行） */
      curName.textContent = '';
      setLegCurArt(0);
      var tyOff = $('#leg-cur-types');
      if (tyOff) tyOff.textContent = '';
      var statOff = $('#leg-cur-stat');
      if (statOff) statOff.textContent = '';
      curSub.textContent = !isGameTab
        ? '打开游戏页面后可用'
        : (target && pick ? ('已选好 ' + pick.name + '，点「立即前往」开始追踪') : '在下面勾选后点「立即前往」');
    }
  }

  var sig = JSON.stringify([target, mode, queue, picks.map(function (p) {
    return [p.id, p.locked, p.got, p.where, p.regionLabel, (p.types || []).join('+')];
  })]);
  if (ul.getAttribute('data-sig') !== sig) {
    ul.setAttribute('data-sig', sig);
    ul.textContent = '';
    var lastRegion = null;
    picks.forEach(function (p) {
      var reg = p.regionLabel || '';
      if (mode === 'pick' && reg && reg !== lastRegion) {
        lastRegion = reg;
        var head = document.createElement('li');
        head.className = 'leg-grp';
        head.textContent = reg;
        ul.appendChild(head);
      }
      ul.appendChild(buildLegRow(p, !!sel[p.id], ordMap[p.id] || 0, target === p.id));
    });
    bindMonArt(ul);
    return;
  }
  // 运行中列表锁住，只同步状态类名，不让勾选框被状态刷新改回去
  Array.prototype.forEach.call(ul.querySelectorAll('li[data-id]'), function (li) {
    var id = Number(li.getAttribute('data-id'));
    li.className = (sel[id] ? 'on ' : '') + (id === target ? 'cur' : '') +
      (li.classList.contains('locked') ? ' locked' : '') + (li.classList.contains('got') ? ' got' : '');
  });

  // 文字每小时每分都在变，就地更新，不重建整张表
  picks.forEach(function (p) {
    var li = ul.querySelector('li[data-id="' + p.id + '"]');
    if (!li) return;
    var small = li.querySelector('small');
    if (small) small.textContent = legRowSmall(p);
  });
}

function renderEmptyState(reason) {
  pageReady = false;
  $('#conn').textContent = '—';
  $('#spoof').textContent = '—';
  $('#hid').textContent = '—';
  $('#ws').textContent = '—';
  $('#cnt').textContent = '—';
  $('#up').textContent = '—';
  var cs = $('#stat-conn');
  if (cs) cs.setAttribute('data-state', 'off');
  var ss = $('#stat-spoof');
  if (ss) ss.setAttribute('data-state', 'off');
  renderProbe(null);
  logSig = '';
  renderLog([]);
  renderFeed([], settings.feedItems);
  renderUg(null);
  renderRoad(null);
  renderRoadHunt(null);
  renderRoadGear(null);
  /* v1.180:今日团体战 / 晶洞序列预测以前没在这条「空状态」清一遍,
   * 于是读不到状态时它们会**一直停在 popup.html 里的静态占位**
   * (「正在从游戏实时读取今日团体战数据...」/「还没读到存档」),
   * 玩家看着就像「这两个功能坏了」,而且刷多少次都不变。现在一起走空态。 */
  try { renderRaidDaily(null); } catch (eRd) { /* ignore */ }
  try { if (window.PCG_UNDER_UI) window.PCG_UNDER_UI.reset('打开游戏页后自动读取'); }
  catch (eUg) { /* ignore */ }
  renderLeg(null);
  renderDex(null);
  renderSpecial(null);
  renderNursery(null);
  renderMarket(null);
  renderFarmPanels({});
  if (window.PCG_UNDER_UI) window.PCG_UNDER_UI.reset(isGameTab ? '等待读取游戏状态' : '请打开游戏页');
  /* 第二十批：没有游戏页时，所有功能卡片统一显示「未连接」
   * 第二十二批：传说追踪 / 宝可梦收藏 / 保留重复 各自处理——前两个的状态条已经并进卡片本身，
   * 保留重复是一次性操作，只留一句「手动操作」，没有运行状态可言 */
  ['#brief-core', '#brief-auto', '#brief-feed', '#brief-farm', '#brief-raid']
    .forEach(function (s) { setBrief(s, '未连接', 'err'); });
  ['#farm-phase', '#raid-phase']
    .forEach(function (s) { runLine(s, 'err', null, '打开游戏页面后可用'); });
  setBrief('#brief-keepdup', kdSum || '手动操作', 'idle');
  $('#reconnect').disabled = true;
  $('#reload').disabled = !isGameTab;
  if (reason === 'not-game') {
    setPill('未在游戏中', 'warn');
    setReloadAsk(false);
    fixBanner(false);
    /* 第八十九批：全屏面板是个独立标签页，找不到游戏页时要说清「先打开游戏页再回来」，
     * 不然玩家会以为插件坏了 */
    setHint(TAB_MODE
      ? '没找到 Poke\'Catch 的游戏标签页。先在浏览器里打开游戏页面，再回到这个面板（它会自己接上）。'
      : '当前标签页不是 Poke\'Catch。打开游戏页面后再点开插件。');
  } else if (reason === 'no-hook') {
    setPill('状态未读到', 'warn');
    setReloadAsk(pageStale);
    fixBanner(pageStale, STALE_NOTE);
  } else {
    setPill('未运行', 'warn');
    setReloadAsk(false);
    fixBanner(false);
    setHint('');
  }
}

/* v1.181:一键修复横幅的显隐与文案 */
function fixBanner(show, text) {
  var bar = $('#fix-banner'), t = $('#fix-banner-text');
  if (!bar) return;
  if (t && typeof text === 'string' && text) t.textContent = text;
  bar.hidden = !show;
}

function applySettingsToUI(settings) {
  Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
    var box = document.querySelector('input[data-key="' + key + '"]');
    if (!box) return;
    var on = !!settings[key];
    if (box.checked !== on) box.checked = on;
  });
  /* v1.146：更新源已内置（见 background.js 的 UPD_FEED_URL），不再有地址输入框；
   * updateFeedUrl 这个键还留在配置里做兼容，但面板不再读它、也不再写它。 */
  var updAuto = document.getElementById('upd-auto');
  if (updAuto) updAuto.checked = settings.updateAutoCheck !== false;
  var fm = farmModeOf(settings.farmMode);
  document.querySelectorAll('input[name="farmMode"]').forEach(function (r) {
    var on = (r.value === fm);
    if (r.checked !== on) r.checked = on;
  });
  /* v1.69：闪光战斗守卫的状态摘要（路闪监测面板已删，独立成精简面板） */
  setBrief('#brief-shinyguard', settings.shinyGuardOn === false ? '已关闭' : '已开启',
    settings.shinyGuardOn === false ? 'idle' : 'on');
}

/* 第五十九批：联盟刷钱模式归一化 —— 跟 content.js 的 farmModeOf 同一套规则，
 *   uncleared（默认）：打完 4 天王就切走重开，永远不打冠军（1.8 倍赏金一直在）
 *   top3            ：打完第 3 位就切走重开
 *   cleared         ：连冠军一起打完再重开
 *   v1.87 giant     ：巨人洞窟（合众第 84 章 / 内部章号 83）—— 24 场训练家 +
 *                     道馆，按游戏赏金公式算该章最高效率/最高期望，打完重新挑战 */
function farmModeOf(v) {
  return (v === 'cleared' || v === 'top3' || v === 'giant') ? v : 'uncleared';
}

function readSettingsFromUI() {
  var out = Object.assign({}, settings);
  Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
    var box = document.querySelector('input[data-key="' + key + '"]');
    if (box) out[key] = box.checked;
  });
  out.feedItems = Object.assign({}, settings.feedItems || {});
  /* 第六十七批：定点循环正在跑的时候，「刷新页面后自动继续」一定是开的
   * （页面侧 start() 已经写过 true），别拿弹窗打开那一刻的旧值把它写回去 ——
   * 写回 false 会让页面把任务当成「开关被关掉」而当场停。
   * 第六十九批：目标只剩「定点循环」一档，老存档里的 rotom / berry / griseous / egg
   * 一律归到「定点循环」。 */
  if (lastOrb && lastOrb.armed) out.orbOn = true;
  out.orbMode = 'point';
  var picked = document.querySelector('input[name="farmMode"]:checked');
  if (picked) out.farmMode = farmModeOf(picked.value);
  return out;
}

/* ---------------- 自动喂食列表 ---------------- */
var feedSig = '';

// 效果取自游戏 BUFF_BERRIES（family / mult），全部持续 1 小时
var FEED_EFFECT = {
  'razz-berry': '捕获概率 ×1.25',
  'golden-razz-berry': '捕获概率 ×1.5',
  'nanab-berry': '稀有宝可梦出现率 ×2',
  'enigma-berry': '从未捕获过的宝可梦出现率 ×3',
  'pinap-berry': '战斗经验 ×1.25',
  'lansat-berry': '获得金钱 ×1.25',
  'starf-berry': '异色（闪光）概率 ×2'
};

function feedTip(f) {
  var name = f.name || f.key;
  var eff = FEED_EFFECT[f.key];
  if (!eff) return name;
  var s = name + '：' + eff + '，持续 1 小时';
  if (f.key === 'razz-berry' || f.key === 'golden-razz-berry') {
    s += '\n两种捕获果属于同一类效果，同时只会保留更高的那个。';
  } else if (f.key === 'starf-berry') {
    s += '\n异色果比较稀有，建议留到刷异色的时候再开。';
  }
  return s;
}

function buildFeedRow(f) {
  var li = document.createElement('li');
  li.setAttribute('data-k', f.key);
  li.setAttribute('aria-label', feedTip(f));
  // 悬停显示效果：用插件自己的浮层，不走浏览器原生 tooltip
  li.addEventListener('pointerenter', function () { showFeedTip(f, li); });
  li.addEventListener('pointerleave', hideFeedTip);

  var img = document.createElement('img');
  img.className = 'fi-ico';
  img.alt = '';
  if (f.icon) img.src = f.icon;

  var txt = document.createElement('div');
  txt.className = 'fi-txt';
  var name = document.createElement('b');
  name.textContent = f.name || f.key;
  var meta = document.createElement('small');
  meta.textContent = feedMeta(f);
  txt.appendChild(name);
  txt.appendChild(meta);

  var label = document.createElement('label');
  label.className = 'mini';
  var box = document.createElement('input');
  box.type = 'checkbox';
  box.setAttribute('data-feed-key', f.key);
  box.checked = !!(settings.feedItems && settings.feedItems[f.key]);
  box.addEventListener('change', function () {
    settings.feedItems = Object.assign({}, settings.feedItems || {});
    if (box.checked) settings.feedItems[f.key] = true;
    else delete settings.feedItems[f.key];
    lastUserEdit = Date.now();
    saveAndPush();
  });
  var track = document.createElement('span');
  track.className = 'track';
  label.appendChild(box);
  label.appendChild(track);

  li.appendChild(img);
  li.appendChild(txt);
  li.appendChild(label);
  return li;
}

function feedMeta(f) {
  var s = '×' + (f.qty || 0);
  if (f.left) s += ' · 剩 ' + f.left;
  else if (f.active) s += ' · 生效中';
  return s;
}

/* ---------------- 果实效果浮层 ---------------- */
function showFeedTip(f, anchor) {
  var tip = $('#feed-tip');
  if (!tip || !anchor) return;
  tip.textContent = feedTip(f);
  tip.hidden = false;

  var r = anchor.getBoundingClientRect();
  var w = tip.offsetWidth;
  var h = tip.offsetHeight;
  var vw = window.innerWidth;
  var vh = window.innerHeight;

  var left = Math.round(r.left + r.width / 2 - w / 2);
  left = Math.max(8, Math.min(left, vw - w - 8));

  var top = Math.round(r.top - h - 8);
  if (top < 8) top = Math.round(r.bottom + 8);
  if (top + h > vh - 8) top = Math.max(8, vh - h - 8);

  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

function hideFeedTip() {
  var tip = $('#feed-tip');
  if (tip) tip.hidden = true;
}

function renderFeed(list, enabled) {
  var ul = $('#feed-list');
  if (!ul) return;
  list = list || [];
  enabled = enabled || (settings.feedItems || {});

  var sig = (isGameTab ? '1' : '0') + '|' + list.map(function (f) { return f.key; }).join(',');
  if (sig !== feedSig) {
    feedSig = sig;
    ul.textContent = '';
    hideFeedTip();
    if (!list.length) {
      var li = document.createElement('li');
      li.className = 'empty';
      li.textContent = isGameTab
        ? (pageReady ? '背包里暂时没有可喂的果实（去草丛摘点）' : '正在读取背包…')
        : '打开游戏页面后，在这里勾选要自动喂的果实';
      ul.appendChild(li);
      return;
    }
    list.forEach(function (f) { ul.appendChild(buildFeedRow(f)); });
  }

  list.forEach(function (f) {
    var row = ul.querySelector('li[data-k="' + f.key + '"]');
    if (!row) return;
    var meta = row.querySelector('small');
    if (meta) meta.textContent = feedMeta(f);
    var box = row.querySelector('input[data-feed-key]');
    if (box && document.activeElement !== box) box.checked = !!enabled[f.key];
  });
}

/* ---------------- 联盟刷钱（原「刷钱」，第二十三批改名并限定本地区） ---------------- */
var farmMsg = null;

function fmtMoney(n) {
  var v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function renderFarm(farm) {
  var st = farm || {};
  var mode = farmModeOf(st.mode);
  document.querySelectorAll('input[name="farmMode"]').forEach(function (r) {
    r.checked = (r.value === mode);
  });

  var on = !!st.on;
  var ready = st.ready !== false;
  var sum = $('#farm-sum');
  var list = $('#farm-stat');
  var startBtn = $('#farm-now');
  var stopBtn = $('#farm-stop');
  if (startBtn) startBtn.disabled = on || !ready;
  if (stopBtn) stopBtn.disabled = !on;

  /* 第二十二批：原来另有一条 #farm-note 在说同一件事（没在刷 / 为什么不能刷），
   * 已经删掉，内容全部收进这条运行状态栏；手动点按钮的回执用「提示」标签临时占用 */
  var manual = (farmMsg && Date.now() - farmMsg.at < 6000) ? farmMsg.text : '';
  if (!isGameTab) {
    runLine('#farm-phase', 'err', null, '打开游戏页面后可用');
  } else if (manual) {
    runLine('#farm-phase', 'wait', '提示', manual);
  } else if (st.phase === 'lock' || (!on && !ready)) {
    runLine('#farm-phase', 'wait', null, '⚠ ' + (st.phase === 'lock'
      ? (st.why || '现在还不能刷') : (st.lockWhy || '现在还不能刷')));
  } else if (on) {
    runLine('#farm-phase', 'on', null,
      (st.label ? st.label + ' · ' : '') + (st.why || '待命'));
  } else {
    runLine('#farm-phase', 'off', null, '点「开始联盟刷钱」就行');
  }
  setBrief('#brief-farm', on ? ('运行中 · 本轮 +' + fmtMoney(st.run)) : '未启动', on ? 'on' : 'off');
  if (sum) {
    sum.textContent = (on || st.runs)
      ? ('本轮 +' + fmtMoney(st.run) + ' · 共 ' + (st.runs || 0) + ' 轮 ' + fmtMoney(st.total) + ' · 平均 ' + fmtMoney(st.avg) + '/轮')
      : '收益：—';
  }
  if (list) {
    var rows = [];
    /* v1.87 巨人洞窟：理论期望（开局可见，游戏赏金公式算的该章最高值）+ 实测最高（越刷越准） */
    if (mode === 'giant') {
      var th = st.theory || null;
      var thTxt = th
        ? (fmtMoney(th.mid) + '/轮（' + fmtMoney(th.low) + '–' + fmtMoney(th.high) + '）')
        : '—';
      rows.push(['理论最高期望', thTxt]);
      rows.push(['理论依据', '24 场训练家 · Lv.90–99 · 30×等级×0.9(不打关底 BOSS)']);
      if (st.bestRun) rows.push(['实测最高/轮', fmtMoney(st.bestRun)]);
      if (st.bestRate) rows.push(['实测最高效率', fmtMoney(st.bestRate) + '/时']);
    }
    /* 第二十三批：联盟刷钱只在本地区里循环，面板上交代清楚当前地区 */
    if (st.regionZh && mode !== 'giant') rows.push(['所在地区', st.regionZh + '（本地区切章）']);
    if (st.roamSkip) rows.push(['跳过神兽章', st.roamSkip + ' 章']);
    if (st.perHour) rows.push(['每小时', fmtMoney(st.perHour)]);
    if (st.runs) rows.push(['上一轮', fmtMoney(st.lastRun) + (st.lastMs ? ' · ' + fmtDuration(st.lastMs) : '')]);
    if (st.fights) rows.push(['本章训练家', st.fights + ' 场']);
    if (st.elapsed) rows.push(['已跑', fmtDuration(st.elapsed)]);
    if (!rows.length) rows.push(['还没开始', '—']);
    list.innerHTML = rows.map(function (r) {
      return '<li><span>' + r[0] + '</span><b>' + r[1] + '</b></li>';
    }).join('');
  }
}

/* ---------------- 第二批：图鉴捕捉面板 ---------------- */
var dexSig = '';
var dexMsg = { at: 0, text: '' };
var spMsg = { at: 0, text: '' };          // v1.156：特殊捕捉自己的提示，别跟图鉴捕捉串
/* v1.156：图鉴卡自己的模式 / 目标。刷洛托姆拆走后，引擎的 mode 可能是 'rotom'，
 * 这时不能用它去回填图鉴卡的单选框，否则玩家选的「指定捕捉」会被悄悄改掉。 */
var dexUiMode = 'missing';
var dexUiTarget = '';
/* v1.156：地区选择的真相。原来是个下拉，现在跟「地区缺口」合并成一组可点卡片。 */
var dexRegion = 'all';
var GUI = window.PCG_GAME_UI || null;   // 游戏原生小图标 / 配色
var dexCatFilter = '';                  // 当前点亮的分类（空 = 全部）
/* 第一百二十批：洛托姆按「点击顺序」勾选 —— rotomPick 数组本身就是顺序，
 * 界面上给勾选项显示 1、2、3… 序号；取消勾选后后面的自动前移。 */
var rotomClickOrder = [];
function rotomOrderFrom(cfg) {
  var arr = (cfg && Array.isArray(cfg.rotomPick)) ? cfg.rotomPick.slice() : [];
  return arr.filter(function (n, i) {
    return typeof n === 'number' && n >= 0 && n <= 5 && arr.indexOf(n) === i;
  });
}
function rotomSeqOf(i) {
  /* 第一百二十一批：序号显示在「勾选框里」，不再跟在名字后面。
   * 返回纯数字（未入队返回 0），由调用方写进 .rt-chk-box 的 data-seq。 */
  var k = rotomClickOrder.indexOf(Number(i));
  return k < 0 ? 0 : (k + 1);
}
/* 闪光标记用游戏自己的 sparkle.svg，别再自造 ✦ */
function shinyIco() {
  return GUI && typeof GUI.icon === 'function'
    ? '<img class="ns-sh-ico" alt="" src="' + GUI.icon('sparkle') + '">'
    : '✦ ';
}

/* ---------------- 第一百一十一批：清单里的宝可梦小立绘 ----------------
 * 所有「带宝可梦名字」的清单统一挂一枚游戏原生立绘，取自线上 CDN 的
 *   assets/pokemon/art/still/<id>.png          普通
 *   assets/pokemon/art/shiny/still/<id>.png    闪光
 * 61×57 的透明 PNG、单张 1~3KB，缩到 18px 内联显示，不改行高、不撑高卡片。
 * 洛托姆形态（47901~47905）、传说神兽这些特殊编号游戏里也都有对应立绘。
 * 加载失败先退回同 id 的小 sprite（assets/pokemon/<id>.png），再失败就换另一个域名
 * 再试一遍，最后才就地隐藏，不会出现破图占位把排版挤歪。MV3 不允许内联 onerror，
 * 统一由 bindMonArt() 绑。
 * v1.112：官方换了新域名 https://pokecatch-online.app/ —— 立绘优先走新域名，
 * 旧的 pages.dev 留在兜底链里（两个域名都实测能取到同一张图）。 */
var MON_ART_HOSTS = [
  (CFG && CFG.GAME_PATTERNS && CFG.GAME_PATTERNS[0])
    ? String(CFG.GAME_PATTERNS[0]).replace(/\/\*$/, '')
    : 'https://pokecatch-online.app',
  'https://pokecatch-online.pages.dev'
];
var MON_ART = MON_ART_HOSTS[0] + '/assets/pokemon/art/';
/* 一张立绘按「主域名大图 → 主域名 sprite → 备用域名大图 → 备用域名 sprite」四步试，
 * 顺序和 bindMonArt() 里的 data-fb 计数一一对应。 */
function monArtUrls(id, shiny) {
  var n = Number(id) || 0;
  if (!n) return [];
  var out = [];
  for (var i = 0; i < MON_ART_HOSTS.length; i++) {
    out.push(MON_ART_HOSTS[i] + '/assets/pokemon/art/' + (shiny ? 'shiny/still/' : 'still/') + n + '.png');
    out.push(MON_ART_HOSTS[i] + '/assets/pokemon/' + (shiny ? 'shiny/' : '') + n + '.png');
  }
  return out;
}
function monArtUrl(id, shiny) {
  var list = monArtUrls(id, shiny);
  return list.length ? list[0] : '';
}
function monArtHtml(id, shiny, cls) {
  var n = Number(id) || 0;
  if (!n) return '';
  return '<img class="mon-art' + (cls ? ' ' + cls : '') + '" src="' + monArtUrl(n, shiny) +
    '" data-id="' + n + '" data-shiny="' + (shiny ? '1' : '0') + '" alt="">';
}
function monArtNode(id, shiny, cls) {
  var n = Number(id) || 0;
  var img = document.createElement('img');
  img.className = 'mon-art' + (cls ? ' ' + cls : '');
  img.alt = '';
  img.src = monArtUrl(n, shiny);
  img.setAttribute('data-id', String(n));
  img.setAttribute('data-shiny', shiny ? '1' : '0');
  return img;
}
function bindMonArt(box) {
  if (!box || !box.querySelectorAll) return;
  var imgs = box.querySelectorAll('img.mon-art[data-id]');
  for (var i = 0; i < imgs.length; i++) {
    (function (img) {
      if (img.getAttribute('data-bound') === '1') return;
      img.setAttribute('data-bound', '1');
      img.addEventListener('error', function () {
        var id = img.getAttribute('data-id');
        var shiny = img.getAttribute('data-shiny') === '1';
        var list = monArtUrls(id, shiny);
        /* data-fb = 已经试到第几个；0 是初始 src（list[0]） */
        var step = (Number(img.getAttribute('data-fb')) || 0) + 1;
        if (!list.length || step >= list.length) { img.style.visibility = 'hidden'; return; }
        img.setAttribute('data-fb', String(step));
        img.src = list[step];
      });
    })(imgs[i]);
  }
}
var dexCatInit = false;
var lastDexState = null;

function dexCfgFromUI() {
  var picked = document.querySelector('input[name="dexMode"]:checked');
  var target = $('#dex-target');
  /* v1.156：图鉴卡只剩两种模式（一键补全 / 指定捕捉），刷洛托姆已拆到「特殊捕捉」。 */
  var dm = picked ? String(picked.value || '') : '';
  if (dm !== 'target') dm = 'missing';
  dexUiMode = dm;
  dexUiTarget = String((target && target.value) || '').trim().slice(0, 60);
  /* 第一百二十批：按「点击顺序」而不是 DOM 顺序收集 —— DOM 是形态编号顺序，
   * 点选顺序存在 rotomClickOrder 里（勾上 push、取消 splice）。
   * v1.156：清单已挪到 #sp-rotom-list；这里仍然带上 rotomPick，
   * 免得图鉴卡推配置时把特殊捕捉那边勾好的形态顺序冲掉。 */
  var rotomPick = rotomClickOrder.slice();
  if (!rotomPick.length) {
    document.querySelectorAll('#sp-rotom-list input[data-rotom], #sp-once-list input[data-rotom]').forEach(function (el) {
      if (el.checked && !el.disabled) rotomPick.push(Number(el.getAttribute('data-rotom')));
    });
  }
  /* v1.156：地区选择 — all = 全部地区（旧行为），其余是 dex-data 的 regions 键。 */
  var rg = dexRegion || 'all';
  /* 第二十一批：速度 / 进度检查 / 单只超时 / 无进展重刷这四项参数已从界面移除，
   * 改由图鉴模块自己的默认值决定，这里不再传，免得覆盖页面已有的配置。 */
  return {
    mode: dm,
    region: rg,
    rotomPick: rotomPick,
    target: dexUiTarget,
    condFirst: !!($('#dex-cond-first') || {}).checked,
    /* v1.140:三个开关已删,逻辑并入「指定捕捉闪光宝可梦」。
     * v1.173:等待条件解除重新回到界面,图鉴捕捉与特殊捕捉各管各的 ——
     * 这里只读图鉴那颗开关,特殊捕捉走 specialCfg() 里的 spWaitCond。 */
    dexWaitCond: !!($('#dex-wait-cond') || {}).checked,
    /* 第五十五批:等轮换 / 进化路径 / 自动关单一确认弹窗三项默认开启且隐藏,
     * 这里直接钉成 true,不读已经删掉的控件;dex-hunter.js 的 sanitize() 同样钉死。 */
    waitWeather: true,
    showEvo: true,
    autoPop: true,
    untilShiny: true
  };
}

function dexSyncCfgUI(cfg, mode, target) {
  var c = cfg || {};
  function setVal(id, v) {
    var el = $(id);
    if (el && document.activeElement !== el && String(el.value) !== String(v)) el.value = v;
  }
  function setChk(id, v) {
    var el = $(id);
    if (el && el.checked !== !!v) el.checked = !!v;
  }
  /* v1.156：引擎在 rotom 模式（= 特殊捕捉在跑）时，图鉴卡保持玩家自己的选择。 */
  var m = (mode === 'target') ? 'target' : 'missing';
  if (mode === 'rotom') { m = dexUiMode; target = dexUiTarget; }
  document.querySelectorAll('input[name="dexMode"]').forEach(function (r) {
    if (r.checked !== (r.value === m)) r.checked = (r.value === m);
  });
  /* v1.156：洛托姆勾选按配置回填到「特殊捕捉」卡片（没渲染过就先不管，渲染时会带 picked）
   * v1.158：已触发 / 已收录的目标是 disabled 的旧勾选项 —— 配置里留着它们，
   * 每次 state 回执都会被这里重新勾上（渲染本身已经跳过 done），玩家看上去
   * 「已抓到却还默认勾选、又取消不了」。这里按 state 的 owned 标记过滤掉，
   * 点击顺序与复选框都不再吃这些失效下标。 */
  if (Array.isArray(c.rotomPick)) {
    var donePick = {};
    ((lastDexState && lastDexState.rotom) || []).forEach(function (r) {
      if (r && (r.owned || r.onceDone || r.caught)) donePick[r.i] = 1;
    });
    rotomClickOrder = rotomOrderFrom(c).filter(function (i) { return !donePick[i]; });
    document.querySelectorAll('#sp-rotom-list input[data-rotom], #sp-once-list input[data-rotom]').forEach(function (el) {
      var i2 = Number(el.getAttribute('data-rotom'));
      var on = !donePick[i2] && c.rotomPick.indexOf(i2) >= 0;
      if (el.checked !== on) el.checked = on;
    });
  }
  setVal('#dex-target', target || '');
  dexRegion = c.region || 'all';
  setChk('#dex-cond-first', c.condFirst !== false);
  /* v1.173:等待条件解除两侧各有一颗开关,按各自的键回填。 */
  setChk('#dex-wait-cond', !!c.dexWaitCond);
  setChk('#sp-wait-cond', !!c.spWaitCond);
  /* v1.140：等待 / 刷到闪光 / 自动喂果已无控件，值由配置层按模式钉死。 */
}

async function pushDexCfg() {
  var cfg = dexCfgFromUI();
  if (isGameTab) await sendToTab({ type: MSG.DEX_CONFIG || 'pcg-dex-config', cfg: cfg });
  return cfg;
}

/* 第三十八批：图鉴捕捉两个模式互斥的视觉状态。
 *   没选中的那块整块压灰（还能点，点一下就切过去，所以永远不会两边同时跑）；
 *   功能跑起来之后不许换模式——半路换模式只会让主循环按新模式去跑旧目标，
 *   看起来就像「同时追两只、一直切图重进」，必须先停止再换。
 * 第四十八批：跑起来之后只锁「没选中的那块」（压灰 + 不可点），
 *   **选中的那块保持原样**——以前两块一起压灰到 .34，用户看到自己选的模式
 *   变灰了，会以为选错了 / 功能没开。现在选中的那块只加 .run 标记（可点判定交给 disabled）。 */
function dexModePaint(running) {
  var pane = $('#pane-dex');
  if (!pane) return;
  var picked = pane.querySelector('input[name="dexMode"]:checked');
  var dmv = picked ? String(picked.value || '') : '';
  var mode = (dmv === 'target') ? 'target' : 'missing';
  var picks = pane.querySelectorAll('.farm-pick');
  for (var i = 0; i < picks.length; i++) {
    var lab = picks[i];
    var inp = lab.querySelector('input');
    var mine = lab.getAttribute('data-mode') ||
      ((inp && inp.value === 'target') ? inp.value : 'missing');
    var on = mine === mode;
    if (inp) {
      if (inp.disabled !== !!running) inp.disabled = !!running;
      /* 锁住的时候连「非选中」那块也别再吃 hover，看着就是不可选 */
      inp.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    lab.classList.toggle('dim', !on);
    lab.classList.toggle('lock', !!running && !on);
    lab.classList.toggle('run', !!running && on);
  }
  var row = $('#dex-target-row');
  var tin = $('#dex-target');
  var find = $('#dex-find');
  var res = $('#dex-resolve');
  /* 第七十二批：输入框只在「指定捕捉闪光宝可梦」时露出来 —— 它现在紧跟模式卡，
   * 选别的模式就该收起来，别占着地方把下面的清单推远。 */
  if (row) {
    row.classList.toggle('off', mode !== 'target');
    row.hidden = mode !== 'target';
  }
  if (res) res.hidden = mode !== 'target';
  if (tin) tin.disabled = !!running;
  if (find) find.disabled = !!running;
  /* v1.156：地区卡片跑起来也不许点（换地区 = 换目标，必须停下来再换）。 */
  var gapBox = $('#dx-gaps');
  if (gapBox) gapBox.classList.toggle('locked', !!running);
}


function dxCardHtml(c) {
  var why = (c.reasons || []).slice(0, 5).map(function (t) {
    var hi = /缺少|未开放|等待|未拥有|没有野外|超时|未知|还没/.test(t);
    return '<li' + (hi ? ' class="hi"' : '') + '>' + nsEsc(t) + '</li>';
  }).join('');
  var meta = GUI && GUI.status ? GUI.status(c.status) : null;
  var badge = meta
    ? '<span class="dx-badge" style="--dxc:' + meta.color + '">' +
        '<img class="dx-ico" src="' + GUI.icon(meta.asset) + '" alt="">' +
        nsEsc(meta.zh) + '</span>'
    : '<span class="dx-badge">' + nsEsc(c.statusLabel || '') + '</span>';
  var wx = c.weatherIcon ? '<span class="dx-wx">' + nsEsc(c.weatherIcon) + '</span>' : '';
  /* v1.174:季节限定(球菇这类)在路径行前面挂一个季节图标 —— 位置和出没率同一行,
   * 玩家扫一眼就知道「这只在等秋天」。 */
  if (c.status === 'season' && c.seasonNeed && c.seasonNeed.length) {
    var sIc = (window.PCG_GAME_UI && window.PCG_GAME_UI.season)
      ? (window.PCG_GAME_UI.season(String(c.seasonNeed[0]).replace(/^[^ ]+ /, '')) || null) : null;
    wx = '<span class="dx-wx">' + (sIc && sIc.icon ? sIc.icon : '🍂') + '</span>' + wx;
  }
  return '<li class="dx-card st-' + nsEsc(c.status || 'special') + '" style="--dxc:' +
      (meta ? meta.color : 'var(--line)') + '">' +
    '<div class="dx-head">' +
      '<span class="dx-name">' + monArtHtml(c.id, false) + nsEsc(c.name || ('#' + c.id)) +
        ' <small>#' + (c.id || 0) + ' · ' + nsEsc(c.regionLabel || '') + '</small></span>' +
      badge +
    '</div>' +
    '<div class="dx-where">' + wx + nsEsc(c.path || c.spot || '—') +
      (c.pct ? ' · 出没 <b>' + c.pct + '%</b>' : '') + '</div>' +
    '<ul class="dx-why">' + why + '</ul></li>';
}

function renderDex(dex, filter) {
  var phase = $('#dex-phase');
  var list = $('#dex-plan');
  if (!phase || !list) return;
  var startBtn = $('#dex-now'), stopBtn = $('#dex-stop'), scanBtn = $('#dex-scan');

  function blank() {
    /* 第三十八批：连不上游戏页时也按弹窗里选中的模式画一次灰态，
     * 免得两个模式都亮着、看着像能同时跑 */
    dexModePaint(false);
    runLine('#dex-phase', 'err', null, disconnectedText() + ' · 先打开游戏页并登录');
    list.innerHTML = '<li class="empty">还没读到存档</li>';
    var ge = $('#dx-gaps');
    if (ge) ge.innerHTML = '<li class="empty">还没读到存档</li>';
    nsSet('#dx-totals', '—');
    nsSet('#dx-weather', '—');
    nsSet('#dx-time', '—');
    nsSet('#dx-season', '—');
    nsSet('#dx-unlock', '—');
    nsSet('#dex-note', '打开 Poke\'Catch 页面后可用');
    setBrief('#brief-dex', '未连接', 'err');
    dexSig = '';
  }

  if (!dex) {
    if (blankShown.dex !== 'no-dex') {
      blankShown.dex = 'no-dex';
      blank();
    }
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    if (scanBtn) scanBtn.disabled = true;
    return;
  }
  blankShown.dex = '';
  lastDexState = dex;
  if (!dexCatInit) { dexCatFilter = dex.listFilter || ''; dexCatInit = true; }

  /* v1.183:「未捕捉」筛选已删除,renderDex 不再收第二个参数;这里保留一个空对象
   * 只为不打断下面已有的调用点。 */
  var ready = dex.ready !== false;
  if (startBtn) startBtn.disabled = !!dex.running || !ready;
  if (stopBtn) stopBtn.disabled = !dex.running;
  if (scanBtn) scanBtn.disabled = !!dex.running || !ready;
  dexSyncCfgUI(dex.cfg, dex.mode, dex.target);
  /* 第三十八批：模式互斥的灰态跟着运行状态一起刷新 */
  dexModePaint(dex.running);

  var wObj = dex.weather || {};
  var tObj = dex.time || {};
  /* 顶部这一栏是「当前正在打的那一关」的天气（按 adv.chapter 取），
   * 不是目标关天气；各目标卡的天气在卡片里单独按章节显示。
   * 第九十七批：天气 / 时段的文字串本身已经带游戏图标（dex-hunter 的 condGlyph：
   * 「🌧️ 下雨」「🌙 夜晚」），这里再补一遍前缀就成「🌧️ 🌧️ 下雨」了，所以不再自己拼。 */
  /* 第一百二十二批：这一行后面标「来源」。
   *   实时   = 游戏按目标章节算出的天气（v1.140 起不再取当前关卡状态栏）
   *   预报   = 离线按 CONFIG.WEATHER 复算的预测（天气一变就可能算错）
   *   进度页 = 进度页徽标上上次画出来的快照
   * 读不到时写「读取中…」，不再写「未读到」让玩家以为功能坏了。 */
  var wNow = wObj.chapterNow || '';
  var wSrc = wObj.live ? '实时'
    : (wObj.chapterSrc === 'compute' ? '本地计算'
      : (wObj.chapterSrc === 'forecast' ? '预报'
        : (wObj.chapterSrc === 'dom' ? '进度页' : '')));
  nsSet('#dx-weather', (wNow && wNow !== '未读到')
    ? (wNow + (wSrc ? ' · ' + wSrc : (wObj.chapterKnown ? ' · 当前关' : '')))
    : '读取中…');
  nsSet('#dx-time', (tObj.label || '读取中…') + (tObj.src === 'clock' ? ' · 现实时间' : ''));
  /* v1.159：季节（合众限定生效，公式与游戏一致：3 真实日一季） */
  var seObj = dex.season || null;
  var SEASON_ZH = { spring: '🌸 春季', summer: '☀️ 夏季', autumn: '🍂 秋季', winter: '❄️ 冬季' };
  nsSet('#dx-season', seObj && seObj.key ? (SEASON_ZH[seObj.key] || seObj.key) : '—');
  nsSet('#dx-unlock', dex.unlocked == null ? '—' : String(dex.unlocked + 1));

  var t = dex.totals || {};
  var gaps = dex.gaps || [];
  var cards = dex.list || [];
  /* v1.156：地区筛选生效时，缺口那行标题也写清楚只看哪个地区。 */
  var rgNow = dex.region || 'all';
  var rgZh = rgNow === 'all' ? '五地区'
    : ((window.PCG_DEX_DATA && PCG_DEX_DATA.regionLabel && PCG_DEX_DATA.regionLabel(rgNow)) || rgNow);
  nsSet('#dx-gap-meta', rgNow === 'all'
    ? '全部地区 · 点一格只看该地区' : ('已选 ' + rgZh + ' · 点一格换地区'));
  /* 第二十批：右上角徽标 = 「运行中 · 正在捕捉的那只」 */
  var dxCurName = (dex.cur && dex.cur.name) ? dex.cur.name : '';
  setBrief('#brief-dex',
    dex.running ? ('运行中 · ' + (dxCurName || '捕捉中')) : '未启动',
    dex.running ? 'on' : 'off');

  /* 第二行运行状态：内容没变就别重写，一秒一次的轮询不能动 DOM */
  runLine('#dex-phase', dex.running ? 'on' : (ready ? 'off' : 'wait'), null,
    dex.running
      ? ((dex.phase || '捕捉中') + (dxCurName
        ? ' · ' + dxCurName + ' ' + (dex.cur.pct || 0) + '%' : ''))
      : (ready ? '点「开始捕捉」启动' : '游戏还没加载完，进游戏后再点开始'));

  /* v1.156：洛托姆清单已搬到「特殊捕捉」，图鉴卡只画未捕捉清单。 */
  var st = dex.stats || {};
  /* 第八十二批：口径跟游戏页看板对齐 —— 原来的「路闪遭遇 / 路闪捕捉」对玩家没用
   * （基本上一直 0 / 0），换成**切出切回轮次**：这一轮跑了多少趟重抽。 */
  /* 第九十九批：玩家要求把这条状态行和下面那句「天气 / 时段一变自动重算清单……」
   * 合并到一处显示，并去掉重复、精简文字 —— 两处都在讲「条件 / 切图」这件事。
   * 现在状态行不再单独占一块，都并到 #dex-note 那一行里（见下面 dxNote）。 */
  var dexSum = '清单 ' + (t.uncaught || 0) + ' 只 · 能直接抓 ' + (t.ready || 0) +
    ' · 等条件 ' + (t.waiting || 0) + ' · 切图重进 ' + (st.rerolls || 0) +
    ' 轮 · 抓到 ' + (st.catches || 0) + ' 只 · 换目标 ' +
    (st.condSwitches || 0) + ' 次';

  var resolve = $('#dex-resolve');
  if (resolve) {
    var dxResolve = (dex.found && dex.found.ids && dex.found.ids.length)
      ? ('已解析成图鉴号 #' + dex.found.ids.join('、#') +
        (dex.found.multi ? '（匹配到多只，只追 #' + dex.found.ids[0] + '）' : '') +
        ' · 已抓过 / 闪光图鉴已解锁的也能继续刷')
      : ((dex.mode === 'target' && dex.target)
        ? ('按显示名匹配「' + dex.target + '」；填中文名或图鉴号更准')
        : '支持 649 个中文名（含合众）、图鉴号，以及游戏里显示的法 / 英文名');
    if (resolve.textContent !== dxResolve) resolve.textContent = dxResolve;
  }

  var note = $('#dex-note');
  if (note) {
    /* 第九十九批：说明精简成一句（「条件失效自动换目标」「错过刷新点自动切图重进」
     * 跟上面的「等条件 N（先跳过）」「切图重进 N 轮」是同一件事，去掉），
     * 后面直接接上状态行 —— 一行看完，不再占两块地方。 */
    var dxNote = (dexMsg.text && Date.now() - dexMsg.at < 8000) ? dexMsg.text
      : (!ready ? '游戏还没加载完，进游戏后再点开始'
        : ((dex.note || '天气或时段一变就自动重算清单') +
          (dexSum ? '　｜　' + dexSum : '')));
    if (note.textContent !== dxNote) note.textContent = dxNote;
  }

  // 面板每秒拉一次状态，签名没变就不重绘，避免滚动位置跳动
  var sig = JSON.stringify([
    dex.running, dex.cur && dex.cur.id, dex.lastScanAt, dexCatFilter,
    dex.listFilter, dex.listTotal,
    dex.weather, dex.time, dex.unlocked, rgNow,
    gaps, t, cards.length,
    cards.slice(0, 40).map(function (c) {
      return [c.id, c.status, c.pct, c.spot, (c.reasons || []).join('|')];
    })
  ]);
  if (sig === dexSig) return;
  dexSig = sig;

  var gEl = $('#dx-gaps');
  if (gEl) {
    if (!gaps.length) gEl.innerHTML = '<li class="empty">还没读到存档</li>';
    else {
      /* v1.156：地区缺口 = 地区选择。第一格是新增的「全部地区」，
       * 其余五格点一下就选中该地区；已集齐的置灰不可点。 */
      var allTotal = 0, allGot = 0;
      gaps.forEach(function (g) { allTotal += g.total || 0; allGot += g.got || 0; });
      var rows = [{
        key: 'all', zh: '全部地区', left: allTotal - allGot,
        pct: allTotal ? Math.round(allGot / allTotal * 100) : 0, full: false
      }].concat(gaps.map(function (g) {
        return { key: g.key, zh: g.zh, left: g.left, pct: g.pct, full: g.left === 0 };
      }));
      gEl.innerHTML = rows.map(function (g) {
        var on = g.key === rgNow;
        var cls = 'gp' + (on ? ' on' : '') + (g.full ? ' full' : '') +
          (g.key === 'all' ? ' gp-all' : '');
        return '<li class="' + cls + '" data-rg="' + nsEsc(g.key) + '"' +
          (g.full ? ' aria-disabled="true"' : ' role="button" tabindex="0"') +
          ' title="' + (g.full ? '已集齐，不用再选' : '点这里只看' + nsEsc(g.zh)) + '">' +
          '<div class="gp-hd"><span>' + (on ? '✓ ' : '') + nsEsc(g.zh) + '</span><b>' +
          (g.full ? '已集齐' : '还差 ' + g.left + ' 只') + '</b></div>' +
          '<div class="gp-bar"><i style="width:' + (g.pct || 0) + '%"></i></div></li>';
      }).join('');
    }
  }

  var totals = $('#dx-totals');
  if (totals) {
    if (!GUI) {
      totals.textContent = '游戏图标模块没加载';
    } else {
      var COUNT = {
        ready: t.ready || 0, waiting: t.waiting || 0, evo: t.evo || 0,
        hatch: t.hatch || 0, locked: t.locked || 0, special: t.special || 0
      };
      totals.innerHTML = GUI.CATS.map(function (c) {
        var on = dexCatFilter === c.key;
        return '<button type="button" class="dx-cat' + (on ? ' on' : '') +
          '" data-dxcat="' + c.key + '" aria-pressed="' + on +
          '" style="--dxc:' + c.color + '" title="只看' + nsEsc(c.zh) + '">' +
          '<img src="' + GUI.icon(c.asset) + '" alt="">' +
          nsEsc(c.zh) + ' <b>' + (COUNT[c.key] || 0) + '</b></button>';
      }).join('');
    }
  }
  var catLabel = '';
  if (dexCatFilter && GUI) {
    for (var ci = 0; ci < GUI.CATS.length; ci++) {
      if (GUI.CATS[ci].key === dexCatFilter) { catLabel = GUI.CATS[ci].zh; break; }
    }
  }
  nsSet('#dx-list-meta', catLabel
    ? ('只看「' + catLabel + '」· ' + (dex.listTotal != null ? dex.listTotal : cards.length) + ' 只')
    : (cards.length ? ('显示前 ' + cards.length + ' 只 · 按优先级') : '—'));

  list.textContent = '';
  if (!cards.length) {
    var li0 = document.createElement('li');
    li0.className = 'empty';
    li0.textContent = '没有未捕捉的宝可梦了，或者还没读到存档';
    list.appendChild(li0);
    return;
  }
  list.innerHTML = cards.slice(0, 40).map(dxCardHtml).join('');
  bindMonArt(list);
}

/* 第六十九批：图鉴捕捉卡里的「洛托姆」清单。
 * 第七十七批：整份清单改成跟「未捕捉清单」同一套卡片 ——
 *   头部：勾选框 + 形态名「#47901 · 神奥」+ 状态徽标（等待天气 / 等待时段 / 可以去刷 / 已获得）；
 *   第二行：地区 · 第几章 + 地点（卡片的路径行）；
 *   再往下：一组「·」开头的条件明细（有天气限制 / 需求 … 地点），
 *           跟饭匙蛇、巨沼怪那些卡片一个写法。
 * 第八十三批：**普通洛托姆（#479 本体）排第一**，它是 5 种形态的前置 ——
 *   没拿到它之前，另外 5 只全部锁成灰、勾选框不可点、徽标写「需先获得普通洛托姆」；
 *   拿到之后 5 只形态自动开启（勾选由页面侧 rotomBaseSync() 自动全勾上）。
 * 第一百零九批：已获得限制已强制解除 —— 图鉴收录过的形态勾选框不再锁住，
 * 跑起来之后才全部锁住；「没拿到普通洛托姆」的前置锁定仍保留。 */
var dexRotomSig = {};   // v1.157：洛托姆 / 特殊相遇两组各自缓存
/* 第八十八批：0.04 → '4%'、0.025 → '2.5%'（洛托姆形态那格每次进图的生成概率） */
function pctTxt(p) {
  var v = Math.round((Number(p) || 0) * 1000) / 10;
  return (v % 1 === 0 ? String(v) : v.toFixed(1)) + '%';
}

function renderDexRotom(list, running, group) {
  /* v1.157：同一套卡片模板画两组 —— group='rotom' 洛托姆形态，
   * group='once' 一次性特殊相遇（花岩怪 / 牙牙）。 */
  group = group === 'once' ? 'once' : 'rotom';
  var ul = $(group === 'once' ? '#sp-once-list' : '#sp-rotom-list');
  var metaSel = group === 'once' ? '#sp-once-meta' : '#sp-rotom-meta';
  if (!ul) return;
  var arr = (list || []).filter(function (r) {
    return (r.group || 'rotom') === group;
  });
  /* v1.158：rotomClickOrder（点击序号）也算进签名 —— 已触发目标被过滤掉后要立刻重画，
   * 否则 disabled 的复选框仍停在上一次画出来的勾选态。 */
  var sig = JSON.stringify([!!running, arr, rotomClickOrder]);
  if (sig === dexRotomSig[group]) return;
  dexRotomSig[group] = sig;
  if (!arr.length) {
    ul.innerHTML = '<li class="empty">还没读到存档</li>';
    nsSet(metaSel, group === 'once' ? '勾要捕捉的目标' : '勾要刷的形态');
    return;
  }
  /* 第一百二十批：普通洛托姆排第一，其余按「点击顺序」排并显示序号；
   * 没勾的 / 已收录置灰的排在后面。 */
  var order = rotomClickOrder;
  var rows = arr.slice(0).sort(function (a, b) {
    if (!!a.base !== !!b.base) return a.base ? -1 : 1;
    var ia = order.indexOf(a.i), ib = order.indexOf(b.i);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.i - b.i;
  });
  var doneN = 0, pickN = 0, parkN = 0, lockN = 0;
  ul.innerHTML = rows.map(function (r) {
    /* 第一百二十批：这个「特殊的相遇」已用过 / 图鉴已收录 → 置灰不可选 */
    var done = !!(r.owned || r.onceDone || r.caught);
    if (done) doneN++;
    if (r.locked) lockN++;
    /* 第八十七批：条件不满足被跳过的那几只 —— 勾选还在（不是玩家取消的），
     * 天气回来接着刷，所以单独计数、单独上色，别混进「勾选」里。 */
    else if (r.parked) parkN++;
    else if (r.picked) pickN++;
    var st = done ? 'done' : (r.locked ? 'locked' : (r.status || (r.ok ? 'ready' : 'weather')));
    /* 颜色跟未捕捉清单一样取自游戏配色：可以刷=绿、等天气/时段=蓝；
     * 已获得不传（留给 CSS 的金色，var(--gold) 在明暗两套主题里都压得住） */
    var dxc = (GUI && GUI.status && st !== 'done' && st !== 'locked') ? GUI.status(st).color : '';
    var meta = (GUI && GUI.status && st !== 'done' && st !== 'locked') ? GUI.status(st) : null;
    /* v1.160：右上徽标改回「图鉴已收录」，与下面的状态行「特殊相遇已触发」区分开 */
  var badge = done
      ? '<span class="dx-badge dx-badge-done">图鉴已收录</span>'
      : (r.locked
        ? '<span class="dx-badge dx-badge-lock">需先获得普通洛托姆</span>'
        : ('<span class="dx-badge">' +
          (meta ? '<img class="dx-ico" src="' + GUI.icon(meta.asset) + '" alt="">' : '') +
          nsEsc(r.statusZh || '等条件') + '</span>'));
    /* 「·」明细：跟 dxCardHtml 同一套高亮规则（缺条件 / 未读到 这类写成警示色） */
    var why = (r.reasons || []).slice(0, 4).map(function (t) {
      var hi = /缺少|未开放|未拥有|没有野外|超时|未知|还没|刷不出来|未读到|已不满足|需获取/.test(String(t));
      return '<li' + (hi ? ' class="hi"' : '') + '>' + nsEsc(t) + '</li>';
    }).join('');
    var cls = 'dx-card rt-card st-' + st +
      (done ? ' rt-done'
        : (r.locked ? ' rt-lock'
          : (r.parked ? ' rt-park' : (r.picked ? ' rt-on' : ''))));
    return '<li class="' + cls + '"' + (dxc ? ' style="--dxc:' + dxc + '"' : '') + '>' +
      '<div class="dx-head">' +
        /* 第一百二十一批：勾选框自绘，选中后框内显示点击顺序号（1/2/3…）。
         * input 本身不变（事件按 [data-rotom] 委托），只套一层 .rt-chk 承载序号；
         * 序号必须写在 .rt-chk-box 上，CSS attr(data-seq) 才能取到。 */
        '<span class="rt-chk">' +
          '<input type="checkbox" data-rotom="' + r.i + '"' +
            (r.locked ? ' data-locked="1"' : '') +
            (done ? ' data-done="1"' : '') +
            (r.picked && !done ? ' checked' : '') +
            ((r.locked || done || running) ? ' disabled' : '') +
            ' aria-label="' + nsEsc(r.name) + '">' +
          '<span class="rt-chk-box' + (r.picked && !done ? ' has-seq' : '') + '"' +
            (r.picked && !done ? ' data-seq="' + rotomSeqOf(r.i) + '"' : '') +
            ' aria-hidden="true"></span>' +
        '</span>' +
        '<span class="dx-name">' + monArtHtml(r.id, false) + nsEsc(r.name) +
          ' <small>#' + r.id + (r.regionLabel ? ' · ' + nsEsc(r.regionLabel) : '') +
          '</small></span>' + badge +
      '</div>' +
      '<div class="dx-where">' +
        /* 第一百一十五批：路径文字与「图鉴已收录」徽标拆开，徽标靠右且更显眼。
         * 概率说明（每次进图 4% · 期望约 25 次）按玩家要求只保留标题这一处，
         * 卡片下方那整栏「这一格是特别的相遇 / 已重抽 N 次 / 理论上 X%」已删除。 */
        '<span class="dx-where-txt">' + nsEsc(r.path || r.place || '—') +
        ' · 特别的相遇' +
        ((r.chance > 0)
          ? ('（每次进图 ' + pctTxt(r.chance) + ' · 期望约 ' +
            Math.max(1, Math.round(1 / r.chance)) + ' 次切出切回）')
          : '') +
        ((r.dayBreak) ? (' · ' + nsEsc(r.dayBreak) + ' 天亮才有') : '') +
        '</span>' +
        (done ? '<span class="rt-caught">特殊相遇已触发</span>' : '') +
        '</div>' +
      '<ul class="dx-why">' + why + '</ul></li>';
  }).join('');
  bindMonArt(ul);
  if (group === 'once') {
    var shortN = rows.filter(function (r) { return r.needItem && !r.owned; }).length;
    nsSet(metaSel, '已解锁 ' + doneN + ' / ' + rows.length +
      ' · 仅限一次 · 按点击顺序勾选 ' + pickN + ' 只' +
      (shortN ? ' · ' + shortN + ' 只材料 / 时段没到先跳过' : ''));
  } else {
    nsSet(metaSel, lockN
      ? ('先刷普通洛托姆 · 拿到后 5 种形态才开启（特殊相遇已触发 ' + doneN + ' / ' + rows.length + '）')
      : ('特殊相遇已触发 ' + doneN + ' / ' + rows.length +
        ' · 已触发不可再选，已置灰 · 按点击顺序勾选 ' + pickN + ' 只' +
        (parkN ? ' · ' + parkN + ' 只条件不满足先跳过（条件回来接着刷）' : '')));
  }
}

/* v1.156：独立「特殊捕捉」卡片。底层还是图鉴捕捉的 rotom 模式，
 * 但这里有自己的状态行 / 徽标 / 按钮，图鉴卡不再跟着它亮灯。 */
function renderSpecial(dex) {
  var phase = $('#sp-phase'), list = $('#sp-rotom-list');
  if (!phase || !list) return;
  var startBtn = $('#sp-now'), stopBtn = $('#sp-stop'), scanBtn = $('#sp-scan');
  var note = $('#sp-note');
  if (!dex) {
    runLine('#sp-phase', 'err', null, disconnectedText() + ' · 先打开游戏页并登录');
    setBrief('#brief-special', '未连接', 'err');
    list.innerHTML = '<li class="empty">还没读到存档</li>';
    var onceList = $('#sp-once-list');
    if (onceList) onceList.innerHTML = '<li class="empty">还没读到存档</li>';
    if (note) note.textContent = '打开 Poke\'Catch 页面后可用';
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    if (scanBtn) scanBtn.disabled = true;
    dexRotomSig = {};
    return;
  }
  var running = !!(dex.running && dex.mode === 'rotom');
  var curName = (dex.cur && dex.cur.name) ? dex.cur.name : '';
  setBrief('#brief-special', running
    ? ('运行中 · ' + (curName || '捕捉中')) : '未启动', running ? 'on' : 'off');
  runLine('#sp-phase', running ? 'on' : (dex.ready !== false ? 'off' : 'wait'), null,
    running ? ((dex.phase || '捕捉中') + (curName ? ' · ' + curName : ''))
      : (dex.ready !== false ? '点「开始捕捉」启动' : '游戏还没加载完，进游戏后再点开始'));
  if (startBtn) startBtn.disabled = running || dex.ready === false;
  if (stopBtn) stopBtn.disabled = !running;
  if (scanBtn) scanBtn.disabled = running || dex.ready === false;
  renderDexRotom(dex.rotom, running, 'rotom');
  renderDexRotom(dex.rotom, running, 'once');
  if (note) {
    var rl = dex.rotom || [];
    var ownN = rl.filter(function (r) { return r.owned; }).length;
    var parkN = rl.filter(function (r) { return r.parked; }).length;
    var t = dex.rtotals || dex.totals || {}, st = dex.stats || {};
    var spSum = '特殊相遇已触发 ' + ownN + '/' + rl.length +
      ' · 可去刷 ' + (t.ready || 0) + ' · 等条件 ' + (t.waiting || 0) +
      (parkN ? '（' + parkN + ' 只先跳过）' : '') +
      ' · 切图重进 ' + (st.rerolls || 0) + ' 轮 · 抓到 ' + (st.caught || 0) + ' 只';
    var spText = (spMsg.text && Date.now() - spMsg.at < 8000)
      ? spMsg.text : ((dex.note || '按勾选顺序刷洛托姆形态 / 特殊相遇') + '　｜　' + spSum);
    if (note.textContent !== spText) note.textContent = spText;
  }
}

/* ---------------- 第三批：培育屋监测面板 ---------------- */
var nurserySig = '';
var nurseryUiEditAt = 0;

function nsEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* 闪光蛋预测：合并显示（无筛选项）。三类一次列全：
 *   闪光亲代 10 颗 / 吃果子闪光亲代 10 颗 / 普通亲代 3 颗。
 * 每颗格式：第 N 颗 → X号位 宝可梦名 [分类]。数据由 nursery-monitor 的
 * nextShinyInfo 纯读存档 + 本地哈希算出，只读、不改存档。 */
/* v1.23：三类（闪光亲代 / 吃果闪光亲代 / 普通亲代）合并成一张表，按产蛋序号 k 升序排列，
 * 不再有分类栏标题；每行行尾用一枚小标签标出类别，方便一眼看出是哪一类命中。 */
function nsPredRow(p, cat, hit, cls) {
  if (!p) return '';
  var who = '';
  if (p.parent && p.parent.id) {
    var d = window.PCG_DEX_DATA;
    var nm = d && d.name ? d.name(p.parent.id) : ('#' + p.parent.id);
    who = (p.parent.slot != null ? (p.parent.slot + '号位 ') : '') + nm;
  }
  var when = p.step === 0 ? '下一颗' : ('再过 ' + p.step + ' 颗');
  var c = cls || '';
  /* v1.56：图3 目标样式——行尾只写「再过 N 颗 · k=N」，不再挂概率（·1/16）。
     概率解释移进上方默认收起的概率框里。
     v1.101：最近的那一颗（hit）整行蓝底，和「蛋序列预测」里的「当前」行同一个蓝。
     v1.103：按玩家要求删掉左侧那列「第 N 颗 →」，把「下一颗 / 再过 N 颗 · k=N」
     挪到行首（两张预测表现在都用产蛋序号 k 起头，一眼对上）。 */
  return '<div class="od-row pred-row' + (c ? ' ' + c : '') + (hit ? ' hit cur' : '') + '">' +
    '<span><b class="pred-when">' + nsEsc(when) + (p.k != null ? ' k=' + p.k : '') + '</b>' +
    (who ? ' → ' + nsEsc(who) : '') +
    '<i class="pred-tag' + (c ? ' ' + c + '-tag' : '') + '">' + nsEsc(cat) + '</i></span></div>';
}

/* 蛋序列预测（合并自文件2）：接下来 10 颗分别抽中几号位、孵出什么基础形态。
 * 只读存档 + 本地哈希，不碰页面。
 * v1.101：删掉标题行「下一个 k=N · 池子 M 只」（玩家要求）；
 * 正在产的那一颗（k = laid）改成蓝底 + 绿色「当前」小标，其余行统一成
 * 和「闪光蛋预测」一样的透明底，只靠标签胶囊区分四档。 */
function nsRenderSequence(pred) {
  var rowsEl = document.getElementById('ns-seq-rows');
  if (!rowsEl) return;
  if (!pred) {
    rowsEl.innerHTML = '';
    return;
  }
  var dd = window.PCG_DEX_DATA;
  function nm(id) { return (dd && dd.name) ? dd.name(id) : ('#' + id); }
  function baseOf(id) {
    try { if (dd && typeof dd.evoChain === 'function') { var c = dd.evoChain(id); if (c && c.length) return c[0]; } } catch (e) {}
    return id;
  }
  var pl = (pred.seqList || []).slice(0, 10);
  /* 「当前」= 正在产的那一颗（k 等于已产蛋数 laid）；laid 跟列表对不上时退回第一颗 */
  var curK = Number.isFinite(pred.laid) ? pred.laid : null;
  if (curK == null || !pl.some(function (x) { return x && x.k === curK; })) {
    curK = pl[0] ? pl[0].k : null;
  }

  /* v1.56：池子清单（原第三红框）已删除，号位信息移到上方「亲代」列表里显示。 */

  /* 接下来 10 颗：四档闪型各一色，文案与「闪光蛋预测」面板统一（v1.58）
     v1.103：按玩家要求删掉 k 前面那枚符号（◆ ✦ ▲ ●），行首直接从 k=N 开始。 */
  /* v1.74：普通亲代 / 吃果普通亲代 改金色艺术字(cat-goldart)；
     吃果闪光亲代 改灰金色(cat-graygold)；闪光亲代保持金色(cat-gold)。 */
  /* v1.107：四档按稀有度递进配色，类名 cat-t1..t4（见 popup.css）
     v1.108：颜色顺序改成 深紫 → 淡紫 → 橙金 → 槟金（越稀有越浓） */
  var KMAP = {
    bare:     ['普通亲代',     'cat-t1'],
    plainBx:  ['吃果普通亲代', 'cat-t2'],
    parent:   ['闪光亲代',     'cat-t3'],
    parentBx: ['吃果闪光亲代', 'cat-t4']
  };
  var byK = {};
  (pred.eachList || []).forEach(function (r) { byK[r.k] = r.kind; });
  rowsEl.innerHTML = pl.length
    ? pl.map(function (it) {
        var p = it.parent || {};
        var parName = p.id ? nm(p.id) : '—';
        var eggId = p.id ? baseOf(p.id) : 0;
        var kind = byK[it.k] || null;
        var km = kind ? KMAP[kind] : null;
        var cls = km ? ('od-row pred-row ' + km[1]) : 'od-row pred-row pred-normal';
        var tag = km ? ('<i class="pred-tag ' + km[1] + '-tag">' + km[0] + '</i>') : '';
        /* v1.101：正在产的那一颗整行蓝底 + 绿色「当前」
           v1.103：按玩家要求「当前」挪到概率前面（1/16 之前） */
        var isCur = curK != null && it.k === curK;
        if (isCur) cls += ' cur';
        return '<div class="' + cls + '"><span>k=' + it.k + '　抽中 ' +
          (p.slot != null ? p.slot : '?') + ' 号位 ' + nsEsc(parName) + ' → ' +
          nsEsc(eggId ? nm(eggId) : '—') + tag +
          '</span><b>' + (isCur ? '<i class="pred-now">当前</i>' : '') +
          (p.shiny ? '1/16' : '1/512') + '</b></div>';
      }).join('')
    : '<div class="od-row"><span>池子里没有亲代</span><b>—</b></div>';
}
function nsRenderPrediction(pred) {
  window.__nsLastPred = pred || null;
  var box = document.getElementById('ns-next-shiny');
  if (!box) return;
  if (!pred || (!pred.shinyList && !pred.plainList && !pred.flipShinyList && !pred.eachList)) {
    box.textContent = '—';
    return;
  }
  /* 逐颗一个结论，按 k 升序；优先级 裸闪 > 单纯吃果 > 亲代闪 > 亲代吃果。
   * 四档各取自己的名额，再合并排序 —— 否则前 26 个命中会被高频档位全占满。
   * 数据里没有 eachList（旧缓存）时回退到原来的三组口径。 */
  /* v1.58 四档独立色，v1.74 调整：
     bare→普通亲代(金色艺术字) / plainBx→吃果普通亲代(金色艺术字) /
     parent→闪光亲代(金) / parentBx→吃果闪光亲代(灰金)。
     两处面板（蛋序列 + 闪光蛋）共用同一套文案与配色。 */
  /* v1.107：四档按稀有度递进配色；v1.108 顺序改成 深紫 → 淡紫 → 橙金 → 槟金 */
  var KIND = {
    bare:     ['普通亲代',     'cat-t1'],
    plainBx:  ['吃果普通亲代', 'cat-t2'],
    parent:   ['闪光亲代',     'cat-t3'],
    parentBx: ['吃果闪光亲代', 'cat-t4']
  };
  var rows;
  if (pred.eachList && pred.eachList.length) {
    var QUOTA = { bare: 3, plainBx: 3, parent: 10, parentBx: 10 };
    var seen = {};
    rows = pred.eachList.filter(function (r) {
      var q = QUOTA[r.kind] || 0;
      seen[r.kind] = (seen[r.kind] || 0) + 1;
      return seen[r.kind] <= q;
    }).sort(function (a, b) { return a.k - b.k; });
  } else {
    rows = [];
    [['闪光亲代', 'cat-t3', pred.shinyList, 10],
     ['吃果闪光亲代', 'cat-t4', pred.flipShinyList, 10],
     ['普通亲代', 'cat-t1', pred.plainList, 3]].forEach(function (g) {
      (g[2] || []).slice(0, g[3]).forEach(function (it) {
        if (it) rows.push({ step: it.step, k: it.k, parent: it.parent, _cat: g[0], _cls: g[1] });
      });
    });
    rows.sort(function (a, b) { return (a.k || 0) - (b.k || 0); });
  }
  var nearestK = rows.length ? rows[0].k : null;
  var html = rows.length
    ? rows.map(function (it) {
        var kk = it._cat ? [it._cat, it._cls || ''] : (KIND[it.kind] || ['?', 'cat-gray']);
        return nsPredRow(it, kk[0], it.k === nearestK, kk[1]);
      }).join('')
    : '<div class="od-row"><span>范围内暂无命中</span><b>—</b></div>';
  box.innerHTML = html;
  /* v1.135：这里原来还有一行小字（0 号位有没有百变怪 + 哪几个号位在抽签），
   * 按玩家要求删掉（红框标出来的多余描述）——号位与百变怪在上面的号位卡里已经看得到。 */
}

/* 下一颗闪光：三类命中(k 从小到大)里最近的那个 k。k 是产蛋序号( laid + step )，
 * 玩家也叫它「孵蛋 K」。优先取闪光亲代，再吃果闪光亲代，最后普通亲代里 k 最小者。 */
function nsNextFlashK(pred) {
  if (!pred) return null;
  /* 合并后优先用四档扫描：它把裸闪 / 吃果 / 亲代闪 / 亲代吃果都算进来，
   * 跟下面那张「闪光蛋预测」表口径一致，不会出现表里有更近的颗数、卡片却报更远。 */
  var lists = [pred.eachList, pred.shinyList, pred.flipShinyList, pred.plainList];
  var best = null;
  for (var i = 0; i < lists.length; i++) {
    var arr = lists[i] || [];
    for (var j = 0; j < arr.length; j++) {
      var k = arr[j] && arr[j].k;
      if (!Number.isFinite(k)) continue;
      if (best === null || k < best) best = k;
    }
  }
  return best;
}

function nsShort(ms) {
  var v = Number(ms) || 0;
  if (v <= 0) return '就绪';
  var m = Math.ceil(v / 60000);
  if (m < 60) return m + ' 分';
  var h = Math.floor(m / 60);
  return h < 24 ? (h + ' 小时 ' + (m % 60) + ' 分') : (Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小时');
}

function nsSet(id, text) {
  var el = $(id);
  var t = String(text == null ? '' : text);
  if (el && el.textContent !== t) el.textContent = t;
}

/* v1.149：闪光概率说明搬回培育屋「自动化开关」上面后，展开时没数据就只剩一个
 * 空框，难看也看不懂；统一用这句占位（有数据时 renderNursery 会整体覆写）。 */
var NS_ODDS_EMPTY = '<span class="od-lead">连上游戏页后，这里显示当前亲代孵出闪光的概率。</span>';

function nurseryCfgFromUI() {
  var box = function (id) { var el = $(id); return !!(el && el.checked); };
  /* 第九十七批：「闪光蛋上补出中文名与金色描边」玩家要求默认开启并收起选项，
   * 配置层（nursery-monitor 的 sanitize）钉死 true，这里不再从界面读 ——
   * 元素已经不在页面上，硬读会读成 false 反而把它关掉。 */
  return {
    hud: box('#ns-hud'),
    hudAlways: box('#ns-hud-always'),
    autoHatch: box('#ns-auto-hatch'),
    autoHatchShiny: box('#ns-auto-hatch-shiny'),
    autoFeedEgg: box('#ns-auto-feed-egg'),
    shinyBerry: box('#ns-auto-shiny-berry'),
    /* v1.55：喂果调教 —— 留几个蛋位（下拉） + 等不等吃果闪（开关） */
    waitFlipShiny: box('#ns-wait-flip-shiny'),
    /* v1.74 / v1.120：下一颗低价值亲代（普通/吃果普通）→ 开启培育屋托管 + 暂停催蛋，默认开 */
    skipPlain: box('#ns-skip-plain'),
    keepSlots: (function () {
      var el = $('#ns-keep-slots');
      var n = el ? parseInt(el.value, 10) : 0;
      return isFinite(n) ? Math.max(0, Math.min(4, n)) : 0;
    })(),
    /* v1.160：feedFull 已并进催蛋逻辑（恒开），不再从面板读取 */
    autoJump: box('#ns-auto-jump')
  };
}

function nurserySyncCfgUI(cfg) {
  // 刚点过开关就别用页面状态把 UI 弹回去
  if (!cfg || Date.now() - nurseryUiEditAt < 3000) return;
  var map = { '#ns-hud': 'hud', '#ns-hud-always': 'hudAlways',
    '#ns-auto-hatch': 'autoHatch',
    '#ns-auto-hatch-shiny': 'autoHatchShiny',
    '#ns-auto-feed-egg': 'autoFeedEgg', '#ns-auto-shiny-berry': 'shinyBerry',
    '#ns-wait-flip-shiny': 'waitFlipShiny', '#ns-skip-plain': 'skipPlain',
    '#ns-auto-jump': 'autoJump' };
  Object.keys(map).forEach(function (id) {
    var el = $(id);
    if (!el) return;
    var on = !!cfg[map[id]];
    if (el.checked !== on) el.checked = on;
  });
  /* v1.55：留蛋位下拉同步 */
  var ks = $('#ns-keep-slots');
  if (ks) {
    var v = String(Math.max(0, Math.min(4, Number(cfg.keepSlots) || 0)));
    if (ks.value !== v) ks.value = v;
  }
  nsSyncShinyLock();
  nsSyncShinyHold();
}

/* v1.119：玩家要求「下一颗是吃果闪光亲代」这两项做互斥 ——
 * 「先喂靛莓果」和「开启培育屋托管功能且暂停催蛋」是同一件事的两种做法，
 * 同一时刻只保留一项（也允许两项都不勾）。点哪项留哪项，
 * 普通亲代那条（ns-skip-plain）是另一件事，不参与互斥。 */
function nsSyncShinyHold(justOn) {
  var berry = $('#ns-auto-shiny-berry');
  var flip = $('#ns-wait-flip-shiny');
  if (!berry || !flip) return;
  var pick = justOn ? String(justOn).replace(/^#/, '') : '';
  if (pick === 'ns-auto-shiny-berry') { berry.checked = true; flip.checked = false; }
  else if (pick === 'ns-wait-flip-shiny') { berry.checked = false; flip.checked = true; }
  /* 只在互斥框内挂 class，外面那条普通亲代的 label 不碰 */
  var box = document.getElementById('ns-shiny-hold');
  if (box) {
    Array.prototype.forEach.call(box.children, function (row) {
      var inp = row.querySelector ? row.querySelector('input') : null;
      if (inp) row.classList.toggle('on', !!inp.checked);
    });
  }
}

/* 第六十一批：两个取蛋开关改成正经的互斥（「取所有蛋」是「只取非闪光」的超集）。
 * 以前是「前一项没勾就把后一项点灰」，现在两个都能单独开，但只能开一个。
 * v1.109：外观也改成互斥单选（同一个框 + 两颗圆点），这里顺手把选中行的
 * .on 类同步过去，行内高亮才不会跟勾选状态脱节。 */
function nsSyncShinyLock() {
  var all = $('#ns-auto-hatch-shiny');
  var main = $('#ns-auto-hatch');
  if (!all || !main) return;
  if (all.checked && main.checked) main.checked = false;
  /* 只在单选框组里挂 class，其它 label 一律不碰 */
  var box = document.getElementById('ns-collect');
  if (box) {
    Array.prototype.forEach.call(box.children, function (row) {
      var inp = row.querySelector ? row.querySelector('input') : null;
      if (inp) row.classList.toggle('on', !!inp.checked);
    });
  }
}

/* ---------------- v1.69：今日团体战监测（只读展示，无悬浮窗） ----------------
 * 数据来自游戏页 buildState().raidDaily：各地区 boss / 颜色 / 立绘 / 捕获状态 /
 * 是否今天抽中 / 保底 / 刷新倒计时。玩家开一次游戏团体战页即可采齐。 */
var RDD_SIG = '';
function rddDur(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return p(h) + ':' + p(m) + ':' + p(s);
}

/* 第一百一十三批：倒计时改成「本地自己走秒」。
 * v1.95 修复「面板里的 距下次刷新 不走」：以前靠上层每秒送来的剩余秒数对表，
 * 只要那一秒没收到新数据（页面切后台 / 消息丢失 / 数据被缓存），本地秒表就会被
 * 同一个旧值反复拽回去，看起来完全不动。现在彻底反过来：
 *   本地用 Intl 直接算「距离巴黎 0 点还剩几秒」（团队战就是巴黎 0 点刷新），
 *   每秒自己减 1；上层给的 reset 只当 Intl 不可用时的兜底。
 * 全程只读本地时间，不发任何请求、不催游戏页数据。 */
var RDD_LEFT_FALLBACK = -1;  // Intl 不可用时才用上层给的秒数
var RDD_TICK_TIMER = 0;
function rddParisLeft() {
  try {
    var fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris', hour12: false,
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    var p = {};
    fmt.formatToParts(new Date()).forEach(function (x) {
      if (x.type !== 'literal') p[x.type] = x.value;
    });
    var sec = (Number(p.hour) % 24) * 3600 + Number(p.minute) * 60 + Number(p.second);
    if (!isFinite(sec)) return -1;
    var left = 86400 - sec;
    return left > 0 ? left : 86400;
  } catch (e) { return -1; }
}
function rddLeftSec() {
  var l = rddParisLeft();
  if (l >= 0) return l;
  return RDD_LEFT_FALLBACK > 0 ? RDD_LEFT_FALLBACK : 0;
}
function rddSyncReset(reset) {
  var base = Math.floor(Number(reset) || 0);
  RDD_LEFT_FALLBACK = base > 0 ? base : -1;
  return rddLeftSec();
}
function rddPaintTime() {
  var host = document.getElementById('rd-daily-meta');
  if (!host) return;
  var el = host.querySelector('.rdd-time b');
  if (!el) return;
  var txt = rddDur(rddLeftSec());
  if (el.textContent !== txt) el.textContent = txt;
}
function rddStartTick() {
  if (RDD_TICK_TIMER) return;
  rddPaintTime();                    // 起来立刻先画一帧，别等下一秒
  RDD_TICK_TIMER = setInterval(function () {
    /* 面板切到别的页 / 被关掉时把定时器收掉，别留着空转 */
    if (!document.getElementById('rd-daily-meta')) {
      clearInterval(RDD_TICK_TIMER); RDD_TICK_TIMER = 0; return;
    }
    rddPaintTime();
  }, 1000);
}
/* v1.107：卡面补充「属性 / 总能力值 / 稀有度」。
 * 只读本地图鉴数据（stab.js 的 ty / bs / rr + 游戏原生稀有度配色），不发任何请求。 */
function rddFacts(id) {
  var S = window.PCG_STAB, g = window.PCG_GAME_UI;
  if (!S || !id) return '';
  var ty = (S.ty && S.ty[id]) || [];
  var chips = '';
  for (var i = 0; i < ty.length; i++) {
    var t = ty[i];
    var col = (S.color && S.color[t]) || '#888';
    var zh = (S.tzh && S.tzh[t]) || t;
    chips += '<i class="rdd-ty" style="--tc:' + nsEsc(col) + '">' + nsEsc(zh) + '</i>';
  }
  var bs = (S.bs && S.bs[id]) || null;
  var total = 0;
  if (bs) for (var j = 0; j < bs.length; j++) total += Number(bs[j]) || 0;
  var tier = (S.rr && S.rr[id] != null) ? Number(S.rr[id]) : 0;
  var ri = (g && typeof g.rarityInfo === 'function') ? g.rarityInfo(tier)
    : { zh: ['常见', '少见', '稀有', '传说', '独一无二'][tier] || '常见',
        color: ['#9aa4b1', '#3b82f6', '#a855f7', '#f5c518', '#ff5fa2'][tier] || '#9aa4b1' };
  return (chips ? '<div class="rdd-tys">' + chips + '</div>' : '') +
    '<div class="rdd-facts">' +
      (total ? '<span>总能力值 <b>' + total + '</b></span>' : '') +
      '<i class="rdd-rar" style="--rc:' + nsEsc(ri.color) + '" title="稀有度：' + nsEsc(ri.zh) + '">' +
        nsEsc(ri.zh) + '</i>' +
    '</div>';
}
function rddCard(r) {
  var boss = Number(r.boss) || 0;
  var art = boss ? monArtHtml(boss, true, 'rdd-art') : '<span class="rdd-art rdd-none">?</span>';
  var name = nsEsc(r.region || r.key || '未知地区');
  /* v1.70：显示异色宝可梦的游戏中文名，不再显示图鉴编号 */
  var monName = boss ? nsEsc(raidBossName(boss)) : '待读取';
  var caught = !!r.done;
  var drawn = !!r.drawn;
  var cls = 'rdd-card' + (drawn ? ' rdd-drawn' : '') + (caught ? ' rdd-caught' : '') +
    (!drawn && r.pred ? ' rdd-pred' : '');
  var pity = r.pity ? ('保底 ' + (r.pity.n || 0) + '/' + (r.pity.max || 0)) : '';
  /* v1.71：状态文案 —— 捕获成功 / 挑战中（绿），未挑战 / 未抽中（白）。
   * 每天只能选一只异色团体战宝可梦获取：只有今天「抽中」的那只才是挑战目标，
   * 其余地区一律「未抽中」。抽中且已捕获=捕获成功；抽中且保底已启动（max>0）
   * 或战斗进行中=挑战中；抽中但还没开打=未挑战。 */
  var inFight = (drawn && !caught && !!(r.pity && Number(r.pity.max) > 0)) ||
                (drawn && !caught && r.catchState === '战斗进行中');
  var stateCls, stateText;
  if (!drawn && r.pred) {
    /* v1.100：今天还能重抽时，插件按游戏自己的抽签公式算出「再转一次会落到哪个地区」 */
    stateCls = 'pred';   stateText = '预测抽取';
  } else if (!drawn && r.cand) {
    /* v1.113：规则全被实测否掉时不再猜单个地区，剩下这几个都是可能的落点 */
    stateCls = 'pred';   stateText = '重抽候选';
  } else if (!drawn) {
    stateCls = 'none';   stateText = '未抽中';
  } else if (caught) {
    stateCls = 'ok';     stateText = '捕获成功';
  } else if (inFight) {
    stateCls = 'fight';  stateText = '挑战中';
  } else {
    stateCls = 'idle';   stateText = '未挑战';
  }
  return '<div class="' + cls + '" style="--rdd-color:' + nsEsc(r.color || '#888') + '">' +
    '<div class="rdd-flag">' + (drawn ? '今日抽中' : '') + '</div>' +
    art +
    '<div class="rdd-name">' + name + '</div>' +
    '<div class="rdd-boss">' + monName + '</div>' +
    rddFacts(boss) +
    '<div class="rdd-state ' + stateCls + '">' + stateText + '</div>' +
    (pity ? '<div class="rdd-pity">' + pity + '</div>' : '') +
    '</div>';
}
function renderRaidDaily(rd) {
  var grid = document.getElementById('rd-daily-grid');
  var meta = document.getElementById('rd-daily-meta');
  var brief = document.getElementById('brief-raid-daily');
  if (!grid) return;
  if (!rd || !rd.regions || !rd.regions.length) {
    if (meta) meta.textContent = '';
    /* v1.95：清空后必须把签名也清掉，否则数据回来时会被「签名没变」挡住，
     * 倒计时那一行就一直是空的（定时器也找不到 <b> 可画）。 */
    RDD_SIG = '';
    if (brief) { brief.textContent = '等待读取'; try { brief.setAttribute('data-state', 'idle'); } catch (e) {} }
    if (grid.innerHTML.indexOf('rd-daily-empty') < 0)
      grid.innerHTML = '<div class="rd-daily-empty">正在从游戏实时读取今日团体战数据…<br>请打开游戏页并登录，插件会自动获取各地区的异色 boss</div>';
    return;
  }
  /* 第一百一十三批：先按上层给的剩余秒数对表、把本地秒表跑起来（只读本地，不发请求） */
  var rddLeft = rddSyncReset(rd && rd.reset);
  rddStartTick();
  /* v1.100：重抽预测 —— 只有「今天还能重抽」（can）且推算自检通过（ok）时才用。
   * 游戏规则：每天抽完还能再转一次，已抽中的地区被排除，第二次是最终结果。
   * v1.113：conf 表示这条结论有多可靠 —— verified（被真实重抽结果校准过）/
   * guess（还没校准）/ multi（多条规则都活着且答案不同）/ none（规则全被否掉，
   * 只报候选）。rp 仍要求有单个地区，rpC 收「只有候选列表」的情况。 */
  var rp = (rd.predict && rd.predict.ok && rd.predict.can && rd.predict.pred) ? rd.predict : null;
  var rpC = (rd.predict && rd.predict.ok && rd.predict.can && !rd.predict.pred &&
    rd.predict.cands && rd.predict.cands.length) ? rd.predict : null;
  /* v1.71 签名纳入保底进度与战斗状态：挑战中→捕获成功的状态切换要能实时刷新 */
  var sig = String(rd.day) + '|' + rd.regions.map(function (r) {
    return r.key + ':' + r.boss + ':' + (r.done ? 1 : 0) + ':' + (r.drawn ? 1 : 0) +
      ':' + ((r.pity && r.pity.n) || 0) + ':' + ((r.pity && r.pity.max) || 0) + ':' + (r.catchState || '');
  }).join(',') + '|rp:' + (rp ? rp.pred : '') + '/' + (rp ? rp.conf : '') +
    '/' + (rpC ? rpC.cands.join('+') : '');
  if (sig === RDD_SIG) return;
  RDD_SIG = sig;
  var regions = rd.regions.slice().sort(function (a, b) {
    if (a.drawn !== b.drawn) return a.drawn ? -1 : 1;   // 今天抽中的排最前
    if (a.done !== b.done) return a.done ? -1 : 1;      // 已捕获靠前
    return 0;
  });
  /* 把「这张卡是重抽预测」的标记挂到对应地区上（抽中的那张不标）。
   * v1.113：rpC（只报候选）时把候选那几张标成「重抽候选」，别让它们顶着「未抽中」。 */
  var predName = '';
  for (var pj = 0; pj < regions.length; pj++) {
    regions[pj].pred = !!(rp && regions[pj].key === rp.pred && !regions[pj].drawn);
    regions[pj].cand = !!(rpC && !regions[pj].drawn &&
      rpC.cands.indexOf(regions[pj].key) >= 0);
    if (regions[pj].pred) predName = regions[pj].region || regions[pj].key;
  }
  /* v1.113：地区 key → 中文名（候选列表要显示名字） */
  function rddNameOf(key) {
    for (var n = 0; n < regions.length; n++) if (regions[n].key === key) return regions[n].region || key;
    return String(key || '');
  }
  /* v1.71：每天只能选一只异色团体战宝可梦获取，捕获进度分母固定为 1。
   * 若今天抽中的那只正在挑战（保底已启动 / 战斗进行中 / 已捕获），
   * 则进度行改为「正在挑战 <宝可梦名> <n>/<max>」；否则显示「今日已捕获 0/1」或「1/1」。 */
  var picked = null;
  for (var pi = 0; pi < regions.length; pi++) if (regions[pi].drawn) { picked = regions[pi]; break; }
  var caughtToday = picked && picked.done ? 1 : 0;
  var challenging = picked && !picked.done && (
    (picked.pity && Number(picked.pity.max) > 0) || picked.catchState === '战斗进行中');
  var progText;
  if (challenging) {
    var bossId = Number(picked.boss) || 0;
    var pNow = (picked.pity && picked.pity.n) || 0;
    var pMax = (picked.pity && picked.pity.max) || 0;
    progText = '正在挑战 ' + (bossId ? nsEsc(raidBossName(bossId)) : '异色宝可梦') + ' ' + pNow + '/' + pMax;
  } else {
    progText = '今日已捕获 ' + caughtToday + ' / 1';
  }
  /* v1.113：预测结论按可信度分四种说法，绝不再把「没校准过的猜法」说成确定结论。
   *   verified —— 已被真实重抽结果校准，直接报地区；
   *   guess    —— 还没校准过，报地区但挂一个「?」，鼠标悬停说明；
   *   multi    —— 多条规则都还活着且答案不同，列出全部可能；
   *   none     —— 规则全被实测否掉，只报「重抽候选」（排除今天抽中的那个，100% 确定）。 */
  var predHtml = '';
  if (rp && predName) {
    if (rp.conf === 'guess') {
      predHtml = '<span class="rdd-predhint guess" title="按游戏客户端同一套抽签公式推算，还没被真实重抽结果校准过。今天真重抽一次，插件就会记下结果自动校准。">' +
        '重抽预测 <b>' + nsEsc(predName) + '</b><i class="rdd-q">?</i></span>';
    } else if (rp.conf === 'multi') {
      var mlist = [predName];
      for (var mi = 0; mi < (rp.alts || []).length; mi++) mlist.push(rddNameOf(rp.alts[mi]));
      predHtml = '<span class="rdd-predhint guess" title="已校准的规则里有好几条都还说得通，答案不唯一，所以全部列出。">' +
        '重抽可能 <b>' + nsEsc(mlist.join(' / ')) + '</b></span>';
    } else {
      predHtml = '<span class="rdd-predhint" title="已用真实重抽结果校准：今天抽中的地区会被排除，第二次结果是最终的">' +
        '重抽预测 <b>' + nsEsc(predName) + '</b></span>';
    }
  } else if (rpC) {
    var clist = [];
    for (var ci = 0; ci < rpC.cands.length; ci++) clist.push(rddNameOf(rpC.cands[ci]));
    predHtml = '<span class="rdd-predhint cands" title="已用真实重抽结果验证：服务端的重抽规则和游戏客户端里那份模拟公式不一致，插件不再猜单个地区，只报排除今天抽中地区之后的候选。">' +
      '重抽候选 <b>' + nsEsc(clist.join(' / ')) + '</b></span>';
  }
  if (meta) meta.innerHTML = '<span class="rdd-time">距下次刷新 <b>' +
    rddDur(rddLeft >= 0 ? rddLeft : (Number(rd.reset) || 0)) + '</b></span>' +
    '<span class="rdd-prog' + (challenging ? ' chasing' : '') + '">' + progText + '</span>' +
    predHtml;
  if (brief) {
    brief.textContent = challenging ? '挑战中' : ('已捕获 ' + caughtToday + '/1');
    try { brief.setAttribute('data-state', challenging ? 'wait' : 'on'); } catch (e2) {}
  }
  grid.innerHTML = regions.map(rddCard).join('');
  bindMonArt(grid);
}

/* ================= v1.133：培育屋面板的展示层 =================
 * 这一版只重排「怎么摆」，判定与数据一个字没改：
 * 数据仍来自 nursery-monitor（监测）与 pen-cycle（托管），面板只负责把同一份数据
 * 摊开成玩家能一眼读懂的样子。
 * 玩家原话：「为培育屋监测功能融合托管功能重新设计一套人性化的 ui」。 */

/* 总览条：状态点 + 短标签 + 一句人话。tone = on / wait / off / err */
function nryPhase(tone, label, say) {
  var t = tone || 'off';
  var hero = document.getElementById('nry-hero');
  if (hero && hero.getAttribute('data-tone') !== t) hero.setAttribute('data-tone', t);
  var el = document.getElementById('ns-phase');
  if (!el) return;
  if (el.getAttribute('data-tone') !== t) el.setAttribute('data-tone', t);
  var lb = el.querySelector('.rst');
  if (lb && lb.textContent !== (label || '')) lb.textContent = label || '';
  var sp = el.querySelector('.rt');
  if (sp) {
    var d = say || '';
    if (sp.textContent !== d) sp.textContent = d;
    if (sp.hidden !== !d) sp.hidden = !d;
  }
}

/* 状态小标：把状态行里那一长串「·」拆成一格一格，能数清、能扫读。
 * 每项是 [tone, 文案]，tone = good / wait / warn / ''（空 = 中性灰） */
function nryPills(items) {
  var box = document.getElementById('nry-pills');
  if (!box) return;
  var list = items || [];
  var sig = JSON.stringify(list);
  if (box.__nrySig === sig) return;
  box.__nrySig = sig;
  box.innerHTML = list.map(function (it) {
    return '<i class="nry-pill"' + (it[0] ? ' data-tone="' + it[0] + '"' : '') + '>' +
      nsEsc(it[1]) + '</i>';
  }).join('');
  box.hidden = !list.length;
}

/* 自动化开关折叠头：开了几项一眼可见（默认收起，不用翻进去数） */
function nryCfgMeta(cfg) {
  var el = document.getElementById('nry-cfg-meta');
  if (!el) return;
  var c = cfg || {};
  var on = [];
  if (c.eggTakeAll) on.push('收蛋（含闪）');
  else if (c.autoHatch) on.push('收蛋');
  if (c.eggBerry) on.push('催蛋');
  if (c.shinyBerry) on.push('靛莓果');
  if (c.hud) on.push('看板');
  var txt = on.length ? ('已开 ' + on.length + ' 项 · ' + on.join(' / ')) : '全部关闭';
  if (el.textContent !== txt) el.textContent = txt;
}

/* 一句人话：这一拍到底在干什么、卡在哪。取代以前那条十个「·」串起来的长句。
 * v1.137：多两句 ——
 *   pencyShort：托管这一拍是「果子不够生一颗蛋，先让要训练的练级」（不再说成
 *   「屋里还没有百变怪，产不了蛋」，那是没开托管时的说法）；
 *   cov：监测那边的果子读数，「果子还不够一颗蛋（还差 X，手上只够 Y），先攒着」。 */
function nrySay(lay, sum, pause, cfg, cov, pencyShort) {
  var bits = [];
  var layers = Number(lay && lay.layers) || 0;
  var ditto = !!(lay && lay.hasDitto);
  if (pencyShort && !ditto) {
    bits.push('果子还不够生下一颗蛋' + ((lay && lay.remainMs > 0) ? ('（还差 ' + nsShort(lay.remainMs) + '）') : '') +
      '：先让「要训练」的练级，果子够了自动切回蛋亲代');
  } else if (!(lay && lay.hasDitto)) bits.push('屋里还没有百变怪，产不了蛋');
  else if (!layers) bits.push('还没有能繁殖的亲代，产不了蛋');
  else if (lay.remainMs > 0) bits.push('正在催蛋，还差 ' + nsShort(lay.remainMs));
  else bits.push('正在催蛋，下一颗随时会出来');
  if (cov && !cov.enough && ditto && layers && !(pause && pause.waiting)) {
    bits.push('果子还不够一颗蛋（还差 ' + nsShort(cov.remainMs) +
      '，手上只够 ' + nsShort(cov.capMs) + '），先攒着');
  }
  if (pause && pause.waiting) {
    bits.push(pause.penHold
      ? ('催蛋交给培育屋托管' + (pause.short ? '（' + pause.short + '）' : ''))
      : ('催蛋暂停' + (pause.short ? '（' + pause.short + '）' : '')));
  }
  if (sum.shinyEggs) bits.push(sum.shinyEggs + ' 颗闪光蛋正在孵');
  else if (sum.ready) bits.push(sum.ready + ' 颗孵好了等你收');
  return bits.join('，') + '。';
}

/* 屋里 4 个亲代号位：一个号位一张卡，空位也画出来。
 * 号位 = 培育屋里的真实行号（v1.132 口径，0 号位是百变怪那一行），
 * 所以这里直接用 parents[] 的下标 —— parents[] 就是 save.pension.mons 的原序。
 * 「下一颗闪光」要把预测里的号位（非百变怪从 1 编号）换算回真实行号。 */
function nrySlotsHtml(parents, maxParents, nextShiny) {
  var list = parents || [];
  var max = Math.max(1, Math.min(6, Number(maxParents) || 4));
  var breedRows = [];
  list.forEach(function (p, i) { if (p && p.canLay) breedRows.push(i); });
  var byRow = {};
  var rows = (nextShiny && nextShiny.eachList) || [];
  rows.slice().sort(function (a, b) {
    return (Number(a && a.k) || 0) - (Number(b && b.k) || 0);
  }).forEach(function (r) {
    if (!r || !r.parent || r.parent.slot == null) return;
    if (r.kind !== 'parent' && r.kind !== 'parentBx') return;
    var row = breedRows[(Number(r.parent.slot) || 0) - 1];
    if (row == null) return;
    if (!byRow[row]) byRow[row] = { k: Number(r.k) || 0, kind: r.kind };
  });

  var out = [];
  for (var i = 0; i < max; i++) {
    var p = list[i];
    if (!p) {
      out.push('<li class="nry-slot empty" data-row="' + i + '">' +
        '<span class="nry-slot-n">' + i + '</span>' +
        '<span class="nry-slot-b">' +
        '<span class="nry-slot-nm">空着</span>' +
        '<span class="nry-slot-sub">' +
        (i === 0 ? '百变怪位：放一只百变怪才会产蛋' : '放一只可繁殖亲代进来就会开始产蛋') +
        '</span></span></li>');
      continue;
    }
    var tags = '';
    if (p.ditto) tags += '<i class="nry-tag ditto">百变怪</i>';
    else if (p.canLay) tags += '<i class="nry-tag lay">可繁殖</i>';
    if (p.shiny) tags += '<i class="nry-tag sh">闪光</i>';
    if (!p.canLay && !p.ditto) tags += '<i class="nry-tag bad">生不了蛋</i>';
    var sub;
    if (p.ditto) sub = '提供产蛋 · 不吃果';
    else if (!p.canLay) sub = '这只不能繁殖，占着号位也不产蛋';
    else if (byRow[i]) {
      sub = '下一颗闪光 k=' + byRow[i].k + ' · ' +
        (byRow[i].kind === 'parentBx' ? '吃果闪光亲代' : '闪光亲代');
    } else sub = '下一颗闪光还没轮到它';
    var xp = (p.xpPct == null ? p.gauge : p.xpPct);
    var xpNum = (xp == null) ? null : Math.max(0, Math.min(100, xp));
    out.push('<li class="nry-slot' + (p.shiny ? ' sh' : '') + (p.ditto ? ' ditto' : '') +
      '" data-row="' + i + '">' +
      '<span class="nry-slot-n">' + i + '</span>' +
      '<span class="nry-slot-art">' + (p.id ? monArtHtml(p.id, p.shiny) : '') + '</span>' +
      '<span class="nry-slot-b">' +
      '<span class="nry-slot-nm">' + nsEsc(p.name) + (p.shiny ? shinyIco() : '') + tags + '</span>' +
      '<span class="nry-slot-sub">' + nsEsc(sub) + '</span>' +
      (xpNum == null ? '' : '<span class="nry-slot-xp"><i style="width:' + xpNum + '%"></i></span>') +
      '</span>' +
      '<span class="nry-slot-lv">' + (p.level ? ('Lv.' + p.level) : '—') + '</span>' +
      '</li>');
  }
  return out.join('');
}

/* 蛋位：一颗蛋一格，可孵绿框 / 闪光金框 / 空位虚线。 */
function nryEggsHtml(eggs, maxEggs) {
  var list = (eggs || []).slice();
  var max = Math.max(1, Math.min(6, Number(maxEggs) || 4));
  if (!list.length) {
    return '<li class="nry-egg empty">培育屋里还没有蛋（放百变怪 + 可繁殖亲代就会开始产蛋）</li>';
  }
  var out = [];
  for (var i = 0; i < max; i++) {
    var e = list[i];
    if (!e) {
      out.push('<li class="nry-egg empty"><b class="nry-egg-i">' + (i + 1) + '</b>' +
        '<span class="nry-egg-b"><span class="nry-egg-nm">空蛋位</span></span></li>');
      continue;
    }
    var pct = Math.max(0, Math.min(100, e.pct || 0));
    out.push('<li class="nry-egg' + (e.shiny ? ' sh' : '') + '"' +
      ' data-st="' + (e.ready ? 'ready' : 'run') + '">' +
      '<b class="nry-egg-i">' + (i + 1) + '</b>' +
      '<span class="nry-egg-art">' + (e.id ? monArtHtml(e.id, e.shiny) : '') + '</span>' +
      '<span class="nry-egg-b">' +
      '<span class="nry-egg-nm">' + nsEsc(e.name) + (e.shiny ? shinyIco() : '') + '</span>' +
      '<span class="nry-egg-bar"><i style="width:' + pct + '%"></i></span>' +
      '</span>' +
      '<span class="nry-egg-t">' + (e.ready ? '可孵' : nsShort(e.remainMs)) + '</span>' +
      '</li>');
  }
  return out.join('');
}

function renderNursery(n) {
  if (!n || !n.ok) {
    var nsBlankKey = n ? 'no-save' : 'no-hook';
    if (blankShown.nursery !== nsBlankKey) {
      blankShown.nursery = nsBlankKey;
      setBrief('#brief-nursery', n ? '读不到存档' : '未连接', 'err');
      /* v1.133：总览条改由 nryPhase 驱动（状态点 + 短标签 + 一句人话） */
      nryPhase('err', n ? '读不到存档' : '未连接',
        n ? '读不到游戏存档：先打开游戏页并登录。' : '打开 Poke\'Catch 页面后可用。');
      nryPills([]);
      var briefOff = document.querySelector('#brief-nursery');
      if (briefOff && briefOff.classList.contains('ns-brief-gold')) {
        briefOff.classList.remove('ns-brief-gold');
      }
      ['#ns-eggs-n', '#ns-ready', '#ns-soon', '#ns-laid']
        .forEach(function (id) { nsSet(id, '—'); });
      nsSet('#ns-egg-meta', '');
      /* v1.119：卡片底部那行状态说明（#ns-note）已按玩家要求删除，
         原因信息全部写在上面第二行运行状态里。 */
      var tips = n ? '读不到存档' : '未连接游戏页';
      $('#ns-eggs').innerHTML = '<li class="nry-egg empty">' + tips + '</li>';
      $('#ns-parents').innerHTML = '<li class="nry-slot empty">' +
        '<span class="nry-slot-b"><span class="nry-slot-nm">' + tips + '</span></span></li>';
      nsEvents = [];
      renderEventLog(true);
      var oddsOff = $('#ns-odds');
      if (oddsOff) oddsOff.innerHTML = NS_ODDS_EMPTY;
      var predOff = $('#ns-next-shiny');
      if (predOff) predOff.textContent = '—';
      var seqRowsOff = $('#ns-seq-rows');
      if (seqRowsOff) seqRowsOff.innerHTML = '';
      window.__nsLastPred = null;
      $('#ns-stats').innerHTML = '';
      nurserySig = '';
    }
    return;
  }
  blankShown.nursery = '';

  nurserySyncCfgUI(n.cfg);
  var s = n.slots || {}, sum = n.summary || {}, lay = n.laying || {};
  var sh = n.shiny || {}, st = n.stats || {}, game = n.game || {};
  var eggs = n.eggs || [], parents = n.parents || [], events = n.events || [];

  nsSet('#ns-eggs-n', s.eggs + ' / ' + s.maxEggs);
  nsSet('#ns-ready', sum.ready + ' / ' + sum.shinyEggs);
  /* v1.25：「下一颗闪光」格改为显示相对颗数「再过 N 颗」（N = k - laid），
   * 不再写产蛋序号 k；旁边第 4 格仍显示自己的孵蛋 K（laid）。 */
  var nextK = nsNextFlashK(n.nextShiny);
  var laidK = Number.isFinite(n.nextShiny && n.nextShiny.laid) ? n.nextShiny.laid : null;
  var nextStep = (nextK != null && laidK != null) ? Math.max(0, nextK - laidK) : null;
  nsSet('#ns-soon', nextStep != null
    ? (nextStep === 0 ? '下一颗' : ('再过 ' + nextStep + ' 颗'))
    : (nextK != null ? ('第 ' + nextK + ' 颗') : '—'));
  nsSet('#ns-laid', laidK != null ? String(laidK) : '—');
  var readyEl = $('#ns-ready');
  if (readyEl) {
    var nsReadyCls = sum.shinyEggs ? 'gold' : '';
    if (readyEl.className !== nsReadyCls) readyEl.className = nsReadyCls;
  }
  /* 第九十七批：玩家要求删掉「生蛋进度 …」那条长说明（连同上面的进度条），
   * 生蛋进度仍然写在第二行运行状态里（「· 生蛋 100%」），数据没丢。 */
  nsSet('#ns-egg-meta', '空位 ' + (s.freeEggs || 0) + ' · 时钟' + (n.clock && n.clock.src === 'dom' ? '已校准' : '估算'));
  /* v1.103：按玩家要求删掉「等级与经验进度取自培育屋页面」与概率框里那段长说明，
     面板只留功能本身（档位对照仍在概率框里）。 */
  /* 第七十九批：把「这一拍为什么没收蛋」也写出来 —— 以前只写「正在读培育屋页面」，
   * 玩家只能看到催蛋在吃果子，完全不知道收蛋卡在哪一步。 */
  /* v1.95：催蛋暂停（只等、不关开关）也要写进状态行 */
  var nsPause = n.pause || null;
  /* 第二十批：第二行运行状态 + 右上角徽标
   * v1.119：卡片底部那行说明（#ns-note）已删，原来只写在那里面的
   * 「收蛋为什么没收 / 正在催蛋」并进这一行的尾部，信息一条不丢。 */
  var nsEggs = Number(s.eggs) || 0;
  var nsCfg = n.cfg || {};
  /* v1.133：状态行不再用「·」堆一串 —— 拆成「短标签 + 一句人话 + 一排小标」。
   * 以前那一条十个「·」串起来，玩家读不到底；现在主线只有一句，
   * 其余（开了哪些自动化、收蛋卡在哪一步）变成一格一格的小标。 */
  var nryTone = nsPause ? 'wait' : 'on';
  /* v1.137：托管这一拍是不是「果子不够生一颗蛋 → 先让要训练的练级」 */
  var pencyNow = window.__pencyLast || null;
  var pencyShort = !!(pencyNow && pencyNow.on && pencyNow.ext && pencyNow.ext.layShort);
  nryPhase(nryTone, nsPause ? '催蛋暂停' : '运行中',
    nrySay(lay, sum, nsPause, nsCfg, n.berryCover || null, pencyShort));
  var nryPillList = [];
  if (nsCfg.eggTakeAll) nryPillList.push(['good', '自动收蛋（含闪光）']);
  else if (nsCfg.autoHatch) nryPillList.push(['good', '自动收蛋（不含闪光）']);
  if (nsCfg.eggBerry) nryPillList.push(['good', '自动吃果催蛋']);
  /* v1.160：果子攒够一颗蛋再喂已并进催蛋逻辑（恒开），不再单独列药丸 */
  if (nsCfg.shinyBerry) nryPillList.push(['good', '靛莓果闪光']);
  if (nsCfg.keepSlots > 0) nryPillList.push(['', '催蛋留 ' + nsCfg.keepSlots + ' 个空蛋位']);
  if (nsCfg.waitFlipShiny) nryPillList.push(['', '吃果闪交给托管']);
  if (nsCfg.skipPlain) nryPillList.push(['', '普通亲代交给托管']);
  if (lay.active) nryPillList.push(['', '生蛋 ' + lay.pct + '%']);
  if (n.feeding) nryPillList.push(['wait', '正在催蛋']);
  if (n.eggWhy) nryPillList.push(['warn', '收蛋：' + n.eggWhy]);
  nryPills(nryPillList);
  nryCfgMeta(nsCfg);
  /* v1.95：催蛋暂停时右上角固定写「催蛋暂停，等待中」；
   * 注意暂停只是等，开关不会因此被关掉（玩家明确要求）。 */
  setBrief('#brief-nursery', (nsPause && nsPause.waiting)
    ? '催蛋暂停，等待中'
    : (sum.shinyEggs
      ? ('运行中 · ✦ ' + sum.shinyEggs + ' 只闪耀')
      : ('运行中 · ' + (sum.ready ? ('可孵 ' + sum.ready) : (nsEggs + ' 颗蛋')))),
    (nsPause && nsPause.waiting) ? 'wait' : 'on');
  /* 第一处：有闪光蛋时，右上角摘要换成金色艺术字。
   * 先判断再改：classList.remove 即使 token 不存在也会产生一次 attribute mutation，
   * 一秒一次的无意义写入会让这个摘要节点跟着读秒动。 */
  var brief = document.querySelector('#brief-nursery');
  if (brief) {
    var nsGold = brief.classList.contains('ns-brief-gold');
    if (sum.shinyEggs && !nsGold) brief.classList.add('ns-brief-gold');
    else if (!sum.shinyEggs && nsGold) brief.classList.remove('ns-brief-gold');
  }

  // 面板每秒拉一次状态，签名没变就不重绘列表，避免滚动位置跳动
  var sig = JSON.stringify([
    s.eggs, s.maxEggs, s.parents, s.maxParents, sum.ready, sum.shinyEggs,
    Math.floor((sum.soonestMs || 0) / 60000), Math.floor((lay.remainMs || 0) / 60000), lay.pct,
    game.hatched, st.eggsSeen, st.shinySeen, st.hatched, st.removed, st.autoHatched, st.autoFed,
    sh.label, sh.currentKey, (n.offspring || []).length,
    eggs.map(function (e) { return [e.uid, e.ready, e.shiny, Math.floor(e.remainMs / 60000), Math.floor(e.pct)]; }),
    parents.map(function (p) { return [p.uid, p.shiny, p.level, p.gauge, p.xpPct, p.canLay, p.ditto]; }),
    /* v1.133：号位卡上写着「下一颗闪光 k=…」，预测一变就得重画 */
    s.maxParents, s.maxEggs,
    (n.nextShiny && n.nextShiny.laid),
    ((n.nextShiny && n.nextShiny.eachList) || []).slice(0, 6).map(function (r) {
      return [r && r.k, r && r.kind, r && r.parent && r.parent.slot];
    }),
    events.slice(0, 12).map(function (ev) { return [ev.t, ev.text]; })
  ]);
  /* 蛋序列 + 闪光蛋预测（合并自文件2）：放在签名 return 之前，确保每次都拿到最新推算 */
  nsRenderSequence(n.nextShiny);
  nsRenderPrediction(n.nextShiny);
  if (sig === nurserySig) return;
  nurserySig = sig;

  /* v1.133：蛋位与亲代号位都改成「一坑一格」的卡，空位也画出来 ——
   * 玩家一眼就能数「4 个坑里坐了谁、还空几个」，不用去名单里对人数。 */
  $('#ns-eggs').innerHTML = nryEggsHtml(eggs, s.maxEggs);
  $('#ns-parents').innerHTML = nrySlotsHtml(parents, s.maxParents, n.nextShiny);
  bindMonArt($('#ns-eggs'));
  bindMonArt($('#ns-parents'));

  /* 直白版闪光概率：当前这组亲代能孵出什么、每颗蛋多少概率、各档位对照 */
  var offs = n.offspring || [];
  var odds = sh.odds || [];
  var curKey = sh.currentKey || 'base';
  var lead = '当前培育屋里的 <b>' + (s.parents || 0) + '</b> 只亲代，' +
    '每产出一颗蛋，孵出闪光宝可梦的概率是 <b>' + nsEsc(sh.label || '—') + '</b>' +
    (sh.avgEggs ? '（平均约 ' + sh.avgEggs + ' 颗出 1 只）' : '') + '。';
  var oddHtml = '<div class="od-lead">' + lead + '</div>';
  if (offs.length) {
    oddHtml += '<div class="od-row"><span>能孵出的宝可梦（' + offs.length + ' 种）</span><b>' +
      offs.slice(0, 3).map(function (o) {
        return monArtHtml(o.id, false, 'mon-art-s') + nsEsc(o.name);
      }).join('、') +
      (offs.length > 3 ? ' 等' : '') + '</b></div>';
    oddHtml += '<div class="od-row hit"><span>上面每一种的闪光概率</span><b>' +
      nsEsc(sh.label || '—') + ' / 颗</b></div>';
  } else {
    oddHtml += '<div class="od-row"><span>可孵出的宝可梦</span><b>需放入百变怪 + 可繁殖亲代</b></div>';
  }
  odds.forEach(function (o) {
    oddHtml += '<div class="od-row' + (o.key === curKey ? ' hit' : '') + '">' +
      '<span>' + (o.key === curKey ? '✓ ' : '') + nsEsc(o.label) + '</span><b>' +
      nsEsc(o.text) + '</b></div>';
  });
  /* v1.58：改成四档解释（普通 / 吃果普通 / 闪光 / 吃果闪光），与两张预测表的
     文案 + 配色一一对应，展开即可读到每档口径。
     v1.105：按玩家给的文案重写——每档只说清「能孵出什么 + 要不要吃果 + 概率」，
     不再写「基础 / ×2 / 约 6.25%」这类解释性文字。 */
  oddHtml += '<div class="od-why"><b>四种蛋闪类型是什么意思</b>' +
    '<div><i class="od-pill od-pill-t1">普通亲代</i>自选任意可繁殖宝可梦，生产闪光后代。概率 1/512</div>' +
    '<div><i class="od-pill od-pill-t2">吃果普通亲代</i>自选任意可繁殖宝可梦，生产闪光后代。需要喂食靛莓果概率 ×2，概率 1/256</div>' +
    '<div><i class="od-pill od-pill-t3">闪光亲代</i>自选任意可繁殖闪光宝可梦，生产闪光后代。概率 1/16</div>' +
    '<div><i class="od-pill od-pill-t4">吃果闪光亲代</i>自选任意可繁殖闪光宝可梦，生产闪光后代。需要喂食靛莓果概率 ×2，概率 1/8</div>' +
    '</div>';
  /* v1.135：这里原来还有一条讲「打勾 = 当前命中的档位 / 概率按每颗蛋算」的脚注，
   * 按玩家要求删掉（四档说明上面已经写全）。 */
  var oddsEl = $('#ns-odds');
  if (oddsEl) { oddsEl.innerHTML = oddHtml; bindMonArt(oddsEl); }

  var observed = st.eggsSeen || 0;
  var realRate = observed ? (Math.round((st.shinySeen || 0) / observed * 10000) / 100) + '%' : '—';
  $('#ns-stats').innerHTML =
    '<div><span>实测闪光</span><b>' + (st.shinySeen || 0) + ' / ' + observed + ' · ' + realRate + '</b></div>' +
    '<div><span>亲眼见过的新蛋</span><b>' + observed + ' 颗</b></div>' +
    '<div><span>自动孵蛋 / 自动喂果</span><b>' + (st.autoHatched || 0) + ' 颗 / ' +
      (st.autoFed || 0) + ' 颗</b></div>';

  /* v1.135：监测侧的「最近事件」不再单独摊一块，交给 renderEventLog() 和托管侧的
   * 「最近动作」合并成一份（玩家要求：两个最近事件合并显示）。 */
  nsEvents = events.slice(0, 12);
  renderEventLog();
}

/* ---------------- v1.135：最近事件合并列表 ----------------
 * 培育屋监测（新蛋 / 孵化 / 闪光 / 催蛋）和托管（换人 / 收蛋 / 启停）本来各摊一块，
 * 玩家要求合并成一份：两边各把最近 12 条交进来，这里按时间倒序拼在一起，
 * 同一时刻的就按「监测在前、托管在后」的稳定顺序。签名没变就不重画。 */
var nsEvents = [], pencyEvents = [], eventLogSig = '';

function renderEventLog(force) {
  var box = document.getElementById('ns-events');
  if (!box) return;
  var all = [];
  (nsEvents || []).forEach(function (ev) {
    if (!ev) return;
    all.push({ t: Number(ev.t) || 0, text: String(ev.text || ''), sh: !!ev.shiny, good: false, n: Number(ev.n) || 0 });
  });
  (pencyEvents || []).forEach(function (ev) {
    if (!ev) return;
    all.push({ t: Number(ev.t) || 0, text: String(ev.text || ''), sh: false, good: ev.tone === 'good', n: 0 });
  });
  all.sort(function (a, b) { return b.t - a.t; });
  all = all.slice(0, 12);
  var sig = all.map(function (e) {
    return e.t + '|' + e.text + '|' + e.n + (e.sh ? 'S' : '') + (e.good ? 'G' : '');
  }).join('#');
  if (!force && sig === eventLogSig) return;
  eventLogSig = sig;
  box.innerHTML = all.length
    ? all.map(function (e) {
      var cls = e.sh ? ' class="sh"' : (e.good ? ' class="rd"' : '');
      return '<li' + cls + '>' +
        '<span class="tm">' + nsEsc(fmtTime(e.t)) + '</span>' +
        '<span class="nm">' + nsEsc(e.text) + '</span>' +
        (e.n > 1 ? '<span class="xn" title="同类事件已发生 ' + e.n + ' 次">×' + e.n + '</span>' : '') +
        '</li>';
    }).join('')
    : '<li class="empty">还没有新事件</li>';
}

/* ---------------- v1.116：培育屋托管（「我的循环」） ----------------
 * 这里只做两件事：**编辑名单**（上移 / 下移 / 删 / 推荐）和**起停**。
 * 真正的换人、收蛋、催蛋由页面里的 pen-cycle.js 干（它调游戏自己的培育屋接口，
 * 不切页、不点按钮，所以玩家在冒险页打怪时也在跑）。
 *
 * 重画策略：每秒一轮状态里挑出「跟画面有关」的那几样拼签名，签名没变就整块跳过 ——
 * 搜索框正在输入时不会被每秒重建的列表冲掉（培育屋监测那张卡也是同一套做法）。 */
var pencySig = '';
var pencyNoDataAt = 0;         // v1.135：第一次发现「还没读到培育屋」的时刻（用来区分「慢一拍」和「真读不到」）
var pencyKind = 'train';       // 添加区当前页签：train / parents
var pencyQ = '';               // 搜索词
var pencyQTimer = null;

var PENCY_RANK = ['', 'R1', 'R2', 'R3', 'R4', 'R5'];

function pencyName(id) {
  var d = window.PCG_DEX_DATA;
  if (d && typeof d.name === 'function') {
    try { var v = d.name(id); if (v) return v; } catch (e) { /* ignore */ }
  }
  return id ? ('#' + id) : '读不到';
}

/* 蛋亲代名单每一行自己的第二行（家族 / 下一颗闪光）由 pencyParSub() 生成；
 * v1.135：原来那段「蛋亲代什么时候进培育屋」的整段说明按玩家要求删掉了。 */

/* v1.131：蛋亲代那一行下面补一句 —— 闪光家族点了几格 / 下一颗闪光什么时候落到它身上。
 * 文案和「闪光蛋预测」面板同一套四档叫法（闪光亲代 / 吃果闪光亲代）。 */
function pencyParSub(m) {
  var bits = [];
  var fam = m.famTotal ? ('闪光家族 ' + (m.famGot || 0) + ' / ' + m.famTotal) : '闪光家族 —';
  if (m.famDone) {
    bits.push('<span class="pency-gold">' + fam + ' · 已生满</span>');
    bits.push('号位让给下一只');
  } else {
    bits.push(fam);
    if (m.slot != null) {
      if (m.nextK != null) {
        bits.push('下一颗闪光 k=' + m.nextK + ' · ' +
          (m.nextKind === 'parentBx' ? '吃果闪光亲代' : '闪光亲代'));
      } else {
        bits.push('下一颗闪光：预测范围内没命中');
      }
    } else if (m.inPen) {
      bits.push('这个号位不参与抽签');
    } else {
      bits.push('还没进培育屋');
    }
  }
  return '<span class="pency-sub">' + bits.join('<i class="pency-gap">·</i>') + '</span>';
}

/* 名单里的一行：立绘 + 名字 + 等阶 + 状态小标 + 等级 + 上下移/删除
 * v1.131：蛋亲代也有 ▲▼（改优先级）；名字旁边写清现在几号位，下面一行写家族与下一颗闪光。 */
function pencyRow(m, kind, i, total) {
  var uid = nsEsc(m.uid);
  var nm = pencyName(m.id);
  var isPar = kind === 'parents';
  var cls = 'pency-row' + (m.shiny ? ' sh' : '') + (m.team ? ' rd' : '') + (isPar ? ' pency-par-row' : '');
  var tags = '';
  if (m.rank) tags += '<i class="pency-rank">' + (PENCY_RANK[m.rank] || ('R' + m.rank)) + '</i>';
  if (isPar) {
    /* v1.132：号位是培育屋里的真实行号（0 / 1 / 2 / 3，0 号位是百变怪），0 也要显示 */
    if (m.slot != null) tags += '<span class="pency-chip on">' + m.slot + '号位</span>';
    else if (m.inPen) tags += '<span class="pency-chip on">在培育屋</span>';
    else tags += '<span class="pency-chip">排队中</span>';
    if (m.shiny && !m.famDone) tags += '<span class="pency-chip fam">闪光亲代</span>';
  } else if (m.inPen) {
    tags += '<span class="pency-chip on">在培育屋</span>';
  }
  if (m.team) tags += '<span class="pency-chip bad">在队伍里</span>';
  if (m.known && isPar && (m.lays === false || m.noEgg)) {
    tags += '<span class="pency-chip bad">生不了蛋</span>';
  }
  if (m.known && kind === 'train' && m.level >= 100) tags += '<span class="pency-chip">已满级</span>';
  var art = m.id ? monArtHtml(m.id, m.shiny) : '';
  var acts = '';
  /* ▲▼：训练名单按等级排队，蛋亲代按「谁先占闪光号位」排队 —— 两张表都是上移更高 */
  if (kind === 'train' || isPar) {
    acts += '<button type="button" data-pency-op="up" data-kind="' + kind + '" data-uid="' + uid + '"' +
      (i === 0 ? ' disabled' : '') + ' title="上移（提高优先级）">▲</button>';
    acts += '<button type="button" data-pency-op="down" data-kind="' + kind + '" data-uid="' + uid + '"' +
      (i >= total - 1 ? ' disabled' : '') + ' title="下移（降低优先级）">▼</button>';
  }
  acts += '<button type="button" data-pency-op="del" data-kind="' + kind + '" data-uid="' + uid +
    '" title="从名单里删掉">✕</button>';
  if (isPar) {
    return '<li class="' + cls + '">' + art +
      '<span class="pency-body"><span class="nm">' + nsEsc(nm) + tags + '</span>' +
      pencyParSub(m) + '</span>' +
      '<span class="tm">' + (m.level ? ('Lv.' + m.level) : '—') + '</span>' +
      '<span class="pency-acts">' + acts + '</span></li>';
  }
  return '<li class="' + cls + '">' + art +
    '<span class="nm">' + nsEsc(nm) + tags + '</span>' +
    '<span class="tm">' + (m.level ? ('Lv.' + m.level) : '—') + '</span>' +
    '<span class="pency-acts">' + acts + '</span></li>';
}

/* 添加区：候选宝可梦（搜索 + 三档排序，和「推荐」同一套口径） */
function pencyPickHtml(p) {
  var cfg = p.cfg || {};
  var pool = (p.pool || []).slice();
  var kind = pencyKind;
  var cur = (kind === 'parents' ? (cfg.parents || []) : (cfg.train || []));
  var curSet = {};
  cur.forEach(function (u) { curSet[String(u)] = 1; });
  var q = String(pencyQ || '').trim().toLowerCase();
  var list = pool.filter(function (m) {
    if (!m || !m.uid) return false;
    if (m.team) return false;                       // 队伍里的：游戏不让放
    /* v1.174:满级异色要能看见、能加进名单 —— 只挡「满级且非异色」的。
     * 引擎侧 pen-cycle 把满级异色收进 trainFull,排在未满级后面,
     * 所以加进来也不会抢走未满级替补的位置。 */
    if (kind === 'train' && Number(m.level) >= 100 && !m.shiny) return false;
    if (kind === 'parents' && (m.id === 132 || m.noEgg || m.lays === false)) return false;
    if (q) {
      var nm = pencyName(m.id) + ' ' + m.id;
      if (nm.toLowerCase().indexOf(q) < 0) return false;
    }
    return true;
  });
  list.sort(function (a, b) {
    if (!!b.shiny !== !!a.shiny) return (b.shiny ? 1 : 0) - (a.shiny ? 1 : 0);
    if (Number(b.rank) !== Number(a.rank)) return Number(b.rank) - Number(a.rank);
    if (Number(b.level) !== Number(a.level)) return Number(b.level) - Number(a.level);
    return Number(a.id) - Number(b.id);
  });
  var shown = list.slice(0, 90);
  if (!shown.length) return '<div class="empty">没有符合条件的宝可梦</div>';
  return shown.map(function (m) {
    var inList = !!curSet[String(m.uid)];
    return '<button type="button" data-pency-pick="' + nsEsc(m.uid) + '"' +
      (inList ? ' class="in" disabled' : '') + ' title="' + nsEsc(pencyName(m.id)) + '">' +
      (m.id ? monArtHtml(m.id, m.shiny) : '') +
      '<span class="nm">' + nsEsc(pencyName(m.id)) + (m.shiny ? ' ✨' : '') + '</span>' +
      '<span class="lv">' + (m.rank ? (PENCY_RANK[m.rank] || '') + ' · ' : '') + 'Lv.' + m.level +
        (kind === 'train' && Number(m.level) >= 100 ? ' · 已满级' : '') + '</span>' +
      (inList ? '<span class="lv">已在名单</span>' : '') +
      '</button>';
  }).join('');
}

function renderPenCycle(p) {
  window.__pencyLast = p || null;
  if (!p) {
    /* v1.134：以前这里写「培育屋托管模块没加载」、徽标又留着 0 / 0 ——
     * 玩家一眼看过去就是「我的名单被清空了 / 插件坏了」。
     * 其实名单一直在 chrome.storage 里，刷新一次游戏页就能原样拿回来。
     * 这里改成说实话 + 给一个能点的动作，徽标用「—」表示「还不知道」，不是「0 只」。 */
    runLine('#pency-phase', 'wait', null, '点标题栏那颗刷新图标刷新一次游戏页');
    nsSet('#pency-train-n', '—');
    nsSet('#pency-par-n', '—');
    nsSet('#pency-brief', '—');
    pencyNoDataAt = 0;
    /* 列表 / 候选池也别留着「列表为空」那句 —— 那是「真的一只都没有」的说法，
     * 现在只是「还不知道」。这里明确写「刷新后才看得到」，并再说一遍名单没丢。 */
    ['#pency-train', '#pency-par'].forEach(function (sel) {
      var box = $(sel);
      if (!box) return;
      var row = '<li class="empty">刷新一次游戏页后才看得到名单（名单没丢）</li>';
      if (box.innerHTML !== row) box.innerHTML = row;
    });
    var pick0 = $('#pency-pick');
    if (pick0) {
      var pkHtml = '<div class="empty">刷新一次游戏页后才能列出宝可梦（名单没丢）</div>';
      if (pick0.innerHTML !== pkHtml) pick0.innerHTML = pkHtml;
    }
    nsSet('#pency-note', pageStale
      ? ('游戏页里还在跑旧脚本（v' + pageVer + '），托管没法读名单：' +
        '点标题栏那颗金色刷新图标刷新一次游戏页，名单不会丢。')
      : (pageBootError
        ? ('页面读状态出错（' + pageBootError + '）：刷新一次游戏页再看；名单存在本地，不会丢。')
        : '页面里的托管模块没起来：刷新一次游戏页再看；名单存在本地，不会丢。'));
    /* 托管侧的动作读不到就别留在合并列表里（监测侧的照旧显示） */
    pencyEvents = [];
    renderEventLog();
    return;
  }
  /* v1.117：不再有 hatch / berries / myrte 三个开关要从 cfg 回写，cfg 这份就不取了 */
  var lists = p.lists || {};
  var train = lists.train || [];
  var parents = lists.parents || [];
  var stats = p.stats || {};
  var pen = p.pen || null;
  var events = p.events || [];
  var ext = p.ext || {};

  /* 状态行（v1.117 起托管并进「培育屋监测」卡内，没有自己的卡片摘要行） */
  if (p.on) {
    var tone = p.tone === 'warn' || p.tone === 'err' ? p.tone : 'on';
    runLine('#pency-phase', tone, tone === 'warn' ? '暂停' : (tone === 'err' ? '异常' : '运行中'),
      p.status || '正在跑');
  } else {
    runLine('#pency-phase', 'off', null, '按名单自动换人');
  }
  var note = p.why || '';
  /* v1.136：按钮排到说明行上面去了，方位词跟着改 */
  if (!p.on && !note) note = '点上面的「开启后台培育屋」就开始按名单换人';
  /* v1.135：读培育屋这件事和「开不开托管」没关系 —— 面板一打开就一直在读，
   * 所以还没读到的时候只说「正在读」，别一上来就喊「读不到」。
   * 超过 8 秒还是空的才按读不到处理（真正的游戏页没登录 / 没加载完）。 */
  var noData = !p.ok;
  if (noData) { if (!pencyNoDataAt) pencyNoDataAt = Date.now(); } else { pencyNoDataAt = 0; }
  var noDataLong = noData && (Date.now() - pencyNoDataAt > 8000);
  /* v1.135：刚打开的那一两秒，名单区自己就写着「正在读取培育屋…」，
   * 下面这行别再重复一遍（同一句话在卡上出现两次，看着像卡住了）。 */
  var readingShort = !p.on && noData && !noDataLong && !p.err;
  if (!p.on && noData) {
    note = p.err
      ? p.err
      : (noDataLong ? '读不到培育屋：先打开游戏页并登录' : '');
  }
  /* v1.178:托管只管换人/训练,不再自己收蛋喂果 —— 这两件事一律由「培育屋监测」负责。
   * 这里提示玩家去监测卡开对应开关(开关没开就没人收蛋/喂果,不是托管忘了做)。 */
  if (!readingShort) {
    note += (note ? '｜' : '') + '收蛋、喂果由「培育屋监测」负责（在监测卡开启自动收蛋 / 自动吃果催蛋）';
  }
  nsSet('#pency-note', note);
  /* v1.137：折叠头那一行 —— 收起时也知道托管现在在干什么（正在训练 / 正在蛋亲代孵蛋）。 */
  nsSet('#pency-brief', p.on ? (p.status || '运行中') : (noDataLong ? '未开启 · 读不到培育屋' : '未开启'));

  /* 签名：只有这些变了才重画列表（搜索框、页签是玩家的现场状态，不能被冲掉） */
  var sig = JSON.stringify([
    p.on, p.status, p.why, p.ok, noDataLong,
    train.map(function (m) { return m.uid + ':' + m.id + ':' + m.level + ':' + (m.inPen ? 1 : 0) + ':' + (m.team ? 1 : 0); }),
    parents.map(function (m) {
      return m.uid + ':' + m.id + ':' + m.level + ':' + (m.inPen ? 1 : 0) + ':' + (m.team ? 1 : 0) +
        ':' + (m.slot == null ? 'x' : m.slot) + ':' + (m.famGot || 0) + '/' + (m.famTotal || 0) + (m.famDone ? 'F' : '') +
        ':' + (m.nextK == null ? '-' : m.nextK) + (m.nextKind || '');
    }),
    pen ? [pen.used, pen.open && pen.open.slots, pen.incubators, pen.open && pen.open.eggs, pen.ditto, pen.goal, pen.prog, pen.bx] : null,
    (p.pool || []).length, pencyKind, pencyQ, events.length, events[0] && events[0].t
  ]);
  if (sig === pencySig) return;
  pencySig = sig;

  /* 徽标：页签上一个数量（v1.133 起蛋亲代带上限 2/3）。
   * v1.135：还没读到培育屋、名单又空着的时候写「—」—— 0 只在「真的一只都没有」时才写。 */
  var unknown = noData && !train.length && !parents.length;
  nsSet('#pency-train-n', unknown ? '—' : String(train.length));
  nsSet('#pency-par-n', unknown ? '—' : parents.length + '/3');

  /* v1.135：读不到培育屋时，名单里那几只的名字/等级都还是空的（只有 uid），
   * 以前会画成一排「读不到」的空行，看着像名单丢了。现在改成一句「正在读取」。 */
  var waitRow = '<li class="empty">' +
    (noDataLong ? '读不到培育屋：先打开游戏页并登录' : '正在读取培育屋…') + '</li>';
  var tEl = $('#pency-train');
  if (tEl) {
    tEl.innerHTML = noData ? waitRow
      : (train.length
        ? train.map(function (m, i) { return pencyRow(m, 'train', i, train.length); }).join('')
        : '<li class="empty">列表为空：在下面添加宝可梦</li>');
    bindMonArt(tEl);
  }
  var pEl = $('#pency-par');
  if (pEl) {
    pEl.innerHTML = noData ? waitRow
      : (parents.length
        ? parents.map(function (m, i) { return pencyRow(m, 'parents', i, parents.length); }).join('')
        : '<li class="empty">没有亲代：不产蛋</li>');
    bindMonArt(pEl);
  }

  var pick = $('#pency-pick');
  if (pick) {
    pick.innerHTML = p.ok
      ? pencyPickHtml(p)
      : '<div class="empty">' + (noDataLong
        ? '读不到游戏里的宝可梦：先打开游戏页并登录'
        : '正在读取宝可梦…') + '</div>';
    bindMonArt(pick);
  }

  /* 起停按钮（v1.117 起收蛋 / 催蛋 / 靛莓果不再给开关，托管按游戏规则自己判断何时做） */
  var startBtn = $('#pency-start'), stopBtn = $('#pency-stop');
  if (startBtn) startBtn.disabled = !!p.on;
  if (stopBtn) stopBtn.disabled = !p.on;

  /* v1.135：托管侧的动作并进「最近事件」那一份合并列表 */
  pencyEvents = events.slice(0, 12);
  renderEventLog();
}

/* v1.133：名单区同一时刻只摊一类（要训练 / 蛋亲代），由分段页签切换。
 * 纯 CSS 显隐（`.nry-lists[data-kind]`，元素就是老的 #pency-block），这里只负责把属性写对。 */
function pencySetListKind(kind) {
  var box = document.getElementById('pency-block');
  var k = kind === 'parents' ? 'parents' : 'train';
  if (box && box.getAttribute('data-kind') !== k) box.setAttribute('data-kind', k);
}

/* 名单编辑 / 起停：整块委托，列表每秒重画也不用重新绑 */
(function pencyWire() {
  function send(msg) {
    return sendToTab(msg).then(function (r) {
      pencySig = '';
      if (r && r.text) nsSet('#pency-note', r.text);
      refresh();
      return r;
    });
  }
  function bind(id, handler) {
    var el = document.getElementById(id);
    if (!el || el.__pency) return;
    el.__pency = 1;
    el.addEventListener('click', handler);
  }
  function listHandler(ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('button[data-pency-op]') : null;
    if (!b) return;
    var op = b.getAttribute('data-pency-op');
    var kind = b.getAttribute('data-kind') === 'parents' ? 'parents' : 'train';
    var uid = b.getAttribute('data-uid');
    if (!uid) return;
    if (op === 'del') send({ type: 'pcg-pency-del', kind: kind, uid: uid });
    else send({ type: 'pcg-pency-move', kind: kind, uid: uid, dir: op === 'up' ? -1 : 1 });
  }
  function setup() {
    bind('pency-start', function () { send({ type: 'pcg-pency-start' }); });
    bind('pency-stop', function () { send({ type: 'pcg-pency-stop' }); });
    bind('pency-refresh', function () { send({ type: 'pcg-pency-refresh' }); });
    bind('pency-q-go', function () {
      var q = document.getElementById('pency-q');
      pencyQ = q ? String(q.value || '') : '';
      pencySig = '';
      renderPenCycle(window.__pencyLast);
    });
    var trainEl = document.getElementById('pency-train');
    if (trainEl && !trainEl.__pency) { trainEl.__pency = 1; trainEl.addEventListener('click', listHandler); }
    var parEl = document.getElementById('pency-par');
    if (parEl && !parEl.__pency) { parEl.__pency = 1; parEl.addEventListener('click', listHandler); }
    var pick = document.getElementById('pency-pick');
    if (pick && !pick.__pency) {
      pick.__pency = 1;
      pick.addEventListener('click', function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest('button[data-pency-pick]') : null;
        if (!b) return;
        send({ type: 'pcg-pency-add', kind: pencyKind, uid: b.getAttribute('data-pency-pick') });
      });
    }
    var seg = document.getElementById('pency-kind');
    if (seg && !seg.__pency) {
      seg.__pency = 1;
      seg.addEventListener('click', function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest('button[data-pency-kind]') : null;
        if (!b) return;
        pencyKind = b.getAttribute('data-pency-kind') === 'parents' ? 'parents' : 'train';
        seg.querySelectorAll('button').forEach(function (x) {
          x.classList.toggle('on', x === b);
        });
        /* v1.133：这个页签现在同时管「看哪一类名单」和「往哪一类加」——
         * 以前它只管添加区，名单却是两块一起摊着，玩家得自己在心里对号。 */
        pencySetListKind(pencyKind);
        pencySig = '';
        renderPenCycle(window.__pencyLast);
      });
    }
    var q = document.getElementById('pency-q');
    if (q && !q.__pency) {
      q.__pency = 1;
      q.addEventListener('input', function () {
        if (pencyQTimer) clearTimeout(pencyQTimer);
        pencyQTimer = setTimeout(function () {
          pencyQ = String(q.value || '');
          pencySig = '';
          renderPenCycle(window.__pencyLast);
        }, 220);
      });
    }
  }
  /* 面板是静态 HTML：DOMContentLoaded 之后绑一次就够；每次重画再补一遍（列表节点会被替换） */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
  pencySetListKind(pencyKind);
  window.__pencySetup = setup;
})();

/* ---------------- 第四批：黑市扫货面板 ---------------- */
var marketSig = '';
var marketUiEditAt = 0;
var marketMsg = { at: 0, text: '' };

function mkMoney(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
function mkShinyLabel(v) {
  return v === 'only' ? '只闪光' : (v === 'no' ? '不要闪光' : '闪光不限');
}
function marketCfgFromUI() {
  var box = function (id) { var el = $(id); return !!(el && el.checked); };
  var val = function (id) { var el = $(id); return el ? el.value : ''; };
  return {
    dryRun: box('#mk-dry'),
    /* 第五十五批：自动切黑市页 / 切回原页面 / 最低价优先三项默认开启且隐藏，
     * 这里直接钉死，不读已经删掉的控件；market-sniper.js 的 sanitizeCfg() 同样钉死。 */
    autoOpen: true,
    restoreScreen: true,
    hud: box('#mk-hud'),
    intervalSec: parseInt(val('#mk-interval'), 10) || 60,
    idleSec: parseInt(val('#mk-idle'), 10) || 0,
    /* 「本次最多买 / 保留余额」已按反馈删掉；每条意向默认每轮只买 1 只 */
    maxPerRun: 0,
    reserve: 0,
    sortBy: 'cheap'
  };
}
function marketSyncCfgUI(cfg) {
  // 刚点过开关就别用页面状态把 UI 弹回去
  if (!cfg || Date.now() - marketUiEditAt < 3000) return;
  var checks = { '#mk-dry': 'dryRun', '#mk-hud': 'hud' };
  Object.keys(checks).forEach(function (id) {
    var el = $(id);
    if (!el) return;
    var on = !!cfg[checks[id]];
    if (el.checked !== on) el.checked = on;
  });
  var nums = {
    '#mk-interval': 'intervalSec', '#mk-idle': 'idleSec'
  };
  Object.keys(nums).forEach(function (id) {
    var el = $(id);
    if (el && document.activeElement !== el && String(el.value) !== String(cfg[nums[id]])) {
      el.value = cfg[nums[id]];
    }
  });
  /* 第五十五批：命中排序下拉已经收起，固定最低价优先，不再回填 */
}

function renderMarket(m) {
  var phase = $('#mk-phase');
  var rulesEl = $('#mk-rules');
  if (!phase || !rulesEl) return;
  var scanBtn = $('#mk-scan'), startBtn = $('#mk-now'),
    stopBtn = $('#mk-stop'), clearBtn = $('#mk-clear'), addBtn = $('#mk-add-btn');
  [scanBtn, startBtn, clearBtn, addBtn].forEach(function (b) { if (b) b.disabled = !m; });
  if (stopBtn) stopBtn.disabled = !m || !m.armed;

  if (!m || !m.ok) {
    var mkBlankKey = m ? 'no-save' : 'no-hook';
    if (blankShown.market !== mkBlankKey) {
      blankShown.market = mkBlankKey;
      ['#mk-today', '#mk-left', '#mk-hit', '#mk-bought', '#mk-wallet', '#mk-cache']
        .forEach(function (id) { nsSet(id, '—'); });
      var hitOff = $('#mk-hit');
      if (hitOff) hitOff.className = '';
      runLine('#mk-phase', 'err', null, disconnectedText() + ' · 先打开游戏页并登录');
      nsSet('#mk-sum', m ? '读不到黑市数据' : '打开 Poke\'Catch 页面后可用');
      nsSet('#mk-rule-meta', '');
      nsSet('#mk-hit-meta', '');
      nsSet('#mk-buy-meta', '');
      nsSet('#mk-event-meta', '');
      nsSet('#mk-note', m ? '先打开游戏页并登录' : '打开游戏页后会自动读取黑市商品缓存');
      rulesEl.innerHTML = '<li class="empty">还没有意向</li>';
      var mkMatchesEl0 = $('#mk-matches');
      if (mkMatchesEl0) mkMatchesEl0.innerHTML = '<li class="empty">还没读到商品</li>';
      $('#mk-hits').innerHTML = '<li class="empty">还没买过东西</li>';
      $('#mk-events').innerHTML = '<li class="empty">还没有事件</li>';
      setBrief('#brief-market', '未连接', 'err');
      marketSig = '';
    }
    return;
  }
  blankShown.market = '';

  marketSyncCfgUI(m.cfg);
  var t = m.today || {}, st = m.stats || {}, cfg = m.cfg || {}, K = m.consts || {};
  var buys = K.BUYS || 3, shinyBuys = K.SHINY_BUYS || 1;
  nsSet('#mk-today', (t.n || 0) + ' / ' + buys);
  /* 第一处：只显示「还能买几只闪光」，不再混着普通剩余次数 */
  nsSet('#mk-left', (t.shinyLeft == null ? 0 : t.shinyLeft) + ' / ' + shinyBuys + ' 次');
  var leftEl = $('#mk-left');
  if (leftEl) {
    var mkLeftCls = t.shinyLeft > 0 ? 'gold' : '';
    if (leftEl.className !== mkLeftCls) leftEl.className = mkLeftCls;
  }
  /* 第二处：在售总数 / 其中闪光数 */
  var hitEl = $('#mk-hit');
  nsSet('#mk-hit', (m.listings || 0) + ' / ' + (m.shinyListings || 0));
  if (hitEl) {
    var mkHitCls = m.shinyListings > 0 ? 'gold' : '';
    if (hitEl.className !== mkHitCls) hitEl.className = mkHitCls;
  }
  /* 第三十批：格子窄，「2 只 / 21 800 ₽」会被截断，去掉「只」字 */
  nsSet('#mk-bought', (st.bought || 0) + ' / ' + mkMoney(st.spent) + ' ₽');
  nsSet('#mk-wallet', m.wallet ? mkMoney(m.wallet) + ' ₽' : '—');
  nsSet('#mk-cache', m.cacheAge || '—');
  /* 第二十批：第二行运行状态 + 右上角徽标 */
  runLine('#mk-phase', m.armed ? 'on' : 'off', null,
    m.armed
      ? ((m.phase || '扫货中') + (cfg.dryRun ? '（试运行）' : '') +
        (m.screen ? ' · 正在读黑市页' : ''))
      : (m.unlocked === false ? '黑市还没解锁' : '点「开始扫货」启动'));
  nsSet('#mk-sum', '已扫描 ' + (st.scans || 0) +
    ' 次 · 命中 ' + (st.hits || 0) + ' 次 · 跳过 ' + (st.skipped || 0) +
    ' · 失败 ' + (st.failed || 0) + (m.unlocked ? '' : ' · 黑市未解锁'));
  nsSet('#mk-rule-meta', (m.validRules || 0) + ' 条生效 / ' + (m.rules || []).length + ' 条');
  nsSet('#mk-hit-meta', m.screen ? '正在读黑市页' : '来自商品缓存');
  /* 第三十批：命中商品栏 = 买成的记录（只在内存里，关掉浏览器才清空） */
  var mkBuys = m.buys || [];
  var mkSpentAll = 0;
  mkBuys.forEach(function (b) { mkSpentAll += Number(b.price) || 0; });
  nsSet('#mk-buy-meta', mkBuys.length
    ? ('本次会话 ' + mkBuys.length + ' 笔 · ' + mkMoney(mkSpentAll) + ' ₽')
    : '本次会话');
  nsSet('#mk-event-meta', '本次页面会话');
  var msg = (marketMsg.text && Date.now() - marketMsg.at < 8000) ? marketMsg.text : (m.note || '');
  nsSet('#mk-note', msg);
  var mkHits = (m.matches ? m.matches.length : 0);
  setBrief('#brief-market', m.armed ? ('运行中 · 命中 ' + mkHits) : '未启动',
    m.armed ? 'on' : 'off');

  // 面板每秒拉一次状态，列表签名没变就不重绘，避免滚动位置跳动
  var sig = JSON.stringify([
    m.armed, m.phase, t.n, t.shiny, t.left, t.shinyLeft, m.listings, m.shinyListings,
    st.scans, st.hits, st.bought, st.spent, m.wallet, m.cacheAt,
    (m.rules || []).map(function (r) {
      return [r.id, r.name, r.maxPrice, r.shiny, r.qty, r.enabled, r.bought];
    }),
    (m.matches || []).map(function (h) { return [h.id, h.price, h.handled]; }),
    (m.overBudget || []).map(function (h) { return [h.id, h.price]; }),
    (m.buys || []).map(function (b) { return [b.t, b.label, b.price]; }),
    (m.events || []).slice(0, 10).map(function (e) { return [e.t, e.text, e.level]; })
  ]);
  if (sig === marketSig) return;
  marketSig = sig;

  var html = '';
  var rlist = m.rules || [];
  if (!rlist.length) html = '<li class="empty">还没有意向：填宝可梦 + 意向价格，点「添加」</li>';
  else rlist.forEach(function (r) {
    /* 第三十批：数量 + 已买数量写进名字下面一行，别把价格 / 删按钮挤出去 */
    html += '<li class="' + (r.enabled ? '' : 'off') + '">' +
      '<input class="mk-tog" type="checkbox" data-act="toggle" data-id="' + nsEsc(r.id) + '"' +
        (r.enabled ? ' checked' : '') + ' title="启用 / 停用">' +
      '<span class="nm">' + nsEsc(r.name) + ' <span class="tag">' +
        nsEsc(mkShinyLabel(r.shiny)) + '</span>' +
        '<em class="mk-meta" title="这条意向总共要买几只（买够就自动移出意向表）">意向 ' +
        (r.qty || 1) + ' · 已买 ' + (r.bought || 0) + '</em></span>' +
      '<span class="pr">≤ ' + mkMoney(r.maxPrice) + ' ₽</span>' +
      '<button class="mk-act del" type="button" data-act="remove" data-id="' +
        nsEsc(r.id) + '">删</button></li>';
  });
  rulesEl.innerHTML = html;

  html = '';
  var hits = m.matches || [];
  if (!hits.length) html = '<li class="empty">还没有符合意向的在售商品</li>';
  else hits.slice(0, 12).forEach(function (h) {
    html += '<li class="' + (h.shiny ? 'sh ' : '') + (h.handled ? 'done' : '') + '">' +
      '<span class="nm">' + nsEsc(h.label) + (h.handled ? ' · 已处理' : '') + '</span>' +
      '<span class="pr">' + mkMoney(h.price) + ' / ≤' + mkMoney(h.rulePrice) + ' ₽</span></li>';
  });
  var matchesEl = $('#mk-matches');
  if (matchesEl) matchesEl.innerHTML = html;

  /* 命中商品：每买成一笔记一行，一直留到关掉浏览器 */
  html = '';
  if (!mkBuys.length) html = '<li class="empty">每买成一笔都会记在这里，关掉浏览器才清空</li>';
  else mkBuys.slice(0, 20).forEach(function (b) {
    html += '<li class="buy' + (b.shiny ? ' sh' : '') + '">' +
      '<span class="tm">' + nsEsc(fmtTime(b.t)) + '</span>' +
      '<span class="nm">' + nsEsc(b.label) + (b.rule ? ' · ' + nsEsc(b.rule) : '') + '</span>' +
      '<span class="pr">' + mkMoney(b.price) + ' ₽</span></li>';
  });
  $('#mk-hits').innerHTML = html;

  html = '';
  var evs = m.events || [];
  if (!evs.length) html = '<li class="empty">还没有事件；上架命中、成交、跳过都会记下来</li>';
  else evs.slice(0, 12).forEach(function (e) {
    html += '<li class="' + (e.level === 'ok' ? 'ev-ok' : (e.level === 'warn' ? 'ev-warn' : '')) + '">' +
      '<span class="tm">' + nsEsc(fmtTime(e.t)) + '</span>' +
      '<span class="nm">' + nsEsc(e.text) + '</span></li>';
  });
  $('#mk-events').innerHTML = html;
}

/* ---------------- 第五十八批：定点循环（orb.js） ----------------
 * 面板里的「地区 / 章节 / 步骤」三个下拉全部由 chapters-data.js（window.__PCG_CH__）
 * 现算：章节只列本地区的，联盟那 5 章合成一个入口，步骤换成「打到第几位」。
 * 数据取不到时下拉留空，同时提示刷新游戏页 —— 不会静默点不动。 */
var lastOrb = null;

function orbPointData() {
  return (typeof window !== 'undefined' && window.__PCG_CH__) || [];
}
function orbRegionOf(ch) {
  if (ch <= 13) return 'kanto';
  if (ch <= 30) return 'johto';
  if (ch <= 47) return 'hoenn';
  if (ch <= 65) return 'sinnoh';
  return 'unova';
}
/* 合众有「尘土」现象的章节（按步骤 bg=cave/mountain 筛出来的 0 基下标） */
var DUST_CHAPTERS = [67, 69, 71, 72, 73, 74, 76, 81, 82, 83];
/* 每趟出尘土的大致概率 = 1-(0.925^洞窟步数) */
var DUST_PCT = { 67: '7%', 69: '21%', 71: '7%', 72: '27%', 73: '32%', 74: '27%', 76: '32%', 81: '21%', 82: '21%', 83: '21%' };
var DUST_DEFAULT_A = 73;   // 第 74 章 冰柱徽章（5 个洞窟/山地步，32%）
var DUST_DEFAULT_B = 76;   // 第 77 章 胜利之路（5 个洞窟/山地步，32%）

function orbFillCh(region, ch) {
  var sel = $('#point-ch');
  if (!sel) return;
  sel.textContent = '';
  var seenLeague = false;
  var dustOnly = !!settings.dustDual;
  orbPointData().forEach(function (c, i) {
    if (!c || c[0] !== region) return;
    if (dustOnly && region === 'unova' && DUST_CHAPTERS.indexOf(i) < 0) return;
    if (c[3]) { if (seenLeague) return; seenLeague = true; }
    var o = document.createElement('option');
    o.value = String(i);
    o.textContent = (i + 1) + '. ' + (c[3] ? '联盟（四天王 + 冠军）' : c[1]) + (dustOnly && DUST_PCT[i] ? '（尘土≈' + DUST_PCT[i] + '）' : '');
    sel.appendChild(o);
  });
  if (ch != null && ch >= 0) sel.value = String(ch);
  var sel2 = $('#point-ch2');
  if (sel2) {
    sel2.textContent = '';
    var first2 = null;
    orbPointData().forEach(function (c, i) {
      if (!c || c[0] !== region || c[3]) return;
      if (dustOnly && region === 'unova' && DUST_CHAPTERS.indexOf(i) < 0) return;
      var o2 = document.createElement('option');
      o2.value = String(i); o2.textContent = (i + 1) + '. ' + c[1] + (dustOnly && DUST_PCT[i] ? '（尘土≈' + DUST_PCT[i] + '）' : '');
      sel2.appendChild(o2);
      if (first2 == null) first2 = i;
    });
    var keep2 = Number(settings.pointCh2);
    if (dustOnly && region === 'unova') {
      if (!(keep2 >= 0) || DUST_CHAPTERS.indexOf(keep2) < 0) {
        if (DUST_CHAPTERS.indexOf(DUST_DEFAULT_B) >= 0) sel2.value = String(DUST_DEFAULT_B);
      } else sel2.value = String(keep2);
      if (Number(settings.pointCh) < 0 || DUST_CHAPTERS.indexOf(Number(settings.pointCh)) < 0) {
        if (DUST_CHAPTERS.indexOf(DUST_DEFAULT_A) >= 0) sel.value = String(DUST_DEFAULT_A);
      }
    } else if (keep2 >= 0) sel2.value = String(keep2);
    else if (first2 != null) sel2.value = String(first2);
  }
  orbFillStep(sel.value, null);
}
/* 第六十五批：点位下拉改成**时间线第几个点**（跟下载版引擎同一套口径）。
 * 旧版按「第几步」存，引擎却按「连续同名节点合并后的第 N 段」去找位置 ——
 * 龙之洞那种一段几十个节点的章会整整点偏一大截，这就是「定点循环是坏的」的根因。
 * 这里把章节数据的步骤按节点展开：route 步 = 野怪 + 训练家 + 道具格 个节点，其它步 1 个，
 * 每行写「第 N 个点 · 步骤名」，值 = 节点下标（0 起）。 */
function orbNodeList(chIdx) {
  var c = orbPointData()[Number(chIdx)];
  var out = [];
  ((c && c[2]) || []).forEach(function (s, j) {
    if (!s) return;
    var n = (s[1] === 'route')
      ? (Number(s[2]) || 0) + (Number(s[3]) || 0) + (s[4] ? 1 : 0)
      : 1;
    if (!(n > 0)) n = 1;
    for (var k = 0; k < n; k++) {
      out.push({ i: out.length, name: s[0] || ('第 ' + (j + 1) + ' 步'), k: k, n: n });
    }
  });
  return out;
}
/* 当前是联盟第几关（1~5）；不是联盟章返回 0 */
function orbLeagueSlotOf(ch) {
  var d = orbPointData();
  ch = Number(ch);
  if (!d[ch] || !d[ch][3]) return 0;
  var st = ch;
  while (st > 0 && d[st - 1] && d[st - 1][3]) st--;
  return Math.min(5, ch - st + 1);
}
function orbFillStep(chIdx, step) {
  var sel = $('#point-step');
  if (!sel) return;
  sel.textContent = '';
  var c = orbPointData()[Number(chIdx)];
  if (c && c[3]) {
    var CHL = orbPointData();
    var lstart = Number(chIdx);
    while (lstart > 0 && CHL[lstart - 1] && CHL[lstart - 1][3]) lstart--;
    var lnames = [];
    for (var lk = 0; lk < 5; lk++) {
      var e2 = CHL[lstart + lk];
      lnames.push(e2 ? String(e2[1]).replace(/^四天王[：:]\s*/, '') : ('第 ' + (lk + 1) + ' 位'));
    }
    [['105', '打到冠军（' + lnames[4] + '）'],
      ['104', '只打到第 4 位（' + lnames[3] + '）'],
      ['103', '只打到第 3 位（' + lnames[2] + '）'],
      ['102', '只打到第 2 位（' + lnames[1] + '）'],
      ['101', '只打到第 1 位（' + lnames[0] + '）']].forEach(function (o) {
      var el = document.createElement('option');
      el.value = o[0];
      el.textContent = o[1];
      sel.appendChild(el);
    });
    if (step != null && step >= 0) sel.value = String(step >= 101 ? step : 105);
    return;
  }
  orbNodeList(Number(chIdx)).forEach(function (nd) {
    var o = document.createElement('option');
    o.value = String(nd.i);
    o.textContent = (nd.i + 1) + '. ' + nd.name + (nd.n > 1 ? '（' + (nd.k + 1) + '/' + nd.n + '）' : '');
    sel.appendChild(o);
  });
  if (step != null && step >= 0) sel.value = String(step);
}
function orbUiFill(orb) {
  /* v1.72：以弹窗本地 settings 为准（它是用户选中的值，且不依赖每秒轮询到的 orb 状态），
   * 旧版只读 orb.pointCh / orb.pointStep —— 某几轮轮询里它们还是旧值/未设，就会把
   * 下拉弹回默认项。取不到时再回退到 orb 状态。 */
  var ch = Number(settings.pointCh);
  if (!(ch >= 0)) ch = Number(orb && orb.pointCh);
  var reg = ch >= 0 ? orbRegionOf(ch) : (settings.pointRegion || 'kanto');
  var r = $('#point-region');
  if (r) r.value = reg;
  orbFillCh(reg, ch >= 0 ? ch : null);
  var selCh = $('#point-ch');
  var picked = selCh ? selCh.value : '';
  var step = Number(settings.pointStep);
  if (!(step >= 0)) step = Number(orb && orb.pointStep);
  orbFillStep(picked, step >= 0 ? step : null);
  var sel2b = $('#point-ch2');
  if (sel2b && Number(settings.pointCh2) >= 0) sel2b.value = String(settings.pointCh2);
  var rSel = $('#point-region');
  if (rSel) rSel.value = settings.dustDual ? 'dust2' : reg;
  if (settings.dustDual) {
    orbFillCh('unova', null);
    var cA = $('#point-ch'), cB = $('#point-ch2');
    if (cA && Number(settings.pointCh) >= 0) cA.value = String(settings.pointCh);
    if (cB && Number(settings.pointCh2) >= 0) cB.value = String(settings.pointCh2);
  }
  orbSyncDustUi();
}
/* 尘土双章：地区下拉选「尘土双章」→ 只显示两个章节下拉，隐藏点位 */
function orbSyncDustUi() {
  var dust = !!(settings.dustDual || ($('#point-region') && $('#point-region').value === 'dust2'));
  var c2 = $('#point-ch2'), s = $('#point-step');
  if (c2) c2.style.display = dust ? '' : 'none';
  if (s) s.style.display = dust ? 'none' : '';
}

function orbUiBind() {
  var r = $('#point-region'), c = $('#point-ch'), s = $('#point-step'), t = $('#point-take');
  var c2 = $('#point-ch2'), dust = $('#point-dust');
  function commit() {
    settings.pointRegion = r ? r.value : 'kanto';
    settings.pointCh = (c && c.value !== '') ? Number(c.value) : -1;
    settings.pointStep = (s && s.value !== '') ? Number(s.value) : -1;
    if (c2 && c2.value !== '') settings.pointCh2 = Number(c2.value);
    var rv = r ? r.value : 'kanto';
    settings.dustDual = (rv === 'dust2');
    settings.pointRegion = (rv === 'dust2') ? 'unova' : rv;
    lastUserEdit = Date.now();
    saveAndPush();
  }
  if (r) r.addEventListener('change', function () {
    if (r.value === 'dust2') {
      settings.dustDual = true;
      settings.pointRegion = 'unova';
      orbFillCh('unova', null);
    } else {
      settings.dustDual = false;
      settings.pointRegion = r.value;
      orbFillCh(r.value, null);
    }
    orbSyncDustUi();
    commit();
  });
  if (c) c.addEventListener('change', function () { orbFillStep(c.value, null); commit(); });
  if (s) s.addEventListener('change', commit);
  if (c2) c2.addEventListener('change', commit);
  if (dust) dust.addEventListener('change', commit);
  if (t) t.addEventListener('click', function () {
    if (!lastOrb || Number(lastOrb.curCh) < 0) {
      setHint('还没读到你在第几章：先进游戏走到想停的位置，再回来点「取当前」。');
      return;
    }
    var ch = Number(lastOrb.curCh);
    if (r) r.value = orbRegionOf(ch);
    orbFillCh(orbRegionOf(ch), ch);
    /* 联盟章取当前 = 现在是第几位；普通章 = 时间线右上角那个「第几个点」（1 起 → 存 0 起） */
    var slot = orbLeagueSlotOf(ch);
    if (slot > 0) orbFillStep(ch, 100 + slot);
    else {
      var nd = Number(lastOrb.curNode) || 0;
      orbFillStep(ch, nd > 0 ? nd - 1 : 0);
    }
    commit();
    refresh();
  });
}

function renderOrb(orb) {
  var note = $('#orb-note');
  var sum = $('#orb-sum');
  var cyc = $('#orb-cycles');
  var logUl = $('#orb-log');
  var nowBtn = $('#orb-now');
  var stopBtn = $('#orb-stop');
  if (!orb) {
    lastOrb = null;
    if (note) note.textContent = '页面里还没加载「定点循环」模块：刷新一次游戏页';
    if (sum) sum.textContent = '金刚宝珠 — · 白玉宝珠 —';
    if (cyc) cyc.textContent = '';
    var t0 = $('#orb-tally');
    if (t0) t0.textContent = '累计获得 0 次道具';
    var i0 = $('#orb-items');
    if (i0) {
      i0.textContent = '';
      var e1 = document.createElement('li');
      e1.className = 'empty';
      e1.textContent = '还没有统计';
      i0.appendChild(e1);
    }
    if (logUl) {
      logUl.textContent = '';
      var e0 = document.createElement('li');
      e0.className = 'empty';
      e0.textContent = '还没开始';
      logUl.appendChild(e0);
    }
    if (nowBtn) nowBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    runLine('#orb-phase', 'off', '未启动', isGameTab ? '刷新游戏页后可用' : '打开游戏页面后可用');
    setBrief('#brief-orb', '未启动', 'off');
    return;
  }

  var ZH = { 'adamant-orb': '金刚宝珠', 'lustrous-orb': '白玉宝珠', 'griseous-orb': '白金宝珠' };
  lastOrb = orb;
  settings.orbArmed = !!orb.armed;
  /* 第六十九批：目标只剩「定点循环」，下拉和形态行都已从界面删掉；
   * 页面那边 normMode() 也会把老存档里的 rotom / berry 等一律当定点。 */
  var isBerry = orb.mode === 'berry';
  var isGriseous = orb.mode === 'griseous';
  var isPoint = orb.mode !== 'berry' && orb.mode !== 'griseous' && orb.mode !== 'egg';
  var pointRow = $('#point-row');
  if (pointRow) pointRow.hidden = false;
  if (isPoint) {
    /* v1.72：只有定点配置（地区/章节/第二章节/点位/双章）真的变了才重建下拉。
     * 每秒刷新时配置没变就不碰 <option>，避免下拉闪烁、选中项被弹回默认。 */
    var sig = [settings.pointRegion, settings.pointCh, settings.pointCh2,
      settings.pointStep, settings.dustDual ? 1 : 0].join('|');
    if (sig !== ORB_UI_SIG) {
      ORB_UI_SIG = sig;
      orbUiFill(orb);
    }
  }

  var tally0 = orb.tally || { total: 0, items: {}, money: 0, moneyCount: 0 };
  var have = orb.have || {};
  var counts = orb.counts || {};
  var parts = [];
  if (orb.mode === 'egg') {
    parts.push('目标：玛娜菲蛋（只拿第一格）');
  } else if (isPoint) {
    parts.push('当前 ' + (Number(orb.curCh) >= 0 ? '第 ' + (Number(orb.curCh) + 1) + ' 章' : '?') +
      ' · 第 ' + (Number(orb.curNode) || 0) + ' 个点');
  } else if (isBerry) {
    parts.push('金色蔓莓果 × ' + (Number(tally0.items && tally0.items['金色蔓莓果']) || 0));
    parts.push('星桃果 × ' + (Number(tally0.items && tally0.items['星桃果']) || 0));
  } else if (isGriseous) {
    var gN = Number(counts['griseous-orb']) || 0;
    parts.push(ZH['griseous-orb'] + (have['griseous-orb'] ? ' ✓' : ' —') + (gN > 1 ? ' ×' + gN : ''));
  } else {
    ['adamant-orb', 'lustrous-orb'].forEach(function (id) {
      var n = Number(counts[id]) || 0;
      parts.push(ZH[id] + (have[id] ? ' ✓' : ' —') + (n > 1 ? ' ×' + n : ''));
    });
  }
  if (sum) sum.textContent = parts.join(' · ');

  if (note) {
    if (isPoint && !(Number(orb.pointCh) >= 0 && Number(orb.pointStep) >= 0)) {
      note.textContent = '定点模式：先选地区、章节和步骤，或走到想停的点位点「取当前」';
    } else if (isGriseous && !orb.giratina) {
      note.textContent = '缺骑拉帝纳（487）：积雪的天冠山那一格不会掉白金宝珠';
    } else if (!isBerry && !isPoint && !isGriseous && orb.mode !== 'egg' && !orb.trio) {
      note.textContent = '缺三圣菇（由克希 / 艾姆利多 / 亚克诺姆）：有它们这一格才会掉宝珠';
    } else if (!orb.armed && orb.phase === 'idle') {
          note.textContent = '没在跑：点上面「开始」';
    } else {
      note.textContent = orb.why || '—';
    }
  }

  /* 运行状态行：跟其它自动化一个写法（标签 + 正在做什么） */
  runLine('#orb-phase', orb.armed ? ((orb.phase === 'settle' || orb.phase === 'wait') ? 'wait' : 'on') : 'off',
    orb.armed ? (orb.phase === 'wait' ? '让路中' : '运行中') : '未启动', orb.why || '');
  setBrief('#brief-orb',
    orb.armed ? ('运行中 · 循环 ' + (orb.cycles || 0) + ' 次') : '未启动',
    orb.armed ? 'on' : 'off');

  if (cyc) {
    var mins = orb.startedAt ? Math.max(0, Math.round((Date.now() - orb.startedAt) / 60000)) : 0;
    cyc.textContent = '循环 ' + (orb.cycles || 0) + ' 次' +
      (orb.startedAt && orb.armed ? ' · 已跑 ' + mins + ' 分钟' : '');
  }

  var tally = orb.tally || { total: 0, items: {} };
  var session = orb.items || {};
  var sessionTotal = 0;
  Object.keys(session).forEach(function (k) { sessionTotal += Number(session[k]) || 0; });
  var tl2 = $('#orb-tally');
  if (tl2) {
    var money = Number(tally.money) || 0;
    var moneyCount = Number(tally.moneyCount) || 0;
    tl2.textContent = '累计获得 ' + (tally.total || 0) + ' 次道具' +
      (sessionTotal ? '（本次 ' + sessionTotal + ' 次）' : '') +
      ' · 金钱 ' + money + ' ₽' + (moneyCount ? '（' + moneyCount + ' 次）' : '');
  }
  var itemsUl = $('#orb-items');
  if (itemsUl) {
    var rows = Object.keys(tally.items || {}).map(function (k) {
      return [k, Number(tally.items[k]) || 0];
    }).filter(function (r) { return r[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1]; });
    itemsUl.textContent = '';
    if (!rows.length) {
      var li0 = document.createElement('li');
      li0.className = 'empty';
      li0.textContent = '还没有统计';
      itemsUl.appendChild(li0);
    } else {
      rows.forEach(function (r) {
        var li = document.createElement('li');
        li.textContent = r[0] + ' × ' + r[1];
        itemsUl.appendChild(li);
      });
    }
  }

  if (logUl) {
    var logs = orb.logs || [];
    logUl.textContent = '';
    if (!logs.length) {
      var li0b = document.createElement('li');
      li0b.className = 'empty';
      li0b.textContent = '还没开始';
      logUl.appendChild(li0b);
    } else {
      logs.slice().reverse().forEach(function (e) {
        var li = document.createElement('li');
        li.textContent = fmtTime(e.t) + ' ' + e.m;
        logUl.appendChild(li);
      });
    }
  }

  if (nowBtn) nowBtn.disabled = !!orb.armed;
  if (stopBtn) stopBtn.disabled = !orb.armed;
  /* v1.129：面板上那个「刷新页面后自动继续」开关删了 —— 它本来就只管这一张卡，
   * 现在合并进功能本身（开始就一直跑、停止才停），面板不再回写这个勾。 */
}

async function refresh() {
  // 防止 1 秒一次的轮询里前一个 refresh 还在跑就又发起一轮
  if (refreshing) return;
  refreshing = true;
  try {
  var tab = await queryActiveTab();
  var nextId = tab && typeof tab.id === 'number' ? tab.id : null;
  if (currentTabId !== nextId) {
    pageReady = pageStale = false;
    pageVer = pageBootError = emptyReason = '';
    lastStateForDiag = null;
    roadLimitSent = 0;
    setStaleNote('');
  }
  currentTabId = nextId;
  isGameTab = !!tab && GAME_URL_RE.test(String(tab.url || ''));

  if (!isGameTab) {
    lastStateForDiag = null;
    if (emptyReason !== 'not-game') {
      emptyReason = 'not-game';
      renderEmptyState('not-game');
    }
    $('#reload').disabled = true;
    return;
  }

  /* 轮询期间保留上一轮画面。以前每轮都先把五个面板清空成「未连接」，
   * 等状态回来再填回真实值，摘要就会随读秒一闪一闪。
   * 只有第一次（还没拿到过状态）显示一次「检测中」，真正读不到状态时才清空一次。 */
  if (!pageReady && !emptyReason) setPill('检测中', 'warn');

  var response = await requestTab({ type: 'pcg-get-state' }, 2500);
  var state = response.value && typeof response.value.connected === 'boolean' ? response.value : null;
  /* v1.175:「显示几个位置」变了先同步给页面,下一轮就按新数量出格子 */
  if (state) { try { await pushRoadLimit(); } catch (eRl) { /* ignore */ } }
  /* 第五十八批：定点循环是独立 content script（orb.js），状态单独问一次 */
  var orbState = await sendToTab({ type: MSG.ORB_STATE || 'pcg-orb-state' });
  AUTO_ORB_ON = !!(orbState && orbState.armed);
  lastStateForDiag = state || null;
  if (!state) {
    pageBootError = '';
    var diagnosis = await diagnoseState(response.status === 'ok' ? 'invalid' : response.status);
    if (emptyReason !== diagnosis) {
      emptyReason = diagnosis;
      renderEmptyState('no-hook');
    }
    setHint(diagnosis);
    renderOrb(orbState);
    return;
  }
  setStaleNote('');
  /* v1.134：培育屋托管不再搭「大状态包」的车。
   * 页面里 buildState 是「一个包拼所有模块」，某一处抛错就整包作废（玩家看到的就是
   * 「未连接 + 要训练 0 / 蛋亲代 0，读取不到宝可梦」）。只要 PCG_PENCY 还活着，
   * 这里单独问一次就能把名单、候选池、培育屋读数原样拿回来。 */
  /* v1.135：游戏页刚打开 / 刚刷新的那一两秒，页面里的模块可能还在起来（面板这边
   * 一问就问空了），玩家看到的就是「名单读不到」。这里多问两次再下结论 ——
   * 名单和候选池是「打开面板就该有」的东西，不该逼玩家先去点一下开关。
   * （真正缺模块 / 跑旧脚本的情况仍然照实说，见下面的提示语。） */
  if (!state.pency) {
    for (var penTry = 0; penTry < 3 && !state.pency; penTry++) {
      if (penTry) await new Promise(function (res) { setTimeout(res, 400); });
      var penOnly = await sendToTab({ type: 'pcg-get-pency' });
      if (penOnly) state.pency = penOnly;
    }
  }
  /* 页面脚本版本 vs 插件版本：不一致就是「更新完还没刷新游戏页」 */
  var mineVer = '';
  try { mineVer = chrome.runtime.getManifest().version; } catch (eVer) { mineVer = ''; }
  pageStale = !!(mineVer && state.version && state.version !== mineVer);
  pageVer = String(state.version || '');
  pageBootError = String(state.bootError || '');
  emptyReason = '';
  pageReady = true;
  fixBanner(false);   // v1.181：游戏页接上了，收掉一键修复条

  /* 第二十五批：换了一轮页面会话（刷新过游戏页）就把卡片展开状态收回默认 */
  paneApply(paneSigOf(state));

  // 刚点过开关就别用后台状态覆盖，免得手快时被弹回去
  if (Date.now() - lastUserEdit > 3000) {
    applySettingsToUI(state.settings || DEFAULT_SETTINGS);
    // 传说追踪可能被对面互斥关掉，本地也要跟上
    if (state.settings && typeof state.settings.legendaryId === 'string') {
      settings.legendaryId = state.settings.legendaryId;
      settings.legArmed = !!state.settings.legArmed;
      if (Array.isArray(state.settings.legendaryIds)) {
        settings.legendaryIds = state.settings.legendaryIds.slice();
      }
      if (state.settings.legSort === 'asc' || state.settings.legSort === 'desc' ||
          state.settings.legSort === 'pick') {
        settings.legSort = state.settings.legSort;
      }
    }
    // 地下通道没有界面开关了，状态由内容脚本 / 「一键派遣」决定，跟着它走
    if (state.settings) {
      settings.autoUnderground = !!state.settings.autoUnderground;
      settings.ugArmed = !!state.settings.ugArmed;
      settings.autoRaid = !!state.settings.autoRaid;
      settings.autoFarm = !!state.settings.autoFarm;
      if (state.settings.farmMode) settings.farmMode = farmModeOf(state.settings.farmMode);
    }
  }
  setHint('');
  $('#reconnect').disabled = false;
  $('#reload').disabled = false;

  /* v1.134：页面里跑的还是老版本脚本时，新功能对不上 —— 以前这里只点亮刷新图标
   * （而且下一行 setReloadAsk(!mismatch) 又把它摁灭了，等于什么提示都没有），
   * 玩家只知道「更新完托管就读不到宝可梦」。现在把原因写成一句话，并保证图标是亮的。 */
  var staleVer = !!(mineVer && state.version && state.version !== mineVer);
  if (staleVer) {
    setReloadAsk(true);
    setHint('插件已更新到 v' + mineVer + '，游戏页里还在跑 v' + state.version +
      ' 的脚本，所以新功能对不上。点标题栏那颗金色刷新图标刷新一次游戏页就好。');
  } else if (state.bootError) {
    /* v1.180:状态包本来就没拼出来(content.js 的 buildStateRaw 抛错了)。
     * 以前这里会落到下面「培育屋托管模块没起来」那条提示上,把人往托管那边带,
     * 其实是整包作废 —— 各卡片读不到数据都源自这一处。把真实原因直接说出来。 */
    setReloadAsk(true);
    fixBanner(true, '游戏页的状态包拼装失败(' + String(state.bootError).slice(0, 80) +
      ')—— 各卡片因此都读不到数据。先点「一键刷新游戏页」;还不行就到扩展管理页重新加载扩展。');
    setHint('游戏页的状态包拼装失败:' + String(state.bootError).slice(0, 120) +
      ' —— 各卡片因此都读不到数据。先点标题栏那颗刷新图标刷新游戏页;还不行就到扩展管理页重新加载扩展。');
  } else if (!state.pency) {
    /* 大状态包拼不出来(buildState 抛错)或托管模块没起来 —— 名单在本地存着,不会丢 */
    setReloadAsk(true);
    setHint('页面里的「培育屋托管」模块没起来' +
      (pageBootError ? '(' + pageBootError.slice(0, 60) + ')' : '') +
      ':点标题栏那颗金色刷新图标刷新一次游戏页;名单存在本地,刷新不会丢。');
  } else {
    setReloadAsk(false);
  }

  var connected = !!state.connected;
  setPill(connected ? '守护中' : '断线自愈中', connected ? 'on' : 'off');

  var conn = state.conn || {};
  var downSec = Number(conn.downSec) || 0;
  $('#conn').textContent = connected
    ? (state.hookReady ? '已连接' : '等待游戏启动')
    : ('已断开' + (downSec > 0 ? '（' + fmtDuration(downSec * 1000) + '）' : ''));
  if (!state.settings || state.settings.keepVisible === false) {
    $('#spoof').textContent = '未启用';
  } else if (state.spoofOff) {
    /* v1.122：浏览器把后台定时器压得太狠，插件主动把这一页交给离线结算了 */
    $('#spoof').textContent = '已转离线结算（后台跑不动）';
  } else if (state.spoofOn) {
    var ticks = Number(state.fbTicks) || 0;
    $('#spoof').textContent = ticks > 0 ? ('工作中（已接管 ' + ticks + ' 帧）') : '待命';
  } else {
    $('#spoof').textContent = '等待页面生效';
  }
  var hidSecs = Number(state.hiddenSecs) || 0;
  $('#hid').textContent = hidSecs > 0 ? fmtDuration(hidSecs * 1000) : '还没最小化过';
  var wsTail = '';
  if (!connected) {
    if (conn.code) wsTail = ' · 关闭码 ' + conn.code + (conn.clean ? '' : ' 异常');
    if (conn.tries) wsTail += ' · 重连 ' + conn.tries + ' 次';
  }
  $('#ws').textContent = state.wsTotal > 0
    ? (state.wsOpen + ' / 共 ' + state.wsTotal + wsTail)
    : '无连接（未使用 WebSocket）';

  // 断开的时候把「接下来会怎么处理」写清楚，别让人只看到一个红标
  // （已经有一句更要紧的提示——比如版本不匹配——就别盖掉它）
  var hintBox = $('#hint');
  var hinted = !!(hintBox && String(hintBox.textContent || '').trim());
  if (hinted) {
    /* 保留上面的提示 */
  } else if (!connected && state.reloadBlocked) {
    setHint('30 分钟内自动重载次数已到上限（断线刷新 / 启动失败重试 / 版本重启共用）：多半是服务器或网络的问题，等一会儿再手动刷新。');
  } else if (!connected && conn.manual) {
    setHint('正在重连：9 秒还没连上就自动整页刷新。');
  } else if (!connected && conn.downSec >= 60) {
    setHint(downSec >= 180
      ? '断开超过 3 分钟，会自动刷新页面（30 分钟内合计最多 6 次）。'
      : '断开 ' + fmtDuration(downSec * 1000) + '，还在自动重连；异常断开超过 60 秒会刷新页面。');
  } else if (multiTabHint()) {
    setHint(multiTabHint());
  }
  $('#cnt').textContent = state.reconnects + ' 次 / ' + state.reloads + ' 次';
  $('#up').textContent = fmtDuration(Date.now() - (state.startedAt || Date.now()));

  var connStat = $('#stat-conn');
  if (connStat) connStat.setAttribute('data-state', connected ? 'ok' : 'off');
  var spoofStat = $('#stat-spoof');
  if (spoofStat) {
    spoofStat.setAttribute('data-state',
      (!state.settings || state.settings.keepVisible === false) ? 'off'
        : ((state.spoofOn && !state.spoofOff) ? 'ok' : 'warn'));
  }

  renderProbe(state.probe);
  /* 第二十批：这两组是「一堆开关」，开了几项就是运行中几项 */
  var coreOn = countKeys([
    'keepVisible', 'keepAlive', 'antiIdle', 'autoReconnect',
    'autoReload', 'autoRetryBoot', 'keepSystemAwake'
  ]);
  setBrief('#brief-core', coreOn ? ('运行中 · ' + coreOn + ' 项') : '未启动',
    coreOn ? 'on' : 'off');
  /* v1.183:autoSaveOn 计入「页面自动化」的运行项;dexFilterOn 那条功能已删除,
   * 不再出现在这里(老存档里残留的 true 会在 content 侧被忽略)。 */
  var autoOn = countKeys(['autoContinue', 'autoSaveOn', 'autoModal', 'dmgOn', 'battleInfo',
    'resumeOn', 'shinyGuardOn', 'dexJumpOn']);
  setBrief('#brief-auto', autoOn ? ('运行中 · ' + autoOn + ' 项') : '未启动',
    autoOn ? 'on' : 'off');

  var feedOn = Object.keys(settings.feedItems || {}).filter(function (k) {
    return !!settings.feedItems[k];
  }).length;
  var feedLive = feedOn > 0;   /* 第一百一十九批：没有总闸，勾了果实才算运行 */
  /* 第二十四批：自动喂食卡片里的那条运行状态行已删除，状态只留在卡片右上角这句 */
  setBrief('#brief-feed', feedLive ? ('运行中 · ' + feedOn + ' 种') : '未启动',
    feedLive ? 'on' : 'off');

  /* 第二十二批：保留重复是一次性操作卡片——不放运行状态行、不写「运行中」，
   * 右上角只用灰字交代上次读到的家族数。
   * v1.110：「按钮自定义」卡片（整理 / 可等阶）已按玩家要求整卡删除。 */
  setBrief('#brief-keepdup', kdSum || '手动操作', 'idle');

  /* v1.180:整条渲染链逐段隔离。
   * 以前这些 renderXxx() 是**裸顺序调用**,任何一段抛错(例如 v1.178 里
   * renderRoadHunt 调了一个没定义过的 num())都会让后面所有卡片集体不画,
   * 于是留在 popup.html 的静态占位上 —— 玩家看到的就是「今日团体战 / 晶洞序列
   * 预测 读不到存档」,而存档其实完好、别的卡片也正常。一处小错 = 半屏空白,
   * 代价太大。这里给每段套一层 try/catch:坏的只坏自己那一张卡,别的照画。 */
  var renderErrs = [];
  function seg(name, fn) {
    try { fn(); }
    catch (e) {
      renderErrs.push(name + ':' + ((e && e.message) || e));
      /* 让面板能看见具体是哪张卡炸了,而不是默默停在静态占位上 */
      try {
        if (window.PCG_LOG) {
          window.PCG_LOG.push('error', 'ui', '渲染 ' + name + ' 失败:' + ((e && e.message) || e));
        }
      } catch (e2) { /* ignore */ }
    }
  }

  seg('日志', function () { renderLog(state.log || state.events || []); });
  seg('喂食', function () { renderFeed(state.feedables, settings.feedItems); });
  seg('地下通道', function () { renderUg(state); });
  seg('路闪预测', function () { renderRoad(state); });
  seg('指定路闪', function () { renderRoadHunt(state); });
  seg('路闪辅助', function () { renderRoadGear(state); });
  seg('刷钱', function () { renderFarm(state.farm); });
  seg('神兽', function () { renderLeg(state); });
  seg('团体战', function () { renderRaid(state && state.raid); });
  seg('今日团体战', function () { renderRaidDaily(state && state.raidDaily); });
  /* v1.156:引擎的 rotom 模式属于「特殊捕捉」,别让它把图鉴卡点亮。 */
  var dexState = state.dex || null;
  var dexView = dexState;
  if (dexState && dexState.mode === 'rotom') {
    dexView = Object.assign({}, dexState, {
      running: false,
      mode: dexUiMode,
      phase: '未启动',
      note: '特殊捕捉正在运行,先停止它再用图鉴捕捉'
    });
  }
  seg('图鉴', function () { renderDex(dexView); });
  seg('特殊捕捉', function () { renderSpecial(dexState); });
  seg('培育屋', function () { renderNursery(state.nursery); });
  seg('培育屋托管', function () { renderPenCycle(state.pency); });
  seg('黑市', function () { renderMarket(state.market); });
  seg('面板', function () { renderFarmPanels(state); });
  seg('晶洞', function () {
    if (window.PCG_UNDER_UI) window.PCG_UNDER_UI.render(state.underground, state.ug);
  });
  seg('定点', function () { renderOrb(orbState); });
  seg('自动停止', function () { syncAutoStopAll(state); });

  /* 有渲染段炸了就把名字挂到提示条上 —— 别让玩家对着一片空白猜。 */
  if (renderErrs.length) {
    try { setBrief('#brief-core', '渲染异常', 'err'); } catch (e3) { /* ignore */ }
    try {
      setHint('有 ' + renderErrs.length + ' 张卡片渲染失败(' + renderErrs[0].slice(0, 80) +
        '):其余卡片正常。可以先刷新游戏页重试;一直这样请把这句话反馈给我们。');
    } catch (e4) { /* ignore */ }
  }
  } finally {
    refreshing = false;
  }
}

async function saveAndPush() {
  settings = readSettingsFromUI();
  // 没打开游戏页时读不到「到底在不在追」，就别拿默认值去覆盖存储里的真值
  var toStore = Object.assign({}, settings);
  if (!isGameTab) delete toStore.legArmed;
  /* 第六十七批：orbArmed 是**页面里那条任务自己的状态**，弹窗只读不写。
   * 以前每点一次「开始」都跟着 saveAndPush()，把弹窗打开那一刻的旧值
   * （false）原样写回 sync；页面里的 onChanged 一看 orbArmed 变 false，
   * 就把刚开起来的定点循环当场停掉 —— 这就是「一开就自己停」的真凶。
   * 顺手把改下拉、改点位、勾看板这些操作也带上了，全都会误停。 */
  delete toStore.orbArmed;
  try {
    SYNC.set(toStore, function () { void chrome.runtime.lastError; });
  } catch (e) { /* ignore */ }
  if (isGameTab) await sendToTab({ type: 'pcg-settings', settings: settings });
  try {
    chrome.runtime.sendMessage({ type: 'pcg-sync' }, function () {
      void chrome.runtime.lastError;
    });
  } catch (e) { /* ignore */ }
}

/* ---------------- 第二十五批：卡片展开状态 ----------------
 * 每次游戏页刷新以后，所有功能栏（包括本系排名榜）都默认收起。
 * 判断依据是页面会话（url + 内容脚本启动时间）：同一个页面会话里，玩家点开的
 * 卡片会记住；页面一刷新，会话变了，就整体回到默认。 */
var PANE_KEY = 'pcgPanesV3';
var paneSig = '';
var paneEls = [];

function paneDefaults() {
  var all = {};
  Array.prototype.forEach.call(paneEls, function (x) {
    if (x.id) all[x.id] = false;
  });
  return all;
}

function paneApply(sig) {
  if (!sig || sig === paneSig) return;
  paneSig = sig;
  var saved = null;
  try {
    var raw = JSON.parse(localStorage.getItem(PANE_KEY) || '{}');
    if (raw && raw.sig === sig && raw.panes) saved = raw.panes;
  } catch (e) { saved = null; }
  var def = paneDefaults();
  Array.prototype.forEach.call(paneEls, function (x) {
    if (!x.id) return;
    var want = (saved && typeof saved[x.id] === 'boolean') ? saved[x.id] : def[x.id];
    if (x.open !== want) x.open = want;
  });
}

function paneSigOf(state) {
  if (!state) return '';
  return String(state.url || '') + '|' + String(state.startedAt || '');
}

function paneInit() {
  paneEls = document.querySelectorAll('details.group, details.pane');
  Array.prototype.forEach.call(paneEls, function (d) {
    d.addEventListener('toggle', function () {
      if (!paneSig) return;
      var all = {};
      Array.prototype.forEach.call(paneEls, function (x) { if (x.id) all[x.id] = x.open; });
      try { localStorage.setItem(PANE_KEY, JSON.stringify({ sig: paneSig, panes: all })); }
      catch (e) { /* ignore */ }
    });
  });
}

function bind() {
  paneInit();
  if (window.PCG_UNDER_UI) window.PCG_UNDER_UI.init(refresh, sendToTab);

  var compatPill = $('#compat-pill');
  if (compatPill) compatPill.addEventListener('click', function () {
    var box = $('#compat-detail');
    if (box) box.hidden = !box.hidden;
  });

  var filters = $('#log-filters');
  if (filters) filters.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('button[data-level]') : null;
    if (!b) return;
    logLevel = b.getAttribute('data-level') || 'all';
    Array.prototype.forEach.call(filters.querySelectorAll('button'), function (x) {
      x.classList.toggle('on', x === b);
    });
    logSig = '';
    renderLog(lastEvents);
  });

  var clearBtn = $('#log-clear');
  if (clearBtn) clearBtn.addEventListener('click', async function () {
    logSig = '';
    renderLog([]);
    try { await sendToTab({ type: MSG.CLEAR_LOG || 'pcg-clear-log' }); } catch (e) { /* ignore */ }
  });

  var copyBtn = $('#log-copy');
  if (copyBtn) copyBtn.addEventListener('click', function () {
    var text = lastEvents.slice().map(function (e) {
      return '[' + fmtTime(e.t) + '] [' + (LEVEL_NAME[e.level] || '提示') + '] [' +
        (MOD_NAME[e.mod] || e.mod || '核心') + '] ' + String(e.m || '') +
        (Number(e.n) > 1 ? ' (x' + e.n + ')' : '');
    }).join('\n');
    var done = function () {
      var old = copyBtn.textContent;
      copyBtn.textContent = '已复制';
      setTimeout(function () { copyBtn.textContent = old; }, 1200);
    };
    var fallback = function () {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { /* ignore */ }
      done();
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else fallback();
    } catch (e) { fallback(); }
  });

  document.querySelectorAll('input[data-key]').forEach(function (box) {
    box.addEventListener('change', function () {
      lastUserEdit = Date.now();
      // 互斥：开了异色团体战，传说追踪就停（两个都要占冒险页）
      if (box.getAttribute('data-key') === 'autoFarm' && box.checked) {
        // 刷钱要一直占着冒险页，传说追踪 / 异色团体战先停
        settings.autoRaid = false;
        settings.legendaryId = '';
        settings.legArmed = false;
        var raidBox0 = document.querySelector('input[data-key="autoRaid"]');
        if (raidBox0) raidBox0.checked = false;
        var legUl0 = $('#leg-list');
        if (legUl0) legUl0.setAttribute('data-sig', '');
      }
      if (box.getAttribute('data-key') === 'autoRaid' && box.checked) {
        settings.legendaryId = '';
        settings.legArmed = false;
        var legUl = $('#leg-list');
        if (legUl) legUl.setAttribute('data-sig', '');
      }
      saveAndPush();
      /* 第八批：两条页面自动化开关除了写设置，还即时推给游戏页，
       * 不用等下一轮状态轮询；页面刷新后的兜底同步在 content.applySettings()。 */
      var key = box.getAttribute('data-key');
      if (key === 'shinyGuardOn') {
        setBrief('#brief-shinyguard', box.checked ? '已开启' : '已关闭', box.checked ? 'on' : 'idle');
      }
      if (isGameTab && key === 'shinyGuardOn') {
        sendToTab({ type: MSG.SHINY_CONFIG, cfg: { enabled: !!box.checked } })
          .then(function () { refresh(); });
      } else if (isGameTab && key === 'dexJumpOn') {
        sendToTab({ type: MSG.DEX_JUMP, on: !!box.checked })
          .then(function () { refresh(); });
      }
    });
  });

  /* v1.173:两颗「等待条件解除」开关属于引擎配置(dex-hunter 的 cfg),
   * 不是主设置 —— 用 id 单独绑定,改完立刻下发,不必等下一轮 state 回执。
   *   图鉴捕捉那颗 → dexWaitCond;特殊捕捉那颗 → spWaitCond。 */
  function bindWaitCond(id, field) {
    var el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', function () {
      var patch = {};
      patch[field] = !!el.checked;
      if (isGameTab) {
        sendToTab({ type: MSG.DEX_CONFIG || 'pcg-dex-config', cfg: patch })
          .then(function () { refresh(); });
      }
    });
  }
  bindWaitCond('dex-wait-cond', 'dexWaitCond');
  bindWaitCond('sp-wait-cond', 'spWaitCond');

  $('#reconnect').addEventListener('click', async function () {
    var resp = await sendToTab({ type: 'pcg-reconnect-now' });
    if (resp && resp.ok) refresh();
  });

  $('#reload').addEventListener('click', reloadGamePage);

  /* v1.181：一键修复横幅的刷新按钮 —— 和标题栏刷新图标同一条路 */
  var fixBtn = $('#fix-reload');
  if (fixBtn) fixBtn.addEventListener('click', reloadGamePage);

  /* 第八十九批：「全屏」键 —— 手机弹窗太窄、一切换标签页就关，改到标签页里调 */
  var expandBtn = $('#expand');
  if (expandBtn) expandBtn.addEventListener('click', openTabMode);

  /* ---------------- 第五十八批：定点循环 ----------------
   * 第六十九批：目标只剩「定点循环」一种，下面的「选形态」下拉已经删了（整套搬去图鉴捕捉） */
  orbUiBind();
  var orbBtn = $('#orb-now');
  if (orbBtn) {
    orbBtn.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      orbBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: MSG.ORB_NOW || 'pcg-orb-now' }); } catch (e) { /* ignore */ }
      if (!r || !r.text) {
        setHint('插件和页面没连上，刷新游戏页后再试。');
        orbBtn.disabled = false;
        return;
      }
      var note = $('#orb-note');
      if (note) note.textContent = (r.ok ? '✓ ' : '✗ ') + r.text;
      if (!r.ok) setHint(r.text);
      if (r.ok) {
        /* 第六十七批：开成功就把弹窗这边的状态一起对上（armed 由页面侧写存储，
         * 弹窗只跟读不改），否则下一次 saveAndPush 会拿旧值把任务写停 */
        settings.orbOn = true;
        settings.orbArmed = true;
        saveAndPush();
      }
      refresh();
    });
  }
  var orbStopBtn = $('#orb-stop');
  if (orbStopBtn) {
    orbStopBtn.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      orbStopBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: MSG.ORB_STOP || 'pcg-orb-stop' }); } catch (e) { /* ignore */ }
      var note = $('#orb-note');
      if (note && r && r.text) note.textContent = r.text;
      settings.orbOn = false;
      settings.orbArmed = false;
      saveAndPush();
      refresh();
    });
  }
  var orbClear = $('#orb-clear');
  if (orbClear) {
    orbClear.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      orbClear.disabled = true;
      try { await sendToTab({ type: MSG.ORB_CLEAR || 'pcg-orb-clear' }); } catch (e) { /* ignore */ }
      orbClear.disabled = false;
      refresh();
    });
  }

  var ugFrom = $('#ug-from');
  if (ugFrom) {
    ugFrom.addEventListener('change', function () {
      var v = parseInt(ugFrom.value, 10);
      if (!isFinite(v) || v < 0) v = 0;
      settings.ugFrom = v;
      lastUserEdit = Date.now();
      saveAndPush();
      renderUgFrom(null);
    });
  }

  /* 第一百一十三批：玩家要求删掉全部收藏功能 —— 「全部取消收藏」按钮和它的处理一起删了。
   * 收藏表本身不主动清（老存档里的数据留着，只是不再有任何入口读写它）。 */

  /* 第十二批：一键「保留重复」（全部宝可梦家族）
   * 第二十二批：卡片没有状态栏了，读到的结果只用右上角角标 + 下面那行小字交代 */
  var kdNote = $('#kd-note');

  function kdRender(r, silent) {
    var text = (r && r.text) || '没连上游戏页：打开游戏页并刷新一次再点';
    if (kdNote) {
      kdNote.textContent = (r && r.ok) ? text : (silent ? '' : text);
      kdNote.className = 'kd-note ' + (r && r.ok ? 'ok' : 'bad');
    }
    if (r && r.ok && typeof r.total === 'number') {
      kdSum = '开启 ' + r.on + '/' + r.total;
      setBrief('#brief-keepdup', kdSum, 'idle');
    }
    if (!silent && !(r && r.ok)) setHint(text);
  }

  async function kdSend(msg, silent) {
    if (!isGameTab) {
      if (!silent) kdRender({ ok: false, text: '先切到游戏页再点：开关在游戏页面里，弹窗本身改不了。' }, false);
      return;
    }
    var btns = [$('#kd-on'), $('#kd-off'), $('#kd-refresh')];
    btns.forEach(function (b) { if (b) b.disabled = true; });
    var r = null;
    try { r = await sendToTab(msg); } catch (e) { r = null; }
    btns.forEach(function (b) { if (b) b.disabled = false; });
    kdRender(r, !!silent);
  }

  var kdOnBtn = $('#kd-on');
  if (kdOnBtn) kdOnBtn.addEventListener('click', function () {
    kdSend({ type: 'pcg-keepdup', on: true });
  });
  var kdOffBtn = $('#kd-off');
  if (kdOffBtn) kdOffBtn.addEventListener('click', function () {
    kdSend({ type: 'pcg-keepdup', on: false });
  });
  var kdRefreshBtn = $('#kd-refresh');
  if (kdRefreshBtn) kdRefreshBtn.addEventListener('click', function () {
    kdSend({ type: 'pcg-keepdup-status' });
  });
  // refresh() 是异步的，延后一拍静默读一次当前状态
  setTimeout(function () {
    if (isGameTab) kdSend({ type: 'pcg-keepdup-status' }, true);
  }, 700);

  /* ---------------- v1.96：一键「招式禁用」（游戏新增的技能禁用系统） ----------------
   * 规则算在游戏页里（move-ban.js 读 Game 的招式池 / 能力值），面板只负责下命令。 */
  var mbNote = $('#mb-note');

  function mbRender(r, silent) {
    var text = (r && r.text) || '没连上游戏页：打开游戏页并刷新一次再点';
    if (mbNote) {
      mbNote.textContent = (silent && !(r && r.ok)) ? '' : text;
      mbNote.className = 'kd-note ' + ((r && r.ok) ? 'ok' : 'bad');
    }
    if (r && r.ok && typeof r.total === 'number') {
      setBrief('#brief-moveban', r.mons ? ('已禁用 ' + r.mons + '/' + r.total) : '未禁用', 'idle');
    }
    if (!silent && !(r && r.ok)) setHint(text);
  }

  async function mbSend(msg, silent) {
    if (!isGameTab) {
      if (!silent) mbRender({ ok: false, text: '先切到游戏页再点：招式禁用要在游戏页里执行。' }, false);
      return;
    }
    var btns = [$('#mb-apply'), $('#mb-clear'), $('#mb-status')];
    btns.forEach(function (b) { if (b) b.disabled = true; });
    if (mbNote && !silent) {
      mbNote.textContent = '正在算…（第一次要读一次游戏的招式表，稍等几秒）';
      mbNote.className = 'kd-note';
    }
    var r = null;
    try { r = await sendToTab(msg); } catch (e) { r = null; }
    btns.forEach(function (b) { if (b) b.disabled = false; });
    mbRender(r, !!silent);
  }

  var mbApplyBtn = $('#mb-apply');
  if (mbApplyBtn) mbApplyBtn.addEventListener('click', function () {
    mbSend({ type: 'pcg-moveban', mode: 'apply' });
  });
  var mbClearBtn = $('#mb-clear');
  if (mbClearBtn) mbClearBtn.addEventListener('click', function () {
    if (!window.confirm('把全部宝可梦的招式禁用一次清掉？\n\n（等于在每只的招式面板上把禁掉的招式逐个点回来，保存由游戏自己完成）')) return;
    mbSend({ type: 'pcg-moveban', mode: 'clear' });
  });
  var mbStatusBtn = $('#mb-status');
  if (mbStatusBtn) mbStatusBtn.addEventListener('click', function () {
    mbSend({ type: 'pcg-moveban', mode: 'status' });
  });
  setTimeout(function () {
    if (isGameTab) mbSend({ type: 'pcg-moveban', mode: 'status' }, true);
  }, 900);

  document.querySelectorAll('input[name="farmMode"]').forEach(function (r) {
    r.addEventListener('change', function () {
      if (!r.checked) return;
      lastUserEdit = Date.now();
      saveAndPush();
    });
  });

  var farmStartBtn = $('#farm-now');
  if (farmStartBtn) {
    farmStartBtn.addEventListener('click', async function () {
      if (!isGameTab) { setHint('当前标签页不是 Poke\'Catch。'); return; }
      farmStartBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: 'pcg-farm-now' }); } catch (e) { /* ignore */ }
      if (!r || !r.text) {
        farmMsg = { at: Date.now(), text: '没有响应：刷新一次游戏页再点' };
        setHint('插件和页面没连上，刷新游戏页后再试。');
        farmStartBtn.disabled = false;
        return;
      }
      farmMsg = { at: Date.now(), text: (r.ok ? '✓ ' : '✗ ') + r.text };
      if (!r.ok) { setHint(r.text); farmStartBtn.disabled = false; }
      refresh();
    });
  }

  var farmStopBtn = $('#farm-stop');
  if (farmStopBtn) {
    farmStopBtn.addEventListener('click', async function () {
      if (!isGameTab) { setHint('当前标签页不是 Poke\'Catch。'); return; }
      farmStopBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: 'pcg-farm-stop' }); } catch (e) { /* ignore */ }
      farmMsg = { at: Date.now(), text: (r && r.ok ? '✓ ' : '✗ ') + ((r && r.text) || '没有响应') };
      refresh();
    });
  }

  /* 第三十二批：「自动化任务」栏标题右边的一键关闭——一次把这一栏的五张卡片全停掉。
   * 逐个发停止指令（互斥本来就只有一个在跑，其余会直接回「没在跑」，不算失败）。 */
  var autoStopBtn = $('#auto-stop-all');
  if (autoStopBtn) {
    autoStopBtn.addEventListener('click', async function () {
      if (autoStopBtn.disabled || autoStopBtn.getAttribute('data-busy') === '1') return;
      if (!isGameTab) { setHint('当前标签页不是 Poke\'Catch，先切到游戏页。'); return; }
      var label = autoStopBtn.textContent;
      autoStopBtn.setAttribute('data-busy', '1');
      autoStopBtn.disabled = true;
      autoStopBtn.textContent = '正在关闭…';
      var n = 0;
      for (var i = 0; i < AUTO_STOP_LIST.length; i++) {
        var it = AUTO_STOP_LIST[i];
        try {
          var r = await sendToTab({ type: MSG[it[0]] || it[1] });
          if (r && r.ok !== false) n++;
        } catch (e) { /* ignore：某一个没响应也继续关下一个 */ }
      }
      autoStopBtn.setAttribute('data-busy', '0');
      autoStopBtn.textContent = n ? '已全部关闭' : '没能关闭';
      try { await refresh(); } catch (e2) { /* ignore */ }
      /* 回执照旧挂 1.4 秒，但别在这之后把按钮硬点亮——交给 syncAutoStopAll 按最新状态定 */
      setTimeout(function () {
        autoStopBtn.textContent = label;
        syncAutoStopAll(AUTO_LAST_STATE);
      }, 1400);
    });
  }

  var ugBtn = $('#ug-now');
  if (ugBtn) {
    ugBtn.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      ugBtn.disabled = true;
      var label = ugBtn.textContent;
      ugBtn.textContent = '派出中…';
      var r = null;
      try {
        r = await sendToTab({ type: 'pcg-ug-now' });
      } catch (e) { /* ignore */ }
      ugBtn.disabled = false;
      ugBtn.textContent = label;

      if (!r || !r.text) {
        manualMsg = { at: Date.now(), text: '没有响应：刷新一次游戏页再点' };
        runLine('#ug-phase', 'wait', null, manualMsg.text);
        setHint('插件和页面没连上，刷新游戏页后再试。');
        return;
      }
      manualMsg = { at: Date.now(), text: (r.ok ? '✓ ' : '✗ ') + r.text };
      runLine('#ug-phase', 'wait', null, manualMsg.text);
      if (!r.ok) setHint(r.text);
      refresh();
    });
  }

  var ugStopBtn = $('#ug-stop');
  if (ugStopBtn) {
    ugStopBtn.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      ugStopBtn.disabled = true;
      var r = null;
      try {
        r = await sendToTab({ type: 'pcg-ug-stop' });
      } catch (e) { /* ignore */ }
      ugStopBtn.disabled = false;
      if (!r || !r.text) {
        manualMsg = { at: Date.now(), text: '没有响应：刷新一次游戏页再点' };
        runLine('#ug-phase', 'wait', null, manualMsg.text);
        return;
      }
      manualMsg = { at: Date.now(), text: (r.ok ? '✓ ' : '✗ ') + r.text };
      runLine('#ug-phase', 'wait', null, manualMsg.text);
      refresh();
    });
  }

  var legStopBtn = $('#leg-stop');
  if (legStopBtn) {
    legStopBtn.addEventListener('click', async function () {
      if (!isGameTab) { setHint('当前标签页不是 Poke\'Catch。'); return; }
      legStopBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: 'pcg-leg-stop' }); } catch (e) { /* ignore */ }
      if (!r || !r.text) { setHint('没有响应：刷新一次游戏页再点'); return; }
      legManual = { at: Date.now(), text: (r.ok ? '✓ ' : '✗ ') + r.text };
      if (r.ok) {
        settings.legendaryId = '';
        var ul0 = $('#leg-list');
        if (ul0) ul0.setAttribute('data-sig', '');
      }
      refresh();
    });
  }

  var raidStopBtn = $('#raid-stop');
  if (raidStopBtn) {
    raidStopBtn.addEventListener('click', async function () {
      if (!isGameTab) { setHint('当前标签页不是 Poke\'Catch。'); return; }
      raidStopBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: 'pcg-raid-stop' }); } catch (e) { /* ignore */ }
      if (!r || !r.text) { setHint('没有响应：刷新一次游戏页再点'); return; }
      manualRaid = { at: Date.now(), text: (r.ok ? '✓ ' : '✗ ') + r.text };
      refresh();
    });
  }

  var raidBtn = $('#raid-now');
  if (raidBtn) {
    raidBtn.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      raidBtn.disabled = true;
      var label = raidBtn.textContent;
      raidBtn.textContent = '开打…';
      var r = null;
      try {
        r = await sendToTab({ type: 'pcg-raid-now' });
      } catch (e) { /* ignore */ }
      raidBtn.disabled = false;
      raidBtn.textContent = label;

      var note = $('#raid-note');
      if (!r || !r.text) {
        if (note) note.textContent = '没有响应：刷新一次游戏页再点';
        setHint('插件和页面没连上，刷新游戏页后再试。');
        return;
      }
      manualRaid.at = Date.now();
      manualRaid.text = (r.ok ? '✓ ' : '✗ ') + r.text;
      if (note) note.textContent = manualRaid.text;
      if (!r.ok) setHint(r.text);
      refresh();
    });
  }

  var stabTabs = $('#stab-tabs');
  if (stabTabs) {
    stabTabs.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('.stab-tab') : null;
      if (!t) return;
      stabCur = t.getAttribute('data-t') || '';
      saveStabTab(stabCur);
      renderStab();
    });
  }

  /* v1.109：威力 / 综合 两段开关
   * v1.110：它已经挪进卡片标题行（<summary>）里了 —— 点它只切榜单，
   * 不能顺手把卡片折叠掉，所以这里必须 preventDefault（summary 的默认行为就是开合）。 */
  var stabModeBox = $('#stab-mode');
  if (stabModeBox) {
    stabModeBox.addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('.sm-b') : null;
      if (!b) return;
      try { ev.preventDefault(); ev.stopPropagation(); } catch (e0) { /* ignore */ }
      var m = b.getAttribute('data-m') === 'comp' ? 'comp' : 'dmg';
      if (m === stabMode) return;
      stabMode = m;
      saveStabMode(m);
      renderStab();
    });
  }

  var legList = $('#leg-list');
  if (legList) {
    legList.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || t.name !== 'leg-pick') return;
      var id = parseInt(t.value, 10);
      if (legList.getAttribute('data-locked') === '1') {
        t.checked = !t.checked;   // 追踪中不允许改选，弹回原状态
        setHint('追踪中不能改选，先点「停止追踪」。');
        return;
      }
      var ids = legSelectedIds();
      if (t.checked) { if (ids.indexOf(id) < 0) ids.push(id); }
      else ids = ids.filter(function (x) { return x !== id; });
      settings.legendaryIds = ids;
      /* 当前正在追的那只被取消勾选才清目标；还在队列里就接着用 */
      if (!ids.length || ids.indexOf(parseInt(settings.legendaryId, 10)) < 0) {
        settings.legendaryId = '';
      }
      settings.legArmed = false;   // 改过队列就要重新点「立即前往」
      if (ids.length) {
        settings.autoRaid = false;
        var raidBox = document.querySelector('input[data-key="autoRaid"]');
        if (raidBox) raidBox.checked = false;
      }
      lastUserEdit = Date.now();
      legList.setAttribute('data-sig', '');
      saveAndPush();
      /* v1.143：没开游戏页时 refresh() 会提前返回，这里先就地重画一次，
       * 否则勾选框变了但序号徽标和「捕捉顺序」那行不会跟着更新。 */
      renderLeg(lastStateForDiag);
      refresh();
    });
  }

  // 排序：勾选顺序 → 图鉴号升序 → 图鉴号降序 → 勾选顺序
  var legSortBtn = $('#leg-sort');
  if (legSortBtn) {
    legSortBtn.addEventListener('click', function () {
      if (legList && legList.getAttribute('data-locked') === '1') {
        setHint('追踪中不能改顺序，先点「停止追踪」。');
        return;
      }
      var m = legSortMode();
      settings.legSort = (m === 'pick') ? 'asc' : (m === 'asc' ? 'desc' : 'pick');
      lastUserEdit = Date.now();
      if (legList) legList.setAttribute('data-sig', '');
      saveAndPush();
      renderLeg(lastStateForDiag);   /* v1.143：非游戏页也要立刻看到新顺序 */
      refresh();
    });
  }

  var legBtn = $('#leg-now');
  if (legBtn) {
    legBtn.addEventListener('click', async function () {
      if (!isGameTab) {
        setHint('当前标签页不是 Poke\'Catch。');
        return;
      }
      if (!legQueueIds().length) {
        setHint('先在上面勾选至少一只神兽。');
        return;
      }
      legBtn.disabled = true;
      var label = legBtn.textContent;
      legBtn.textContent = '前往中…';
      var r = null;
      try {
        r = await sendToTab({ type: 'pcg-leg-now' });
      } catch (e) { /* ignore */ }
      legBtn.disabled = false;
      legBtn.textContent = label;
      legManual = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      refresh();
    });
  }

  /* ---- 第二批：图鉴捕捉面板 ---- */
  function needGameTab() {
    if (isGameTab) return false;
    setHint('当前标签页不是 Poke\'Catch，先切到游戏页。');
    return true;
  }

  // 参数改动即时推给页面（PCG_DEX 自己会存到扩展本地存储）
  var dexCfgIds = ['#dex-cond-first'];
  dexCfgIds.forEach(function (id) {
    var el = $(id);
    if (el) el.addEventListener('change', function () { pushDexCfg(); });
  });
  /* 第七批：分类标签可点击筛选；点亮的再点一次取消。
   * 筛选条件写到图鉴模块配置里，状态快照直接回传筛选后的清单。 */
  var dxTotals = $('#dx-totals');
  if (dxTotals) {
    dxTotals.addEventListener('click', async function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.dx-cat') : null;
      if (!btn) return;
      var key = btn.getAttribute('data-dxcat') || '';
      dexCatFilter = (dexCatFilter === key) ? '' : key;
      dexSig = '';
      if (isGameTab) {
        try {
          await sendToTab({
            type: MSG.DEX_CONFIG || 'pcg-dex-config',
            cfg: { listFilter: dexCatFilter }
          });
        } catch (e) { /* ignore */ }
      }
      if (lastDexState) renderDex(lastDexState);
      refresh();
    });
  }
  document.querySelectorAll('input[name="dexMode"]').forEach(function (r) {
    r.addEventListener('change', function () {
      /* 第三十八批：点了就立刻重画灰态（没选中的那块变灰），再写回配置 */
      dexModePaint(false);
      pushDexCfg();
    });
  });
  /* v1.156：地区卡片点了就立刻写回配置 + 重扫（跑起来后卡片已锁）。 */
  var gapBox = $('#dx-gaps');
  if (gapBox) {
    function pickRegion(rg) {
      if (!rg || rg === dexRegion) return;
      if (lastDexState && lastDexState.running) return;
      dexRegion = rg;
      dexSig = '';                       // 立刻重画选中态，不等下一拍 state()
      if (lastDexState) {
        lastDexState.region = rg;
        if (lastDexState.cfg) lastDexState.cfg.region = rg;
      }
      renderDex(lastDexState);
      /* 立刻重扫一次：只改配置的话 state() 最多 4 秒后才重算，
       * 看着像「点了地区清单没变」。doScan 内部会先 pushDexCfg。 */
      if (typeof doScan === 'function') doScan();
      else { pushDexCfg(); refresh(); }
    }
    gapBox.addEventListener('click', function (ev) {
      var li = ev.target && ev.target.closest ? ev.target.closest('li[data-rg]') : null;
      if (!li || li.classList.contains('full')) return;   // 已集齐不给选
      pickRegion(li.getAttribute('data-rg'));
    });
    gapBox.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      var li = ev.target && ev.target.closest ? ev.target.closest('li[data-rg]') : null;
      if (!li || li.classList.contains('full')) return;
      ev.preventDefault();
      pickRegion(li.getAttribute('data-rg'));
    });
  }
  /* 第六十九批：洛托姆清单里勾 / 取消勾，直接写回配置（rotomPick）。
   * v1.156：清单已归「特殊捕捉」卡片。 */
  var dexRotomLists = [$('#sp-rotom-list'), $('#sp-once-list')].filter(Boolean);
  dexRotomLists.forEach(function (dexRotomList) {
    dexRotomList.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute || t.getAttribute('data-rotom') == null) return;
      if (t.getAttribute('data-done') === '1') return;   // 已收录置灰，不给勾
      var ri = Number(t.getAttribute('data-rotom'));
      var at = rotomClickOrder.indexOf(ri);
      if (t.checked && at < 0) rotomClickOrder.push(ri);        // 勾上 → 排末尾
      else if (!t.checked && at >= 0) rotomClickOrder.splice(at, 1);  // 取消 → 移除
      /* tab 回执有一拍延迟：先把本地清单 / 配置同步成新顺序，界面立刻重画 */
      if (lastDexState) {
        if (lastDexState.cfg) lastDexState.cfg.rotomPick = rotomClickOrder.slice();
        if (lastDexState.rotom) lastDexState.rotom.forEach(function (r) {
          r.picked = rotomClickOrder.indexOf(r.i) >= 0;
        });
      }
      dexRotomSig = {};                 // 勾选变了，右上角计数跟着重画
      pushDexCfg();
      /* v1.156：清单归「特殊捕捉」，这里要重画的是那张卡，不再是图鉴卡。 */
      if (lastDexState) renderSpecial(lastDexState);
    });
  });
  /* 第三十八批：弹窗一打开就先按当前选中的模式画一次灰态 */
  dexModePaint(false);
  var dexTarget = $('#dex-target');
  if (dexTarget) {
    var commitTarget = function () { pushDexCfg(); };
    dexTarget.addEventListener('change', commitTarget);
    dexTarget.addEventListener('blur', commitTarget);
    /* 第三十八批：一点输入框就自动切到「指定捕捉闪光宝可梦」——
     * 两个模式互斥，填了目标当然是要追那一只，不用再回头点一次单选框 */
    dexTarget.addEventListener('focus', function () {
      var picked = document.querySelector('input[name="dexMode"]:checked');
      if (picked && picked.value !== 'target') {
        var t = document.querySelector('input[name="dexMode"][value="target"]');
        if (t && !t.disabled) { t.checked = true; dexModePaint(false); pushDexCfg(); }
      }
    });
    dexTarget.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); dexTarget.blur(); }
    });
  }

  var dexScanBtn = $('#dex-scan');
  var dexFindBtn = $('#dex-find');
  var dexScanning = false;
  var doScan = async function () {
    if (dexScanning) return;              // 第四十八批：连点也别叠着扫
    if (needGameTab()) return;
    if (lastDexState && lastDexState.running) return;   // 跑起来时刷新清单是禁用的
    dexScanning = true;
    var btn = dexScanBtn;
    if (btn) btn.disabled = true;
    try {
      var cfg = await pushDexCfg();
      var r = null;
      try { r = await sendToTab({ type: MSG.DEX_SCAN || 'pcg-dex-scan', options: cfg }); }
      catch (e) { /* ignore */ }
      dexMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      if (!r || !r.ok) setHint(dexMsg.text);
    } finally {
      dexScanning = false;
      /* 扫完把按钮还回「该不该可点」的真实状态：跑起来 / 存档还没读到就继续灰着 */
      if (btn) btn.disabled = !lastDexState || !!lastDexState.running || lastDexState.ready === false;
    }
    refresh();
  };
  if (dexScanBtn) dexScanBtn.addEventListener('click', doScan);
  if (dexFindBtn) dexFindBtn.addEventListener('click', doScan);

  /* 第四十八批：点「一键补全未捕捉」这张卡就等于点了一次「刷新清单」——
   * 这个模式吃的就是整份未捕捉清单，点完立刻重读一次存档，不用再单独去点刷新。
   * 点「指定捕捉闪光宝可梦」不这么干：那个模式靠输入框 + 查找，扫早了只是空扫。
   * 两个坑：
   *   ① label 的点击要等「激活行为」把单选框勾上之后再判断，
   *      直接在 click 里读 checked 拿到的还是切换前的旧值 → 延后一拍；
   *   ② 点 label 会先派发一次 click，浏览器再往里面的单选框转发一次，
   *      转发的那次又冒泡回 label —— 一次点击进两次监听，真跑起来是扫两遍，
   *      所以 500ms 内只认第一下。 */
  var dexCardScanAt = 0;
  var dexMissingCard = document.querySelector('#dex-mode .farm-pick[data-mode="missing"]');
  if (dexMissingCard) {
    dexMissingCard.addEventListener('click', function () {
      setTimeout(function () {
        var picked = document.querySelector('input[name="dexMode"]:checked');
        if (picked && picked.value !== 'missing') return;   // 没切到「一键补全」就别扫
        var now = Date.now();
        if (now - dexCardScanAt < 500) return;              // 同一次点击的第二次触发
        dexCardScanAt = now;
        doScan();
      }, 0);
    });
  }

  var dexStartBtn = $('#dex-now');
  if (dexStartBtn) {
    dexStartBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      dexStartBtn.disabled = true;
      /* 第三十八批：开始捕捉一律以「弹窗里当前选中的那个模式」为准——
       * 先把选中的模式 / 目标写进配置，再把同一份配置交给 start，
       * 不再依赖页面里上一次留下的旧模式。 */
      var cfg = dexCfgFromUI();
      if (cfg.mode === 'target' && !cfg.target) {
        dexMsg = { at: Date.now(), text: '先在输入框里填要捕捉的宝可梦（中文名 / 图鉴号）' };
        setHint(dexMsg.text);
        dexStartBtn.disabled = false;
        dexModePaint(false);
        return;
      }
      if (isGameTab) {
        try { await sendToTab({ type: MSG.DEX_CONFIG || 'pcg-dex-config', cfg: cfg }); }
        catch (e) { /* ignore */ }
      }
      var r = null;
      try { r = await sendToTab({ type: MSG.DEX_START || 'pcg-dex-start', options: cfg }); }
      catch (e) { /* ignore */ }
      dexMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      if (!r || !r.ok) { setHint(dexMsg.text); dexStartBtn.disabled = false; }
      refresh();
    });
  }

  var dexStopBtn = $('#dex-stop');
  if (dexStopBtn) {
    dexStopBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      dexStopBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: MSG.DEX_STOP || 'pcg-dex-stop' }); }
      catch (e) { /* ignore */ }
      dexMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      refresh();
    });
  }

  /* --- v1.156：「特殊捕捉」（刷洛托姆）自己的三个按钮 ---
   * 底层仍发同一组 DEX_* 消息（引擎的 rotom 模式），但模式钉死为 rotom，
   * 不会去改图鉴卡选中的「一键补全 / 指定捕捉」。 */
  function specialCfg() {
    var c = dexCfgFromUI();
    c.mode = 'rotom';
    /* v1.173:特殊捕捉有自己的等待开关(spWaitCond),不再借用图鉴的、也不再钉死 false。 */
    c.spWaitCond = !!($('#sp-wait-cond') || {}).checked;
    return c;
  }
  var spScanBtn = $('#sp-scan');
  /* v1.159：抽成函数，按钮点击与「展开特殊捕捉栏」都走同一份扫描流程 */
  var spScanNow = async function () {
    if (needGameTab()) return;
    if (lastDexState && lastDexState.running) return;
    if (spScanBtn) spScanBtn.disabled = true;
    var cfg = specialCfg();
    if (isGameTab) {
      try { await sendToTab({ type: MSG.DEX_CONFIG || 'pcg-dex-config', cfg: cfg }); }
      catch (e) { /* ignore */ }
    }
    var r = null;
    try { r = await sendToTab({ type: MSG.DEX_SCAN || 'pcg-dex-scan', options: cfg }); }
    catch (e) { /* ignore */ }
    spMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
    if (!r || !r.ok) setHint(spMsg.text);
    refresh();
  };
  if (spScanBtn) spScanBtn.addEventListener('click', spScanNow);
  var spStartBtn = $('#sp-now');
  if (spStartBtn) {
    spStartBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      spStartBtn.disabled = true;
      var cfg = specialCfg();
      if (isGameTab) {
        try { await sendToTab({ type: MSG.DEX_CONFIG || 'pcg-dex-config', cfg: cfg }); }
        catch (e) { /* ignore */ }
      }
      var r = null;
      try { r = await sendToTab({ type: MSG.DEX_START || 'pcg-dex-start', options: cfg }); }
      catch (e) { /* ignore */ }
      spMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      if (!r || !r.ok) { setHint(spMsg.text); spStartBtn.disabled = false; }
      refresh();
    });
  }
  var spStopBtn = $('#sp-stop');
  if (spStopBtn) {
    spStopBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      spStopBtn.disabled = true;
      var r = null;
      try { r = await sendToTab({ type: MSG.DEX_STOP || 'pcg-dex-stop' }); }
      catch (e) { /* ignore */ }
      spMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      refresh();
    });
  }

  /* --- v1.175:路闪预测。只读存档,只有「显示几个位置」与「重新读取」两个控件 ---
   * 格子数量在页面侧按 limit 重算,直接重新问一次状态即可(有 1 秒轮询兜底)。 */
  var rsCount = $('#rs-count');
  if (rsCount) {
    rsCount.addEventListener('change', function () {
      var n = Number(rsCount.value) || 10;
      ROAD_LIMIT = Math.max(1, Math.min(100, Math.floor(n)));
      roadSig = '';
      refresh();
    });
  }
  var rsRefresh = $('#rs-refresh');
  if (rsRefresh) {
    rsRefresh.addEventListener('click', function () {
      roadSig = '';
      refresh();
    });
  }

  /* --- v1.177:指定路闪捕捉。目标 / 提前量改动即下发配置;开停用消息 ---
   * v1.179:提前量下拉第一项 value="0" = 自适应(autoLead=true),其余为固定场次。 */
  var rhTarget = $('#rhunt-target'), rhLead = $('#rhunt-lead'), rhFeed = $('#rhunt-feed');
  function rhLeadCfg() {
    var v = Number(rhLead && rhLead.value);
    if (!isFinite(v) || v <= 0) return { lead: 0, autoLead: true };
    return { lead: Math.max(1, Math.min(99, Math.floor(v))), autoLead: false };
  }
  function pushRhConfig() {
    var cfg = Object.assign({ target: rhTarget ? rhTarget.value.trim() : '' }, rhLeadCfg());
    if (rhFeed) cfg.feedBefore = !!rhFeed.checked;
    sendToTab({ type: 'pcg-roadhunt-config', cfg: cfg }).catch(function () {});
    return cfg;
  }
  if (rhTarget) {
    rhTarget.addEventListener('change', pushRhConfig);
    rhTarget.addEventListener('blur', pushRhConfig);
  }
  if (rhLead) rhLead.addEventListener('change', pushRhConfig);
  if (rhFeed) rhFeed.addEventListener('change', function () {
    sendToTab({ type: 'pcg-roadhunt-config', cfg: { feedBefore: !!rhFeed.checked } }).catch(function () {});
  });
  var rhStart = $('#rhunt-start');
  if (rhStart) {
    rhStart.addEventListener('click', async function () {
      var cfg = pushRhConfig();
      if (!cfg.target) { setBrief('#brief-road', '先填宝可梦', 'idle'); refresh(); return; }
      try {
        var r = await sendToTab({ type: 'pcg-roadhunt-start', cfg: cfg });
        setBrief('#brief-road', (r && r.text) ? r.text : '已下发', (r && r.ok) ? 'run' : 'idle');
      } catch (e) { setBrief('#brief-road', '没有响应:刷新游戏页再点', 'idle'); }
      refresh();
    });
  }
  var rhStop = $('#rhunt-stop');
  if (rhStop) {
    rhStop.addEventListener('click', async function () {
      try { await sendToTab({ type: 'pcg-roadhunt-stop' }); } catch (e) { /* ignore */ }
      refresh();
    });
  }

  /* --- v1.179:路闪辅助(悬浮窗 + 路闪提前暂停) --- */
  var rgHud = $('#rgear-hud'), rgLead = $('#rgear-lead');
  function pushRgConfig() {
    var cfg = {};
    if (rgLead) {
      var v = Number(rgLead.value);
      if (isFinite(v) && v > 0) cfg.pauseLead = Math.max(1, Math.min(500, Math.floor(v)));
    }
    sendToTab({ type: 'pcg-roadgear-config', cfg: cfg }).catch(function () {});
    return cfg;
  }
  if (rgHud) rgHud.addEventListener('change', function () {
    sendToTab({ type: 'pcg-roadgear-config', cfg: { hud: rgHud.checked } }).catch(function () {});
  });
  if (rgLead) rgLead.addEventListener('change', pushRgConfig);
  var rgStart = $('#rgear-start');
  if (rgStart) {
    rgStart.addEventListener('click', async function () {
      var cfg = pushRgConfig();
      cfg.pauseOn = true;
      try {
        var r = await sendToTab({ type: 'pcg-roadgear-pause-start', cfg: cfg });
        setBrief('#brief-road', (r && r.text) ? r.text : '已下发', (r && r.ok) ? 'run' : 'idle');
      } catch (e) { setBrief('#brief-road', '没有响应:刷新游戏页再点', 'idle'); }
      refresh();
    });
  }
  var rgStop = $('#rgear-stop');
  if (rgStop) {
    rgStop.addEventListener('click', async function () {
      try { await sendToTab({ type: 'pcg-roadgear-pause-stop' }); } catch (e) { /* ignore */ }
      refresh();
    });
  }

  /* --- v1.159:展开「图鉴捕捉 / 特殊捕捉」栏就获取一次天气 / 季节并重算清单 ---
   * 天气 / 季节已是本地按需计算（零请求、零定时器），展开这一刻重算一次，
   * 清单上的「可捕捉 / 等待天气 / 等待时段」立刻就是当下真实值。
   * 3 秒节流：连续开合别叠着扫；运行中不扫（引擎自己每秒盯条件）。 */
  var paneRefreshAt = { 'pane-dex': 0, 'pane-special': 0 };
  function hookPaneRefresh(id, fn) {
    var el = document.getElementById(id);
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener('toggle', function () {
      if (!el.open) return;
      var now = Date.now();
      if (now - (paneRefreshAt[id] || 0) < 3000) return;
      paneRefreshAt[id] = now;
      try { fn(); } catch (e) { /* 展开失败不影响其它面板 */ }
    });
  }
  hookPaneRefresh('pane-dex', function () {
    if (lastDexState && lastDexState.running) return;
    doScan();
  });
  hookPaneRefresh('pane-special', function () {
    if (lastDexState && lastDexState.running) return;
    spScanNow();
  });

  /* --- 第三批：培育屋监测（配置存在扩展本地，改完立刻推给页面） --- */
  var nurseryCfgIds = ['#ns-hud', '#ns-hud-always', '#ns-auto-hatch',
    '#ns-auto-hatch-shiny', '#ns-auto-feed-egg', '#ns-auto-shiny-berry', '#ns-auto-jump',
    /* v1.55：喂果调教 —— 等吃果闪开关 + 留蛋位下拉；v1.74：低价值亲代跳过 */
    '#ns-wait-flip-shiny', '#ns-skip-plain', '#ns-keep-slots'];
  nurseryCfgIds.forEach(function (id) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('change', async function () {
      nurseryUiEditAt = Date.now();
      /* 第九十七批：两个取蛋开关改成真正互斥 —— 点哪个哪个留下，另一个自动取消。
       * 以前只有「同时勾上时让『连闪光蛋一起收』赢」，玩家先勾了「只收非闪光蛋」
       * 再去勾另一项，前一项只是自己弹回去，看着像点不动。 */
      if (el.checked && el.id === 'ns-auto-hatch') {
        var nsAllSwap = $('#ns-auto-hatch-shiny');
        if (nsAllSwap) nsAllSwap.checked = false;
      } else if (el.checked && el.id === 'ns-auto-hatch-shiny') {
        var nsMainSwap = $('#ns-auto-hatch');
        if (nsMainSwap) nsMainSwap.checked = false;
      } else if (el.checked && (el.id === 'ns-auto-shiny-berry' || el.id === 'ns-wait-flip-shiny')) {
        /* v1.119：吃果闪光这两项互斥 —— 点哪个哪个留下，另一个自动取消 */
        nsSyncShinyHold(el.id);
      }
      nsSyncShinyLock();
      nsSyncShinyHold();
      if (needGameTab()) return;
      await sendToTab({ type: MSG.NURSERY_CONFIG || 'pcg-nursery-config', cfg: nurseryCfgFromUI() });
      refresh();
    });
  });
  nsSyncShinyLock();
  nsSyncShinyHold();
  /* v1.119：玩家要求删掉「重新读取 / 清零观测」两个按钮与卡片底部说明，
     面板每秒自己拉状态，这里不再需要手动按钮。 */

  /* --- 第四批：黑市扫货（意向表与参数都存扩展本地，改完立刻推给页面） --- */
  var marketCfgIds = ['#mk-dry', '#mk-hud', '#mk-interval', '#mk-idle'];
  var pushMarketCfg = async function () {
    var cfg = marketCfgFromUI();
    if (isGameTab) await sendToTab({ type: MSG.MARKET_CONFIG || 'pcg-market-config', cfg: cfg });
    return cfg;
  };
  marketCfgIds.forEach(function (id) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('change', async function () {
      marketUiEditAt = Date.now();
      if (needGameTab()) return;
      await pushMarketCfg();
      refresh();
    });
  });

  var mkAddBtn = $('#mk-add-btn');
  if (mkAddBtn) {
    mkAddBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      var qi = $('#mk-q'), pi = $('#mk-price'), si = $('#mk-shiny'), ni = $('#mk-qty');
      var rule = {
        query: qi ? String(qi.value || '').trim() : '',
        maxPrice: pi ? (parseInt(pi.value, 10) || 0) : 0,
        shiny: si ? si.value : 'any',
        /* 第三十批：这条意向总共要买几只，默认 1、最高 99 */
        qty: ni ? (parseInt(ni.value, 10) || 1) : 1
      };
      var r = await sendToTab({
        type: MSG.MARKET_RULES || 'pcg-market-rules', op: 'add', payload: { rule: rule }
      });
      marketMsg = { at: Date.now(), text: (r && r.text) || (r && r.ok ? '意向已添加' : '没有响应：刷新一次游戏页再点') };
      if (r && r.ok) {
        if (qi) qi.value = '';
        if (pi) pi.value = '';
        if (ni) ni.value = '1';
      } else if (r && r.text) {
        setHint(r.text);
      }
      marketSig = '';
      refresh();
    });
  }

  var mkRulesEl = $('#mk-rules');
  if (mkRulesEl) {
    mkRulesEl.addEventListener('click', async function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
      if (!el || needGameTab()) return;
      var act = el.getAttribute('data-act');
      var id = el.getAttribute('data-id');
      if (!id) return;
      if (act === 'toggle') {
        await sendToTab({
          type: MSG.MARKET_RULES || 'pcg-market-rules', op: 'toggle',
          payload: { id: id, enabled: !!el.checked }
        });
      } else if (act === 'remove') {
        await sendToTab({
          type: MSG.MARKET_RULES || 'pcg-market-rules', op: 'remove', payload: { id: id }
        });
      }
      marketSig = '';
      refresh();
    });
  }

  var mkScanBtn = $('#mk-scan');
  if (mkScanBtn) {
    mkScanBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      mkScanBtn.disabled = true;
      await pushMarketCfg();
      var r = await sendToTab({ type: MSG.MARKET_SCAN || 'pcg-market-scan' });
      marketMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      if (!r || !r.ok) setHint(marketMsg.text);
      mkScanBtn.disabled = false;
      refresh();
    });
  }

  var mkStartBtn = $('#mk-now');
  if (mkStartBtn) {
    mkStartBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      mkStartBtn.disabled = true;
      var cfg = await pushMarketCfg();
      var r = await sendToTab({ type: MSG.MARKET_START || 'pcg-market-start', cfg: cfg });
      marketMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      if (!r || !r.ok) { setHint(marketMsg.text); mkStartBtn.disabled = false; }
      refresh();
    });
  }

  var mkStopBtn = $('#mk-stop');
  if (mkStopBtn) {
    mkStopBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      var r = await sendToTab({ type: MSG.MARKET_STOP || 'pcg-market-stop' });
      marketMsg = { at: Date.now(), text: (r && r.text) || '已停止扫货' };
      refresh();
    });
  }

  var mkClearBtn = $('#mk-clear');
  if (mkClearBtn) {
    mkClearBtn.addEventListener('click', async function () {
      if (needGameTab()) return;
      if (!window.confirm('清零插件自己记录的统计、事件和「已处理商品」去重表？意向表会保留。')) return;
      var r = await sendToTab({ type: MSG.MARKET_CLEAR || 'pcg-market-clear' });
      marketMsg = { at: Date.now(), text: (r && r.text) || '没有响应：刷新一次游戏页再点' };
      marketSig = '';
      refresh();
    });
  }
}

/* ---------------- 本系威力排名（数据在 stab.js） ---------------- */
/* v1.48：属性选择记忆。默认火属性；玩家切到别的属性后收起 / 重开插件，
 * 都从 localStorage 恢复上次看的那一个，不再被强切回火。 */
var STAB_TAB_KEY = 'pcgStabTabV1';
var stabCur = '';

function loadStabTab(D) {
  var t = '';
  try { t = localStorage.getItem(STAB_TAB_KEY) || ''; } catch (e) { t = ''; }
  if (D && D.order && D.order.indexOf(t) >= 0) return t;
  return (D && D.order && D.order.indexOf('fire') >= 0) ? 'fire' : (D ? D.order[0] : '');
}
function saveStabTab(t) {
  try { localStorage.setItem(STAB_TAB_KEY, t || 'fire'); } catch (e) { /* ignore */ }
}

/* v1.64：本系威力榜动态数据。游戏页启动时已按当前 bundle 重算并缓存到
 * chrome.storage.local；这里读回并应用到弹窗自己的 PCG_STAB，让榜单与游戏版本同步。
 * 缓存缺失 / 损坏时静默沿用 stab.js 静态榜，不影响弹窗打开。 */
var STAB_LIVE_KEY = 'pcgStabLiveV2';
var stabLiveApplied = false;
function applyLiveStab(live) {
  var D = window.PCG_STAB;
  if (!D || !live || !live.rank || !Object.keys(live.rank).length) return false;
  try {
    D.rank = live.rank;
    var merged = {};
    if (D.mv) for (var k in D.mv) merged[k] = D.mv[k];
    if (live.mv) for (var nk in live.mv) merged[nk] = live.mv[nk];
    D.mv = merged;
    if (live.nm) {
      if (!D.nm) D.nm = {};
      for (var id in live.nm) if (!D.nm[id]) D.nm[id] = live.nm[id];
    }
    /* v1.65：形态稀有度继承本体。缓存 rr 由重算引擎写入（形态已按本体覆盖为传说），
     * 这里整表读回；再按 forms 的 base 兜底一次，确保旧缓存也按本体显示。 */
    if (live.rr) {
      if (!D.rr) D.rr = {};
      for (var rid in live.rr) D.rr[rid] = Number(live.rr[rid]);
    }
    if (live.forms) {
      if (!D.arceus) D.arceus = { ids: [], byType: {}, maxRank: 0 };
      if (!D.rr) D.rr = {};
      for (var fi2 = 0; fi2 < live.forms.length; fi2++) {
        var fm = live.forms[fi2];
        var baseTier = D.rr[fm.base] != null ? Number(D.rr[fm.base]) : 3;
        if (D.rr[fm.id] == null || D.rr[fm.id] === 0) D.rr[fm.id] = baseTier;
      }
    }
    /* v1.110：形态的种族值也要读回来 —— 综合榜的耐久分（HP ×（防+特防））用的是 D.bs。
     * 以前这里只搬 rank/mv/nm/rr，D.bs 还是静态表那份，游戏后加的形态（焰白 / 暗黑酋雷姆、
     * 骑拉帝纳（起源）、雷电云（灵兽形态）…）查不到 bs → bulk=0 → 综合分 0 → 综合榜里
     * 这些多形态宝可梦全沉底（威力榜却因为只看期望伤害而正常）。
     * 两道来源：① 缓存里的 bsAdd（新版内容脚本写入，最准）；
     *          ② 老缓存没有 bsAdd 时，从 forms 自己的 stats / 本体的 bs 推导（与 applyTo 同口径）。 */
    if (live.bsAdd) {
      if (!D.bs) D.bs = {};
      for (var bid in live.bsAdd) {
        var arr = live.bsAdd[bid];
        if (arr && arr.length >= 6) D.bs[bid] = arr.slice();
      }
    }
    if (live.forms) {
      if (!D.bs) D.bs = {};
      for (var fi3 = 0; fi3 < live.forms.length; fi3++) {
        var f3 = live.forms[fi3];
        if (D.bs[f3.id] && D.bs[f3.id].length >= 6) continue;
        var bsBase = (D.bs && D.bs[f3.base]) || [90, 90, 90, 90, 90, 90];
        D.bs[f3.id] = f3.stats
          ? [f3.stats.hp, f3.stats.atk, f3.stats.def, f3.stats.spa, f3.stats.spd, f3.stats.spe]
          : bsBase.slice();
      }
    }
    D.live = true;
    D.liveAt = live.at || 0;
    D.liveHash = live.hash || '';
    return true;
  } catch (e) { return false; }
}
function loadLiveStab(done) {
  try {
    chrome.storage.local.get(STAB_LIVE_KEY, function (r) {
      void (chrome.runtime && chrome.runtime.lastError);
      var live = r && r[STAB_LIVE_KEY];
      if (applyLiveStab(live)) stabLiveApplied = true;
      if (done) done();
    });
  } catch (e) { if (done) done(); }
}

/* v1.109：本系榜改成「威力 / 综合」两块，数据统一走 ranks.js。
 *   · 威力榜：本系最强招的期望伤害，v1.139 起按原值显示（52406，不再 ÷1000）；
 *     原来右边那条柱状图删掉（数值本身已经很直观，柱子只会把行挤窄）；
 *   · 综合榜：输出 × 耐久，属性内第一名 100 分，数值下面补一行「输出 / 耐久」，
 *     一眼看出这只宝可梦是靠打得狠还是靠扛得住。 */
var STAB_MODE_KEY = 'pcgStabModeV1';
var stabMode = '';

function loadStabMode() {
  var m = '';
  try { m = localStorage.getItem(STAB_MODE_KEY) || ''; } catch (e) { m = ''; }
  return (m === 'comp') ? 'comp' : 'dmg';
}
function saveStabMode(m) {
  try { localStorage.setItem(STAB_MODE_KEY, m === 'comp' ? 'comp' : 'dmg'); } catch (e) { /* ignore */ }
}

/* 取某个属性某一档的榜单。ranks.js 缺位时退回只有威力榜的静态数据，别让面板空着。 */
function stabRankRows(type, mode, n) {
  var R = window.PCG_RANKS;
  if (R && typeof R.list === 'function') {
    var rows = R.list(type, mode, n);
    if (rows && rows.length) return rows;
  }
  var D = window.PCG_STAB;
  var out = [];
  if (D && D.top) {
    var raw = D.top(type, n || 10);
    for (var i = 0; i < raw.length; i++) {
      var r = raw[i];
      out.push({
        rank: r.rank, rankD: r.rank, rankC: 0, id: r.id, name: r.name,
        rare: (D.rr && D.rr[r.id] != null) ? Number(D.rr[r.id]) : 0,
        mv: r.mv, pw: r.pw, acc: r.acc, cat: r.cat, stat: r.stat, val: r.val,
        dmg: r.val, o: 0, b: 0, c: 0
      });
    }
  }
  return out;
}

/* 榜上的数字（v1.139 按玩家要求改回去）：威力榜 = 期望伤害原值（52406），
 * 综合榜 = 综合分（100.0）。以前威力榜 ÷1000 显示成 52.4，现在不再折算。 */
function stabNumText(mode, r) {
  var n = Number(mode === 'comp' ? (r && r.c) : (r && (r.val != null ? r.val : r.dmg)));
  if (!isFinite(n)) n = 0;
  /* 综合分保留一位小数；期望伤害是整数，直接写原值（52406 而不是 52.4） */
  return (mode === 'comp') ? n.toFixed(1) : String(Math.round(n));
}

function renderStab() {
  var D = window.PCG_STAB;
  var tabs = $('#stab-tabs');
  var tbl = $('#stab-tbl');
  if (!D || !tabs || !tbl) return;

  if (!stabCur) stabCur = loadStabTab(D);
  if (!stabMode) stabMode = loadStabMode();

  if (!tabs.childElementCount) {
    D.order.forEach(function (t) {
      var b = document.createElement('button');
      b.className = 'stab-tab';
      b.setAttribute('data-t', t);
      b.textContent = D.tzh[t] || t;
      b.style.setProperty('--c', D.color[t] || '#777');
      tabs.appendChild(b);
    });
  }
  Array.prototype.forEach.call(tabs.children, function (b) {
    var on = b.getAttribute('data-t') === stabCur;
    b.classList.toggle('on', on);
    b.style.background = on ? (D.color[b.getAttribute('data-t')] || '#777') : '';
  });

  /* 威力 / 综合 两段开关的选中态 */
  var modeBox = $('#stab-mode');
  if (modeBox) {
    Array.prototype.forEach.call(modeBox.children, function (b) {
      b.classList.toggle('on', (b.getAttribute('data-m') || '') === stabMode);
    });
  }
  /* v1.138：切换按钮后面直接写当前榜的算式（与游戏页弹窗同一份 R.formula） */
  var f = $('#stab-formula');
  if (f) {
    var R = window.PCG_RANKS;
    var txt = (R && typeof R.formula === 'function') ? R.formula(stabMode) : '';
    f.textContent = '';
    var fb = document.createElement('b');
    fb.textContent = stabMode === 'comp' ? '综合榜：' : '威力榜：';
    f.appendChild(fb);
    f.appendChild(document.createTextNode(String(txt).replace(/^[^：]*：/, '')));
  }

  /* 第一百一十三批：全属性阿尔宙斯形态插进来后，火 / 格斗形态最高排到第 11 名，
   * 榜单至少显示到 D.arceus.maxRank，保证新增形态在每个属性页都能被看到。 */
  var topN = Math.max(10, (D.arceus && D.arceus.maxRank) || 0);
  var rows = stabRankRows(stabCur, stabMode, topN);
  var isComp = stabMode === 'comp';

  tbl.textContent = '';
  var thead = document.createElement('thead');
  var htr = document.createElement('tr');
  [['#', 'r'], ['宝可梦', 'n'], ['稀有度', 'rare'], ['本系招式', 'm'], [isComp ? '综合' : '期望值', 'v']].forEach(function (c) {
    var th = document.createElement('th');
    th.className = c[1];
    th.textContent = c[0];
    htr.appendChild(th);
  });
  thead.appendChild(htr);
  tbl.appendChild(thead);

  var tbody = document.createElement('tbody');
  rows.forEach(function (r) {
    var tr = document.createElement('tr');
    if (r.rank === 1) tr.className = 'first';

    var td0 = document.createElement('td');
    td0.className = 'r';
    td0.textContent = String(r.rank);

    var td1 = document.createElement('td');
    td1.className = 'n';
    /* 第一百一十一批：战力榜里的宝可梦名字也挂小立绘 */
    if (r.id) td1.appendChild(monArtNode(r.id, false, 'mon-art-s'));
    td1.appendChild(document.createTextNode(r.name));

    /* v1.49：稀有度按游戏原版徽章样式——彩色描边胶囊 + 档位中文名，
       配色取游戏 CONFIG.TIERS：常见#9aa4b1 少见#3b82f6 稀有#a855f7
       传说#f5c518 独一无二#ff5fa2。 */
    var tdR = document.createElement('td');
    tdR.className = 'rare';
    var tier = (D.rr && D.rr[r.id] != null) ? Number(D.rr[r.id]) : 0;
    var rinfo = (GUI && typeof GUI.rarityInfo === 'function')
      ? GUI.rarityInfo(tier)
      : { zh: ['常见','少见','稀有','传说','独一无二'][tier] || '常见',
          color: ['#9aa4b1','#3b82f6','#a855f7','#f5c518','#ff5fa2'][tier] || '#9aa4b1' };
    var pill = document.createElement('span');
    pill.className = 'stab-rare-pill';
    pill.textContent = rinfo.zh;
    pill.title = '稀有度：' + rinfo.zh;
    pill.style.setProperty('--rc', rinfo.color);
    tdR.appendChild(pill);

    var td2 = document.createElement('td');
    td2.className = 'm';
    var mv = document.createElement('b');
    mv.textContent = r.mv;
    var sub = document.createElement('i');
    sub.textContent = r.pw + (r.cat === 'phys' ? ' 物' : ' 特') + ' · ' + Math.round(r.acc) + '%';
    td2.appendChild(mv);
    td2.appendChild(sub);

    /* v1.109：数值格不再画柱状图，只留数字；综合榜在下面补一行「输出 / 耐久」 */
    var td3 = document.createElement('td');
    td3.className = 'v';
    var num = document.createElement('b');
    num.textContent = stabNumText(stabMode, r);
    td3.appendChild(num);
    if (isComp) {
      var subv = document.createElement('i');
      subv.textContent = Math.round(Number(r.o) || 0) + '/' + Math.round(Number(r.b) || 0);
      subv.title = '输出分 / 耐久分';
      td3.appendChild(subv);
    }
    td3.title = isComp
      ? (r.name + '：综合分 ' + stabNumText('comp', r) + '（本属性第 ' + r.rank + ' 名）' +
         ' · 输出分 ' + (Number(r.o) || 0).toFixed(1) + ' · 耐久分 ' + (Number(r.b) || 0).toFixed(1) +
         ' · 耐久值 HP×（防+特防）' + (Number(r.bulk) || 0).toFixed(1) + '（千）')
      : (r.name + ' ' + (r.cat === 'phys' ? '物理' : '特殊') + ' ' + r.mv +
         ' 威力 ' + r.pw + ' × ' + (r.cat === 'phys' ? '攻击' : '特攻') + ' ' + r.stat + '（Lv100）' +
         ' × 本系 1.5 × 命中 ' + Math.round(r.acc) + '% = ' + stabNumText('dmg', r) + '（期望值原值）');

    tr.appendChild(td0);
    tr.appendChild(td1);
    tr.appendChild(tdR);
    tr.appendChild(td2);
    tr.appendChild(td3);
    tbody.appendChild(tr);
  });
  tbl.appendChild(tbody);
  bindMonArt(tbody);

  /* v1.139：表下两段说明（#stab-eg / #stab-forms）按玩家要求删掉，DOM 里也不再渲染。 */
}

/* 第七批：content 在「开始追踪」时会自动打开蔓莓果自动喂食，
 * 这里跟着 storage 变化把面板上的勾选框同步过来，不用重新开 popup。 */
try {
  chrome.storage.onChanged.addListener(function (changes, area) {
    /* 第八十九批：手机浏览器上没有 sync 区时插件退回 local，这里两个区都收 */
    if (area !== 'sync' && area !== 'local') return;
    if (changes.feedItems) {
      settings.feedItems = Object.assign({}, changes.feedItems.newValue || {});
      document.querySelectorAll('input[data-feed-key]').forEach(function (box) {
        box.checked = !!settings.feedItems[box.getAttribute('data-feed-key')];
      });
    }
  });
} catch (e) { /* ignore */ }

/* 第七批：所有功能面板的标题小图标统一取自游戏 assets/，
 * 不再由插件自造符号；GUI.icon() 会按上下文返回扩展绝对地址或相对地址。 */
var PANE_ICONS = {
  'grp-core': 'ball', 'grp-auto': 'map',
  'pane-item': 'honey',
'pane-dex': 'ball', 'pane-nursery': 'egg',
  'pane-feed': 'oran', 'pane-leg': 'sparkle', 'pane-ug': 'grass',
  'pane-raid': 'lock', 'pane-stab': 'grass',
  'pane-fav': 'ball', 'pane-keepdup': 'ball', 'pane-moveban': 'sparkle',
  'pane-geodes': 'geode-legendary'
  /* v1.69：pane-shinyguard / pane-raid-daily 的图标已在 HTML 里直接写死
     （shiny-ball.svg / raid-daily.svg），这里不再登记，避免重复注入。 */
};
/* 第六十五批：这两枚标题图标改成**文字符号** —— 联盟刷钱挂 ₽（钱），
 * 定点循环挂 🔁（循环）。游戏 assets 里没有这两个东西，用文字画在同样的位置、
 * 同样的 14px 格子里，跟图片图标对齐（样式见 popup.css 的 .pane-glyph）。 */
var PANE_GLYPH = { 'pane-farm': '₽', 'pane-orb': '🔁' };
function paintPaneIcons() {
  Object.keys(PANE_GLYPH).forEach(function (id) {
    var box = document.getElementById(id);
    if (!box) return;
    var sum = box.querySelector('summary');
    if (!sum || sum.querySelector('.pane-glyph')) return;
    var b = sum.querySelector('b');
    if (!b) return;
    var sp = document.createElement('span');
    sp.className = 'pane-glyph';
    sp.setAttribute('aria-hidden', 'true');
    sp.textContent = PANE_GLYPH[id];
    sum.insertBefore(sp, b);
  });
  if (!GUI) return;
  Object.keys(PANE_ICONS).forEach(function (id) {
    var box = document.getElementById(id);
    if (!box) return;
    var sum = box.querySelector('summary');
    if (!sum || sum.querySelector('img.pane-ico')) return;
    var b = sum.querySelector('b');
    if (!b) return;
    var img = document.createElement('img');
    img.className = 'pane-ico';
    img.alt = '';
    img.src = GUI.icon(PANE_ICONS[id]);
    sum.insertBefore(img, b);
  });
}

/* ---------------- 第七十三批：面板收起再打开，停在原来那一行 ----------------
 *
 * 面板是个固定高度的小窗口，定点循环那三个下拉框（地区 / 章节 / 第几个点）在整页
 * 很靠下的位置 —— 玩家关掉面板再点开图标，就得一路重新滚下去找它们。这里在滚动时
 * 把位置记进 localStorage（跟卡片展开状态一样，存在扩展自己的存储里），下次打开、
 * 等列表和卡片都画完（页面高度够了）再滚回去，那个下拉框就还在原来那一行。
 *
 * 三条边界：
 *   - 只恢复一次：滚到位就把标记清掉，玩家自己再滚不会被打回原位；
 *   - 数据没画完就滚会被「最大滚动高度」截住 —— 所以按「高度够了再滚」重试几拍；
 *   - 存的是绝对像素：万一这次内容更矮（卡片被收起 / 游戏页没连上），自然截到能滚的最底，
 *     不会出现「滚不动又反复跳」。 */
var SCROLL_KEY = 'pcgScrollY1';
var SCROLL_TRIES = 12;          // 最多试 12 拍（100ms 一拍），等卡片 / 列表把高度撑起来
var scrollLeftTries = 0;        // > 0 表示正在恢复，这期间的滚动不往存储里写
var scrollWantY = 0;
var scrollSaveAt = 0;

function panelScrollY() {
  var d = document.documentElement, b = document.body;
  return Math.max(
    window.pageYOffset || 0,
    d ? d.scrollTop || 0 : 0,
    b ? b.scrollTop || 0 : 0
  );
}

function panelScrollMax() {
  var d = document.documentElement, b = document.body;
  var m = 0;
  /* 面板真正的滚动条挂在 body 上（body{max-height:600px;overflow-y:auto}），
   * 所以先按各自的可滚距离取大的，再用「内容高 - 视口高」兜一次。 */
  if (b) m = Math.max(m, (b.scrollHeight || 0) - (b.clientHeight || 0));
  if (d) m = Math.max(m, (d.scrollHeight || 0) - (d.clientHeight || 0));
  m = Math.max(m, Math.max(d ? d.scrollHeight || 0 : 0, b ? b.scrollHeight || 0 : 0) -
    (window.innerHeight || 0));
  return Math.max(0, m);
}

/* 滚到指定位置：面板的滚动容器是 body，只调 window.scrollTo 不管用，三处都写一遍 */
function panelScrollTo(y) {
  var b = document.body, d = document.documentElement;
  try { if (b) b.scrollTop = y; } catch (e) { /* ignore */ }
  try { if (d) d.scrollTop = y; } catch (e) { /* ignore */ }
  try { window.scrollTo(0, y); } catch (e) { /* ignore */ }
}

function panelScrollSave() {
  if (scrollLeftTries > 0) return;   // 恢复途中别把自己的目标值写花
  try { localStorage.setItem(SCROLL_KEY, String(Math.round(panelScrollY()))); }
  catch (e) { /* ignore */ }
}

/* 滚动时记位置：节流到 200ms 一次，省得每一帧都写一次存储 */
function panelScrollNote() {
  var t = Date.now();
  if (t - scrollSaveAt < 200) return;
  scrollSaveAt = t;
  panelScrollSave();
}

function panelScrollTick() {
  if (!(scrollLeftTries > 0)) return;
  scrollLeftTries--;
  /* 高度还不够就到不了目标位置 —— 先滚（能滚多少算多少），下一拍再看 */
  if (panelScrollMax() + 2 >= scrollWantY) {
    panelScrollTo(scrollWantY);
    if (Math.abs(panelScrollY() - scrollWantY) <= 2) { scrollLeftTries = 0; return; }
  }
  if (scrollLeftTries > 0) setTimeout(panelScrollTick, 100);
  /* 试到最后一拍还没够高：这次内容比上次矮（卡片被收起 / 没连上游戏页），
   * 那就停在能滚到的最底，别死磕一个到不了的位置 */
  else panelScrollTo(Math.min(scrollWantY, panelScrollMax()));
}

/* 面板打开后调一次：读过上次的位置就滚回去 */
function panelScrollRestore() {
  var v = 0;
  try { v = Number(localStorage.getItem(SCROLL_KEY) || 0); } catch (e) { v = 0; }
  if (!(v > 0)) return;
  scrollWantY = Math.round(v);
  scrollLeftTries = SCROLL_TRIES;
  panelScrollTick();
}

/* ==================== 第一百一十九批：配置本地持久化（弹窗侧） ====================
 * content.js 把全量设置双写到游戏页面 localStorage，manifest 也固定了扩展 ID。
 * 这里再给玩家三个手动入口：导出配置（下载 JSON）、导入配置、从本地备份恢复。 */
/* v1.63 全量配置导出 / 导入：除主开关外，还包括各功能的具体配置参数
 * （chrome.storage.local 里的独立键）以及面板自身的 UI 状态（扩展 localStorage）。
 * 这样导出的 JSON 才是真正「一整套配置」，换设备 / 重装后导入即可原样恢复。 */
var BACKUP_KEYS = (CFG && CFG.BACKUP_KEYS) || [
  'pcgDexCfgV1', 'pcgDexRunV1', 'pcgItemFarmCfgV1', 'pcgItemFarmRunV1',
  'pcgItemFarmTallyV1', 'pcgMarketCfgV1', 'pcgNurseryCfgV1',
  'pcgPenCycleCfgV1', 'pcgShinyGuardCfgV1', 'pcgDexFilterV1', 'pcgDmgUi', 'pcgHudUi',
  'pcgUnderForecastUiV1', 'pcgRecallEnabledV1', 'pcgPcOrderV1', 'pcgRaid',
  'pcgFavs', 'pcgThemeV1', 'pcgItemDimV1'
];
var UI_LS_KEYS = ['pcgPanesV3', 'pcgStabTabV1', 'pcgScrollY1'];

(function bindConfigBackup() {
  function el(id) { return document.getElementById(id); }
  function setNote(text, tone) {
    var n = el('cfg-note');
    if (!n) return;
    n.textContent = text;
    n.setAttribute('data-tone', tone || 'idle');
  }
  function tsText(ms) {
    if (!ms) return '还没有本地备份（打开一次游戏页后自动生成）';
    try {
      return '上次本地备份：' + new Date(Number(ms)).toLocaleString('zh-CN', { hour12: false });
    } catch (e) { return '上次本地备份：时间未知'; }
  }
  function readUiLs() {
    var ui = {};
    UI_LS_KEYS.forEach(function (k) {
      try { var v = localStorage.getItem(k); if (v != null) ui[k] = v; } catch (e) { /* ignore */ }
    });
    return ui;
  }
  function writeUiLs(ui) {
    if (!ui || typeof ui !== 'object') return;
    UI_LS_KEYS.forEach(function (k) {
      if (ui[k] == null) return;
      try { localStorage.setItem(k, ui[k]); } catch (e) { /* ignore */ }
    });
  }

  var exp = el('cfg-export');
  if (exp) exp.addEventListener('click', function () {
    try {
      SYNC.get(null, function (raw) {
        void chrome.runtime.lastError;
        try {
          chrome.storage.local.get(BACKUP_KEYS, function (store) {
            void chrome.runtime.lastError;
            var mfVer = '';
            try { mfVer = (chrome.runtime.getManifest() || {}).version || ''; } catch (e0) { /* ignore */ }
            var data = JSON.stringify({
              app: "Poke'Catch 防掉线助手", ver: mfVer,
              at: Date.now(), settings: raw || {}, store: store || {}, ui: readUiLs()
            }, null, 2);
            var url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
            var a = document.createElement('a');
            a.href = url;
            a.download = 'pokecatch-settings-' + new Date().toISOString().slice(0, 10) + '.json';
            document.body.appendChild(a);
            a.click();
            setTimeout(function () {
              try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (e1) { /* ignore */ }
            }, 1000);
            setNote('已导出配置文件（含各功能参数）', 'ok');
          });
        } catch (eS) {
          setNote('导出失败：' + ((eS && eS.message) || eS), 'warn');
        }
      });
    } catch (e2) { setNote('导出失败：' + ((e2 && e2.message) || e2), 'warn'); }
  });

  var imp = el('cfg-import'), file = el('cfg-file');
  if (imp && file) {
    imp.addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var obj = JSON.parse(String(reader.result || ''));
          var cfg = (obj && obj.settings && typeof obj.settings === 'object') ? obj.settings : obj;
          if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('文件格式不对');
          /* 主开关 */
          settings = Object.assign({}, DEFAULT_SETTINGS, settings, cfg);
          settings.feedItems = Object.assign({}, settings.feedItems || {});
          applySettingsToUI(settings);
          document.querySelectorAll('input[data-feed-key]').forEach(function (b) {
            b.checked = !!settings.feedItems[b.getAttribute('data-feed-key')];
          });
          /* 功能参数：写回 chrome.storage.local（content 的 onChanged 会实时备份） */
          var store = (obj && obj.store && typeof obj.store === 'object') ? obj.store : null;
          if (store) {
            var payload = {};
            Object.keys(store).forEach(function (k) { if (BACKUP_KEYS.indexOf(k) >= 0) payload[k] = store[k]; });
            if (Object.keys(payload).length) {
              try { chrome.storage.local.set(payload, function () { void chrome.runtime.lastError; }); } catch (eL) { /* ignore */ }
            }
          }
          /* 面板 UI 状态 */
          writeUiLs(obj && obj.ui);
          saveAndPush();
          setNote('已导入配置并应用到游戏页（含各功能参数）', 'ok');
        } catch (e3) { setNote('导入失败：' + ((e3 && e3.message) || e3), 'warn'); }
      };
      reader.onerror = function () { setNote('读取文件失败', 'warn'); };
      reader.readAsText(f);
      file.value = '';
    });
  }

  var rst = el('cfg-restore');
  if (rst) rst.addEventListener('click', function () {
    sendToTab({ type: 'pcg-cfg-restore' }).then(function (r) {
      if (r && r.ok && r.cfg) {
        settings = Object.assign({}, DEFAULT_SETTINGS, r.cfg);
        settings.feedItems = Object.assign({}, settings.feedItems || {});
        applySettingsToUI(settings);
        var nStore = r.store ? Object.keys(r.store).length : 0;
        setNote('已从本地备份恢复设置与 ' + nStore + ' 项功能参数', 'ok');
      } else {
        setNote((r && r.text) || '没找到本地备份（先打开一次游戏页）', 'warn');
      }
    });
  });

  // currentTabId 要等首轮 refresh() 才拿到，延迟问一次本地备份时间
  setTimeout(function () {
    sendToTab({ type: 'pcg-cfg-info' }).then(function (r) {
      setNote(tsText(r && r.at), 'idle');
    });
  }, 1600);
})();

/* ---------------- v1.144：检测更新（v1.146 更新源内置化） ----------------
 * 更新源已内置（background.js 的 UPD_FEED_URL，Gitee 清单直链），真正拉清单与
 * 下载都在后台做（见 background.js updCheck）。面板只负责：点按钮、把状态讲成人话，
 * 并在发现新版本时给卡片徽标上绿字、在面板顶部拉一条绿色横幅。 */
/* v1.148：后台状态里存的「有新版本 vX」在升级完成后还是老样子（没人重新检查的话），
 * 面板就会一直挂着「有新版本」。这里按当前 manifest 版本归一一下：latest 不比当前高
 * 就一律当「已是最新」。 */
function updCmpVer(a, b) {
  var pa = String(a || '').split('.'), pb = String(b || '').split('.');
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
    if (x !== y) return x - y;
  }
  return 0;
}
/* 最近一次画出来的状态（「下载新版本压缩包」要拿里面的 zipUrl） */
var updLast = {};
/* v1.151：**不按设备藏键**，只按浏览器能力判断。
 * 「一键覆盖安装」这颗键永远露出来：能不能真写文件夹取决于 File System Access API，
 * 没有这个能力的机器（手机上的 Kiwi / 狐猴等）点下去更新页会换成
 * 「下载 zip → 打开扩展管理重新导入」那条路 —— 键是活的，只是换了执行方式。 */
function updCanOneClick() {
  try { return typeof window.showDirectoryPicker === 'function'; } catch (e) { return false; }
}
/* 老存档里可能还留着 v1.148/1.149 的 downloading / ready / dl-fail（那时候会自动下载），
 * 现在统一当成「发现新版本，仅提示」。 */
function updNormalize(st) {
  var s = st || {};
  if (s.status === 'downloading' || s.status === 'ready' || s.status === 'dl-fail') {
    s = { status: 'new', latest: s.latest, zipUrl: s.zipUrl, notes: s.notes, sha256: s.sha256, ts: s.ts };
  }
  var cur = '';
  try { cur = chrome.runtime.getManifest().version; } catch (e) { cur = ''; }
  if (cur && s.latest && s.status !== 'checking' && updCmpVer(s.latest, cur) <= 0) {
    return { status: 'latest', current: cur, latest: s.latest, notes: '', checkAt: s.checkAt };
  }
  return s;
}
function updStatusText(st) {
  var s = st || {};
  switch (s.status) {
    case 'checking': return '正在检查更新…';
    case 'no-feed': return '更新源没就绪：关掉面板重开再试。';
    case 'latest': return '已是最新版本 v' + (s.current || '') + (s.latest ? '（更新源 v' + s.latest + '）' : '') + '。';
    case 'new': return '发现新版本 v' + s.latest + '（只提示，不自动下载）。' +
      (updCanOneClick()
        ? '点「一键覆盖安装」直接装：第一次选一次插件文件夹，之后每次都是一键（下载 → 校验 → 写文件 → 重载扩展 → 刷新游戏页）。'
        : '点「一键覆盖安装」继续：这个浏览器没有「网页写文件夹」能力，更新页会换成下载 zip + 打开扩展管理重新导入这条路。') +
      (s.notes ? '更新内容：' + s.notes : '');
    case 'error': return '检查更新失败：' + (s.error || '网络或更新源暂时不可用');
    default: return '更新源已内置，点「检测更新」立即检查。';
  }
}
function updRender(st) {
  var s = updNormalize(st);
  updLast = s;
  var oneClick = updCanOneClick();
  var p = document.getElementById('upd-status');
  if (p) {
    p.textContent = updStatusText(s);
    var tone = 'idle';
    if (s.status === 'new' || s.status === 'latest') tone = 'ok';
    else if (s.status === 'error') tone = 'warn';
    if (p.getAttribute('data-tone') !== tone) p.setAttribute('data-tone', tone);
  }
  /* 卡片徽标：发现新版本上绿字「有新版本」 */
  var isNew = s.status === 'new';
  var brief = document.getElementById('brief-update');
  if (brief) {
    var txt = isNew ? '有新版本' : '未检测';
    if (s.status === 'latest') txt = '已是最新';
    else if (s.status === 'error') txt = '失败';
    else if (s.status === 'checking') txt = '检查中';
    if (brief.textContent !== txt) brief.textContent = txt;
    if (brief.classList.contains('new-ver') !== isNew) brief.classList.toggle('new-ver', isNew);
  }
  /* v1.151：两颗键都常显（不按设备藏），只按「有没有新版本 / 有没有直链」控制可用 */
  var ap = document.getElementById('upd-apply');
  if (ap) {
    ap.disabled = !isNew;
    ap.title = isNew
      ? (oneClick
        ? '把 v' + (s.latest || '') + ' 直接写进插件文件夹，写完自动重载扩展并刷新游戏页'
        : '打开更新页：这个浏览器没有「网页写文件夹」能力，会走下载 zip + 打开扩展管理重新导入')
      : '先点「检测更新」，有新版本时这颗键才能点';
  }
  var zp = document.getElementById('upd-zip');
  if (zp) {
    /* 清单里没填 download_url 时别让玩家点了才发现没东西 */
    zp.disabled = !isNew || !String(s.zipUrl || '').trim();
    zp.title = isNew
      ? ('下载 v' + (s.latest || '') + ' 的压缩包，自己解压覆盖 / 自己导入')
      : '先点「检测更新」，有新版本时这颗键才能点';
  }
  /* v1.146：面板顶部绿色横幅（连接提示那条 #hint 的下面，互不覆盖） */
  var banner = document.getElementById('upd-banner');
  if (banner) {
    var btxt = '';
    if (isNew) {
      btxt = '发现新版本 v' + (s.latest || '') + '：' +
        (oneClick
          ? '点「检测更新」卡里的「一键覆盖安装」即可覆盖安装并刷新游戏页。'
          : '点「检测更新」卡里的「一键覆盖安装」继续：这个浏览器没有写文件夹能力，会改成下载 zip + 打开扩展管理重新导入。') +
        (s.notes ? '更新内容：' + s.notes : '');
    }
    var show = !!btxt;
    if (banner.hidden !== !show) banner.hidden = !show;
    if (banner.textContent !== btxt) banner.textContent = btxt;
  }
}

(function updBind() {
  var autoBox = document.getElementById('upd-auto');
  if (autoBox) {
    autoBox.addEventListener('change', function () {
      settings.updateAutoCheck = autoBox.checked;
      lastUserEdit = Date.now();
      saveAndPush();
    });
  }
  var btn = document.getElementById('upd-check');
  if (btn) btn.addEventListener('click', function () {
    btn.disabled = true;
    updRender({ status: 'checking' });
    try {
      chrome.runtime.sendMessage({ type: 'pcg-check-update' }, function (r) {
        void chrome.runtime.lastError;
        btn.disabled = false;
        if (r && r.state) updRender(r.state);
        else updRender({ status: 'error', error: '后台没响应，关掉面板重开再试' });
      });
    } catch (e) {
      btn.disabled = false;
      updRender({ status: 'error', error: String(e && e.message || e) });
    }
  });
  /* v1.148：「一键覆盖安装」→ 打开更新页。
   * 为什么不在弹窗里直接做：弹窗一旦弹出「选择文件夹」的系统对话框就会失焦被销毁，
   * 选完回来的 JS 已经没了；更新页是个独立标签页，句柄还能记进 IndexedDB 供下次复用。 */
  var apBtn = document.getElementById('upd-apply');
  if (apBtn) apBtn.addEventListener('click', function () {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('updater.html') }, function () {
        void chrome.runtime.lastError;
        try { window.close(); } catch (e) { /* ignore */ }
      });
    } catch (e) {
      try { window.open(chrome.runtime.getURL('updater.html'), '_blank'); } catch (e2) { /* ignore */ }
    }
  });
  /* v1.150：「下载新版本压缩包」—— 手机端的主路（也是电脑端的备选）。
   * 直接开清单里的 download_url，浏览器自己下载 / 交给下载器，不用 downloads 权限。 */
  var zpBtn = document.getElementById('upd-zip');
  if (zpBtn) zpBtn.addEventListener('click', function () {
    var url = String(updLast && updLast.zipUrl || '').trim();
    if (!url) {
      updRender({ status: 'error', error: '更新源里还没填 download_url，暂时没有直链' });
      return;
    }
    try {
      chrome.tabs.create({ url: url }, function () {
        void chrome.runtime.lastError;
        try { window.close(); } catch (e) { /* ignore */ }
      });
    } catch (e) {
      try { window.open(url, '_blank'); } catch (e2) { /* ignore */ }
    }
  });
  /* 打开面板时把后台已有的检查结果带出来（自动检查跑过就能看到） */
  try {
    chrome.runtime.sendMessage({ type: 'pcg-update-state' }, function (r) {
      void chrome.runtime.lastError;
      if (r && r.state && r.state.status && r.state.status !== 'no-feed') updRender(r.state);
    });
  } catch (e2) { /* ignore */ }
})();

/* 第一百二十批：配置持久化兜底。游戏页内容脚本启动时会自动恢复，
 * 但插件刚装 / 重装、游戏页还没刷新过时，弹窗这边主动问一次本地备份。
 * currentTabId 要等首轮 refresh() 才拿到，所以由 init() 在 refresh() 之后调用。 */
async function tryCfgAutoRestore() {
  if (!isGameTab) return;
  var raw = await new Promise(function (res) {
    try { SYNC.get(null, function (r) { void chrome.runtime.lastError; res(r || {}); }); }
    catch (e) { res({}); }
  });
  var keys = Object.keys(raw);
  var onlyMigrations = keys.every(function (k) {
    /* v1.105：legAutoFeed 这个功能删了，但键名仍留在名单里 —— 老存档里可能还留着
     * 这个键，留名是为了它不把「只有迁移值」的空配置判成「玩家真的设置过」。
     * v1.132：ugCheckSec / ugSecV（派遣奖励检查间隔）同理 —— 功能删了，键名留着。
     * v1.145：dexAutoFeed（图鉴捕捉自动吃果）参数删除，键名同样保留。 */
    return ['autoModal', 'cfgV', 'dexAutoFeed', 'legAutoFeed', 'feedItems',
      'ugCheckSec', 'ugSecV', 'dexHud', 'spHud', 'legHud', 'farmHud', 'orbHud', 'hudV'].indexOf(k) >= 0;
  });
  if (keys.length && !onlyMigrations) return;
  var r = await sendToTab({ type: 'pcg-cfg-restore' });
  if (!r || !r.ok || !r.cfg) return;
  settings = Object.assign({}, DEFAULT_SETTINGS, r.cfg);
  settings.feedItems = Object.assign({}, settings.feedItems || {});
  applySettingsToUI(settings);
  var note = document.getElementById('cfg-note');
  if (note) {
    var nStore = r.store ? Object.keys(r.store).length : 0;
    note.textContent = '已自动从本地备份恢复设置' + (nStore ? '与 ' + nStore + ' 项功能参数' : '');
    note.setAttribute('data-tone', 'ok');
  }
}

async function init() {
  /* 第八十九批：全屏模式（popup.html?tab=1）先给 body 打标，
   * CSS 里 .mode-tab 那几条（宽度按屏幕走、标题栏吸顶、不限高）才会生效。 */
  if (TAB_MODE) {
    try { document.body.classList.add('mode-tab'); } catch (e0) { /* ignore */ }
    try { document.title = document.title + ' · 全屏面板'; } catch (e1) { /* ignore */ }
  } else if (SIDE_MODE) {
    try { document.body.classList.add('mode-side'); } catch (e0) { /* ignore */ }
  }
  var verEl = $('#ver');
  try {
    if (verEl) verEl.textContent = 'v' + chrome.runtime.getManifest().version;
  } catch (e) { /* ignore */ }
  paintPaneIcons();
  bind();
  /* v1.64：先读游戏页缓存的动态榜单再渲染（读完回调里重绘），读不到就用静态榜 */
  loadLiveStab(renderStab);
  settings = await getSettings();
  applySettingsToUI(settings);
  renderUgFrom(null);   // 档位是写死的，不用等游戏页报状态
  await refresh();
  tryCfgAutoRestore();
  // 正常状态包已含版本；独立握手仅在读不到状态时随同一轮轮询执行。
  /* 第七十三批：首屏（含卡片展开状态、几个下拉框）都画完了再滚回上次的位置 */
  panelScrollRestore();
  countGameTabs();
  setInterval(countGameTabs, 5000);   // 第一百二十三批：多开游戏标签页检测
  /* v1.95：团体战刷新倒计时从面板一打开就本地走秒，不等游戏页送数据 */
  rddStartTick();
  pollTimer = setInterval(refresh, 1000);
}

window.addEventListener('unload', function () {
  if (pollTimer) clearInterval(pollTimer);
  panelScrollSave();
  hideFeedTip();
});

// 滚动时把浮层收起来，免得它飘在原地
window.addEventListener('scroll', hideFeedTip, true);
// 第七十三批：顺手记下滚到哪儿了，下次打开还停在这一行
window.addEventListener('scroll', panelScrollNote, true);

init();


/* ============================================================
 * 第五批：闪光战斗守卫 / 稀有道具刷取 / 树果刷取面板
 * 两个刷取模块由 farm-engine.create(SPEC) 生成，state / config / scan /
 * start / stop / clear 完全同构，这里用一张表把两个面板一起渲染、一起绑定。
 * ========================================================== */
/* v1.129：「树果刷取」整张卡片按玩家要求删除 —— 这里只剩稀有道具刷取一张。
 * （引擎和它的 SPEC 文件 berry-farmer.js 一并删了，别在别处再引用 PCG_BERRIES。） */
var FM_UI = {
  item: { p: 'it', label: '稀有道具刷取', dataKey: 'items',
    scan: 'ITEM_SCAN', start: 'ITEM_START', stop: 'ITEM_STOP', cfg: 'ITEM_CONFIG', clear: 'ITEM_CLEAR' }
};
var farmSig = { item: '' };
var farmBound = false;
var farmUiEditAt = 0;

function fmEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fmSet(id, v) {
  var el = $(id);
  var t = String(v == null ? '' : v);
  if (el && el.textContent !== t) el.textContent = t;
}
/* 第四十批：期望数值统一格式（0.7% / 3.5% / 0.69%） */
function fmPct(v) {
  var n = Number(v) || 0;
  if (!n) return '—';
  var p = n * 100;
  return (p >= 1 ? Math.round(p * 10) / 10 : Math.round(p * 100) / 100) + '%';
}
function fmMins(v) {
  var m = Number(v) || 0;
  if (!m) return '—';
  /* 第四十一批：不到一分钟写秒，别显示成「0 分」 */
  if (m < 1) return Math.max(1, Math.round(m * 60)) + ' 秒';
  return (m >= 10 ? Math.round(m) : Math.round(m * 10) / 10) + ' 分';
}
function fmNum(id, d) {
  var el = $(id); var n = el ? parseInt(el.value, 10) : NaN;
  return isFinite(n) ? n : d;
}
function fmData() { return window.PCG_ITEM_DATA || null; }

function fmCatalog(kind) {
  var D = fmData();
  if (!D) return [];
  if (kind === 'item') {
    return (D.rares || []).map(function (r) {
      /* 第四十批：小字直接写「只去那张图」的期望（单趟概率 · 期望轮数），
       * 不再是「三张图里最高的那个 p」——那数字根本走不到。 */
      var rows = (D.rankMaps ? D.rankMaps(r.id) : []) || [];
      var b = rows[0] || null;
      var tide = (r.maps || []).some(function (m) { return m.tide === 'low'; });
      var sky = (r.maps || []).some(function (m) { return m.skies && m.skies.length; });
      var tip;
      if (r.wild) {
        /* v1.108：收集灵魂不是道具格掉落，按「整趟 % / 每颗几分钟」写，
         * 顺带把自动选中的那张图写出来（引擎到时也是去这一张）。 */
        var mz = (b && b.spot && (b.spot.zh || '')) || '';
        tip = (b && b.run)
          ? ((mz ? mz + ' · ' : '') + fmPct(b.run) + '/趟 · 每颗约 ' + fmMins(b.mins))
          : fmPct(b ? b.p : 0);
      } else {
        tip = b && b.run
          ? (fmPct(b.run) + '/趟 · ' + Math.round(b.runs) + ' 轮')
          : fmPct(b ? b.p : 0);
      }
      /* v1.26：功能描述走 data-tip 前缀（简洁一句话），概率放后面；
       * 断牙这类 needN>1 的收集道具，进度在 fmMarkTargets 里覆盖成 N/10。
       * v1.108：野生目标（收集灵魂）的完整说明太长，小字改用 descShort，
       * 完整说明仍写进 title 悬停看。 */
      var dsc = (r.wild && r.descShort) ? r.descShort : (r.desc || '');
      return { id: r.id, name: r.zh || r.fr || r.id,
        desc: r.desc || '',
        tip: (dsc ? dsc + ' · ' : '') + tip +
          (tide ? ' · 需退潮' : '') + (sky ? ' · 需大晴天' : '') };
    });
  }
  /* v1.129：树果刷取整张卡删掉后，这里只剩稀有道具一行 —— 树果那套
   * 「意向树果单选 / 任意树果 / 文档三段式」的目录整块移除。 */
  return [];
}

/* 首次把意向表 / 手动地图下拉生成出来，之后只同步选中态 */
function fmBuildStatic(kind) {
  var U = FM_UI[kind], pre = '#' + U.p + '-';
  var box = $(pre + 'targets');
  if (box && !box.getAttribute('data-built')) {
    var cat = fmCatalog(kind);
    /* 第五十批：意向道具是多选，按「点击先后」排队 —— 勾选框里直接写序号
     * （<b class="ord"> 盖在方框里，CSS 见 #it-targets）。 */
    box.innerHTML = cat.length ? cat.map(function (t) {
      var chip = '<b class="ord"></b>';
      /* v1.26：道具格的 title 写成「名称 — 功能描述」，鼠标悬停能看全描述；
       * 断牙这类长描述在小字里只留进度，完整说明靠这个 title。 */
      var title = t.desc ? (' title="' + fmEsc(t.name + ' — ' + t.desc) + '"') : '';
      var head = '<label data-id="' + fmEsc(t.id) + '" data-tip="' + fmEsc(t.tip) + '"' + title + '>' +
        '<span class="cbx"><input type="checkbox" value="' + fmEsc(t.id) + '">' +
        chip + '</span>' + '<span class="nm">' + fmEsc(t.name) + '</span>';
      return head + '<small>' + fmEsc(t.tip) + '</small></label>';
    }).join('') : '<span class="empty">数据表没加载，刷新一次插件</span>';
    box.setAttribute('data-built', '1');
  }
  /* 第三十一批：清单造好就先把「已获得 / 未解锁」画成灰的（读的是上次的结论），
   * 不等页面状态回来，玩家一眼看到的就是不可点。 */
  if (kind === 'item' && box) {
    if (FM_DIM) fmDimPaint(box, FM_DIM);
    else fmDimLoad();
  }
  var sel = $(pre + 'spot');
  if (sel && !sel.getAttribute('data-built')) {
    var D = fmData();
    var spots = (D && D.spots) || [];
    sel.innerHTML = spots.map(function (sp) {
      return '<option value="' + fmEsc(sp.key) + '">' +
        fmEsc('第 ' + (sp.ch + 1) + ' 章 · ' + sp.zh + '（' + D.regionLabel(sp.rg) + '）') + '</option>';
    }).join('');
    sel.setAttribute('data-built', '1');
  }
}

/* 第二十六批：稀有道具「仅限获得一次」——
 * 已获得（存档 gifts / 背包里有）与地图未解锁的意向道具变黑、勾不动，
 * 右边小字写清是「已获得」还是「未解锁地图」；正在找的那一条描金边。 */
function fmMarkTargets(kind, s) {
  if (kind !== 'item') return;
  var box = $('#it-targets');
  if (!box) return;
  var ex = (s && s.extra) || null;
  var info = {};
  /* 第三十一批：优先用整张表的状态（ex.all），没勾过的也能立刻变灰；
   * 老版本引擎只给 ex.list（勾过的那几项），退回它别报错。 */
  var src = (ex && ex.all && ex.all.length) ? ex.all : ((ex && ex.list) || []);
  src.forEach(function (r) { info[r.id] = r; });
  var curId = (ex && ex.current) || '';
  /* 第五十批：队列（有序）——勾选框里的序号照着它画；受天气限制的那几项写清原因 */
  var orderIds = (ex && ex.order && ex.order.length) ? ex.order.slice() : fmOrderSync(box);
  var qmap = {};
  ((ex && ex.queue) || []).forEach(function (r) { if (r && r.id) qmap[r.id] = r; });
  fmOrderPaint(box, orderIds);
  var dimMap = {}, dimAny = false;
  Array.prototype.forEach.call(box.querySelectorAll('label[data-id]'), function (lab) {
    var id = lab.getAttribute('data-id');
    var r = info[id] || null;
    var got = !!(r && r.got);
    var locked = !!(r && r.locked && !r.got);
    var dim = got || locked;
    /* 第五十七批：锁定原因一起记下来（例如白金宝珠「需拥有骑拉帝纳」），
     * 下次打开弹窗先用缓存画，也不会退回笼统的「未解锁地图」。 */
    if (dim) {
      dimMap[id] = got ? 'got' : ('locked' + (r && r.lockMsg ? ':' + r.lockMsg : ''));
      dimAny = true;
    }
    var inp = lab.querySelector('input');
    if (inp) {
      if (inp.disabled !== dim) inp.disabled = dim;
      if (dim && inp.checked) inp.checked = false;
    }
    /* 正在找的那一条无论勾没勾都描金边，一眼能看出在刷哪个 */
    var cls = fmLockCls(box, dim ? ('dim ' + (got ? 'got' : 'locked')) :
      (((inp && inp.checked) ? 'on' : '') + (curId && curId === id ? ' cur' : '')).trim(), inp);
    /* 第五十七批：带精确锁定原因的格子改两行，别把名称挤成省略号 */
    if (locked && r && r.lockMsg) cls += ' long-msg';
    if (lab.className !== cls) lab.className = cls;
    var small = lab.querySelector('small');
    if (small) {
      /* 已获得 / 未解锁写明原因；受天气限制的写明是「已置后」还是「在等退潮」；
       * 其余保留概率提示（要退潮的地图在 tip 里本来就写着「需退潮」） */
      var q2 = qmap[id] || null;
      var ordN = orderIds.indexOf(id) + 1;
      /* v1.26：断牙这类 needN>1 的收集道具，未集满时把进度写进小字（如「3/10」），
       * 一眼看出还差几颗；功能描述仍在 data-tip 里，鼠标悬停可见。 */
      var prog = (r && r.need > 1 && !got) ? (' ' + (r.have || 0) + '/' + r.need) : '';
      var t = got ? '已获得' : (locked ? ((r && r.lockMsg) || '未解锁地图') :
        (q2 && q2.blocked ? (ordN > 1 ? '受天气限制·已置后'
          : '受天气限制·' + ((ex && ex.waitingText) || '等待条件'))
          : ((lab.getAttribute('data-tip') || '') + prog)));
      if (small.textContent !== t) small.textContent = t;
    }
  });
  /* 第三十一批：记到本地，下次打开弹窗不等状态就先把这些格子画成灰的 */
  if (src.length) fmDimSave(dimAny ? dimMap : {});
}

/* 第三十一批：「已获得 / 未解锁地图」记在 storage.local，
 * 弹窗一打开（还没收到页面状态时）就按上次的结论先把格子画灰，不再「点了才变灰」。 */
var FM_DIM_KEY = 'pcgItemDimV1';
var FM_DIM = null;              // { id: 'got' | 'locked' }，null = 还没从存储里读出来
var FM_DIM_TRIED = false;

function fmDimPaint(box, m) {
  if (!box || !m) return;
  Array.prototype.forEach.call(box.querySelectorAll('label[data-id]'), function (lab) {
    var id = lab.getAttribute('data-id');
    var raw = m[id] || '';
    if (!raw) return;
    var k = String(raw).split(':')[0];
    var msg = String(raw).indexOf(':') >= 0 ? String(raw).slice(String(raw).indexOf(':') + 1) : '';
    var inp = lab.querySelector('input');
    if (inp) {
      if (!inp.disabled) inp.disabled = true;
      if (inp.checked) inp.checked = false;
    }
    var cls = 'dim ' + k + (msg ? ' long-msg' : '');
    if (lab.className !== cls) lab.className = cls;
    var small = lab.querySelector('small');
    if (small) {
      var t = k === 'got' ? '已获得' : (msg || '未解锁地图');
      if (small.textContent !== t) small.textContent = t;
    }
  });
}

function fmDimLoad() {
  if (FM_DIM_TRIED) return;
  FM_DIM_TRIED = true;
  FM_DIM = {};
  try {
    chrome.storage.local.get(FM_DIM_KEY, function (raw) {
      void chrome.runtime.lastError;
      var m = (raw && raw[FM_DIM_KEY]) || null;
      if (!m || typeof m !== 'object') return;
      FM_DIM = m;
      fmDimPaint($('#it-targets'), m);
    });
  } catch (e) { /* ignore */ }
}

function fmDimSave(map) {
  FM_DIM = map || {};
  try {
    var o = {};
    o[FM_DIM_KEY] = FM_DIM;
    chrome.storage.local.set(o, function () { void chrome.runtime.lastError; });
  } catch (e) { /* ignore */ }
}

/* ---------------- 第五十批：多选的「点击先后」＝刷取顺序 ----------------
 * 勾选框里那个小数字就是队列序号（1 先刷、2 次之…），引擎按这个顺序
 * 一种一种刷，保证同时只有一个道具在刷。
 *   FM_ORDER.item  玩家点选的先后（只记勾着的、还能勾的）
 *   面板那边可能因为「受天气/时段限制」把某项挪到队尾（ex.order），
 *   收到状态时以它为准，所以序号会跟着变 —— 玩家一眼就能看出来谁被置后了。 */
var FM_ORDER = { item: [] };

function fmOrderSync(box) {
  if (!box) return [];
  /* 第五十六批：功能跑起来时所有 input 都被锁成 disabled，但勾着的还是勾着。
   * 这时若有人改了参数触发一次配置回传，别把整条队列读成空的。 */
  var locked = !!(box.getAttribute && box.getAttribute('data-locked') === '1');
  var on = [];
  Array.prototype.forEach.call(box.querySelectorAll('input'), function (i) {
    if (i.checked && (!i.disabled || locked)) on.push(i.value);
  });
  var out = [], seen = {};
  FM_ORDER.item.forEach(function (id) {
    if (on.indexOf(id) >= 0 && !seen[id]) { seen[id] = 1; out.push(id); }
  });
  on.forEach(function (id) { if (!seen[id]) { seen[id] = 1; out.push(id); } });
  FM_ORDER.item = out;
  return out;
}

/* 刚勾上 → 排到队尾；刚取消 → 从队里删掉（后面的序号自动往前补） */
function fmOrderTouch(box, id, on) {
  if (!box) return [];
  FM_ORDER.item = FM_ORDER.item.filter(function (x) { return x !== id; });
  if (on) FM_ORDER.item.push(id);
  return fmOrderSync(box);
}

/* 第五十三批：序号不再只靠 popup.css 画。
 * 之前 `b.ord` 的 display / 方框的 appearance 全写在样式表里，只要浏览器
 * 还拿着旧版 popup.css（缓存 / 没点「重新加载」/ 解压时漏了样式表），
 * 就会变回原生蓝勾、数字被 display:none 压住 —— 看上去一个序号都没有。
 * 现在改成三层保险：
 *   ① 关键样式直接内联写到元素上（优先级高于任何样式表），老 DOM 缺 .cbx / b.ord
 *      也现场补出来；
 *   ② 勾选框里画金色底 + 白数字的方块徽标，比原来的细金线数字醒目得多；
 *   ③ 清单上方再用**纯文字**写一遍「刷取顺序：① A → ② B → ③ C」，
 *      即便所有样式都丢了，顺序也照样看得见。
 */
var FM_ORD_MARK = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
var FM_ORD_BADGE =
  'position:absolute;left:0;top:0;width:14px;height:14px;box-sizing:border-box;' +
  'align-items:center;justify-content:center;font-size:10px;font-weight:800;' +
  'line-height:1;color:#fff;background:var(--gold,#b07d00);' +
  'border-radius:3px;z-index:3;pointer-events:none;';

/* 只跑一次：把 .cbx / 原生方框 / 序号徽标的关键样式钉成内联的 */
function fmOrderEnsure(box) {
  if (!box || !box.querySelectorAll) return;
  Array.prototype.forEach.call(box.querySelectorAll('label[data-id]'), function (lab) {
    if (!lab.getAttribute || lab.getAttribute('data-ord-ready') === '1') return;
    var cbx = lab.querySelector ? lab.querySelector('.cbx') : null;
    var inp = lab.querySelector ? lab.querySelector('input') : null;
    var canMake = typeof document !== 'undefined' && document && document.createElement;
    if (!cbx && inp && canMake) {
      try {
        cbx = document.createElement('span');
        cbx.className = 'cbx';
        inp.parentNode.insertBefore(cbx, inp);
        cbx.appendChild(inp);
      } catch (e) { cbx = null; }
    }
    if (cbx && cbx.style) {
      cbx.style.position = 'relative';
      cbx.style.display = 'inline-flex';
      cbx.style.flex = '0 0 auto';
      cbx.style.width = '14px';
      cbx.style.height = '14px';
    }
    if (inp && inp.style) {
      if (inp.style.setProperty) inp.style.setProperty('-webkit-appearance', 'none');
      else inp.style.webkitAppearance = 'none';
      inp.style.appearance = 'none';
      inp.style.margin = '0';
      inp.style.width = '14px';
      inp.style.height = '14px';
      inp.style.borderRadius = '4px';
      /* 旧样式表下也不能让没勾的格子变成一块透明空白 */
      inp.style.border = '1px solid var(--line, #c9cfdb)';
      inp.style.background = 'var(--sunken, #fff)';
      inp.style.cursor = 'pointer';
    }
    var b = lab.querySelector ? lab.querySelector('b.ord') : null;
    if (!b && cbx && canMake) {
      try {
        b = document.createElement('b');
        b.className = 'ord';
        cbx.appendChild(b);
      } catch (e2) { b = null; }
    }
    if (b && b.style) b.style.cssText = FM_ORD_BADGE + 'display:none;';
    if (lab.setAttribute) lab.setAttribute('data-ord-ready', '1');
  });
}

/* 纯文字的顺序行：不依赖 CSS，样式表全丢也照显示 */
function fmOrderLinePaint(ids) {
  var el = (typeof document !== 'undefined' && document && document.getElementById)
    ? document.getElementById('it-order') : null;
  if (!el) return;
  var list = (ids || []).filter(function (x) { return !!x; });
  var names = {};
  try {
    fmCatalog('item').forEach(function (t) { names[t.id] = t.name; });
  } catch (e) { /* 数据表没加载也不挡住序号 */ }
  var txt = list.length ? ('刷取顺序：' + list.map(function (id, i) {
    return (FM_ORD_MARK[i] || ('(' + (i + 1) + ')')) + (names[id] || id);
  }).join(' → ')) : '';
  if (el.textContent !== txt) el.textContent = txt;
  if (el.hidden !== !list.length) el.hidden = !list.length;
  if (el.style) {
    if (el.getAttribute && el.getAttribute('data-line-ready') !== '1') {
      el.style.cssText = 'display:block;margin:0 0 6px;padding:5px 8px;' +
        'border-radius:7px;background:var(--gold-wash-soft,#fbf4e2);' +
        'color:var(--text,#333);font-size:11px;line-height:1.5;word-break:break-all;';
      if (el.setAttribute) el.setAttribute('data-line-ready', '1');
    }
    if (el.style.display !== (list.length ? 'block' : 'none')) {
      el.style.display = list.length ? 'block' : 'none';
    }
  }
}

/* 把序号写进勾选框（空串 = 没勾），顺手把文字顺序行也刷新 */
function fmOrderPaint(box, ids) {
  if (!box) return;
  fmOrderEnsure(box);
  var ord = {};
  (ids || []).forEach(function (id, i) { ord[id] = i + 1; });
  Array.prototype.forEach.call(box.querySelectorAll('label[data-id]'), function (lab) {
    var b = lab.querySelector ? lab.querySelector('b.ord') : null;
    if (!b) return;
    var n = ord[lab.getAttribute('data-id')] || 0;
    var t = n ? String(n) : '';
    if (b.textContent !== t) b.textContent = t;
    if (b.style) {
      var want = n ? 'flex' : 'none';
      if (b.style.display !== want) b.style.display = want;
    }
    if (lab.setAttribute && lab.getAttribute('data-ord') !== String(n)) {
      lab.setAttribute('data-ord', String(n));
    }
  });
  fmOrderLinePaint(ids);
}

function fmCfgFromUI(kind) {
  var U = FM_UI[kind], pre = '#' + U.p + '-';
  var ids = [];
  var box = $(pre + 'targets');
  if (box) {
    /* 第五十批：按点击先后发出去（引擎照这个顺序一种一种刷） */
    ids = fmOrderSync(box).slice();
    fmOrderPaint(box, ids);
  }
  var cfg = {
    targets: ids,
    /* v1.33：树果「同地区两张图轮换」勾选框已删除，固定不轮换（只去效率第一名）。
     * alternate 字段保留兼容旧配置，但一律回传 false。 */
    alternate: false,
    /* 第七十六批：「太靠后就重开」勾选框已删，不再回传该字段 */
    hud: !!($(pre + 'hud') || {}).checked
  };
  /* 第二十六批：道具刷取的「选图 / 指定地图 / 速度 / 拿到几个就停」全部撤掉，
   * 一律自动挑最高效地图、速度拉满、集齐就停，所以这里不再回传这些字段
   * （引擎 sanitize 会给回默认值）。树果那边仍然保留。 */
  return cfg;
}

function fmSyncUI(kind, cfg) {
  if (!cfg || Date.now() - farmUiEditAt < 2500) return;
  var U = FM_UI[kind], pre = '#' + U.p + '-';
  var val = function (id, v) {
    var el = $(pre + id);
    if (el && document.activeElement !== el && String(el.value) !== String(v)) el.value = v;
  };
  var chk = function (id, v) {
    var el = $(pre + id);
    if (el && el.checked !== !!v) el.checked = !!v;
  };
  /* v1.33：树果「同地区两张图轮换」勾选框已删，不再回写 alternate。 */
  /* 第七十六批：那个「太靠后就重开」的勾选框已删（整套判定撤除），
   * 这里不再回写；看板开关照旧。 */
  chk('hud', cfg.hud === true);
  var picked = cfg.targets || [];
  var box = $(pre + 'targets');
  /* 第五十批：道具这边顺序以配置为准（页面会因天气把某项排到队尾），
   * 把本地点击顺序也校准成它，序号才不会和实际刷取顺序打岔。 */
  if (kind === 'item' && picked.length) {
    FM_ORDER.item = picked.slice();
    fmOrderPaint(box, picked);
  }
  /* 第五十六批：运行中整张表被锁成 disabled，但配置仍要同步（引擎可能因天气
   * 把某项挪到队尾）。dim 项随后由 fmMarkTargets 清掉，这里不必再拦。 */
  var locked = !!(box && box.getAttribute && box.getAttribute('data-locked') === '1');
  if (box) Array.prototype.forEach.call(box.querySelectorAll('input'), function (i) {
    if (i.disabled && !locked) return;               // 已获得 / 未解锁的勾不动
    var on = picked.indexOf(i.value) >= 0;
    if (i.checked !== on) i.checked = on;
    if (i.parentNode && !/dim/.test(i.parentNode.className || '')) {
      var cls = on ? 'on' : '';
      if (i.parentNode.className !== cls) i.parentNode.className = cls;
    }
  });
}

/* 第五十六批：点了「开始刷取」就把意向表锁住 —— 没选中的那些变灰、点不动，
 * 选中的那条保持金色高亮但也改不了，直到点「停止」才全部解锁。
 * 半路换目标会让引擎的队列 / 固定图和面板对不上（图鉴模式早就是这套语义）。
 * fmMarkTargets 每 1 秒会按状态重算 className，所以它也调 fmLockCls 补上
 * lock / run，避免同一帧里先把类擦掉再补回来。 */
function fmLockCls(box, cls, inp) {
  if (!box || !box.getAttribute || box.getAttribute('data-locked') !== '1') return cls;
  var out = String(cls || '').replace(/\s*\b(lock|run)\b/g, '').trim();
  return (out ? out + ' ' : '') + (inp && inp.checked ? 'run' : 'lock');
}
function fmLockTargets(kind, running) {
  var U = FM_UI[kind], box = $('#' + U.p + '-targets');
  if (!box || !box.querySelectorAll) return;
  var want = running ? '1' : '0';
  if (box.setAttribute && box.getAttribute && box.getAttribute('data-locked') !== want) {
    box.setAttribute('data-locked', want);
  }
  Array.prototype.forEach.call(box.querySelectorAll('label[data-id]'), function (lab) {
    var inp = lab.querySelector ? lab.querySelector('input') : null;
    var dim = /\bdim\b/.test(String(lab.className || ''));
    /* 已获得 / 未解锁那几格本来就 disable，停止后也别给它们解开 */
    if (inp && !dim && inp.disabled !== !!running) inp.disabled = !!running;
    /* 先把上一轮的 lock / run 擦干净，再按这一轮选中态重算；
     * 停止时直接收工，别把灰类名留在 DOM 上。 */
    var base = String(lab.className || '').replace(/\s*\b(lock|run)\b/g, '').trim();
    var cls = running ? fmLockCls(box, base, inp) : base;
    if (String(lab.className || '') !== cls) lab.className = cls;
  });
}

function renderFarmPane(kind, s) {
  var U = FM_UI[kind], pre = '#' + U.p + '-';
  if (!$(pre + 'phase')) return;
  fmBuildStatic(kind);
  /* 第五十三批：一进面板就把方框 / 徽标的内联样式补齐，不等页面状态回执。
   * 只补样式不写文字，免得和后面 fmMarkTargets 按引擎队列重画的序号打架
   * （1 秒轮询里两次写同一行会闪）。 */
  var ibox = kind === 'item' ? $('#it-targets') : null;
  if (ibox) fmOrderEnsure(ibox);
  var startBtn = $(pre + 'now'), stopBtn = $(pre + 'stop'), scanBtn = $(pre + 'scan');
  if (!s) {
    if (blankShown[kind] !== 'no-state') {
      blankShown[kind] = 'no-state';
      runLine(pre + 'phase', 'err', null, disconnectedText() + ' · 先打开游戏页并登录');
      setBrief('#brief-' + kind, '未连接', 'err');
      fmSet(pre + 'target-meta', '');
      /* 第五十三批：连状态都没有时，序号照样按本地勾选项画出来 */
      if (ibox) fmOrderPaint(ibox, fmOrderSync(ibox));
      if ($(pre + 'ranks')) $(pre + 'ranks').innerHTML = '<li class="empty">打开 Poke\'Catch 页面后可用</li>';
      farmSig[kind] = '';
    }
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    if (scanBtn) scanBtn.disabled = true;
    /* 连不上页面时不该把意向表锁死，否则玩家连选都选不了 */
    fmLockTargets(kind, false);
    return;
  }
  blankShown[kind] = '';
  fmSyncUI(kind, s.cfg);
  /* 第二十六批：已获得 / 未解锁地图的意向道具变黑勾不动，正在找的描金边 */
  fmMarkTargets(kind, s);
  /* 第五十六批：开始刷取后锁住整张意向表，停止才解锁 */
  fmLockTargets(kind, !!s.running);
  var ready = s.ready !== false;
  if (startBtn) startBtn.disabled = !!s.running || !ready;
  if (stopBtn) stopBtn.disabled = !s.running;
  if (scanBtn) scanBtn.disabled = !!s.running || !ready;

  var ex = s.extra || null;
  var st = s.stats || {}, ta = s.tally || {};
  /* 第二十批：第二行运行状态 + 右上角徽标；第二十六批起道具刷取先报「正在找哪个」，
   * 第二十七批树果也统一用「正在找 XXX」（单选，所以只有一个名字） */
  var doing = (ex && ex.currentName) || (s.cur && s.cur.item) || '';
  var fmTarget = doing ? '正在找 ' + doing : (s.target || (s.cur && s.cur.label) || '');
  setBrief('#brief-' + kind, s.running ? ('运行中 · ' + (fmTarget || '刷取中')) : '未启动',
    s.running ? 'on' : 'off');
  var fmBlocked = !!(s.guard && s.guard.blocked);
  var fmPhase = s.phase || '刷取中';
  var curLabel = (s.cur && s.cur.label) || '';
  runLine(pre + 'phase', fmBlocked ? 'wait' : (s.running ? 'on' : 'off'), null,
    s.running
      ? ((doing ? '正在找 ' + doing + ' · ' : '') + fmPhase +
        (curLabel && fmPhase.indexOf(curLabel) < 0 ? ' · ' + curLabel : ''))
      : (fmBlocked ? '闪光守卫：等战斗结算完再切图' : '点「开始刷取」启动'));

  var sig = JSON.stringify([s.running, s.phase, s.cur && s.cur.key, st.cycles, st.travels,
    st.gains, st.skips, ta.total, ta.money, s.ranks, s.logs, s.note, s.guard,
    ex && [ex.gotCount, ex.totalCount, ex.current, ex.tideNow, ex.tideWaiting,
      ex.skyWaiting, ex.waitingText,
      ex.rush, ex.bagNow, ex.chapterCell,
      /* 第五十批：队列顺序 / 哪几项被天气置后也算状态，不然光换顺序不重画 */
      ex.order && ex.order.join(','),
      (ex.queue || []).map(function (r) { return r.blocked ? 1 : 0; }).join(''),
      ex.best && ex.best.key, ex.second && ex.second.key,
      /* 第九十一批：树果那 10 行的持有数 / 正在刷的那一种也进签名，否则数字变了不重画 */
      (ex.list || []).map(function (r) { return r.id + ':' + (r.owned || 0); }).join(',')]]);
  if (sig === farmSig[kind]) return;
  farmSig[kind] = sig;

  if (kind === 'item') {
    /* 第二十六批：统计 6 格与「最高效地图 / 参数」整块撤掉，这里只留一句进度说明
     * 第四十批：补上「只去这张图 + 这张图的期望」 */
    var picked = (s.cfg && s.cfg.targets) || [];
    /* 第五十批：多选按勾选先后排队 —— 一行写清「几个 / 按序号刷 / 谁被天气置后了」 */
    var meta = picked.length ? (picked.length + ' 项已选 · 按序号依次刷') : '还没勾道具';
    if (ex) {
      meta += ' · 已获得 ' + ex.gotCount + ' / ' + ex.totalCount;
      if (s.running && ex.currentName) meta += ' · 正在找 ' + ex.currentName;
      var deferN = 0;
      ((ex.queue) || []).forEach(function (r) { if (r && r.blocked) deferN++; });
      if (deferN) meta += ' · 受天气限制置后 ' + deferN + ' 项';
      var curRow = null;
      (ex.list || []).forEach(function (r) {
        if (r && ex.current && r.id === ex.current) curRow = r;
      });
      var curBest = (curRow && curRow.best) || null;
      if (curBest && curBest.run) {
        meta += ' · 只去 ' + curBest.label + '（' +
          fmPct(curBest.run) + '/趟 · 期望 ' + Math.round(curBest.runs) + ' 轮）';
      }
      if (s.running && ex.waitingText) meta += ' · ' + ex.waitingText;
    }
    fmSet(pre + 'target-meta', meta);
  }

  var top = (ta.top || []);
  var tally = $(pre + 'tally');
  if (tally) tally.innerHTML = top.length ? top.map(function (t) {
    return '<span class="gold">' + fmEsc(t.name) + ' ×' + t.n + '</span>';
  }).join('') + (ta.money ? '<span>金币 +' + fmEsc(ta.money) + '</span>' : '') :
    '<span>还没有收益记录</span>';

  var logs = (s.logs || []).slice(-12).reverse();
  var logBox = $(pre + 'logs');
  if (logBox) logBox.innerHTML = logs.length ? logs.map(function (l) {
    return '<li><b>' + fmEsc(fmtTime(l.t)) + '</b><span>' + fmEsc(l.m) + '</span></li>';
  }).join('') : '<li class="empty">还没有事件</li>';
  fmSet(pre + 'note', s.note || '');
}

/* 第八批：闪光战斗守卫收成「页面自动化」里的一条开关，
 * 统计 / 参数 / 日志这些控件全部撤掉，规则照常生效。 */
function renderFarmPanels(state) {
  var s = state || {};
  renderFarmPane('item', s.items || null);
  if (!farmBound) { farmBound = true; bindFarmPanels(); }
}

async function fmSend(kind, type, extra) {
  farmUiEditAt = Date.now();
  if (!isGameTab) { setHint('当前标签页不是 Poke\'Catch，先切到游戏页。'); return null; }
  var msg = Object.assign({ type: MSG[type] || type }, extra || {});
  var r = await sendToTab(msg);
  if (r && r.text) {
    fmSet('#' + FM_UI[kind].p + '-note', (r.ok !== false ? '' : '✗ ') + r.text);
  }
  refresh();
  return r;
}

function bindFarmPanels() {
  Object.keys(FM_UI).forEach(function (kind) {
    var U = FM_UI[kind], pre = '#' + U.p + '-';
    /* 第二十六批：道具刷取只剩三个勾选项（选图 / 速度 / 拿到几个就停都撤了）
     * 第二十七批树果：删掉「速度」，意向树果与「任意」并成一组单选，所以 'any' 也不在这里
     * 第四十批：稀有道具改成「每样只去效率第一名那张图」，轮换勾选也撤了 */
    /* 第七十六批：「太靠后就重开」那个勾选框已删，绑定列表一并去掉 */
    var ids = ['hud'];
    ids.forEach(function (id) {
      var el = $(pre + id);
      if (!el) return;
      el.addEventListener('change', function () {
        farmUiEditAt = Date.now();
        fmSend(kind, U.cfg, { cfg: fmCfgFromUI(kind) });
      });
    });
    var box = $(pre + 'targets');
    if (box) box.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || (t.type !== 'checkbox' && t.type !== 'radio')) return;
      /* 第五十批：道具多选按点击先后排队 —— 刚勾上的排到队尾，刚取消的从队里删掉，
       * 勾选框里的序号立刻重画（1、2、3…），发出去的 targets 也是这个顺序。 */
      if (kind === 'item') fmOrderPaint(box, fmOrderTouch(box, t.value, t.checked));
      /* 树果是 radio：勾中一条其它自动取消，这里把整组高亮重画一遍 */
      Array.prototype.forEach.call(box.querySelectorAll('label[data-id]'), function (lab) {
        if (/dim/.test(lab.className || '')) return;       // 已获得 / 未解锁的不动
        var inp = lab.querySelector('input');
        var on = !!(inp && inp.checked);
        if (lab.className !== (on ? 'on' : '')) lab.className = on ? 'on' : '';
      });
      farmUiEditAt = Date.now();
      fmSend(kind, U.cfg, { cfg: fmCfgFromUI(kind) });
    });
    var btn = function (id, type, withCfg) {
      var b = $(pre + id);
      if (!b) return;
      b.addEventListener('click', function () {
        b.disabled = true;
        var label = b.textContent;
        b.textContent = '处理中…';
        var extra = withCfg ? { cfg: fmCfgFromUI(kind) } : null;
        fmSend(kind, type, extra).then(function () {
          b.disabled = false; b.textContent = label;
        });
      });
    };
    btn('scan', U.scan, false);
    btn('now', U.start, true);
    btn('stop', U.stop, null);
    btn('clear', U.clear, null);
  });

}
