/* Poke'Catch 防掉线助手 —— 后台 Service Worker
 *
 * 只做内容脚本做不到的几件事：
 *   - 把游戏标签页标记为「不可自动丢弃」；
 *   - 可选地阻止系统休眠；
 *   - 在图标上显示连接状态。
 *
 * 重要：这里不再维护一份 DEFAULT_SETTINGS，也不在 onInstalled 往存储写默认值。
 * 旧版后台那份默认值只有 12 项、ugCheckSec 还是老的 60 秒，会把新值覆盖掉。
 * 现在全扩展只有 defaults.js 一份默认值，由 content / popup 负责读取与迁移。
 */
'use strict';

/* v1.112：官方换了新主页 https://pokecatch-online.app/，三个域名都认
 * （新域名排在最前，旧的 netlify.app / pages.dev 继续保留，玩家手里哪个能开就用哪个）。 */
var GAME_PATTERNS = [
  'https://pokecatch-online.app/*',
  'https://pokecatch-online.netlify.app/*',
  'https://pokecatch-online.pages.dev/*'
];

var GAME_URL_RE = /^https:\/\/pokecatch-online\.(app|netlify\.app|pages\.dev)\//;

var AWAKE_KEY = 'keepSystemAwake';
var ALARM_NAME = 'pcg-heartbeat';

/* 第八十九批：手机浏览器（Kiwi / Edge Canary）上 chrome.storage.sync 可能不存在。
 * Service Worker 不加载 defaults.js，这里自己做一次同样的挑选：有 sync 用 sync，
 * 没有就退回 local（同一台手机上读写正常，只是不跨设备同步）。 */
var SYNC = (function () {
  var s = null;
  try { s = chrome.storage && chrome.storage.sync; } catch (e) { s = null; }
  if (s && typeof s.get === 'function') return s;
  try { return chrome.storage.local; } catch (e2) { return { get: function (d, cb) { if (cb) cb({}); } }; }
})();

/* 第三十批：黑市扫货的「命中商品」（买成的记录）放在 storage.session 里——
 * 它只活在这一次浏览器运行期间，刷新游戏页不会丢，关掉浏览器才清空，正是玩家要的语义。
 * content script 默认没有 session 区的访问权限，这里放开（老版本 Chrome 没有这个区就跳过，
 * 黑市模块会退回纯内存）。 */
try {
  if (chrome.storage && chrome.storage.session && chrome.storage.session.setAccessLevel) {
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
  }
} catch (e) { /* ignore */ }

function readAwakeSetting() {
  return new Promise(function (resolve) {
    try {
      SYNC.get(AWAKE_KEY, function (v) {
        void chrome.runtime.lastError;
        resolve(!!(v && v[AWAKE_KEY]));
      });
    } catch (e) {
      resolve(false);
    }
  });
}

function queryGameTabs() {
  return new Promise(function (resolve) {
    try {
      chrome.tabs.query({ url: GAME_PATTERNS }, function (tabs) {
        void chrome.runtime.lastError;
        resolve(tabs || []);
      });
    } catch (e) {
      resolve([]);
    }
  });
}

function protectTab(tabId) {
  try {
    chrome.tabs.update(tabId, { autoDiscardable: false }, function () {
      void chrome.runtime.lastError;
    });
  } catch (e) { /* ignore */ }
}

async function syncEverything() {
  var tabs = await queryGameTabs();
  for (var i = 0; i < tabs.length; i++) {
    if (typeof tabs[i].id === 'number') protectTab(tabs[i].id);
  }

  var wantAwake = (await readAwakeSetting()) && tabs.length > 0;
  try {
    if (wantAwake) chrome.power.requestKeepAwake('system');
    else chrome.power.releaseKeepAwake();
  } catch (e) { /* 某些平台没开放 chrome.power */ }
}

function setBadge(tabId, connected, hookReady) {
  var text = '';
  var color = '#3ddc84';
  if (hookReady === false) {
    text = '';
  } else if (connected) {
    text = '\u25CF';
    color = '#3ddc84';
  } else {
    text = '!';
    color = '#e3353b';
  }
  try {
    chrome.action.setBadgeText({ tabId: tabId, text: text }, function () {
      void chrome.runtime.lastError;
    });
    chrome.action.setBadgeBackgroundColor({ tabId: tabId, color: color }, function () {
      void chrome.runtime.lastError;
    });
  } catch (e) { /* ignore */ }
}

function ensureAlarm() {
  try {
    chrome.alarms.get(ALARM_NAME, function (a) {
      void chrome.runtime.lastError;
      if (!a) chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
    });
  } catch (e) {
    try { chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 }); } catch (e2) { /* ignore */ }
  }
}

/* 第一百一十三批：「沉浸通关模式」(autoModal) 是玩家点名的风险项 ——
 * 面板里打开只在本次会话有效，浏览器启动 / 扩展安装更新（含手动重载）后一律写回关闭。
 * 这是上面「后台不往存储写默认值」那条规矩的唯一例外：只写这一个布尔值，
 * 而且只在「刚启动」这一刻写，不会覆盖玩家在会话里自己的选择。 */
function forceRiskOff() {
  try {
    SYNC.get(['autoModal'], function (o) {
      void chrome.runtime.lastError;
      if (!o || !o.autoModal) return;
      try {
        SYNC.set({ autoModal: false }, function () { void chrome.runtime.lastError; });
      } catch (e) { /* ignore */ }
    });
  } catch (e2) { /* ignore */ }
}

chrome.runtime.onInstalled.addListener(function (details) {
  ensureAlarm();
  forceRiskOff();
  syncEverything();
});

chrome.runtime.onStartup.addListener(function () {
  ensureAlarm();
  forceRiskOff();
  syncEverything();
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm && alarm.name === ALARM_NAME) syncEverything();
  /* v1.144：每 6 小时静默自检一次更新（面板里可以关掉） */
  if (alarm && alarm.name === UPD_ALARM) updCheck(false);
});

chrome.tabs.onUpdated.addListener(function (tabId, info, tab) {
  if (info.status !== 'complete') return;
  var url = (tab && tab.url) || '';
  if (!GAME_URL_RE.test(url)) return;
  protectTab(tabId);
  syncEverything();
});

chrome.tabs.onRemoved.addListener(function () { syncEverything(); });

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return;

  if (msg.type === 'pcg-status') {
    var tabId = sender && sender.tab && sender.tab.id;
    if (typeof tabId === 'number' && msg.status) {
      setBadge(tabId, !!msg.status.connected, msg.status.hookReady);
    }
    return;
  }

  if (msg.type === 'pcg-sync') {
    syncEverything().then(function () { sendResponse({ ok: true }); });
    return true;
  }

  // popup 里「刷新游戏页」统一走后台
  if (msg.type === 'pcg-page-reload') {
    var tabId = (sender && sender.tab && sender.tab.id) || msg.tabId;
    if (typeof tabId !== 'number') tabId = null;
    if (tabId !== null) {
      try { chrome.tabs.reload(tabId, function () { void chrome.runtime.lastError; }); }
      catch (e) { /* ignore */ }
    }
    sendResponse({ ok: tabId !== null });
    return true;
  }

  // v1.144：面板点「检测更新」→ 立即拉一次清单；「读更新状态」→ 只回当前状态
  if (msg.type === 'pcg-check-update') {
    updCheck(true).then(function (st) { sendResponse({ ok: true, state: st }); });
    return true;
  }
  if (msg.type === 'pcg-update-state') {
    updReadState().then(function (st) { sendResponse({ ok: true, state: st }); });
    return true;
  }

  // v1.148：更新页（updater.html）已经把新文件写进插件文件夹了 ——
  // 先记下「等会要刷新哪些游戏页」，再让扩展自己重载（重载后内容脚本会全部重装）。
  if (msg.type === 'pcg-update-reload') {
    var gameTabs = Array.isArray(msg.tabs) ? msg.tabs.filter(function (n) { return typeof n === 'number'; }) : [];
    updSetReloadFlag(gameTabs).then(function () {
      sendResponse({ ok: true });
      /* 留 0.9 秒让更新页把绿字亮一下再重载（重载会把那个标签页关掉） */
      setTimeout(function () {
        try { chrome.runtime.reload(); } catch (e) { /* 手机端个别浏览器不允许，退化成手动重载 */ }
      }, 900);
    });
    return true;
  }
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'sync' && area !== 'local') return;
  if (changes && changes[AWAKE_KEY]) syncEverything();
});

// Service Worker 每次被唤醒也同步一次，不等 alarm
syncEverything();

/* ================= v1.144：检测更新（自动下载压缩包） =================
 *
 * 更新源 v1.146 起内置（Gitee 仓库的 update.json 清单直链），格式：
 *   { "name":            "pokecatch-anti-disconnect",
 *     "version":         "1.146",
 *     "changelog":       "这一版改了什么",
 *     "min_host_version":"0.0.0",
 *     "download_url":    "https://…/pokecatch伊布助手双端通用版-v1.146.zip",
 *     "sha256":          "压缩包 SHA-256（插件暂不校验，透传备用）" }
 * 兼容旧格式：zipUrl / notes 仍然认（download_url 优先）。
 *
 * 行为：
 *   - 面板点「检测更新」→ 立即拉一次清单并比对版本；
 *   - 开着「自动检查」→ 每 6 小时自动拉一次（面板打开时也能看到结果）；
 *   - 发现新版本 → **只记状态、只提示**（status='new'），一个字节都不下：
 *     玩家原话「检查更新会自动下载最新安装包，请仅提示检测到的新版本」。
 *     真要拿包由玩家自己点（电脑打开更新页一键覆盖安装 / 手机点下载直链），
 *     所以这里不再用 chrome.downloads，manifest 里的 downloads 权限也一起去掉了。
 *
 * 版本状态存 local 区 pcgUpdateStateV1，关掉面板再开不丢。
 */
var UPD_ALARM = 'pcg-update-check';
var UPD_STATE_KEY = 'pcgUpdateStateV1';
var UPD_PERIOD_MIN = 360;
/* v1.146：更新源内置（Gitee 仓库的 update.json 清单直链），面板不再有地址输入框。
 * 老存档里可能残留玩家以前手填的 updateFeedUrl（比如本地测试地址），
 * 这里一律忽略、只用内置地址，保证大家拿到的都是同一个官方清单。 */
var UPD_FEED_URL = 'https://gitee.com/chicken-man/gitee-plugin-update/raw/master/update.json';

function updReadState() {
  return new Promise(function (resolve) {
    try {
      chrome.storage.local.get([UPD_STATE_KEY], function (o) {
        void chrome.runtime.lastError;
        resolve(updMigrate((o && o[UPD_STATE_KEY]) || {}));
      });
    } catch (e) { resolve({}); }
  });
}
/* v1.150：以前「发现新版本就自动下载」留下的 downloading / ready / dl-fail 三种状态，
 * 现在统一并成 'new'（发现新版本，仅提示）。老存档读出来就地归一，界面不用再认那三种。 */
function updMigrate(st) {
  var s = st || {};
  if (s.status === 'downloading' || s.status === 'ready' || s.status === 'dl-fail') {
    s = { status: 'new', latest: s.latest, zipUrl: s.zipUrl, notes: s.notes, sha256: s.sha256, ts: s.ts, current: s.current };
  }
  return s;
}
function updWriteState(st) {
  try { chrome.storage.local.set((() => { var o = {}; o[UPD_STATE_KEY] = st; return o; })(), function () { void chrome.runtime.lastError; }); }
  catch (e) { /* ignore */ }
}

/* 点分版本号逐段比大小：>0 表示 a 更新，<0 表示 b 更新，0 表示相同 */
function updCmpVer(a, b) {
  var pa = String(a || '').split('.'), pb = String(b || '').split('.');
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function updSet(patch) {
  return updReadState().then(function (st) {
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) st[k] = patch[k];
    st.current = chrome.runtime.getManifest().version;
    updWriteState(st);
    return st;
  });
}

/* ---------- v1.148：覆盖安装后的「重载 + 刷游戏页」 ----------
 * 文件写完以后必须让扩展重载一次（chrome.runtime.reload），而重载会把内容脚本
 * 连同弹窗、更新页一起清掉 —— 所以顺序只能是：
 *   ① 先把「等会要刷新哪些游戏标签页」写进 storage.local；
 *   ② 再 reload；
 *   ③ 重载后 Service Worker 一起来（本文件顶层代码）就读这个标记，刷页、删标记。
 * 不这么做的话，先刷页会刷到旧脚本，先 reload 又没机会刷页。 */
var UPD_RELOAD_KEY = 'pcgReloadAfterUpdate';

function updSetReloadFlag(tabIds) {
  return new Promise(function (resolve) {
    try {
      var o = {};
      o[UPD_RELOAD_KEY] = { tabs: tabIds || [], at: Date.now() };
      chrome.storage.local.set(o, function () { void chrome.runtime.lastError; resolve(); });
    } catch (e) { resolve(); }
  });
}

function updFlushReloadFlag() {
  try {
    chrome.storage.local.get([UPD_RELOAD_KEY], function (o) {
      void chrome.runtime.lastError;
      var v = o && o[UPD_RELOAD_KEY];
      if (!v) return;
      try { chrome.storage.local.remove(UPD_RELOAD_KEY, function () { void chrome.runtime.lastError; }); }
      catch (e0) { /* ignore */ }
      /* 只处理 3 分钟内的标记：异常退出留下的老标记不能隔几小时突然刷玩家的页面 */
      if (!v.at || Date.now() - v.at > 180000) return;
      var ids = Array.isArray(v.tabs) ? v.tabs : [];
      var doReload = function (list) {
        for (var i = 0; i < list.length; i++) {
          if (typeof list[i] !== 'number') continue;
          try { chrome.tabs.reload(list[i], function () { void chrome.runtime.lastError; }); }
          catch (e) { /* ignore */ }
        }
      };
      if (ids.length) doReload(ids);
      else queryGameTabs().then(doReload);
    });
  } catch (e) { /* ignore */ }
}

function updCheck(force) {
  return updReadState().then(function (st0) {
    if (!force && st0.checking) return st0; // 上一次还没跑完，别并发
    return new Promise(function (resolve) {
      try {
        SYNC.get(['updateFeedUrl', 'updateAutoCheck'], function (o) { resolve(o || {}); });
      } catch (e) { resolve({}); }
    });
  }).then(function (cfg) {
    if (!cfg.updateAutoCheck && !force) return updReadState();
    /* v1.146：地址一律用内置的 UPD_FEED_URL，不再读玩家手填的 updateFeedUrl */
    var url = UPD_FEED_URL;
    if (!url) return updSet({ status: 'no-feed', ts: Date.now(), latest: '', zipUrl: '', notes: '' });

    return updSet({ status: 'checking', ts: Date.now() }).then(function (st) {
      var bust = url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now();
      return fetch(bust, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (m) {
        var latest = String(m && m.version || '').trim();
        var zipUrl = String(m && (m.download_url || m.zipUrl || m.zip) || '').trim();
        var notes = String(m && (m.changelog || m.notes) || '').trim();
        /* v1.148：把清单里的 sha256 一起带出来，更新页写文件前会拿它核一遍压缩包 */
        var sha = String(m && m.sha256 || '').trim();
        if (!latest) throw new Error('清单里没有 version');
        var cur = chrome.runtime.getManifest().version;
        if (updCmpVer(latest, cur) <= 0) {
          return updSet({ status: 'latest', latest: latest, zipUrl: zipUrl, notes: notes, sha256: sha });
        }
        /* v1.150：发现新版本只提示、不下载（玩家原话「请仅提示检测到的新版本」）。
         * zipUrl / sha256 一并存下来，玩家真去装的时候更新页 / 直链直接拿来用。 */
        return updSet({ status: 'new', latest: latest, zipUrl: zipUrl, notes: notes, sha256: sha });
      }).catch(function (err) {
        return updSet({ status: 'error', error: String(err && err.message || err).slice(0, 120) });
      });
    });
  }).catch(function () { return updReadState(); });
}

/* v1.150：不再有「自动下载」这件事，原来那条 downloads.onChanged 监听也随之删掉
 * （manifest 里的 downloads 权限一起去掉了）。 */

function updEnsureAlarm() {
  try {
    chrome.alarms.get(UPD_ALARM, function (a) {
      if (!a) chrome.alarms.create(UPD_ALARM, { periodInMinutes: UPD_PERIOD_MIN });
    });
  } catch (e) {
    try { chrome.alarms.create(UPD_ALARM, { periodInMinutes: UPD_PERIOD_MIN }); } catch (e2) { /* ignore */ }
  }
}

chrome.runtime.onInstalled.addListener(function (d) {
  updEnsureAlarm();
  /* 启动时静默自检一次（没填更新源就只记「未配置」，不弹任何提示） */
  updCheck(false);
  void d;
});
chrome.runtime.onStartup.addListener(function () {
  updEnsureAlarm();
  updCheck(false);
});

/* v1.148：如果上一次是「一键覆盖安装」引发的重载，这一步就是收尾 ——
 * 重载后 SW 一起来，先看有没有待刷新的游戏页标记，有就刷掉（脚本这时已经是新版了）。 */
updFlushReloadFlag();
