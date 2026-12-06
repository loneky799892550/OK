/* Poke'Catch 天气 / 季节按需计算器（v1.159 重制）
 *
 * v1.159 起旧的「三层数据源」全部下线：
 *   · keep-dup.js 的 15 秒 wxfull 快照（<html data-pcg-wxfull>）—— 删除；
 *   · wxinfo 小桥（MAIN world 只读 WEATHER / DAYTIME）—— 删除；
 *   · 「快照优先、预报兜底」的双轨判定 —— 删除。
 * 取而代之只有**一种**获取方式：按需本地计算。
 *   · 天气：weather-forecast.js 按游戏 CONFIG.WEATHER 逐位复刻的确定性算法
 *     （FNV-1a 哈希 + 0.54 门槛 + 84 章权重表，每小时一槽），任何章、任何时刻
 *     即时算出，与游戏本体口径一致，不发任何请求、无常驻定时器；
 *   · 季节：复刻游戏 bundle 的公式 season = SEASONS[floor(UTC天数 / 3) % 4]
 *     （3 个真实日一季，1970-01-01 起春→夏→秋→冬循环，seasonUntil = 下一个
 *     3 日边界），同样纯本地；
 *   · 时段：固定按现实时间 08:00–20:00 白天、20:00–08:00 夜晚（v1.140 口径）。
 *
 * 刷新时机（按需，各触发点自己来调，不自动轮询）：
 *   · 弹窗展开「图鉴捕捉 / 特殊捕捉」栏 → popup 发 DEX_SCAN，引擎 scan() 重算；
 *   · 点「开始捕捉」→ start() 里 scan()；
 *   · 点「刷新清单」→ scanNow() → scan()；
 *   · 弹窗每秒拉 state() 时未启动模式有 4 秒节流的自动重算（沿用）；
 *   · 主循环跨整点（天气换槽）自动重算清单（沿用，本地判断，零请求）。
 *
 * 对外 API（挂在 window.PCG_WXFULL，与旧版同名同形，消费方无需改动）：
 *   snapshot()          → {at, src:'compute', time, season, icons, ch:[84]} 按需现算
 *   fresh(ms)           → 计算器就绪即可用（恒 true，就绪与否取决于 PCG_WX 是否加载）
 *   chapter(ch)         → {known, wxs:[], hours:[24], changes:[{key,at}], endsAt, src:'compute'}
 *   currentKey(ch)      → 当前天气 key（'' = 无特殊天气；null = 未就绪）
 *   time()              → {key, night, until, src:'clock'} 时段（全地图通用，现实钟）
 *   timeKeys()          → ['night'|'day'] 与图鉴条件同口径
 *   season()            → {key, until, src:'compute'} 季节（合众限定生效）
 *   seasonOf(ms)        → 完整季节对象 {key, icon, name, until}
 *   icon(kind,key) / zh(kind,key)
 *   signature(chs)      → 指纹，天气 / 时段 / 季节一变就变
 */
(function (root) {
  'use strict';

  var SEASON_KEYS = ['spring', 'summer', 'autumn', 'winter'];

  var ZH = {
    weather: { rain: '下雨', storm: '雷暴', sun: '大晴天', sand: '沙暴', snow: '下雪',
      ash: '火山灰', fog: '起雾', blizzard: '暴风雪', breeze: '微风', gale: '狂风', '': '无特殊天气' },
    time: { morning: '早晨', day: '白天', night: '夜晚' },
    season: { spring: '春季', summer: '夏季', autumn: '秋季', winter: '冬季' }
  };

  var FB_ICON = { rain: '🌧️', storm: '⛈️', sun: '🔆', sand: '🌪️', snow: '❄️', ash: '🌋',
    fog: '🌫️', blizzard: '🌨️', breeze: '🍃', gale: '🌬️', '': '☀️',
    morning: '🌅', day: '☀️', night: '🌙',
    spring: '🌸', summer: '☀️', autumn: '🍂', winter: '❄️' };

  function F() {
    return (typeof root !== 'undefined' && root.PCG_WX) ? root.PCG_WX : null;
  }

  /* ---------- 季节：复刻游戏 DAYTIME.season / seasonUntil ---------- */
  function daysOf(ms) {
    var d = new Date(typeof ms === 'number' ? ms : Date.now());
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86400000);
  }
  function seasonOf(ms) {
    var now = (typeof ms === 'number' && isFinite(ms)) ? ms : Date.now();
    var days = daysOf(now);
    var idx = ((Math.floor(days / 3) % 4) + 4) % 4;
    var k = SEASON_KEYS[idx];
    var nextDay = (Math.floor(days / 3) + 1) * 3;
    var j = new Date(nextDay * 86400000);
    return {
      key: k, icon: FB_ICON[k] || '', name: ZH.season[k] || k,
      until: new Date(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()).getTime()
    };
  }
  function season() {
    if (!F()) return null;
    var s = seasonOf(Date.now());
    return { key: s.key, until: s.until, src: 'compute' };
  }

  /* ---------- 时段：固定现实钟（v1.140 口径） ---------- */
  function clockTime(ms) {
    var at = typeof ms === 'number' ? ms : Date.now();
    var d = new Date(at), h = d.getHours();
    var night = (h >= 20 || h < 8);
    var next = new Date(at);
    next.setHours(night ? 8 : 20, 0, 0, 0);
    if (next.getTime() <= at) next.setDate(next.getDate() + 1);
    return { key: night ? 'night' : 'day', night: night, until: next.getTime(), src: 'clock' };
  }
  function time() { return clockTime(); }
  function timeKeys() {
    var t = time();
    if (t.night === true) return ['night'];
    if (t.night === false) return ['day'];
    return [];
  }

  /* ---------- 天气：确定性算法即时计算 ---------- */
  function chapter(ch) {
    ch = Number(ch);
    var f = F();
    if (!f || typeof f.view !== 'function' || !isFinite(ch) || ch < 0) {
      return { known: false, wxs: [], hours: [], changes: [], endsAt: 0, src: 'none' };
    }
    var v = null;
    try { v = f.view(ch); } catch (e) { v = null; }
    if (!v) return { known: false, wxs: [], hours: [], changes: [], endsAt: 0, src: 'none' };
    var hs = [], cs = [];
    try { hs = (f.hours(ch, 24) || []).map(function (h) { return String((h && h.key) || ''); }); }
    catch (e2) { hs = []; }
    try {
      cs = (f.changes(ch, 4, v.at, 24) || []).map(function (c) {
        return { key: String((c && c.key) || ''), at: Number(c && c.at) || 0 };
      }).filter(function (c) { return c.at > 0; });
    } catch (e3) { cs = []; }
    return {
      known: true, wxs: (v.wxs || []).slice(), hours: hs, changes: cs,
      endsAt: Number(v.endsAt) || 0, src: 'compute'
    };
  }
  function currentKey(ch) {
    var c = chapter(ch);
    return c.known ? (c.wxs[0] || '') : null;
  }

  /* 全 84 章一份快照（1 秒内复用同一对象，避免高频调用重复算 84×24 槽） */
  var memo = { at: 0, snap: null };
  function snapshot() {
    var f = F();
    if (!f || typeof f.view !== 'function') return null;
    var now = Date.now();
    if (memo.snap && (now - memo.at) < 1000 && memo.slot === f.slot(now)) return memo.snap;
    var t = clockTime(now), se = seasonOf(now);
    var icons = { weather: {}, time: {}, season: {} };
    Object.keys(f.ICON || {}).forEach(function (k) {
      icons.weather[k] = { icon: f.ICON[k] || FB_ICON[k] || '', name: ZH.weather[k] || '' };
    });
    icons.weather[''] = { icon: '☀️', name: ZH.weather[''] };
    ['morning', 'day', 'night'].forEach(function (k) {
      icons.time[k] = { icon: FB_ICON[k], name: ZH.time[k] };
    });
    SEASON_KEYS.forEach(function (k) {
      icons.season[k] = { icon: FB_ICON[k], name: ZH.season[k] };
    });
    var ch = [];
    for (var c = 0; c < 84; c++) {
      var v = f.view(c, now);
      var hs = [], cs = [];
      try { hs = (f.hours(c, 24, now) || []).map(function (h) { return String((h && h.key) || ''); }); }
      catch (e2) { hs = []; }
      try {
        cs = (f.changes(c, 4, now, 24) || []).map(function (x) {
          return { key: String((x && x.key) || ''), at: Number(x && x.at) || 0 };
        }).filter(function (x) { return x.at > 0; });
      } catch (e3) { cs = []; }
      ch.push({
        ch: c, known: true,
        wxs: (v && v.wxs) ? v.wxs.slice() : [],
        hours: hs, changes: cs,
        endsAt: (v && v.endsAt) || 0
      });
    }
    var snap = {
      at: now, src: 'compute',
      time: { key: t.key, night: t.night, nextHour: new Date(t.until).getHours() },
      season: { key: se.key, icon: se.icon, name: se.name, until: se.until },
      icons: icons, ch: ch
    };
    memo = { at: now, slot: f.slot(now), snap: snap };
    return snap;
  }
  function fresh(ms) { return !!snapshot(); }

  function signature(chs) {
    var f = F();
    var t = time(), se = seasonOf(Date.now());
    var parts = ['T' + t.key + (t.night ? 'N' : 'D') + '|S' + se.key];
    if (f && typeof f.signature === 'function') {
      parts.push(f.signature(chs || [], Date.now()));
    } else {
      parts.push('none');
    }
    return parts.join('||');
  }

  function icon(kind, key) {
    var tab = FB_ICON;
    if (kind === 'season' && key) {
      var s = seasonOf(Date.now());
      /* 当前季节的图标用 seasonOf 的（同一张表），历史无差别，直接走兜底表 */
      return tab[key] || (s.key === key ? s.icon : '') || '';
    }
    var UI = root.PCG_GAME_UI || null;
    if (UI) {
      if (kind === 'weather' && UI.weather && UI.weather(key)) return UI.weather(key).icon;
      if (kind === 'time' && UI.time && UI.time(key)) return UI.time(key).icon;
    }
    return tab[key] || '';
  }

  function zh(kind, key) {
    var t = ZH[kind] || {};
    return t[key] || (key || '');
  }

  root.PCG_WXFULL = {
    FRESH_MS: 0,   // 按需计算：不再有「有效期」概念，保留字段仅为兼容
    snapshot: snapshot, fresh: fresh,
    chapter: chapter, currentKey: currentKey,
    time: time, timeKeys: timeKeys, clockTime: clockTime,
    season: season, seasonOf: seasonOf,
    icon: icon, zh: zh, signature: signature
  };
})(typeof window !== 'undefined' ? window : this);
