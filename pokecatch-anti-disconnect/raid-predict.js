/* Poke'Catch 防掉线助手 —— 异色团体战「重抽预测」（MAIN world / document_start）
 *
 * 游戏规则（游戏内文案原文）：异色团体战每天抽一次；抽完之后**还能再转一次轮盘**
 * （Une fois par jour · le nouveau tirage est définitif），已经抽到的地区会被排除，
 * 第二次的结果是最终的。
 *
 * 本模块推算「再转一次会落到哪个地区」，把结果写到
 *   <html data-pcg-raidpred="{…}">
 * 由 content.js 读出来交给面板显示。全程只读，绝不替玩家点重抽、不改存档。
 *
 * ---------------------------------------------------------------------------
 * v1.113 重写：从「死背公式」改成「可自校准」
 *
 * v1.100 是把客户端 bundle 里那段离线模拟（Raids.aa() 的 Te.sim 分支）
 *   rest[ hash(uid|day|'reroll') % rest.length ]
 * 当成服务器规则照抄。问题在于：真正的重抽走的是服务端 RPC `raid_reroll`
 * （bundle 里 `await a.Cloud.raids.reroll()`），客户端那段只是
 * release.pokecatch-online.pages.dev 预览版没登录时用的**假抽**，没人保证它和
 * 服务端一模一样；而「首抽自检」只有 1/池长 的偶然命中率，所以插件可能长期在
 * 显示一个**没被验证过**的结论 —— 玩家实测就是「预测不准」。
 *
 * 现在改成三步：
 *   ① 地区池直接用游戏自己的 Raids.REGIONS() + Game.regionDone()（就是 bundle 里
 *      d().filter(O) 用的同一份数据、同一个顺序），不再自己拼 STORY.REGIONS；
 *   ② 首抽自检（老逻辑）保留：先把「今天就抽到了哪个」重算一遍，对不上直接闭嘴；
 *   ③ **台账自校准**：玩家每真重抽一次，游戏会把结果写进存档
 *      S.raids.reroll = {day, from, to}。这里把这条记录存进 localStorage，然后拿它
 *      去逐条检验候选规则（见 RULES）—— 被实测否掉的规则永久淘汰，只有「一次都没
 *      错过」的规则才配拿来预测。一条记录都没有时仍然给出镜像公式的结果，但标成
 *      conf:'guess'（面板显示「?」），不再冒充确定结论。
 *
 * 所有已知规则都被实测否掉时 conf:'none'，只给「重抽候选」（rest 列表）——
 * 那是 100% 确定的信息（排除今天抽中的那个），比一个错的猜法有用。
 */
(function () {
  'use strict';

  if (window.__PCG_RAID_PREDICT__) return;
  window.__PCG_RAID_PREDICT__ = true;

  var ATTR = 'data-pcg-raidpred';
  var LIVE_ATTR = 'data-pcg-raidlive';
  var LEDGER = 'pcgRaidPredV1';
  var OBS_MAX = 40;
  var TICK_MS = 1500;
  var lastJson = '';
  var lastWriteAt = 0;
  var timer = 0;
  var nsCache = null;

  /* 游戏自己的字符串哈希：每次 (h*31 + code) 后 ToUint32，初值 7 */
  function hash31(str) {
    var h = 7, i, s = String(str == null ? '' : str);
    for (i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }

  /* -------------------------------------------------------------------------
   * 候选规则表（按优先级从上到下）
   *   rest:true  → 在「去掉今天抽中的地区」之后剩下的池子里取
   *   rest:false → 在整池里取，撞上今天抽中的那个就顺延一个
   * salt 决定「拿什么字符串去取哈希」，这才是各家实现真正会出现分歧的地方：
   * 服务端多带一个字段（from / 序号）、拼接顺序不同、后缀写成 'reroll2'，
   * 取模结果就完全不同。靠台账把错的剔掉。
   * ---------------------------------------------------------------------- */
  var RULES = [
    /* 客户端 offline 模拟的写法，也是「一条记录都没有」时的默认推测 */
    { id: 'mirror', rest: true, salt: function (u, d) { return u + '|' + d + '|reroll'; } },
    /* 和首抽用同一把哈希，只是从剩下的池子里取 */
    { id: 'first', rest: true, salt: function (u, d) { return u + '|' + d; } },
    /* 拼接顺序反过来 */
    { id: 'dayFirst', rest: true, salt: function (u, d) { return d + '|' + u + '|reroll'; } },
    /* 服务端把「从哪个地区重抽」也塞进了种子 */
    { id: 'withFrom', rest: true, salt: function (u, d, f) { return u + '|' + d + '|' + f + '|reroll'; } },
    /* 后缀多一个分隔符 */
    { id: 'trailBar', rest: true, salt: function (u, d) { return u + '|' + d + '|reroll|'; } },
    /* 第二次重抽的编号后缀 */
    { id: 'reroll2', rest: true, salt: function (u, d) { return u + '|' + d + '|reroll2'; } },
    /* 整池取，撞上今天抽中的就顺延（服务端最常见的「不许原地」写法） */
    { id: 'fullSkip', rest: false, salt: function (u, d) { return u + '|' + d + '|reroll'; } }
  ];

  function restOf(pool, from) {
    var out = [], i;
    for (i = 0; i < (pool || []).length; i++) if (pool[i] !== from) out.push(pool[i]);
    return out;
  }

  /* 用某条规则算「重抽会落到哪个地区」。算不出来（池子空 / 只剩一个）返回 null */
  function applyRule(rule, uid, day, pool, from) {
    if (!rule || !pool || !pool.length) return null;
    var arr = rule.rest ? restOf(pool, from) : pool.slice(0);
    if (!arr.length) return null;
    var i = hash31(rule.salt(String(uid || ''), String(day || ''), String(from || ''))) % arr.length;
    var pick = arr[i];
    if (!rule.rest && pick === from) pick = arr[(i + 1) % arr.length];
    return pick === from ? null : pick;
  }

  /* ---------------- 台账（localStorage，只在本机，不联网） ---------------- */
  function loadLedger() {
    var o = null;
    try { o = JSON.parse(window.localStorage.getItem(LEDGER) || 'null'); } catch (e) { o = null; }
    if (!o || typeof o !== 'object' || !o.obs || !o.obs.length) return { obs: [] };
    var obs = [], i, x;
    for (i = 0; i < o.obs.length && obs.length < OBS_MAX; i++) {
      x = o.obs[i];
      if (!x || !x.d || !x.f || !x.t || !x.p || !x.p.length) continue;
      obs.push({ d: String(x.d), f: String(x.f), t: String(x.t), p: x.p.slice(0), at: x.at || 0 });
    }
    return { obs: obs };
  }

  function saveLedger(led) {
    try {
      window.localStorage.setItem(LEDGER, JSON.stringify({ v: 1, obs: (led && led.obs) || [] }));
    } catch (e) { /* ignore */ }
  }

  function hasObs(led, day) {
    var i;
    for (i = 0; i < ((led && led.obs) || []).length; i++) if (led.obs[i].d === day) return true;
    return false;
  }

  /* 把「今天真实重抽的结果」记进台账。数据来源是游戏存档里的
   * S.raids.reroll = {day, from, to}（游戏自己重抽成功后写的，最权威）。
   * 同一天只记一次。返回 true 表示新增了一条。 */
  function recordObs(ns, R, day, pool) {
    if (!day || !pool || pool.length < 2) return false;
    var led = loadLedger();
    if (hasObs(led, day)) return false;
    var rec = null;
    try {
      var st = R && R.state;
      rec = st && st.reroll;
    } catch (e) { rec = null; }
    if (!rec || String(rec.day || '') !== day) return false;
    var from = String(rec.from || ''), to = String(rec.to || '');
    if (!from || !to || from === to) return false;
    if (pool.indexOf(from) < 0 || pool.indexOf(to) < 0) return false;
    led.obs.push({ d: day, f: from, t: to, p: pool.slice(0), at: Date.now() });
    while (led.obs.length > OBS_MAX) led.obs.shift();
    saveLedger(led);
    return true;
  }

  /* 每条规则在台账里 命中 / 落空 各几次 */
  function tally(uid, led) {
    var t = {}, i, j, p, r, o;
    for (i = 0; i < RULES.length; i++) t[RULES[i].id] = { h: 0, m: 0 };
    for (i = 0; i < ((led && led.obs) || []).length; i++) {
      o = led.obs[i];
      for (j = 0; j < RULES.length; j++) {
        r = RULES[j];
        p = applyRule(r, uid, o.d, o.p, o.f);
        if (p == null) continue;
        if (p === o.t) t[r.id].h++; else t[r.id].m++;
      }
    }
    return t;
  }

  /* -------------------------------------------------------------------------
   * 纯计算部分：给一份「可抽地区池」、今天的抽签结果、以及台账，
   * 算出重抽会落到哪。单独抽出来是为了能离线跑测试（_test.decide）。
   * obs 不传 = 台账为空 = 只给 conf:'guess' 的推测。
   * ---------------------------------------------------------------------- */
  function decide(uid, day, pool, drawn, obs) {
    var out = {
      ok: false, why: 'input', first: null, pred: null, cands: [],
      poolN: 0, restN: 0, conf: 'none', rule: '', seen: 0, hits: 0, alts: []
    };
    uid = String(uid || '');
    day = String(day || '');
    drawn = String(drawn || '');
    pool = (pool || []).slice(0);
    out.poolN = pool.length;
    if (!uid) { out.why = 'no-user'; return out; }
    if (!day) { out.why = 'no-day'; return out; }
    if (!pool.length) { out.why = 'no-region'; return out; }
    if (!drawn) { out.why = 'no-draw'; return out; }
    /* 自检：同一公式重算「今天抽中的地区」—— 公式变了 / 池子少了人，这里就过不去 */
    var first = pool[hash31(uid + '|' + day) % pool.length];
    out.first = first;
    if (first !== drawn) { out.why = 'mismatch'; return out; }

    var rest = restOf(pool, drawn), i, q;
    out.cands = rest;
    out.restN = rest.length;
    if (!rest.length) { out.why = 'alone'; return out; }

    var led = { obs: (obs || []).slice(0) };
    var nObs = led.obs.length;
    out.seen = nObs;

    if (!nObs) {
      /* 还没被真实结果校准过 → 只给「推测」 */
      var g = applyRule(RULES[0], uid, day, pool, drawn);
      if (g) {
        out.pred = g;
        out.rule = RULES[0].id;
        out.conf = 'guess';
        for (i = 1; i < RULES.length; i++) {
          q = applyRule(RULES[i], uid, day, pool, drawn);
          if (q && q !== g && out.alts.indexOf(q) < 0) out.alts.push(q);
        }
      }
    } else {
      /* 有台账：只留「一次都没错过」的规则 */
      var t = tally(uid, led), alive = [];
      for (i = 0; i < RULES.length; i++) {
        if (!t[RULES[i].id] || t[RULES[i].id].m > 0) continue;
        q = applyRule(RULES[i], uid, day, pool, drawn);
        if (q) alive.push({ pick: q, id: RULES[i].id, h: t[RULES[i].id].h });
      }
      if (alive.length) {
        alive.sort(function (a, b) { return b.h - a.h; });
        out.pred = alive[0].pick;
        out.rule = alive[0].id;
        out.hits = alive[0].h;
        for (i = 1; i < alive.length; i++) {
          if (alive[i].pick !== out.pred && out.alts.indexOf(alive[i].pick) < 0) out.alts.push(alive[i].pick);
        }
        out.conf = out.alts.length ? 'multi' : 'verified';
      }
      /* alive 空 = 所有已知规则都被实测否掉 → 不猜，只给候选（conf 保持 'none'） */
    }
    out.ok = true;
    out.why = 'ok';
    return out;
  }

  function nsOf() {
    try {
      var v = window.__PCG_NS_OF__;
      if (typeof v === 'function') v = v();
      if (v && v.Raids) { nsCache = v; return v; }
    } catch (e) { /* ignore */ }
    return (nsCache && nsCache.Raids) ? nsCache : null;
  }

  /* 可抽地区池：已开放 + 该地区联盟已通关。
   * 优先用游戏自己的 Raids.REGIONS()（就是 bundle 里的 d()），拿不到才退回 STORY.REGIONS；
   * 顺序必须和游戏一致 —— 池子顺序一变，取模出来的地区就全变了。 */
  function regionPool(ns) {
    var out = [], regs = null, to = [], i, r, done;
    try {
      regs = (ns.Raids && typeof ns.Raids.REGIONS === 'function') ? ns.Raids.REGIONS() : null;
    } catch (e) { regs = null; }
    if (!regs || !regs.length) {
      try { regs = (ns.STORY && ns.STORY.REGIONS) || null; } catch (e1) { regs = null; }
    }
    if (!regs || !regs.length) return out;
    try {
      var S = ns.Game && ns.Game.S;
      if (S && S.travel && S.travel.to && S.travel.to.length) to = S.travel.to;
    } catch (e2) { /* ignore */ }
    for (i = 0; i < regs.length; i++) {
      r = regs[i];
      if (!r || !r.key || !r.dex) continue;
      /* 游戏里「开放」= 静态 open:true，或运行期被 travel.to 点亮（bundle 的 Ve()） */
      if (!(!!r.open || to.indexOf(r.key) >= 0)) continue;
      done = false;
      try { done = !!ns.Game.regionDone(r.key); } catch (e3) { done = false; }
      if (!done) continue;
      out.push(r.key);
    }
    return out;
  }

  function read(ns, R, name, dflt) {
    try {
      var v = R[name];
      return typeof v === 'function' ? v() : (v == null ? dflt : v);
    } catch (e) { return dflt; }
  }

  /* 服务端 raid_days 响应里的 drawN（池子大小）。只做交叉核对上报，不据此否决预测。 */
  function liveDrawN() {
    try {
      var node = document && document.documentElement;
      var raw = node && node.getAttribute && node.getAttribute(LIVE_ATTR);
      if (!raw) return 0;
      var d = JSON.parse(raw);
      return (d && Number(d.drawN)) || 0;
    } catch (e) { return 0; }
  }

  function build() {
    var res = { at: Date.now(), ok: false, why: 'no-ns' };
    var ns = nsOf();
    if (!ns) return res;
    var R = ns.Raids;
    if (!R || typeof R.drawn !== 'function' || typeof R.dateKey !== 'function') {
      res.why = 'no-raids';
      return res;
    }
    var day = String(read(ns, R, 'dateKey', '') || '');
    var drawn = String(read(ns, R, 'drawn', '') || '');
    var used = !!read(ns, R, 'rerolledToday', false);
    var can = !!read(ns, R, 'canReroll', false);
    var uid = '';
    try { uid = String((ns.Cloud && ns.Cloud.user && ns.Cloud.user.id) || ''); } catch (e) { uid = ''; }
    var pool = regionPool(ns);

    /* 先把今天真重抽的结果记进台账；新记进去就重新读一遍，本拍就能用上 */
    var led = loadLedger();
    try { if (recordObs(ns, R, day, pool)) led = loadLedger(); } catch (e4) { /* ignore */ }

    res.day = day;
    res.drawn = drawn;
    res.used = used;
    res.can = can;
    res.eligible = pool;
    res.n = pool.length;
    res.drawN = liveDrawN();

    var d = decide(uid, day, pool, drawn, led.obs);
    res.why = d.why;
    res.first = d.first;
    res.pred = d.pred;
    res.cands = d.cands;
    res.restN = d.restN;
    res.conf = d.conf;
    res.rule = d.rule;
    res.alts = d.alts;
    res.seen = d.seen;
    res.hits = d.hits;
    res.ok = d.ok;
    return res;
  }

  function publish() {
    if (!document || !document.documentElement) return;
    var res = null, json = '', sig = '';
    try { res = build(); } catch (e) { return; }
    try { json = JSON.stringify(res); } catch (e2) { return; }
    /* 内容没变就不重复写 DOM（每 1.5 秒刷一次属性会白搅 DOM）；
     * 但 at 每次都要保持新鲜，免得面板那边当成「超过 6 小时的旧数据」丢掉，
     * 所以内容不变时每 10 分钟也补写一次。 */
    try {
      var clone = {};
      for (var k in res) if (k !== 'at') clone[k] = res[k];
      sig = JSON.stringify(clone);
    } catch (e3) { sig = json; }
    if (sig === lastJson && (Date.now() - lastWriteAt) < 600000) return;
    if (sig !== lastJson) lastJson = sig;
    lastWriteAt = Date.now();
    try { document.documentElement.setAttribute(ATTR, json); } catch (e4) { /* ignore */ }
  }

  function start() {
    if (timer) return;
    publish();
    timer = setInterval(function () {
      try { publish(); } catch (e) { /* ignore */ }
    }, TICK_MS);
  }

  /* 自测钩子：不改游戏状态，只暴露纯函数 */
  try {
    window.PCG_RAID_PREDICT = {
      _test: {
        hash31: hash31, decide: decide, build: build, publish: publish, ATTR: ATTR,
        RULES: RULES, applyRule: applyRule, restOf: restOf, tally: tally, loadLedger: loadLedger
      }
    };
  } catch (e) { /* ignore */ }

  try { start(); } catch (e2) { /* ignore */ }
  try { window.addEventListener('load', publish); } catch (e3) { /* ignore */ }
  try { document.addEventListener('DOMContentLoaded', publish); } catch (e4) { /* ignore */ }
})();
