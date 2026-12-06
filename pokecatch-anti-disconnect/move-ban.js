/* Poke'Catch 防掉线助手 —— 一键「招式禁用」（MAIN world / document_start）
 *
 * 游戏新增「技能禁用」系统：每只宝可梦的招式面板上点一下那招，它就不再被选中
 * （存档里是 mon.ban = [招式key, …]；游戏自己的 learnOf() 会把 ban 里的招式过滤掉，
 *  并且留了一道保险：ban 完一招能打的都不剩就整份忽略）。
 * 玩家自己要 400 多只逐只点太累，这里做成「一键禁用」：
 *
 * 保留（不 ban）：
 *   ① 每个属性里**伤害期望最高**的那一招（v1.123 起；以前是「威力最高 + 符合物攻/特攻优势」）。
 *      期望值 = 有效威力 × 命中% / 100 × 本系 1.5 × 攻击(或特攻)
 *        · 有效威力：游戏自己的 movePower()（多段招式已按期望次数折算）
 *        · 命中%：游戏自己的 moveAcc() 口径 —— ACC_CURVE [40,150,80]，
 *          有威力的招式命中率只跟威力有关（≤40 必中、≥150 恒 80%、中间线性），
 *          变化类招式才看招式表里的 acc
 *        · 攻击(或特攻)：游戏 statsOf() 的 100 级实际能力值（物理招用 atk、特殊招用 spa）
 *        · 本系 1.5：招式属性 ∈ 宝可梦自身属性时 ×1.5
 *      和「本系威力排行榜」（ranks.js / stab.js）**同一把尺子**。
 *      为什么改：旧规则先按「物攻 ≥ 特攻 → 只看物理招」分类，双刀宝可梦
 *      （攻击 205 / 特攻 205，游戏里物攻≥特攻就判成物理）的高威力特殊招会被整批禁掉
 *      （例：基拉祈的超能力系留下 80 威力的意念头锤、禁掉 120 威力的预见未来）。
 *      现在同一属性内直接比期望伤害，谁打得更疼留谁，不再看「优势分类」。
 *   ② 无威力的变化类招式（游戏面板里显示「变化 · xx · 命中 n %」的那种）；
 *   ③ 攻击类招式里状态成功率 ≥ 50% 的那几招（正好 50% 的也算，门槛固定、面板不再给选项）。
 *      这里的「成功率」必须取**游戏面板上显示的那个数**，口径是
 *        chance = min(招式表 raw, 游戏 STATUS.capOf(key))
 *      capOf 三档：签名招式（spore / sacred-fire / nuzzle / zap-cannon / inferno /
 *      dynamic-punch）吃 signature 档 75%，其余**有威力**的招式吃 damaging 档 30%，
 *      变化招式吃 status 档 75%。
 *      v1.127 修：以前 capOf 的这两张表是靠「压缩后的变量名」从 bundle 里正则抠的
 *      （`Ea={status:75,damaging:30,signature:75},N=new Set([…])`）。游戏 11-24 重新
 *      构建把 `Ea` 改名成 `ba`，正则立刻失配 → 签名名单变空 → 炼狱（inferno，面板
 *      「灼伤 75%」）被当成普通攻击招式按 30% 算 → 低于 50% → 当作「不需要额外保留」，
 *      于是被「同属性只留期望最高那招（过热）」挤掉、误禁。
 *      现在三重保险：① 优先**直接调游戏自己的** STATUS.effectOf / capOf（零解析，最准）；
 *      ② 解析侧只认结构形状（`{status:n,damaging:n,signature:n}` + 紧接着的
 *      `new Set([…])`，且初选名单每一项都得是 MOVES 的键），不再认变量名；
 *      ③ 万一还是没认出来，按**最宽的档**算（宁可多留一招，也绝不误禁）。
 * 其余已学会、当前等级能用的攻击招式，全部写进 ban。
 *
 * 数据来源全部是游戏自己的：
 *   · Game.learnAllOf(mon) / Game.statsOf(mon) / Game.movePower(key) / Game.DEX / Game.PREVO
 *   · 招式表 MOVES、状态表 STATUS.MOVES、黑名单 MOVE_BLACKLIST 从当前线上 bundle 里只读解析
 *   · 写回用 mon.ban + Game.save()（和玩家在面板上点那一招完全一致，插件不碰 localStorage）
 *
 * 命令（隔离世界 → 页面）：
 *   pcg-cmd = moveban:{"rid":"…","mode":"apply"|"clear"|"status"}
 * 回执（页面 → 隔离世界）：
 *   document / window 上的 pcg-moveban-result，detail 是 JSON 字符串
 */
(function () {
  'use strict';

  if (window.__PCG_MOVE_BAN__) return;
  window.__PCG_MOVE_BAN__ = true;

  /* 本文件在 manifest 里排在 page-hook.js 之前，这里抓到的还是浏览器原生 fetch：
   * 拉 bundle 纯为解析招式表，不能污染 page-hook 的断线判定。 */
  var NATIVE_FETCH = (typeof window.fetch === 'function') ? window.fetch.bind(window) : null;

  var DATA = null;          // { MOVES, STATUS, BLACKLIST, CAP, SIG, at }
  var DATA_P = null;        // 正在加载的 Promise
  var TEST_GAME = null;     // 仅离线校验用：注入一个假的 Game
  var SCANNING = false;     // 兜底扫描的重入锁：__PCG_MOVE_BAN_STATE__ 那个 getter 也会调 gameOf()
  var LAST = { mode: '', at: 0, ok: false, changed: 0, banned: 0 };

  /* ---------------- 拿到游戏内部接口（复用 keep-dup.js 已经抓到的那个） ---------------- */
  function isGame(o) {
    return !!(o && typeof o === 'object' &&
      typeof o.movePower === 'function' && typeof o.statsOf === 'function' &&
      typeof o.learnAllOf === 'function' && typeof o.save === 'function');
  }
  function gameOf() {
    var i, v;
    if (TEST_GAME) return TEST_GAME;
    try { if (isGame(window.Game)) return window.Game; } catch (e) { /* ignore */ }
    try {
      var f = window.__PCG_GAME_OF__;
      if (typeof f === 'function') {
        var g = f();
        if (isGame(g)) return g;
      }
    } catch (e2) { /* ignore */ }
    try {
      var nf = window.__PCG_NS_OF__;
      var ns = (typeof nf === 'function') ? nf() : nf;   // 它在 keep-dup.js 里是个 getter，返回对象
      if (ns && isGame(ns.Game)) return ns.Game;
    } catch (e3) { /* ignore */ }
    try {
      /* 兜底：某些构建会把命名空间直接挂到 window 上，浅扫一层自有属性。
       * 跳过 __PCG* 自家人（那个 getter 会回头调本函数，不跳过会无限递归）。 */
      if (SCANNING) return null;
      SCANNING = true;
      try {
        var keys = Object.getOwnPropertyNames(window);
        for (i = 0; i < keys.length; i++) {
          if (keys[i].indexOf('__PCG') === 0) continue;
          try { v = window[keys[i]]; } catch (e4) { continue; }
          if (isGame(v)) return v;
        }
      } finally {
        SCANNING = false;
      }
    } catch (e5) { /* ignore */ }
    return null;
  }

  /* ---------------- 当前线上 bundle：找到 app.<hash>.js 并只读拉一次 ---------------- */
  function bundleUrl() {
    try {
      var list = document.querySelectorAll('script[src]');
      for (var i = 0; i < list.length; i++) {
        var src = String(list[i].src || '');
        if (/\/app\.[0-9a-z]+\.js(\?|$)/i.test(src)) return src;
      }
    } catch (e) { /* ignore */ }
    try {
      var res = performance.getEntriesByType('resource') || [];
      for (var j = res.length - 1; j >= 0; j--) {
        var n = String((res[j] && res[j].name) || '');
        if (/\/app\.[0-9a-z]+\.js(\?|$)/i.test(n)) return n;
      }
    } catch (e2) { /* ignore */ }
    return '';
  }

  /* 从 src 里按括号配对截取一段字面量（字符串 / 模板串 / 转义都照顾） */
  function grabRaw(src, marker, open, close) {
    var i = src.indexOf(marker);
    if (i < 0) return '';
    var j = src.indexOf(open, i + marker.length - 1);
    if (j < 0) return '';
    var depth = 0, q = '', esc = false, k, c;
    for (k = j; k < src.length; k++) {
      c = src.charAt(k);
      if (q) {
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === q) q = '';
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { q = c; continue; }
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (!depth) return src.slice(j, k + 1);
      }
    }
    return '';
  }

  /* bundle 里的字面量是 JS 对象（键名有的带引号、有的不带），不能直接 JSON.parse。
   * 这里只做一件事：把「{ 或 , 后面那种裸键名」补上引号，字符串内容原样不动；
   * 万一还有别的不规范写法，再退回 new Function 求值（游戏页没有 CSP 时可用）。 */
  function toJson(lit) {
    var out = '', q = '', esc = false, i = 0, c, j, ws, m;
    while (i < lit.length) {
      c = lit.charAt(i);
      if (q) {
        out += c;
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === q) q = '';
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '{' || c === ',') {
        out += c;
        i++;
        j = i;
        ws = '';
        while (j < lit.length && /\s/.test(lit.charAt(j))) { ws += lit.charAt(j); j++; }
        m = /^([A-Za-z_$][\w$-]*|[0-9]+)\s*:/.exec(lit.slice(j));
        if (m) {
          out += ws + '"' + m[1] + '":';
          i = j + m[0].length;
        } else {
          out += ws;
          i = j;
        }
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }
  function parseLiteral(lit) {
    if (!lit) return null;
    try { return JSON.parse(toJson(lit)); } catch (e) { /* 继续往下试 */ }
    try {
      /* eslint-disable no-new-func */
      var f = new Function('return (' + lit + ');');
      return f();
    } catch (e2) { return null; }
  }

  /* 命中曲线默认值 = 游戏 ACC_CURVE。能从 bundle 里解析到就用游戏的。 */
  var ACC_DEFAULT = [40, 150, 80];

  /* 找「签名招式名单」。游戏里长这样（变量名随构建变，Ea → ba 都出现过）：
   *   const ba={status:75,damaging:30,signature:75},N=new Set(["spore",…,"inferno",…])
   * 所以只按**结构**认：
   *   ① 先在上限对象后面 800 字符里找 new Set([…])；
   *   ② 找不到就全文扫，取「每一项都是 MOVES 键」且最长的那一支。
   * 返回字符串数组；认不出来返回 null（调用方按最宽的档兜底）。
   * v1.127：绝对不要改回「认变量名」的写法。 */
  function sigSetNear(src, from, moves) {
    function strs(arr) {
      if (!Array.isArray(arr) || !arr.length || arr.length > 64) return false;
      for (var i = 0; i < arr.length; i++) {
        if (typeof arr[i] !== 'string' || !arr[i]) return false;
      }
      return true;
    }
    function keyed(arr) {
      if (!strs(arr)) return false;
      var hasMoves = !!(moves && Object.keys(moves).length);
      if (!hasMoves) return true;
      var hit = 0;
      for (var i = 0; i < arr.length; i++) if (moves[arr[i]]) hit++;
      /* 招式表解析出来时，至少一半得是招式表里的键（免得把别的字符串集合当成名单） */
      return hit > 0 && hit * 2 >= arr.length;
    }
    /* ① 紧跟着上限对象的就是名单（游戏源码里就是这么挨着写的）—— 只校验「非空字符串数组」，
     *    因为这份片段里的 MOVES 可能是裁剪过的（测试 fixture），不能要求每个键都在表里 */
    var near = src.slice(from, from + 800);
    var lit = grabRaw(near, 'new Set(', '[', ']');
    if (lit) {
      var arr = parseLiteral(lit);
      if (strs(arr)) return arr;
    }
    /* ② 兜底全文扫：这一支必须过键名校验，取最长的那个 */
    var best = null, at = 0, i2, l2, a2;
    while (true) {
      i2 = src.indexOf('new Set(', at);
      if (i2 < 0) break;
      at = i2 + 8;
      l2 = grabRaw(src.slice(i2, i2 + 2000), 'new Set(', '[', ']');
      if (!l2) continue;
      a2 = parseLiteral(l2);
      if (keyed(a2) && (!best || a2.length > best.length)) best = a2;
    }
    return best;
  }

  function parseData(src) {
    var out = { MOVES: {}, STATUS: {}, BLACKLIST: {}, CAP: { status: 75, damaging: 30, signature: 75 }, SIG: {}, SIGOK: false, ACC: ACC_DEFAULT.slice(), at: Date.now() };
    var mv = parseLiteral(grabRaw(src, 'a.MOVES={', '{', '}'));
    if (mv && typeof mv === 'object') out.MOVES = mv;
    var st = parseLiteral(grabRaw(src, 'a.STATUS=function(){const t=', '{', '}'));
    if (st && typeof st === 'object') out.STATUS = st;
    var bl = grabRaw(src, 'MOVE_BLACKLIST:[', '[', ']');
    if (bl) {
      var arr = parseLiteral(bl);
      if (Array.isArray(arr)) {
        arr.forEach(function (k) { out.BLACKLIST[String(k)] = 1; });
      }
    }
    /* 状态命中上限：signature 招式 / 攻击招式 / 变化招式 各一档，面板显示的是取下限后的值。
     * v1.127：只认结构形状，不再认 minified 变量名（见 sigSetNear 上面的说明）。 */
    var capM = /\{status:(\d+),damaging:(\d+),signature:(\d+)\}/.exec(src);
    if (capM) {
      out.CAP = { status: Number(capM[1]) || 75, damaging: Number(capM[2]) || 30, signature: Number(capM[3]) || 75 };
      var sigKeys = sigSetNear(src, capM.index + capM[0].length, out.MOVES);
      if (sigKeys) {
        sigKeys.forEach(function (k) { out.SIG[String(k)] = 1; });
        out.SIGOK = true;
      }
    }
    /* 命中曲线 ACC_CURVE [低威力必中阈值, 高威力封顶阈值, 封顶命中%]（和 stab-live 同一处解析） */
    var acc = src.match(/ACC_CURVE:\s*\[([0-9.,\s]+)\]/);
    if (acc) {
      var ays = String(acc[1]).split(',').map(function (x) { return Number(x); });
      if (ays.length >= 3 && ays[0] >= 0 && ays[1] > ays[0] && ays[2] > 0 && ays[2] <= 100) {
        out.ACC = [ays[0], ays[1], ays[2]];
      }
    }
    return out;
  }

  function loadData() {
    if (DATA && DATA.MOVES && Object.keys(DATA.MOVES).length) return Promise.resolve(DATA);
    if (DATA_P) return DATA_P;
    var url = bundleUrl();
    if (!url || !NATIVE_FETCH) return Promise.resolve(null);
    DATA_P = NATIVE_FETCH(url, { credentials: 'omit' })
      .then(function (r) { return r && r.ok ? r.text() : ''; })
      .then(function (txt) {
        DATA_P = null;
        if (!txt) return null;
        var d = parseData(txt);
        if (!d.MOVES || !Object.keys(d.MOVES).length) return null;
        DATA = d;
        return d;
      })
      .catch(function () { DATA_P = null; return null; });
    return DATA_P;
  }

  /* ---------------- 规则：留哪些招 ---------------- */
  function powerOf(G, key, mon) {
    try { return Number(G.movePower(key, mon)) || 0; } catch (e) { return 0; }
  }

  /* 游戏自己的状态模块 STATUS = { MOVES, INFO, canGet, effectOf, capOf, inflict, clear }。
   * 它挂在**内部命名空间**上（bundle 里 `a.STATUS=…`），不一定在 Game 上，所以两处都试。
   * 拿到就直接用它的 effectOf / capOf —— 零解析、永远和面板一致（v1.127）。 */
  var ST_MOD = null;
  function statusMod(G) {
    var st = null;
    try { st = G && G.STATUS; } catch (e) { st = null; }
    if (st && typeof st.effectOf === 'function') return st;
    if (ST_MOD && typeof ST_MOD.effectOf === 'function') return ST_MOD;
    var ns = null;
    try {
      var f = window.__PCG_NS_OF__;
      ns = (typeof f === 'function') ? f() : f;
    } catch (e2) { ns = null; }
    try { st = ns && ns.STATUS; } catch (e3) { st = null; }
    if (st && typeof st.effectOf === 'function') { ST_MOD = st; return st; }
    /* 再兜一层：有的构建会把命名空间成员直接挂到 window 上（形状校验过才用，认错也不会出事） */
    try { st = window.STATUS; } catch (e4) { st = null; }
    if (st && typeof st.effectOf === 'function') { ST_MOD = st; return st; }
    return null;
  }

  /* 面板上那个状态成功率的上限：签名招式 / 攻击招式 / 变化招式 三档。
   * v1.127：名单没认出来（SIGOK 为假）时按**最宽的档**算 ——
   * 宁可把一招该禁的留下，也绝不把玩家要留的（炼狱那类）禁掉。 */
  function capOf(D, key, rawPower) {
    if (D.SIG && D.SIG[key]) return D.CAP.signature;
    if (!D.SIGOK) return Math.max(D.CAP.status, D.CAP.signature);
    return rawPower > 0 ? D.CAP.damaging : D.CAP.status;
  }

  /* 返回 { status, chance } —— chance 就是游戏面板上显示的那个百分比。
   * 优先问游戏本人（statusMod），拿不到才退回 bundle 解析出来的表。 */
  function effectOf(D, key, G) {
    var st = statusMod(G);
    if (st) {
      try {
        var r = st.effectOf(String(key));
        if (!r) return null;
        return { status: String(r.status || ''), chance: Number(r.chance) || 0 };
      } catch (e) { /* 退回解析表 */ }
    }
    var raw = D.STATUS[key];
    if (!raw || !raw.length) return null;
    var mv = D.MOVES[key] || {};
    var chance = Math.min(Number(raw[1]) || 0, capOf(D, key, Number(mv.power) || 0));
    return { status: String(raw[0] || ''), chance: chance };
  }

  /* 命中率：复刻游戏 moveAcc()（ACC_CURVE）。有威力的招式只看威力本身，
   * 变化类招式（power ≤ 0）才用招式表里写的 acc。 */
  function accOf(D, power, rawAcc) {
    var c = (D && Array.isArray(D.ACC) && D.ACC.length >= 3) ? D.ACC : ACC_DEFAULT;
    var pw = Number(power) || 0;
    if (!(pw > 0)) return Number(rawAcc) || 0;
    var lo = c[0], hi = c[1], cap = c[2];
    var t = Math.min(1, Math.max(0, (pw - lo) / (hi - lo)));
    return 100 - (100 - cap) * t;
  }

  /* 这只宝可梦自身的属性（用来算本系 1.5）；读不到就当成非本系。
   * 注意：同一属性组内所有人属性都相同，所以本系加成只是同一个倍数，
   * 不会影响「该属性内谁期望最高」的结果 —— 算它只是为了期望值和榜单一致。 */
  function typesOf(G, mon) {
    var out = [];
    try {
      var d = G && G.DEX && mon && G.DEX[mon.id];
      if (d && Array.isArray(d.types)) out = d.types.map(String);
    } catch (e) { out = []; }
    return out;
  }

  /* 伤害期望：有效威力 × 命中% / 100 × 本系 1.5 × 攻击(或特攻)
   * 与 ranks.js / stab.js 的 val 同一口径（那边再乘 100 级系数，比较大小等价）。 */
  function expectOf(D, mv, power, stats, ownTypes) {
    var pw = Number(power) || 0;
    var acc = accOf(D, pw, mv && mv.acc);
    var isPhys = String((mv && mv.cat) || '') === 'phys';
    var stat = Number(isPhys ? (stats && stats.atk) : (stats && stats.spa)) || 0;
    var type = String((mv && mv.type) || '');
    var stab = (ownTypes && ownTypes.indexOf(type) >= 0) ? 1.5 : 1;
    return {
      val: pw * acc / 100 * stab * stat,
      acc: acc, stab: stab, stat: stat, phys: isPhys
    };
  }

  /* 面板上真正会显示的那一批：learnAllOf + 去掉未到学习等级 / 黑名单 / 无威力又没效果 */
  function usableMoves(G, mon, D, stats) {
    var list = [], seen = {}, rows = [];
    var st = stats;
    if (!st) { try { st = G.statsOf(mon); } catch (e) { st = null; } }
    var own = typesOf(G, mon);
    try { rows = G.learnAllOf(mon) || []; } catch (e) { rows = []; }
    var level = Number(mon && mon.level) || 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i] || [];
      var lvl = Number(r[0]) || 0;
      var key = String(r[1] || '');
      var from = r[2];
      if (!key || seen[key]) continue;
      var mv = D.MOVES[key];
      if (!mv) continue;
      seen[key] = 1;
      var sort = lvl;
      if (lvl === 0) {
        /* 进化才学会的招：学习等级按进化前那一档算（和游戏面板同一套口径） */
        var prev = null;
        try { prev = G.PREVO && G.PREVO[from]; } catch (e2) { prev = null; }
        sort = Number(prev && prev.level) || 0;
      }
      if (sort > level) continue;
      if (D.BLACKLIST[key]) continue;
      var power = powerOf(G, key, mon);
      var fx = effectOf(D, key, G);
      if (power <= 0 && !fx) continue;
      var ex = expectOf(D, mv, power, st, own);
      list.push({
        key: key, type: String(mv.type || ''), cat: String(mv.cat || ''),
        power: power, fx: fx, val: ex.val, acc: ex.acc, stat: ex.stat
      });
    }
    return list;
  }

  function better(a, b) {
    /* a 是当前擂主，b 是挑战者：伤害期望 → 有效威力 → 状态成功率，平手保留先到的 */
    if (!a) return b;
    if (!b) return a;
    if (Math.abs(b.val - a.val) > 1e-9) return b.val > a.val ? b : a;
    if (b.power !== a.power) return b.power > a.power ? b : a;
    var af = a.fx ? a.fx.chance : -1, bf = b.fx ? b.fx.chance : -1;
    return bf > af ? b : a;
  }

  /* 核心：算出这只该保留哪些、该禁哪些。纯函数，方便离线跑测试。 */
  function planFor(G, mon, D, opt) {
    opt = opt || {};
    var res = { ok: false, keep: [], ban: [], pref: 'phys', total: 0, nStatus: 0, nFx: 0, nBest: 0, picks: [] };
    if (!G || !mon || !D || !D.MOVES) return res;
    var stats = null;
    try { stats = G.statsOf(mon); } catch (e) { stats = null; }
    if (!stats) return res;
    var atk = Number(stats.atk) || 0, spa = Number(stats.spa) || 0;
    /* pref 只是「这只更偏物理还是特殊」的信息字段，v1.123 起不再参与保留决策 */
    res.pref = atk >= spa ? 'phys' : 'spec';
    var list = usableMoves(G, mon, D, stats);
    res.total = list.length;
    if (!list.length) return res;

    var keep = {}, bests = {}, i, m, t;
    function passFx(chance) {
      /* 门槛固定 ≥ 50%：正好 50% 的也算过线保留 */
      return chance >= 50;
    }
    for (i = 0; i < list.length; i++) {
      m = list[i];
      if (m.power <= 0) {                       // ② 变化类：一律留
        keep[m.key] = 1;
        res.nStatus++;
        continue;
      }
      if (m.fx && passFx(m.fx.chance)) {        // ③ 攻击招式但状态成功率过线：留
        keep[m.key] = 1;
        res.nFx++;
      }
      t = m.type || '?';
      /* ① 每个属性只留伤害期望最高的那一招（同一属性内不再分物理 / 特殊） */
      bests[t] = better(bests[t], m);
    }
    for (t in bests) {
      if (!Object.prototype.hasOwnProperty.call(bests, t)) continue;
      var win = bests[t];
      if (win && !keep[win.key]) {
        keep[win.key] = 1;
        res.nBest++;
      }
      if (win) {
        res.picks.push({
          type: t, key: win.key, val: win.val, power: win.power,
          acc: win.acc, cat: win.cat, stat: win.stat
        });
      }
    }

    var ban = [], keptDamage = 0;
    for (i = 0; i < list.length; i++) {
      m = list[i];
      if (m.power <= 0) { keptDamage++; continue; }
      if (keep[m.key]) { keptDamage++; continue; }
      ban.push(m.key);
    }
    /* 保险：一招能打的都不剩就交给游戏自己忽略（这里干脆不动这只） */
    if (!keptDamage) ban = [];
    res.keep = Object.keys(keep);
    res.ban = ban;
    res.ok = true;
    return res;
  }

  /* ---------------- 应用到全部宝可梦 ---------------- */
  function ownedMons(G) {
    var out = [];
    try {
      var S = G.S;
      if (S && Array.isArray(S.mons)) out = S.mons.slice();
    } catch (e) { out = []; }
    return out;
  }

  function sameList(a, b) {
    var x = Array.isArray(a) ? a.slice().sort() : [];
    var y = Array.isArray(b) ? b.slice().sort() : [];
    if (x.length !== y.length) return false;
    for (var i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }

  function applyAll(D, opt) {
    var G = gameOf();
    if (!G) return { ok: false, text: '没连上游戏内部接口：刷新一次游戏页再点（扩展重载后旧页面要刷新）' };
    if (!D || !D.MOVES || !Object.keys(D.MOVES).length) {
      return { ok: false, text: '没读到游戏的招式表：刷新一次游戏页再点' };
    }
    var mons = ownedMons(G);
    if (!mons.length) return { ok: false, text: '没读到存档里的宝可梦列表' };
    var changed = 0, banned = 0, skipped = 0, failed = 0, held = false;
    if (typeof G.holdSave === 'function') {
      try { G.holdSave(true); held = true; } catch (e) { held = false; }
    }
    try {
      for (var i = 0; i < mons.length; i++) {
        var mon = mons[i];
        if (!mon || !mon.uid) continue;
        var plan = null;
        try { plan = planFor(G, mon, D, opt); } catch (e2) { plan = null; }
        if (!plan || !plan.ok) { skipped++; continue; }
        try {
          if (sameList(mon.ban, plan.ban)) continue;      // 已经是这个状态，不重复写
          if (plan.ban.length) mon.ban = plan.ban.slice();
          else delete mon.ban;
          changed++;
          banned += plan.ban.length;
        } catch (e3) { failed++; }
      }
    } finally {
      /* v1.124：放开 holdSave 与 save 解耦 —— 以前 save() 被包在 if (held) 里，
       * 万一这版游戏没有 holdSave（或它抛错），内存改了却一次都不落盘，刷新就回退。 */
      if (held) { try { G.holdSave(false); } catch (e4) { /* ignore */ } }
      if (changed && typeof G.save === 'function') {
        try { G.save(); } catch (e5) { /* ignore */ }
      }
    }
    var st = countStatus(G);
    return {
      ok: true, changed: changed, banned: banned, skipped: skipped, failed: failed,
      total: st.total, mons: st.mons, bans: st.bans,
      text: (changed
        ? ('已处理 ' + changed + ' 只宝可梦' + (banned ? '，新禁用 ' + banned + ' 个招式' : ''))
        : '都已经是目标状态，没有需要改动的宝可梦') +
        (skipped ? '；' + skipped + ' 只读不到数据已跳过' : '') +
        (failed ? '；' + failed + ' 只写入失败' : '') +
        '（现在共 ' + st.mons + ' / ' + st.total + ' 只带着禁用招式）'
    };
  }

  function clearAll() {
    var G = gameOf();
    if (!G) return { ok: false, text: '没连上游戏内部接口：刷新一次游戏页再点' };
    var mons = ownedMons(G);
    if (!mons.length) return { ok: false, text: '没读到存档里的宝可梦列表' };
    var changed = 0, held = false;
    if (typeof G.holdSave === 'function') {
      try { G.holdSave(true); held = true; } catch (e) { held = false; }
    }
    try {
      for (var i = 0; i < mons.length; i++) {
        var mon = mons[i];
        if (!mon || !mon.ban) continue;
        try { delete mon.ban; changed++; } catch (e2) { /* ignore */ }
      }
    } finally {
      /* v1.124：同上，save 不再依赖 holdSave 是否可用 */
      if (held) { try { G.holdSave(false); } catch (e3) { /* ignore */ } }
      if (changed && typeof G.save === 'function') { try { G.save(); } catch (e4) { /* ignore */ } }
    }
    return { ok: true, changed: changed, text: changed ? ('已恢复 ' + changed + ' 只宝可梦的全部招式') : '本来就没有被禁用的招式' };
  }

  function countStatus(G) {
    var mons = ownedMons(G), withBan = 0, bans = 0, i;
    for (i = 0; i < mons.length; i++) {
      var b = mons[i] && mons[i].ban;
      if (Array.isArray(b) && b.length) { withBan++; bans += b.length; }
    }
    return { total: mons.length, mons: withBan, bans: bans };
  }

  /* ---------------- 指令 / 回执 ---------------- */
  function reply(res) {
    var payload = '';
    try { payload = JSON.stringify(res); } catch (e) { return; }
    try { document.dispatchEvent(new CustomEvent('pcg-moveban-result', { detail: payload })); } catch (e2) { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('pcg-moveban-result', { detail: payload })); } catch (e3) { /* ignore */ }
  }

  window.addEventListener('pcg-cmd', function (ev) {
    var cmd = '';
    try { cmd = String((ev && ev.detail) || ''); } catch (e) { return; }
    if (cmd.indexOf('moveban:') !== 0) return;
    var req = {};
    try { req = JSON.parse(cmd.slice('moveban:'.length) || '{}') || {}; } catch (e2) { req = {}; }
    var rid = String(req.rid || '');
    var mode = String(req.mode || 'status');
    var opt = {};

    function done(res) {
      res = res || { ok: false, text: '未知错误' };
      res.rid = rid;
      res.mode = mode;
      LAST = { mode: mode, at: Date.now(), ok: !!res.ok, changed: res.changed || 0, banned: res.banned || 0 };
      reply(res);
    }

    if (mode === 'clear') { done(clearAll()); return; }
    if (mode === 'status') {
      var G0 = gameOf();
      if (!G0) { done({ ok: false, text: '没连上游戏内部接口：刷新一次游戏页再点' }); return; }
      var st0 = countStatus(G0);
      done({
        ok: true, total: st0.total, mons: st0.mons, bans: st0.bans,
        text: st0.total
          ? ('共 ' + st0.total + ' 只宝可梦，' + (st0.mons
            ? ('已禁用 ' + st0.mons + ' 只 · 一共禁了 ' + st0.bans + ' 个招式')
            : '目前没有禁用任何招式'))
          : '没读到存档里的宝可梦列表'
      });
      return;
    }
    loadData().then(function (D) {
      done(applyAll(D, opt));
    }).catch(function (e3) {
      done({ ok: false, text: '读招式表失败：' + String((e3 && e3.message) || e3) });
    });
  });

  /* 控制台自查入口 */
  try {
    Object.defineProperty(window, '__PCG_MOVE_BAN_STATE__', {
      configurable: true,
      get: function () {
        return {
          game: !!gameOf(), data: !!(DATA && DATA.MOVES), moves: DATA ? Object.keys(DATA.MOVES).length : 0,
          last: LAST, bundle: bundleUrl()
        };
      }
    });
  } catch (e) { /* ignore */ }

  /* 离线校验用（不参与线上逻辑） */
  window.PCG_MOVE_BAN = {
    _test: {
      parseData: parseData, parseLiteral: parseLiteral, toJson: toJson, grabRaw: grabRaw,
      sigSetNear: sigSetNear, statusMod: statusMod,
      planFor: planFor, usableMoves: usableMoves, effectOf: effectOf, capOf: capOf,
      accOf: accOf, expectOf: expectOf, typesOf: typesOf,
      better: better, sameList: sameList, countStatus: countStatus,
      applyAll: applyAll, clearAll: clearAll,
      setGame: function (g) { TEST_GAME = g || null; ST_MOD = null; },
      setData: function (d) { DATA = d || null; },
      resetStatusMod: function () { ST_MOD = null; }
    }
  };
})();
