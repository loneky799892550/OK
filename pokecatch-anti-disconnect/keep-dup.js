/* Poke'Catch 防掉线助手 —— 一键「保留重复」+ 游戏命名空间桥（MAIN world / document_start）
 *
 * 线上游戏把「Garder les doublons / 保留重复」做成宝可梦详情卡上的开关，
 * 状态是 G.S.keepDup[家族根图鉴号]。游戏导出的 Game 里有：
 *   keepOn(id) / setKeep(id, on) / candyFamily(id) / DEX / PREVO /
 *   S(getter) / holdSave(bool) / save()
 * 本模块只调用游戏自己的这些接口：插件不读 localStorage、不碰
 * gachamon-save-v1、不写任何存档字段。批量操作时先 holdSave(true)，
 * 把 setKeep 内部的一次次保存合并掉，最后只让游戏自己 save() 一次，
 * 效果和在每张详情卡上逐个点「保留重复」完全一样。
 *
 * 难点：Game 挂在游戏内部的命名空间 Proxy（t.Game）上，没有暴露到 window。
 * 这里在 document_start 临时包一层 window.Proxy，只捕获那一个命名空间实例，
 * 捕获到立刻还原；没捕获到也会在页面 load 或 30 秒后还原，不长期占用全局构造函数。
 * 游戏自己的原生函数检查只覆盖 Date / performance / setTimeout / rAF，
 * 这层包装不改变任何调用结果。
 *
 * 命令（隔离世界 → 页面）：  pcg-cmd = keepdup:on:<rid> / off:<rid> / status:<rid>
 * 回执（页面 → 隔离世界）：  document 上的 pcg-keepdup-result，detail 是 JSON 字符串
 *
 * 第八十六批：同乡的「同家族跳转」也要调游戏自己的接口 —— 仓库 / 队伍那张详情卡
 * 换一只看，走的是 UI.monDetail(uid)，同样只挂在内部命名空间上。这里把已经抓到的
 * 命名空间拿来当小桥：
 *   命令：pcg-cmd = monready:            （问一句桥通不通）
 *         pcg-cmd = monopen:<uid>        （调 UI.monDetail(uid)）
 *   回执：document / window 上的 pcg-monopen-result，detail 是 JSON 字符串
 *         { kind: 'ready' | 'monopen', ok, uid, text }
 * 桥只调游戏自己的函数，不读不写存档。
 *
 */
(function () {
  'use strict';

  if (window.__PCG_KEEP_DUP__) return;
  window.__PCG_KEEP_DUP__ = true;

  var NATIVE_PROXY = window.Proxy;
  var ns = null;
  var hooked = false;
  var gameCache = null;
  var SCANNING = false;    // gameOf() 兜底扫描的重入锁（见下方注释）
  var last = { kind: '', at: 0, ok: false, total: 0, on: 0, changed: 0 };

  function isNamespaceHandler(h) {
    return !!(h && typeof h.get === 'function' && typeof h.set === 'function' &&
      typeof h.has === 'function' && typeof h.deleteProperty === 'function');
  }

  function restoreProxy() {
    if (!hooked) return;
    hooked = false;
    try { window.Proxy = NATIVE_PROXY; } catch (e) { /* ignore */ }
  }

  /* 只为了拿到游戏内部那个命名空间 Proxy，不改它的行为 */
  if (typeof NATIVE_PROXY === 'function') {
    function CaptureProxy(target, handler) {
      var p = new NATIVE_PROXY(target, handler);
      if (!ns && isNamespaceHandler(handler)) {
        ns = p;
        restoreProxy();          // 抓到就立刻还原，窗口期只有一次构造
      }
      return p;
    }
    CaptureProxy.prototype = NATIVE_PROXY.prototype;
    try { CaptureProxy.revocable = NATIVE_PROXY.revocable; } catch (e) { /* ignore */ }
    // 有些脚本会用 Proxy.toString() 判断是否原生，这里保持和原生一致，
    // 避免临时捕获窗口期被游戏自己的完整性检查误判。
    try {
      CaptureProxy.toString = function () { return NATIVE_PROXY.toString(); };
    } catch (e5) { /* ignore */ }
    try {
      window.Proxy = CaptureProxy;
      hooked = true;
      /* v1.76：绝不能在 load 时还原 —— 游戏 app.js 走 boot.js 的 Promise 链
       * （CSS onload → DOMContentLoaded → ServiceWorker 就绪）异步注入，
       * new Proxy 发生在 load 之后。旧版在 load 还原后 ns 永久抓不到，
       * 天气 / 时段 / 季节快照全废。改为：抓到即还原（上面 CaptureProxy 内），
       * 否则最长挂 90 秒兜底还原，覆盖慢网 / 慢 SW 的晚加载。 */
      try { setTimeout(restoreProxy, 90000); } catch (e2) { /* ignore */ }
    } catch (e) { /* 环境不允许就走下面的 window 扫描兜底 */ }
  }

  function isGame(o) {
    return !!(o && typeof o === 'object' &&
      typeof o.setKeep === 'function' && typeof o.keepOn === 'function' &&
      typeof o.candyFamily === 'function' && typeof o.save === 'function');
  }

  /* v1.162：从游戏命名空间 / window 取内部模块（pen 桥的 penGame / penCfgConst /
   * penDoOp 都靠它拿 Game / CONFIG / App）。v1.159 删天气区块时把定义一起删掉了，
   * 导致 pen:info 处理器一跑就 ReferenceError、托管整卡超时 —— 这里补回。
   * 顺序：先命名空间（ns 是 CaptureProxy 抓到的游戏内部模块表），再 window。 */
  function nsGet(name) {
    var v = null;
    try { v = ns ? ns[name] : null; } catch (e) { v = null; }
    if (v) return v;
    try { return window[name] || null; } catch (e2) { return null; }
  }

  function gameOf() {
    if (gameCache && isGame(gameCache)) return gameCache;
    var i, v;
    try { if (isGame(window.Game)) { gameCache = window.Game; return gameCache; } }
    catch (e) { /* ignore */ }
    if (ns) {
      try { if (isGame(ns.Game)) { gameCache = ns.Game; return gameCache; } }
      catch (e2) { /* ignore */ }
    }
    // 兜底：某些构建会把命名空间直接挂到 window 上，浅扫一层自有属性。
    // v1.96：加个重入锁 —— __PCG_KEEP_DUP_STATE__ 的 getter 也会调 gameOf()，
    // 一旦 window.Game / ns 都拿不到，扫描会顺着那个 getter 无限递归。
    try {
      if (SCANNING) return null;
      SCANNING = true;
      try {
        var keys = Object.getOwnPropertyNames(window);
        for (i = 0; i < keys.length; i++) {
          if (keys[i].indexOf('__PCG') === 0) continue;
          try { v = window[keys[i]]; } catch (e3) { continue; }
          if (isGame(v)) { gameCache = v; return gameCache; }
        }
      } finally {
        SCANNING = false;
      }
    } catch (e4) { /* ignore */ }
    return null;
  }

  /* 所有家族 = 图鉴里每个图鉴号映射到它进化链的根，再去重。
     这样没抓到过的宝可梦所属家族也会算进去，和游戏 keepDup 的键一致。 */
  function familyIds(G) {
    var out = [], seen = {}, keys = [], i;
    try { keys = Object.keys(G.DEX || {}); } catch (e) { return out; }
    for (i = 0; i < keys.length; i++) {
      var id = Number(keys[i]);
      if (!isFinite(id) || id <= 0) continue;
      var root = 0;
      try { root = Number(G.candyFamily(id)) || 0; } catch (e2) { continue; }
      if (!root || seen[root]) continue;
      seen[root] = 1;
      out.push(root);
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function statusOf(G) {
    var ids = familyIds(G), on = 0, i;
    if (!ids.length) return { ok: false, text: '没读到游戏的宝可梦家族表' };
    for (i = 0; i < ids.length; i++) {
      try { if (G.keepOn(ids[i])) on++; } catch (e) { /* ignore */ }
    }
    return {
      ok: true, total: ids.length, on: on, off: ids.length - on,
      text: '共 ' + ids.length + ' 个家族，已开启 ' + on + ' 个、关闭 ' + (ids.length - on) + ' 个'
    };
  }

  function applyAll(G, want) {
    var ids = familyIds(G);
    if (!ids.length) return { ok: false, text: '没读到游戏的宝可梦家族表' };
    var changed = 0, failed = 0, held = false, i;
    // setKeep 内部会调 save()：先让游戏暂停保存，几百个家族就不会写几百次盘
    if (typeof G.holdSave === 'function') {
      try { G.holdSave(true); held = true; } catch (e) { held = false; }
    }
    try {
      for (i = 0; i < ids.length; i++) {
        try {
          if (!!G.keepOn(ids[i]) === !!want) continue;   // 已经符合的不重复点
          G.setKeep(ids[i], !!want);                      // 游戏自己的开关
          changed++;
        } catch (e2) { failed++; }
      }
    } finally {
      if (held) {
        try { G.holdSave(false); } catch (e3) { /* ignore */ }
        // 只让游戏自己保存一次；插件从头到尾没有碰过 localStorage
        if (changed && typeof G.save === 'function') {
          try { G.save(); } catch (e4) { /* ignore */ }
        }
      }
    }
    var st = statusOf(G);
    return {
      ok: true, changed: changed, failed: failed,
      total: st.total, on: st.on, off: st.off,
      text: (want ? '已开启 ' : '已关闭 ') + changed + ' 个家族' +
            (failed ? '（' + failed + ' 个失败）' : '') +
            '；现在共 ' + st.total + ' 个家族，开着 ' + st.on + ' 个'
    };
  }

  function reply(res) {
    var payload = '';
    try { payload = JSON.stringify(res); } catch (e) { return; }
    // 两个目标都派发：不同 Chrome 版本的跨 world 事件通道略有差异。
    // 隔离世界用 rid 去重，收到两次也只会处理一次。
    try {
      document.dispatchEvent(new CustomEvent('pcg-keepdup-result', { detail: payload }));
    } catch (e2) { /* ignore */ }
    try {
      window.dispatchEvent(new CustomEvent('pcg-keepdup-result', { detail: payload }));
    } catch (e3) { /* ignore */ }
  }

  window.addEventListener('pcg-cmd', function (ev) {
    var cmd = '';
    try { cmd = String((ev && ev.detail) || ''); } catch (e) { return; }
    if (cmd.indexOf('keepdup:') !== 0) return;
    var parts = cmd.split(':');
    var kind = parts[1] || 'status';
    var rid = parts[2] || '';
    var G = gameOf();
    var res;
    if (!G) {
      res = { ok: false, text: '没连上游戏内部接口：刷新一次游戏页再点（扩展重载后旧页面要刷新）' };
    } else if (kind === 'status') {
      res = statusOf(G);
    } else if (kind === 'on' || kind === 'off') {
      res = applyAll(G, kind === 'on');
    } else {
      res = { ok: false, text: '未知指令' };
    }
    res.rid = rid;
    res.kind = kind;
    res.source = ns ? 'namespace' : (window.Game ? 'window.Game' : 'window.scan');
    last = {
      kind: kind, at: Date.now(), ok: !!res.ok,
      total: res.total || 0, on: res.on || 0, changed: res.changed || 0
    };
    reply(res);
  });

  // 控制台自查入口
  try {
    Object.defineProperty(window, '__PCG_KEEP_DUP_STATE__', {
      configurable: true,
      get: function () {
        return {
          captured: !!ns, hooked: hooked, game: !!gameOf(),
          families: gameOf() ? familyIds(gameOf()).length : 0, last: last,
          monUi: !!monUI(),
          /* v1.159：天气 / 季节已改为本地按需计算，不再有游戏页小桥 */
          wx: 'compute', day: 'clock' 
        };
      }
    });
  } catch (e) { /* ignore */ }

  /* v1.96：把「游戏内部接口访问器」让给同世界的其它模块共用 —— 招式禁用（move-ban.js）
   * 要读 Game.learnAllOf / statsOf / movePower / PREVO，没必要再包一次 window.Proxy。 */
  try { window.__PCG_GAME_OF__ = gameOf; } catch (e) { /* ignore */ }
  try {
    Object.defineProperty(window, '__PCG_NS_OF__', {
      configurable: true,
      get: function () { return ns; }
    });
  } catch (e2) { /* ignore */ }

  /* ---------------- 第八十六批：详情卡换卡（同家族跳转用） ----------------
   * 游戏「从仓库 / 队伍点开某一只」就是 UI.monDetail(uid)；UI 只挂在内部命名空间上。
   * 这里只用已经抓到的那个命名空间调它，不碰存档、不改游戏状态。 */
  function monUI() {
    var UI = null;
    try { UI = ns ? ns.UI : null; } catch (e) { UI = null; }
    if (!UI) {
      try { UI = window.UI || null; } catch (e2) { UI = null; }
    }
    try {
      return (UI && typeof UI.monDetail === 'function') ? UI : null;
    } catch (e3) { return null; }
  }

  function monReply(res) {
    var payload = '';
    try { payload = JSON.stringify(res); } catch (e) { return; }
    try {
      document.dispatchEvent(new CustomEvent('pcg-monopen-result', { detail: payload }));
    } catch (e2) { /* ignore */ }
    try {
      window.dispatchEvent(new CustomEvent('pcg-monopen-result', { detail: payload }));
    } catch (e3) { /* ignore */ }
  }

  window.addEventListener('pcg-cmd', function (ev) {
    var cmd = '';
    try { cmd = String((ev && ev.detail) || ''); } catch (e) { return; }
    var isReady = cmd.indexOf('monready:') === 0;
    if (!isReady && cmd.indexOf('monopen:') !== 0) return;
    var UI = monUI();
    if (isReady) {
      monReply({
        kind: 'ready', ok: !!UI,
        text: UI ? 'ok' : '没连上游戏内部接口'
      });
      return;
    }
    var uid = cmd.slice('monopen:'.length);
    if (!uid) { monReply({ kind: 'monopen', ok: false, uid: '', text: '没给 uid' }); return; }
    if (!UI) {
      monReply({ kind: 'monopen', ok: false, uid: uid, text: '没连上游戏内部接口：刷新一次游戏页再点' });
      return;
    }
    try {
      UI.monDetail(uid);
      monReply({ kind: 'monopen', ok: true, uid: uid, text: '已打开' });
    } catch (e4) {
      monReply({ kind: 'monopen', ok: false, uid: uid, text: '打开失败：' + String((e4 && e4.message) || e4) });
    }
  });

  /* v1.47：一键进化确认弹窗——给每只待进化宝可梦配立绘缩略图。
   * 用游戏自己的 game.sideMons().filter(game.levelEvolution) 拿到「这一批到底进化哪几只」，
   * 与游戏弹窗里的 N 完全一致（不自己拿存档猜，避免 los filtros / 道具进化 / 时段进化
   * 造成的偏差）。只返回 uid/id/shiny/level，立绘 URL 由隔离世界按 assets/pokemon 拼。 */
  function evoReply(res) {
    var payload = '';
    try { payload = JSON.stringify(res); } catch (e) { return; }
    try { document.dispatchEvent(new CustomEvent('pcg-evo-result', { detail: payload })); }
    catch (e2) { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('pcg-evo-result', { detail: payload })); }
    catch (e3) { /* ignore */ }
  }
  window.addEventListener('pcg-cmd', function (ev) {
    var cmd = '';
    try { cmd = String((ev && ev.detail) || ''); } catch (e) { return; }
    if (cmd.indexOf('evoinfo:') !== 0) return;
    var G = gameOf();
    if (!G || typeof G.sideMons !== 'function' || typeof G.levelEvolution !== 'function') {
      evoReply({ ok: false, at: Date.now(), mons: [], text: '没连上游戏内部接口' });
      return;
    }
    var mons = [], list = [];
    try { mons = G.sideMons() || []; } catch (e4) { mons = []; }
    for (var i = 0; i < mons.length && i < 500; i++) {
      var m = mons[i];
      if (!m || !m.uid) continue;
      var can = null;
      try { can = G.levelEvolution(m); } catch (e5) { can = null; }
      if (!can) continue;                       // 只收「等级可进化」的，和 evo-all 的 U() 一致
      list.push({ uid: String(m.uid), id: Number(m.id) || 0,
        shiny: !!m.shiny, level: Number(m.level) || 0,
        to: Number(can.to) || 0 });
    }
    evoReply({ ok: true, at: Date.now(), mons: list });
  });
  /* ---------------- v1.116：培育屋托管（我的循环）小桥 ----------------
   * 玩家要的是「按我给的名单自动换人、自动催蛋、自动收蛋」，参考版是**点游戏界面**
   * 实现的（切到培育屋页 → 点 PC 格子 → 点亲代格子 → 点果子），既慢又要一直占着
   * 页面，还会和插件里已有的六个自动化抢切页。
   * 线上包里的引擎把这件事做成了纯存档操作（Screens.pension 里点格子最终调的就是
   * 这几个函数），所以这里直接借过来用，一步到位、不切页、不点任何按钮：
   *   Game.pension()        → { mons:[{mon,candy}], eggs:[…], egg, eggGoal, bx, open }
   *   Game.penOpen('slots'|'eggs')      → 现在真正可用的位置数
   *   Game.toPension(uid, at)           → 放进培育屋（at = 插到第几位）
   *   Game.fromPension(uid)             → 领回仓库
   *   Game.swapPension(uid, outUid)     → 用 PC 里这只换掉在里面的那只
   *   Game.reorderPension(uid, at)      → 只调整培育屋里的先后顺序
   *   Game.hatchEgg(uid)                → 收蛋（返回新的宝可梦，弹窗由页面自己决定要不要开）
   *   Game.usePensionBerry(key)         → 吃一颗果子推进产蛋进度
   *   Game.feedDittoBerry()             → 喂靛莓果（下一颗蛋的闪光率 ×2）
   * 它们都只改存档，和玩家自己在培育屋页点一模一样；插件不写任何存档字段。
   *
   * 命令（隔离世界 → 页面）：pcg-cmd = pen:info:<rid>
   *                          pcg-cmd = pen:op:<rid>:<JSON>
   * 回执（页面 → 隔离世界）：document / window 上的 pcg-pen-result
   *                          detail = JSON 字符串 { kind:'info'|'op', rid, ok, … } */
  function penGame() {
    var cands = [nsGet('Game'), (function () { try { return window.Game || null; } catch (e) { return null; } })()];
    for (var i = 0; i < cands.length; i++) {
      var g = cands[i];
      if (!g) continue;
      try {
        if (typeof g.pension === 'function' && typeof g.toPension === 'function' &&
            typeof g.fromPension === 'function') return g;
      } catch (e2) { /* ignore */ }
    }
    return null;
  }

  function penCfgConst() {
    var c = null;
    try { c = nsGet('CONFIG'); } catch (e) { c = null; }
    return (c && c.PENSION) || {};
  }

  function penReply(res) {
    var payload = '';
    try { payload = JSON.stringify(res); } catch (e) { return; }
    try { document.dispatchEvent(new CustomEvent('pcg-pen-result', { detail: payload })); }
    catch (e2) { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('pcg-pen-result', { detail: payload })); }
    catch (e3) { /* ignore */ }
  }

  function penMon(G, m, extra) {
    if (!m || m.uid == null) return null;
    var lays = false, noEgg = false, goal = 0;
    try { lays = !!G.canLay(m); } catch (e) { lays = false; }
    try { noEgg = !!G.noEgg(m); } catch (e2) { noEgg = !!m.noEgg; }
    try { goal = Number(G.pensionCandyGoal(m)) || 0; } catch (e3) { goal = 0; }
    var out = {
      uid: String(m.uid), id: Number(m.id) || 0, level: Number(m.level) || 0,
      shiny: !!m.shiny, rank: Number(m.rank) || 0,
      lays: lays, noEgg: noEgg, candyGoal: goal, fav: !!m.fav
    };
    if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) out[k] = extra[k];
    return out;
  }

  function penSnapshot(G) {
    var SW = penCfgConst();
    var pen = {}, mons = [], eggsArr = [];
    try { pen = G.pension() || {}; } catch (e) { pen = {}; }
    mons = Array.isArray(pen.mons) ? pen.mons : [];
    eggsArr = Array.isArray(pen.eggs) ? pen.eggs : [];
    var slots = 1, incub = 1;
    try { slots = Math.max(1, Number(G.penOpen('slots')) || 1); } catch (e2) { slots = 1; }
    try { incub = Math.max(1, Number(G.penOpen('eggs')) || 1); } catch (e3) { incub = 1; }
    var now = Date.now(), i;
    var residents = [];
    for (i = 0; i < mons.length; i++) {
      var p = mons[i] || {};
      var r = penMon(G, p.mon || {}, { slot: i, candy: Number(p.candy) || 0 });
      if (r) residents.push(r);
    }
    var eggs = [];
    for (i = 0; i < eggsArr.length; i++) {
      var e = eggsArr[i] || {};
      var ready = false;
      try { ready = !!G.eggReady(e); } catch (e4) { ready = now >= (Number(e.hatchAt) || 0); }
      eggs.push({
        uid: e.uid == null ? '' : String(e.uid), id: Number(e.id) || 0,
        ready: ready, left: Math.max(0, (Number(e.hatchAt) || 0) - now),
        laidAt: Number(e.laidAt) || 0, hatchAt: Number(e.hatchAt) || 0
      });
    }
    var team = [], pc = [], tset = {}, teamList = [];
    try { team = G.teamMons() || []; } catch (e5) { team = []; }
    for (i = 0; i < team.length; i++) {
      var tm = penMon(G, team[i], { team: true });
      if (tm) { tset[tm.uid] = 1; teamList.push(tm); }
    }
    var penSet = {};
    for (i = 0; i < residents.length; i++) penSet[residents[i].uid] = 1;
    try { pc = G.pcMons() || []; } catch (e6) { pc = []; }
    var pool = [], m;
    for (i = 0; i < pc.length; i++) {
      m = pc[i];
      if (!m || m.uid == null) continue;
      var br = penMon(G, m, { inPen: !!penSet[String(m.uid)], team: !!tset[String(m.uid)] });
      if (br) pool.push(br);
    }
    /* 培育屋里的那几只也要在候选池里（列表里得显示名字/等级，也能拿来当亲代） */
    for (i = 0; i < residents.length; i++) {
      var rr = residents[i];
      if (!pool.some(function (x) { return x.uid === rr.uid; })) {
        var copy = {};
        for (var kk in rr) if (rr.hasOwnProperty(kk)) copy[kk] = rr[kk];
        copy.inPen = true; copy.team = false;
        pool.push(copy);
      }
    }
    /* 队伍里的也带上（标 team:true），好在名单里显示「在队伍里」而不是「读不到」;
     * 真要放培育屋时游戏本来就不让，决策层会跳过它们 */
    for (i = 0; i < teamList.length; i++) {
      var t2 = teamList[i];
      if (!pool.some(function (x) { return x.uid === t2.uid; })) pool.push(t2);
    }
    var berryKeys = ['berry-oran', 'berry-pecha', 'berry-sitrus'];
    var items = {};
    for (i = 0; i < berryKeys.length; i++) {
      var k2 = berryKeys[i], n = 0;
      try { n = Number(G.itemCount(k2)) || 0; } catch (e7) { n = 0; }
      items[k2] = n;
    }
    var myrteKey = SW && SW.SHINY_BERRY ? String(SW.SHINY_BERRY) : 'belue-berry';
    var myrteN = 0;
    try { myrteN = Number(G.itemCount(myrteKey)) || 0; } catch (e8) { myrteN = 0; }
    items[myrteKey] = myrteN;
    return {
      ok: true, at: now,
      pen: {
        open: { slots: slots, eggs: incub },
        slotsTotal: Number(SW.SLOTS) || 4,
        incubTotal: Number(SW.INCUBATOR) || 4,
        eggMin: Number(SW.EGG_MIN) || 240,
        hatchMin: Number(SW.HATCH_MIN) || 240,
        used: residents.length, incubators: eggs.length,
        ditto: residents.some(function (x) { return x.id === (Number(G.DITTO) || 132); }),
        goal: Number(pen.eggGoal) || 0, prog: Number(pen.egg) || 0,
        bx: !!pen.bx,
        shinyBerry: myrteKey,
        residents: residents, eggs: eggs
      },
      pool: pool, items: items,
      flags: {
        unlocked: (function () { try { return !!G.pensionUnlocked(); } catch (e9) { return true; } })(),
        dittoInPc: pool.some(function (x) { return x.id === (Number(G.DITTO) || 132) && !x.inPen; }),
        hasDitto: pool.some(function (x) { return x.id === (Number(G.DITTO) || 132); }),
        room: (function () { try { return !!G.hasRoom(); } catch (e10) { return true; } })()
      }
    };
  }

  function penDoOp(G, o) {
    var op = String((o && o.op) || '');
    var r = null;
    var uid = o && o.uid != null ? String(o.uid) : '';
    if (op === 'put') r = G.toPension(uid, (typeof o.at === 'number' && isFinite(o.at) && o.at >= 0) ? o.at : 1e9);
    else if (op === 'out') r = G.fromPension(uid);
    else if (op === 'swap') r = G.swapPension(uid, String(o.out || ''));
    else if (op === 'reorder') r = G.reorderPension(uid, Number(o.at) || 0) || { ok: true };
    else if (op === 'hatch') r = G.hatchEgg(uid);
    else if (op === 'berry') r = G.usePensionBerry(String(o.key || ''));
    else if (op === 'myrte') r = G.feedDittoBerry() ? { ok: true } : { error: 'nocond' };
    else return { ok: false, text: '未知操作：' + op };
    if (r == null) return { ok: false, op: op, uid: uid, text: op === 'berry' ? '果子没吃成（条件不满足）' : '游戏没有返回结果' };
    if (r.error) return { ok: false, op: op, uid: uid, text: String(r.error) };
    /* 让游戏自己重画一次界面 / 刷新存档引用（不重画也不影响存档，只是面板数字晚一拍） */
    try {
      var APP = nsGet('App');
      if (APP && typeof APP.refresh === 'function') APP.refresh();
    } catch (eR) { /* ignore */ }
    var out = { ok: true, op: op, uid: uid };
    if (r.mon) out.mon = { uid: r.mon.uid == null ? '' : String(r.mon.uid), id: Number(r.mon.id) || 0, shiny: !!r.mon.shiny };
    if (r.out) out.out = { uid: r.out.uid == null ? '' : String(r.out.uid), id: Number(r.out.id) || 0 };
    if (r.isNew) out.isNew = true;
    if (r.gained != null) out.gained = Number(r.gained) || 0;
    if (r.eggs && r.eggs.length) out.eggs = r.eggs.map(function (e) { return { uid: e.uid == null ? '' : String(e.uid), id: Number(e.id) || 0 }; });
    if (r.dup) out.dup = true;
    return out;
  }

  window.addEventListener('pcg-cmd', function (ev) {
    var cmd = '';
    try { cmd = String((ev && ev.detail) || ''); } catch (e) { return; }
    if (cmd.indexOf('pen:') !== 0) return;
    var body = cmd.slice(4);                     // info:<rid> / op:<rid>:<json>
    var rid = '', rest = '';
    var c1 = body.indexOf(':');
    var tag = c1 < 0 ? body : body.slice(0, c1);
    var tail = c1 < 0 ? '' : body.slice(c1 + 1);
    var c2 = tail.indexOf(':');
    rid = c2 < 0 ? tail : tail.slice(0, c2);
    rest = c2 < 0 ? '' : tail.slice(c2 + 1);
    /* v1.162：penGame / penReply 全都兜住 —— 桥的任何一处抛错都必须给隔离世界
     * 一个回执，绝不能让它静默超时（超时文案只会误导玩家去等页面加载）。 */
    var G = null, gErr = '';
    try { G = penGame(); } catch (eG) { gErr = String((eG && eG.message) || eG); }
    if (!G) {
      penReply({ kind: tag || 'info', rid: rid, ok: false,
        text: gErr ? ('执行失败：' + gErr) : '没连上游戏内部接口：刷新一次游戏页（F5）再点' });
      return;
    }
    try {
      if (tag === 'info') {
        var snap = penSnapshot(G);
        snap.kind = 'info'; snap.rid = rid;
        penReply(snap);
        return;
      }
      if (tag === 'op') {
        var o = {};
        try { o = JSON.parse(rest || '{}') || {}; } catch (eJ) { o = {}; }
        var res = penDoOp(G, o);
        res.kind = 'op'; res.rid = rid;
        penReply(res);
        return;
      }
      penReply({ kind: tag, rid: rid, ok: false, text: '未知命令：' + tag });
    } catch (e0) {
      penReply({ kind: tag || 'info', rid: rid, ok: false, text: '执行失败：' + String((e0 && e0.message) || e0) });
    }
  });

  /* 控制台自查：__PCG_PEN_STATE__ 能一眼看出小桥通不通 */
  try {
    Object.defineProperty(window, '__PCG_PEN_STATE__', {
      configurable: true,
      get: function () {
        var G = penGame();
        var info = null;
        try { info = G ? penSnapshot(G) : null; } catch (e) { info = null; }
        return { game: !!G, ok: !!(info && info.ok), pen: info && info.pen, pool: info && info.pool ? info.pool.length : 0 };
      }
    });
  } catch (eS) { /* ignore */ }

  /* 下载版：把这三个纯读写函数挂出去，沙箱测试用假 Game 就能验快照与各类操作 */
  try {
    window.__PCG_PEN_TEST__ = { game: penGame, snapshot: penSnapshot, op: penDoOp, consts: penCfgConst };
  } catch (eT) { /* ignore */ }

  /* v1.28.1：安装地下探险「闪光化石自动召回」桥。
   * v1.28 曾在此处同步调用 install()，它挂的 250ms 定时器每 900ms 会执行
   * snapshot()→context()→gameOf()（其中 gameOf 在游戏命名空间就绪前会遍历
   * window 全部自有属性）。在游戏 boot 阶段（"En route pour l'aventure"）反复
   * 执行会在低端手机上把主线程卡死、无法进入游戏。
   * 修复：延迟到「本页 load 完成 + 游戏命名空间已捕获(ns.Game 可用)」再安装，
   * 且用计数上限避免无限轮询。召回本身要玩家进游戏后布防，延后安装不影响功能。 */
  function installUnderBridge() {
    if (!window.PCG_UNDER_MAIN) return;
    var ready = false;
    try {
      ready = document.readyState === 'complete' &&
        !!ns && !!ns.Game &&
        typeof ns.Game.time === 'function';
    } catch (e) { ready = false; }
    if (ready) {
      window.PCG_UNDER_MAIN.install({ game: gameOf, namespace: function () { return ns; } });
      return;
    }
    if (installUnderBridge._tries < 300) {          // 最多约 5 分钟，每 1s 一次
      installUnderBridge._tries++;
      setTimeout(installUnderBridge, 1000);
    }
  }
  installUnderBridge._tries = 0;
  setTimeout(installUnderBridge, 1500);
})();
