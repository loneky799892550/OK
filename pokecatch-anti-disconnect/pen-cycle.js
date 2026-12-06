/* Poke'Catch 防掉线助手 —— v1.116 培育屋托管（「我的循环」）/ v1.117 并入「培育屋监测」卡
 *
 * v1.137：屋里**只允许两种队伍**（玩家原话：「开启托管后按理来说，培育屋中只会有两种
 *   可能的宝可梦队伍。一队百变怪+蛋亲代宝可梦，一队 4 只训练的宝可梦。为何变成了
 *   百变怪+3 只训练的宝可梦？」）。根因是 v1.131 那条「果子不够就让位给要训练的」把
 *   百变怪**留在了 0 号位**（怕产蛋进度停住），于是屋里成了「百变怪 + 3 只训练」的
 *   第三种队伍；再加上监测那边一有果子就喂一两颗，两队之间来回切。
 *   现在：
 *     · 果子不够生一颗蛋 → 整队换「要训练」的（百变怪也下去，进度只是暂停不会清零）；
 *     · 果子够生一颗蛋 → 整队换回「百变怪 + 蛋亲代」，监测一次喂满；
 *     · 监测喊「暂停催蛋」（下一颗是普通 / 吃果普通亲代）时不再往里塞训练的 ——
 *       得让蛋按时间照常产出来，k 才会前进、暂停才会解除，否则永远卡在那一刻。
 *   判定和监测的 `feedFull`（果子攒够一颗蛋再喂）用同一把尺子，见下面的 feedFullOf()。
 *
 * v1.121：「蛋位已满」改成听「培育屋监测」的「催蛋留几个空蛋位」（keepSlots）——
 *   以前这边只认「4 个蛋槽全满」才把蛋亲代换成要训练的人；玩家把监测设成「留 1 个」
 *   之后催蛋最多只填到 3/4，4/4 永远不会出现，于是「要训练」的人排一辈子也进不去。
 *   现在按同一条口径算上限：cap = 蛋槽数 - keepSlots，蛋数到 cap 就算「蛋位已满」，
 *   该换「要训练」的人上场了（keepSlots = 0 时 cap = 蛋槽数，行为和以前完全一样）。
 *
 * 玩家要的是一件很简单的事：**名单我来定，换人你来干**。
 *   · 要训练：按顺序排，排在前面的先进培育屋，其余的排队等候（等级 100 的自动让位）；
 *   · 蛋亲代：最多 3 只，和百变怪一起放进去，孵化器一空就让它们生蛋；
 *   · 蛋好了自动收（收完孵化器才有空位继续生）；
 *   · 果子够就自动催蛋，有异色亲代就先喂靛莓果。
 * v1.117：上面这三件（收蛋 / 催蛋 / 靛莓果）**不再给开关**（玩家反馈「配置参数太多」），
 * 固定按游戏规则自己判断该不该做；「一键推荐」也删了，名单全靠玩家在候选网格里点。
 *
 * 和「培育屋监测」的分工（那一套只读 + 收蛋 / 催蛋）：
 *   · 那个模块的「自动收蛋」「自动吃果催蛋」开着时，这边**主动让路**，不重复动手；
 *   · v1.120：监测把「下一颗是吃果闪 / 普通亲代」都改成「开托管 + 暂停催蛋」，
 *     不再自己把百变怪往外拽 —— 原来那条「已暂停：和「培育屋监测」的移出百变怪冲突」
 *     因此**整段删除**。现在改成这边读它的运行时暂停态（`nsHold()`）：
 *     监测一停，屋里按「百变怪 + 蛋亲代」留着让那颗蛋自己按时间生出来，
 *     但一颗果子都不喂（喂了就等于替监测把那一颗低价值的蛋提前生掉）。
 *
 * 干活的方式（见 keep-dup.js 的 pen: 小桥）：直接调游戏自己的
 *   Game.toPension / fromPension / swapPension / reorderPension / hatchEgg /
 *   usePensionBerry / feedDittoBerry
 * 这跟玩家在培育屋页一格一格点完全等价（游戏界面点格子最后调的就是这几个函数），
 * 但**不用切页、不用点按钮、不抢页面**：玩家在冒险页打怪时这边也能安静换人。
 * 插件不写任何存档字段，全部由游戏自己的函数落库。
 *
 * v1.125：和「催蛋吃果」的抢跑问题（玩家反馈「收蛋后有蛋位时，托管在换蛋亲代，
 *   监测同时在喂果，催出来的蛋不是亲代生的」）。两边各自让一步：
 *   · 这边对外给一个 switching()（上一拍还有没有换人要干），监测读到就先不喂果；
 *   · 监测正在吃果（PCG_NURSERY.feeding()）时，这边这一拍**不换人**，等它喂完。
 *   一句话：换人干完了才喂果，喂果的时候不换人。
 *
 * 一条动作一拍（1.8~5.2 秒随机，人手的节奏），一拍只做一件事；失败就记一笔、
 * 等下一拍再看，绝不空转死循环。
 */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : this;
  if (!root || root.PCG_PENCY) return;

  var CFG_KEY = 'pcgPenCycleCfgV1';
  var LOG_KEY = 'pcgPenCycleLogV1';
  var NURSERY_KEY = 'pcgNurseryCfgV1';
  var DITTO = 132;
  var MAX_PARENTS = 3;
  var MAX_TRAIN = 40;
  var INFO_TTL = 1500;          // 内部状态缓存：1.5 秒
  var PACE_MIN = 1800;          // 两拍之间的最小间隔
  var PACE_MAX = 5200;          // 最大间隔（人手的节奏）
  var LOG_MAX = 40;

  var D = {
    cfg: null,
    info: null, infoAt: 0, infoErr: '', infoSeq: 0,
    nsCfg: null, nsCfgAt: 0,
    busy: false, tickOn: false,
    infoAsk: null,
    rid: 0,
    actAt: 0, nextAt: 0,
    /* v1.125：上一拍 decide() 的结论。给「培育屋监测」判断「换人干完了没有」用：
     * op 非空（put / out / swap / reorder / hatch）= 还有活要干，屋里的人员构成还没定型。 */
    step: null, stepAt: 0,
    status: '未开启', tone: 'off', why: '',
    stats: { put: 0, out: 0, hatch: 0, shiny: 0, eggs: 0, berry: 0, myrte: 0, swap: 0, reorder: 0 },
    events: [],
    loaded: false
  };

  function DEFAULT_CFG() {
    return {
      on: false,
      /* 名单：存 uid（游戏的唯一编号），换设备 / 读档后仍对得上同一只 */
      train: [],
      parents: [],
      /* v1.117：收蛋 / 吃果催蛋 / 靛莓果不再给开关（玩家反馈「配置参数太多」）。
       * 行为照旧、固定做，但每一步都先看「培育屋监测」有没有把这件事接走（见 decide 的让路分支）。 */
      pace: 1               // 1 = 人手节奏；0 = 快（调试用）
    };
  }

  function num(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : (d === undefined ? 0 : d);
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function storeGet(key, cb) {
    try {
      if (!root.chrome || !chrome.storage || !chrome.storage.local) { cb(null); return; }
      chrome.storage.local.get(key, function (got) {
        void (chrome.runtime && chrome.runtime.lastError);
        cb(got ? got[key] : null);
      });
    } catch (e) { cb(null); }
  }
  function storeSet(key, val) {
    try {
      if (!root.chrome || !chrome.storage || !chrome.storage.local) return;
      var o = {}; o[key] = val;
      chrome.storage.local.set(o, function () { void (chrome.runtime && chrome.runtime.lastError); });
    } catch (e) { /* ignore */ }
  }

  function note(text, tone) {
    if (!text) return;
    D.events.unshift({ t: Date.now(), text: String(text), tone: tone || 'info' });
    if (D.events.length > LOG_MAX) D.events.length = LOG_MAX;
    storeSet(LOG_KEY, D.events.slice(0, 20));
  }

  function setStatus(text, tone, why) {
    D.status = String(text || '');
    D.tone = tone || 'on';
    if (why !== undefined) D.why = String(why || '');
  }

  /* ---------------- 小桥：pen:info / pen:op ----------------
   * MAIN 世界（keep-dup.js）收到 window 上的 pcg-cmd，回 document / window 上的
   * pcg-pen-result。两边只在字符串里传 JSON，不共享对象。 */
  var RESOLVERS = {};

  function onPenResult(ev) {
    var r = null;
    try { r = JSON.parse(String((ev && ev.detail) || '')); } catch (e) { return; }
    if (!r || !r.rid) return;
    var fn = RESOLVERS[r.rid];
    if (!fn) return;
    delete RESOLVERS[r.rid];
    try { fn(r); } catch (e2) { /* ignore */ }
  }
  try { root.document.addEventListener('pcg-pen-result', onPenResult); } catch (e0) { /* ignore */ }
  try { root.addEventListener('pcg-pen-result', onPenResult); } catch (e1) { /* ignore */ }

  function bridge(cmd, ms) {
    return new Promise(function (resolve) {
      var rid = 'c' + (++D.rid).toString(36) + Date.now().toString(36).slice(-4);
      var done = false;
      var to = null;
      var finish = function (r) {
        if (done) return;
        done = true;
        if (to && root.clearTimeout) root.clearTimeout(to);
        delete RESOLVERS[rid];
        resolve(r);
      };
      RESOLVERS[rid] = finish;
      if (root.setTimeout) {
        to = root.setTimeout(function () {
          finish({ ok: false, timeout: true, text: '游戏没有回应（内部接口还没就绪 / 页面还在加载）' });
        }, ms || 4000);
      }
      try {
        root.dispatchEvent(new CustomEvent('pcg-cmd', { detail: String(cmd).replace('{rid}', rid) }));
      } catch (e) {
        finish({ ok: false, text: '派发命令失败（页面环境不支持）' });
      }
    });
  }

  function info(force) {
    var now = Date.now();
    if (!force && D.info && now - D.infoAt < INFO_TTL) return Promise.resolve(D.info);
    if (D.infoAsk) return D.infoAsk;             // 同一时刻只挂一条，面板每秒来问也不会叠加
    /* v1.135：每次真正去读都领一个序号，回执晚到（页面刚起来那次读 + 之后面板自己读撞在一起）
     * 就不许盖掉更新的读数 —— 否则「刚打开面板读到一半」会把已经拿到的培育屋数据清成空。 */
    var seq = ++D.infoSeq;
    var p = null;
    p = bridge('pen:info:{rid}', 4000).then(function (r) {
      if (D.infoAsk === p) D.infoAsk = null;
      if (seq !== D.infoSeq) return D.info;      // 晚到的作废
      if (r && r.ok) {
        D.info = r; D.infoAt = Date.now(); D.infoErr = '';
      } else {
        D.info = null; D.infoAt = 0;
        D.infoErr = (r && r.text) || '读不到培育屋';
      }
      return D.info;
    }, function () {
      if (D.infoAsk === p) D.infoAsk = null;
      return D.info;
    });
    D.infoAsk = p;
    return p;
  }

  /* v1.135：页面刚起来时先悄悄读一遍培育屋（面板一打开就有名单 / 候选池）。
   * 这一读**不占** D.infoAsk —— 它不能挡住 tick 自己那次读（否则 tick 会拿到
   * 这次「游戏还没起来」的旧回执，白白空转一拍）；靠序号保证「晚到的作废」。 */
  function prefetchInfo() {
    var seq = ++D.infoSeq;
    bridge('pen:info:{rid}', 4000).then(function (r) {
      if (seq !== D.infoSeq) return;             // 已经有更新的读数了，这次作废
      if (r && r.ok) { D.info = r; D.infoAt = Date.now(); D.infoErr = ''; }
    }, function () { /* ignore */ });
  }

  function op(o) {
    var json = '{}';
    try { json = JSON.stringify(o || {}); } catch (e) { json = '{}'; }
    return bridge('pen:op:{rid}:' + json, 5000).then(function (r) {
      if (r && r.ok) { D.infoAt = 0; }         // 状态变了，下一拍重新读
      return r || { ok: false, text: '没有回执' };
    });
  }

  /* ---------------- 「培育屋监测」的配置（用来让路，不改它） ---------------- */
  function nsCfg() {
    var now = Date.now();
    if (D.nsCfg && now - D.nsCfgAt < 15000) return D.nsCfg;
    storeGet(NURSERY_KEY, function (c) {
      D.nsCfg = c || {};
      D.nsCfgAt = Date.now();
    });
    return D.nsCfg || {};
  }

  /* ---------------- 「培育屋监测」现在的运行时暂停态 ----------------
   * v1.120：监测把「下一颗是吃果闪 / 普通亲代」改成「开托管 + 暂停催蛋」之后，
   * 本模块必须知道它到底停没停 —— 否则监测停了、这边还在往里塞蛋亲代，
   * 吃果 ×2 的那一颗照样被顶掉（玩家原话：暂停催蛋时托管只能放「要训练」的）。
   * 两个脚本在同一 isolated world，直接读它的 `pauseState()`，不走消息、不落盘。
   * 返回 null（没暂停 / 监测没加载）或 { kind:'flip'|'plain', k, short, penHold, … } */
  function nsHold() {
    try {
      var N = root.PCG_NURSERY;
      if (!N || typeof N.pauseState !== 'function') return null;
      var p = N.pauseState();
      return (p && p.penHold) ? p : null;
    } catch (e) { return null; }
  }

  /* ---------------- v1.121：「培育屋监测」的「催蛋留几个空蛋位」 ----------------
   * 玩家在监测卡里把催蛋设成「留 1 个」之后，催蛋最多只把蛋槽填到 3/4（eggCap()），
   * 4/4 永远不会出现 —— 所以这边**不能再用「蛋槽全满」当换人的信号**，否则
   * 「要训练」的人永远排不到。这里读同一个参数（0~4），算同一条上限：
   *   cap = 蛋槽数 - keepSlots；蛋数 >= cap 就算「蛋位已满」。
   * keepSlots = 0 时 cap = 蛋槽数，行为和以前一字不差。
   * 优先读监测模块内存里的实时配置（面板刚改就生效），读不到再退回存档。 */
  function nsKeepSlots() {
    try {
      var N = root.PCG_NURSERY;
      if (N && typeof N.cfg === 'function') {
        var live = N.cfg();
        if (live && live.keepSlots != null) return clamp(Math.round(num(live.keepSlots, 0)), 0, 4);
      }
    } catch (e) { /* 监测没加载 / 接口不对：退回存档 */ }
    return clamp(Math.round(num((nsCfg() || {}).keepSlots, 0)), 0, 4);
  }

  /* ---------------- v1.137：监测那边「果子攒够一颗蛋再喂」开着吗 ----------------
   * 关掉时（feedFull = false）监测会「有几颗喂几颗」，那这边就**不能**因为「果子不够」
   * 把蛋队请出去 —— 否则屋里没有百变怪，监测一颗也喂不成，果子永远用不掉。
   * 老存档没有这个键：按默认开（和 nursery-monitor 的 DEFAULT_CFG 一致）。 */
  function nsFeedFull() {
    try {
      var N = root.PCG_NURSERY;
      if (N && typeof N.cfg === 'function') {
        var live = N.cfg();
        if (live && live.feedFull != null) return !!live.feedFull;
      }
    } catch (e) { /* 监测没加载 / 接口不对：退回存档 */ }
    return (nsCfg() || {}).feedFull !== false;
  }

  /* ---------------- v1.131：亲代排位（预测号位 / 家族满没满 / 果子够不够） ----------------
   * 玩家原话：「优先级高的蛋亲代优先根据闪光蛋预测的结果放入对应号位（需要在这里显示
   * 在培育屋时的号位以及下一颗闪光），例如下一颗闪光是 1 号位闪光吃果亲代，所以放入
   * 1 号位（排除普通亲代和吃果普通亲代，只针对闪光亲代和吃果闪光亲代）；
   * 直到生满闪光家族位置，自动将下只蛋亲代提升优先级」。
   *
   * 预测表里每一行说的是「第 k 颗蛋会抽中 S 号位」+「这颗落在哪一档」。抽中哪个号位
   * 由哈希决定、**与谁坐在那个号位无关**；而「闪光亲代 / 吃果闪光亲代」这两档要真的
   * 孵出闪光，S 号位上必须恰好坐着一只**闪光亲代**（普通亲代那个号位只按 1/512 算）。
   * 所以插件要做的就是把优先级最高的闪光亲代摆到「最近的闪光蛋抽中的号位」上；
   * 普通亲代 / 吃果普通亲代这两档给再好的号位也白搭，不参与占位。
   *
   * 家族闪光图鉴点齐（见「培育屋监测」的 shinyFamilyState）的亲代 = 这趟活干完了：
   * 留在培育屋里继续生，但号位让给下一只 —— 这就是「自动将下只蛋亲代提升优先级」。 */

  /* 果子折算成「多少分钟催蛋进度」：文柚 30 / 桃桃 15 / 橙橙 5（和监测那边一致） */
  var BERRY_ORD = [['berry-sitrus', 30], ['berry-pecha', 15], ['berry-oran', 5]];

  function mins(ms) {
    var m = Math.round(num(ms, 0) / 60000);
    if (m <= 0) return '0 分';
    if (m < 60) return m + ' 分';
    var h = Math.floor(m / 60), r = m % 60;
    return h + ' 小时' + (r ? ' ' + r + ' 分' : '');
  }

  /* 「闪光家族满没满」问监测（它会读存档 + 图鉴表），这里只做一层短缓存：
   * 面板每次重画要问 3 只、decide 每一拍还要再问一遍，不缓存会把图鉴扫好几遍。 */
  var FAM_TTL = 8000, FAM_MAP = { at: 0, map: {} };
  function famState(id) {
    var N = root.PCG_NURSERY, nid = num(id, 0);
    if (!N || typeof N.shinyFamilyState !== 'function' || !nid) return null;
    var now = Date.now();
    if (now - FAM_MAP.at > FAM_TTL) { FAM_MAP.at = now; FAM_MAP.map = {}; }
    if (Object.prototype.hasOwnProperty.call(FAM_MAP.map, nid)) return FAM_MAP.map[nid];
    var out = null;
    try { out = N.shinyFamilyState(nid); } catch (e) { out = null; }
    FAM_MAP.map[nid] = out;
    return out;
  }
  function famDone(id) { var st = famState(id); return !!(st && st.done); }

  /* 预测里「下一颗闪光蛋抽中哪个号位」：只认 parent / parentBx 两档，
   * 按 k 升序、每个号位只取最近的那一次（同一号位重复出现没有意义）。
   * v1.132：返回值是**培育屋真实行号**（0 起，0 = 百变怪那一行），
   * 见 slotMapOf()；不传 inf 就只能拿到预测自己的 1..N 编号（沙箱老用例）。 */
  function predSlots(rawInf) {
    var N = root.PCG_NURSERY;
    if (!N || typeof N.nextShiny !== 'function') return [];
    var nx = null;
    try { nx = N.nextShiny(); } catch (e) { return []; }
    var rows = (nx && nx.eachList) || [], picked = [], i;
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || !r.parent || r.parent.slot == null) continue;
      if (r.kind !== 'parent' && r.kind !== 'parentBx') continue;
      picked.push(r);
    }
    var inf = rawInf && rawInf.pen ? rawInf : (rawInf && rawInf.pool ? rawInf : null);
    var smap = inf ? slotMapOf(inf) : null;
    picked.sort(function (a, b) { return num(a.k, 0) - num(b.k, 0); });
    var out = [], seen = {};
    for (i = 0; i < picked.length && out.length < 8; i++) {
      var raw = num(picked[i].parent.slot, 0);
      var sl = smap ? (Object.prototype.hasOwnProperty.call(smap, raw) ? smap[raw] : null) : raw;
      if (sl == null || seen[sl]) continue;
      seen[sl] = 1;
      out.push(sl);
    }
    return out;
  }

  /* ---------------- v1.132：靛莓果只在「下一颗非得靠吃果才闪」时喂 ----------------
   * 玩家报的 bug（v1.121 就有人反映，一直没修）：「下一颗闪不是吃果闪光亲代，
   * 自动喂果功能也喂食了靛莓果」。根因是这里只判了「屋里有闪光亲代」——
   * 可靛莓果只作用于**下一颗**蛋（游戏里就是 pension.bx 这一颗），于是三种白喂：
   *   · 下一颗抽中的号位上坐的不是闪光亲代 → 吃了也闪不了（普通亲代只按 1/512 算）；
   *   · 下一颗不吃就已经闪了（roll < 1/16）→ 吃了还是那一颗，等于白扔一颗果；
   *   · 下一颗连吃果都够不着（roll ≥ 1/8）→ 吃了也不闪。
   * 只有「不吃不闪、吃果才闪」（1/16 ≤ roll < 1/8，也就是预测表里「吃果闪光亲代」
   * 那一档）才值得喂。判定直接问监测的 nextShiny().next（和面板四档同一套哈希），
   * 再核对「预测里那只亲代此刻真的在屋里」—— 存档快照可能比刚换完人早一拍，
   * 拿旧快照喂果就会喂在「已经换下去的那只」头上。 */
  function bxNextHit(pen) {
    var N = root.PCG_NURSERY;
    if (!N || typeof N.nextShiny !== 'function') return null;
    var nx = null;
    try { nx = N.nextShiny(); } catch (e) { return null; }
    var np = nx && nx.next;
    if (!np || !np.parent) return null;
    if (np.plainShiny || !np.bxShiny) return null;    // 不吃就闪 / 吃了也不闪：别浪费果
    if (!np.parent.shiny) return null;                // 号位上坐的不是闪光亲代
    var uid = String(np.parent.uid || '');
    if (!uid) return null;
    var res = (pen && pen.residents) || [];
    for (var i = 0; i < res.length; i++) {
      if (String(res[i].uid) === uid) return { k: num(np.k, 0), slot: num(np.parent.slot, 0), uid: uid };
    }
    return null;
  }

  /* ---------------- v1.132：号位一律用「培育屋里的真实行号」0 / 1 / 2 / 3 ----------------
   * 玩家原话：「号位还是使用原本的 0，1，2，3 号位来区分，我怕你出bug」。
   * 游戏自己的编号就是**行号**：0 号位是百变怪那一行，后面依次 1 / 2 / 3…
   * v1.131 在面板上是「非百变怪的可繁殖亲代重新从 1 编起」，一旦屋里有一只不能生蛋的
   * 或者百变怪不在第一行，面板上的数字就和玩家看到的行对不上（还会排出 4 号位）。
   * 现在一律读 keep-dup 桥给的 `slot`（pen.mons 的下标，就是行号），面板原样显示。 */
  function penSlots(inf) {
    var out = {};
    var res = (inf && inf.pen && inf.pen.residents) || [];
    for (var i = 0; i < res.length; i++) {
      var r = res[i];
      if (!r || !r.uid) continue;
      out[String(r.uid)] = num(r.slot, i);
    }
    return out;
  }

  /* 闪光蛋预测里的号位（1..N，按「非百变怪的可繁殖亲代」顺序编）→ 培育屋真实行号。
   * 预测池就是 pen.mons 里可繁殖的非百变怪，顺序一致，所以第 S 只在池子里排第几，
   * 就是屋里第几行。屋里暂时没有百变怪时（第一拍还没放进去）会整体差 1，
   * 这也正是「按真实行号」的意义 —— 面板显示的就是玩家眼下看到的行。 */
  function slotMapOf(inf) {
    var out = {}, n = 0;
    var res = (inf && inf.pen && inf.pen.residents) || [];
    for (var i = 0; i < res.length; i++) {
      var r = res[i];
      if (!r) continue;
      if (num(r.id) === DITTO) continue;
      if (r.noEgg || r.lays === false) continue;
      out[++n] = num(r.slot, i);
    }
    return out;
  }

  /* 把亲代排成「号位 1..seats」的顺序：
   *   ① 先用预测：最近的那几颗闪光蛋分别抽中哪个号位，优先级最高的闪光亲代依次占住；
   *   ② 其余（普通亲代 / 家族已满 / 没抢到号位的）按名单顺序补空位，家族已满的排最后。 */
  function orderParents(parents, seats, slots) {
    var out = [], i;
    if (!parents || !parents.length || seats < 1) return out;
    var seatOf = {}, used = {}, hot = [];
    for (i = 0; i < parents.length; i++) {
      var p = parents[i];
      if (!p || p.team) continue;
      if (!p.shiny) continue;                 // 普通亲代不占宝贵号位
      if (famDone(p.id)) continue;            // 家族已满：让给下一只
      hot.push(p);
    }
    var hi = 0;
    for (i = 0; i < (slots || []).length && hi < hot.length; i++) {
      var sl = num(slots[i], 0);
      if (sl < 1 || sl > seats || seatOf[sl]) continue;
      seatOf[sl] = hot[hi];
      used[String(hot[hi].uid)] = 1;
      hi++;
    }
    var rest = [];
    for (i = 0; i < parents.length; i++) {
      var q = parents[i];
      if (!q || q.team) continue;
      if (used[String(q.uid)]) continue;
      rest.push({ m: q, i: i, done: famDone(q.id) ? 1 : 0 });
    }
    rest.sort(function (a, b) { return (a.done - b.done) || (a.i - b.i); });
    var ri = 0;
    for (i = 1; i <= seats; i++) {
      if (seatOf[i]) { out.push(seatOf[i]); continue; }
      if (ri < rest.length) out.push(rest[ri++].m);
    }
    return out;
  }

  /* ---------------- v1.125：「培育屋监测」正在吃果催蛋吗 ----------------
   * 喂果 + 换人同时干，催出来的那颗是「换人前」屋里那些人生的 —— 玩家要的亲代蛋就没了。
   * 所以监测在喂果时，这边这一拍只认「收蛋」（孵出来才有空位），其余换人动作往后排。
   * 同一 isolated world，直接问它的运行时状态；监测没加载 / 老页面没这个接口就当作没在喂。 */
  function nurseryFeeding() {
    try {
      var N = root.PCG_NURSERY;
      if (!N || typeof N.feeding !== 'function') return false;
      return !!N.feeding();
    } catch (e) { return false; }
  }

  /* ---------------- v1.125：换人干完了没有（给监测的催蛋让路用） ----------------
   * 返回值一律是对象，调用方不用判空：
   *   { on:false }                      托管没开 —— 监测照常喂果
   *   { on:true, switching:true, ... }  这一拍还有换人要干（或者刚开、还没读到屋子）
   *   { on:true, switching:false, ... } 屋里的人员构成已经和名单一致，可以喂果
   * 判据是**上一拍 decide() 的结论**：op 非空 = 还有活，op 空 = 已定型。
   * 一拍 1.8~5.2 秒，所以「换完」最多晚这么久才被监测看到，几秒的延迟对催蛋没影响。 */
  var MUTATE = { hatch: 1, put: 1, swap: 1, out: 1, reorder: 1 };
  function switching() {
    if (!D.cfg || !D.cfg.on) return { on: false, switching: false, phase: '', op: '' };
    if (!D.stepAt) return { on: true, switching: true, phase: 'init', op: '' };  // 刚开、还没读屋子
    var op = (D.step && D.step.op) || '';
    return {
      on: true,
      switching: !!MUTATE[op],
      phase: (D.step && D.step.phase) || 'idle',
      op: op,
      at: D.stepAt
    };
  }

  /* ---------------- 名单解析 ---------------- */
  function indexPool(inf) {
    var byUid = {};
    var pool = (inf && inf.pool) || [];
    for (var i = 0; i < pool.length; i++) {
      if (pool[i] && pool[i].uid) byUid[String(pool[i].uid)] = pool[i];
    }
    var res = (inf && inf.pen && inf.pen.residents) || [];
    for (var j = 0; j < res.length; j++) {
      if (res[j] && res[j].uid && !byUid[String(res[j].uid)]) byUid[String(res[j].uid)] = res[j];
    }
    return byUid;
  }

  /* 名单里的每一条 → 现在的真实情况（名字/等级由 popup 用图鉴表补，这里只管编号与状态） */
  function resolveList(inf, uids) {
    var byUid = indexPool(inf);
    var out = [];
    for (var i = 0; i < (uids || []).length; i++) {
      var uid = String(uids[i] || '');
      if (!uid) continue;
      var m = byUid[uid] || null;
      out.push({
        uid: uid,
        id: m ? num(m.id) : 0,
        level: m ? num(m.level) : 0,
        shiny: !!(m && m.shiny),
        rank: m ? num(m.rank) : 0,
        lays: !!(m && m.lays),
        noEgg: !!(m && m.noEgg),
        inPen: !!(m && m.inPen),
        team: !!(m && m.team),
        known: !!m
      });
    }
    return out;
  }

  /* ---------------- 每一步做什么 ---------------- */
  /* 结果：{ op, args, why, phase }
   *   op = 'hatch' | 'put' | 'swap' | 'out' | 'reorder' | 'berry' | 'myrte' | '' */
  function decide(inf, ext) {
    var cfg = D.cfg || DEFAULT_CFG();
    var pen = (inf && inf.pen) || {};
    var residents = pen.residents || [];
    var slots = Math.max(1, num(pen.open && pen.open.slots, 1));
    var incub = Math.max(1, num(pen.open && pen.open.eggs, 1));
    var eggs = pen.eggs || [];
    var items = (inf && inf.items) || {};
    var byUid = indexPool(inf);
    /* v1.120：「培育屋监测」暂停催蛋时（plain 档 = 下一颗是普通 / 吃果普通亲代），
     * 本模块这一拍**只放「要训练」的人**，不再往里塞「百变怪 + 蛋亲代」——
     * 一边喊停一边塞亲代，那一颗吃果 ×2 永远等不到。 */
    var hold = ext.hold || null;
    var holdPlain = !!(hold && hold.kind === 'plain');
    /* v1.125：「培育屋监测」正在吃果催蛋（可以直给 ext.feeding 做沙箱测试） */
    var feeding = ext.feeding != null ? !!ext.feeding : nurseryFeeding();

    /* v1.178:① 收蛋整段删除 —— 托管不再自己收蛋，收蛋统一交给「培育屋监测」的自动收蛋。
     * 孵化器满了就等监测来收（或玩家手动收）；托管只管换人/训练，不碰蛋的收取。
     * eggs 仍要读，下面算蛋位空位（space）用得到。 */

    /* ② 名单 → 真实可用的人 */
    var train = [], parents = [], i;
    /* v1.174:屋里已经待着的 uid 集合(判断「满级但已在屋里」要靠它) */
    var inPenSet = {};
    for (i = 0; i < residents.length; i++) {
      if (residents[i] && residents[i].uid != null) inPenSet[String(residents[i].uid)] = 1;
    }
    /* v1.174:满级成员单独记一份(trainFull)—— 不参与「未满级」的正常排队,
     * 只在两步发挥作用:名单里没人能替时占着位置不退,有人能替时排在最后让位 */
    var trainFull = [];
    for (i = 0; i < cfg.train.length; i++) {
      var m = byUid[String(cfg.train[i])];
      if (!m || m.team) continue;                // 在队伍里:游戏不让放,跳过
      if (num(m.level) >= 100) {
        /* v1.174:满级的不再一律 continue 掉,收进 trainFull 的一共两种:
         *   · 满级**异色** —— 玩家明确要求「能看见、能加进名单」(练不动也能攒糖果);
         *   · 满级且**已经在屋里** —— 玩家原话「不要自动换下」,留着直到有人能替。
         * trainFull 永远排在 train(未满级)后面,所以名单里一出现未满级的替补,
         * 它们就会被逐个换下去。 */
        if (m.shiny || inPenSet[String(m.uid)]) trainFull.push(m);
        continue;
      }
      train.push(m);
    }
    /* v1.174:名单上的满级成员里,有几只已经在屋里(决定这一拍要不要整队不动) */
    var trainFullInPen = 0;
    for (i = 0; i < trainFull.length; i++) {
      if (inPenSet[String(trainFull[i].uid)]) trainFullInPen++;
    }
    for (i = 0; i < cfg.parents.length && parents.length < MAX_PARENTS; i++) {
      var p = byUid[String(cfg.parents[i])];
      if (!p || p.team) continue;
      if (p.noEgg || p.lays === false) continue; // 生不了蛋的不当亲代（游戏自己也不让）
      parents.push(p);
    }

    var dittoR = null;
    for (i = 0; i < residents.length; i++) if (num(residents[i].id) === DITTO) { dittoR = residents[i]; break; }
    var dittoP = null;
    if (!dittoR) {
      var pool = (inf && inf.pool) || [];
      for (i = 0; i < pool.length; i++) {
        if (num(pool[i].id) === DITTO && !pool[i].inPen && !pool[i].team) { dittoP = pool[i]; break; }
      }
    }
    var ditto = dittoR || dittoP;
    /* v1.121：蛋位「满」的口径跟「培育屋监测」的催蛋留位对齐 —— cap = 蛋槽数 - 留几个空位。
     * keepSlots = 0（默认填满）时 cap = 蛋槽数，和以前的「蛋槽全满」完全一样；
     * 玩家选「留 1 个」时 cap = 3，有 3 颗蛋就当作蛋位已满，蛋亲代这一拍该让位给
     * 「要训练」的人了（否则催蛋永远只填到 3/4，4/4 不出现，训练名单一辈子轮不到）。
     * keepSlots 允许由 ext 直接给（沙箱测试用），没给就读监测的实时配置。 */
    var keep = clamp(Math.round(num(ext.keepSlots != null ? ext.keepSlots : nsKeepSlots(), 0)), 0, 4);
    var eggCap = Math.max(0, incub - keep);
    var space = eggs.length < eggCap;
    var canEgg = !!ditto && parents.length > 0 && slots >= 2 && space;
    /* v1.120：监测喊停就只排「要训练的」，蛋队（百变怪 + 蛋亲代）这一拍不进屋 */
    var canEggNow = canEgg && !holdPlain;
    /* v1.131：蛋位是空的、可「催蛋交给监测吃果」时，先算一句「这颗蛋现在真喂得出来吗」。
     * 果子全吃下去也补不满剩余进度 → 蛋亲代待在屋里也是一颗都生不出来（玩家原话：
     * 「导致蛋亲代一直在培育屋但是无蛋可生」），这时把号位让给「要训练」的，
     * 它们照样长经验；等果子攒够（能吃满剩余进度）下一拍自动换回蛋亲代。
     * v1.137：只在监测「果子攒够一颗蛋再喂」（feedFull）开着时才算 ——
     *   · 它关着时监测本来就「有几颗喂几颗」，蛋队得留在屋里才喂得上； */
    var feedFull = ext.feedFull != null ? !!ext.feedFull : nsFeedFull();
    var layShort = null;
    if (ext.eggBerry && feedFull && space && !holdPlain && train.length > 0) {
      var KC = (root.PCG_NURSERY && root.PCG_NURSERY.CONST) || {};
      var eggMs = num(pen.goal, 0) || num(KC.EGG_MS, 0);
      var remainLay = eggMs > 0 ? Math.max(0, eggMs - num(pen.prog, 0)) : 0;
      if (remainLay > 0) {
        var capLay = 0;
        for (i = 0; i < BERRY_ORD.length; i++) {
          capLay += num(items[BERRY_ORD[i][0]], 0) * BERRY_ORD[i][1] * 60000;
        }
        if (capLay < remainLay) layShort = { remain: remainLay, cap: capLay };
      }
    }
    /* v1.137：两选一 ——
     *   果子够生一颗蛋（或监测没开催蛋 / 没训练名单可换）→ 蛋队：百变怪 + 蛋亲代；
     *   果子不够生一颗蛋 → 整队换成「要训练」的，百变怪也一起下去（进度只是暂停、不清零）。
     * 监测喊「暂停催蛋」（holdPlain，下一颗是普通 / 吃果普通亲代）时按时间产蛋那一条路走：
     * 屋里得留着百变怪 + 蛋亲代，这颗蛋才生得出来，k 才会前进、暂停才会自己解除。 */
    var planEgg = holdPlain ? canEgg : (canEggNow && !layShort);
    /* v1.174:名单里没有未满级的替补(train 为空)、而屋里还留着名单上的满级成员时,
     * 这一拍**整队不动** —— 不换蛋亲代、也不领回(玩家原话:不要自动换下)。
     * 换蛋队等于把这 4 只请出去、又没人顶上,白白丢掉正在攒的糖果进度。
     * 名单里一出现未满级的(train 非空),这条自动失效,换人照旧。 */
    var keepFullTrain = !train.length && trainFullInPen > 0;
    if (keepFullTrain) planEgg = false;

    /* ③ 这一拍「培育屋里应该待着谁」，按名单顺序 */
    var want = [];
    if (planEgg) {
      want.push(String(ditto.uid));
      /* v1.131：亲代不再死按名单顺序站 —— 先按「下一颗闪光蛋抽中的号位」把优先级最高的
       * 闪光亲代摆进去（普通亲代 / 家族已满的排后面），见 orderParents()。 */
      var order = orderParents(parents, Math.max(0, slots - 1), ext.predSlots || predSlots(inf));
      for (i = 0; i < order.length && want.length < slots; i++) {
        var pu = String(order[i].uid);
        if (want.indexOf(pu) < 0) want.push(pu);
      }
    } else {
      /* v1.137：「要训练」这一队就是纯练级队 —— 百变怪不留在屋里（它一留就成了
       * 「百变怪 + 3 只训练」这第三种队伍，玩家截图里的 bug 就是它）。 */
      for (i = 0; i < train.length && want.length < slots; i++) {
        var tu = String(train[i].uid);
        if (want.indexOf(tu) < 0) want.push(tu);
      }
      /* v1.174:未满级的排完还有空位,才轮到名单上的满级成员(异色 / 已在屋里的)。
       * 顺序至关重要 —— 它们排在最后,名单里一有未满级的替补就会把它换下去,
       * 没人能替的时候它们继续待在屋里(「不要自动换下」就是靠这一段成立的)。 */
      for (i = 0; i < trainFull.length && want.length < slots; i++) {
        var fu = String(trainFull[i].uid);
        if (want.indexOf(fu) < 0) want.push(fu);
      }
    }

    var here = [];
    for (i = 0; i < residents.length; i++) here.push(String(residents[i].uid));
    var missing = [];
    for (i = 0; i < want.length; i++) if (here.indexOf(want[i]) < 0) missing.push(want[i]);
    var extra = [];
    for (i = 0; i < here.length; i++) if (want.indexOf(here[i]) < 0) extra.push(here[i]);
    /* 该领回的里面，百变怪排最后：它多半是下一轮马上又要用的（孵化器一空就要生蛋），
     * 先领回别人、把它留到最后，少一次「刚拿出来又放回去」 */
    extra.sort(function (a, b) {
      var da = String(a) === String(ditto && ditto.uid) ? 1 : 0;
      var db = String(b) === String(ditto && ditto.uid) ? 1 : 0;
      return da - db;
    });

    /* ④ 换人 / 领回 / 放人
     * 顺序有意为之：先看「满员」→ 一只换一只（一步到位，不腾空再填）；
     * 再看「该走的」→ 先领回，空出位置；最后才是「该进的」→ 放进去。
     * 反过来（先放后领回）会在满员的培育屋上撞一次「位置不够」，白丢一拍。
     * v1.120：监测喊停催蛋的时候**不做无谓的领回** —— 屋里已有的百变怪 / 蛋亲代
     * 先留着（既不塞新的，也不往外拽），只做「放训练的人」；满员时才一只换一只。 */
    if (holdPlain && !want.length) {
      return {
        op: '', phase: 'hold-train',
        why: '「培育屋监测」暂停催蛋中（' + (hold.short || '普通亲代') + '）：「要训练」名单里暂时没人，这一拍不动'
      };
    }
    /* v1.121：蛋位到了催蛋上限、而「要训练」名单里没人时，蛋亲代**留在屋里不动**。
     * 这一步很关键 —— 留 1 个空位时 3/4 就是常态，要是照 ④ 的规矩把不在 want 里的人
     * 一路领回，屋里会被清空、产蛋直接停掉（有蛋孵出来腾出位置也没人接着生）。
     * 这里只是不主动领回；等有训练的人排队了，④ 的 swap 照旧会把蛋亲代换下去。 */
    var waitEgg = !planEgg && !want.length && !space && parents.length > 0 && !!ditto;
    /* v1.125：监测正在喂果时**不换人**（也不领回）—— 一边换一边喂，催出来的那颗
     * 还是换人前屋里那些人生的。等它喂完这一轮（BERRY.busy 转假）下一拍再接着换。
     * 只挡真正会动培育屋人员构成的这几步；收蛋（①）照旧先做，孵出来才有空位。 */
    if (feeding && (missing.length || extra.length)) {
      return {
        op: '', phase: 'feed-wait',
        why: '「培育屋监测」正在吃果催蛋：等它喂完这一轮再换人（免得催出来的蛋不是亲代生的）'
      };
    }
    /* v1.174:keepFullTrain 时不做 swap —— 名单里没有未满级替补,
     * 换进来一只满级就得把屋里那只满级请出去,正是玩家说的「不要自动换下」。 */
    if (missing.length && here.length >= slots && !keepFullTrain) {
      var add0 = missing[0];
      var outUid0 = extra.length ? extra[0] : here[here.length - 1];
      if (outUid0) return { op: 'swap', args: { uid: add0, out: outUid0 }, phase: 'swap', why: '' };
      return { op: '', phase: 'full', why: '培育屋满了，名单里没有可以让位的人' };
    }
    if (extra.length && !waitEgg && !keepFullTrain) {
      /* v1.137：这里不再额外挡 holdPlain —— 暂停催蛋时 want 已经是「百变怪 + 蛋亲代」，
       * 被领回的只会是多出来的训练位，不会把监测正等着的那颗蛋的百变怪 / 亲代拽走。 */
      return { op: 'out', args: { uid: extra[0] }, phase: 'out', why: '' };
    }
    if (missing.length && !keepFullTrain) {
      var add = missing[0];
      var at = want.indexOf(add);
      /* 0 号位留给百变怪（游戏自己也把它排第一）；练级名单不该受这条影响。
       * 放进去的本来就是百变怪时当然要用 0 号位。 */
      var isDittoAdd = String(add) === String(ditto && ditto.uid);
      if (!isDittoAdd && want[0] && String(want[0]) === String(ditto && ditto.uid) && at < 1) at = 1;
      return { op: 'put', args: { uid: add, at: at }, phase: 'put', why: '' };
    }

    /* ⑤ 顺序：名单改过之后，培育屋里的先后也要跟着改 */
    var ordered = [];
    for (i = 0; i < here.length; i++) if (want.indexOf(here[i]) >= 0) ordered.push(here[i]);
    for (i = 0; i < want.length && i < ordered.length; i++) {
      if (want[i] !== ordered[i]) {
        return { op: 'reorder', args: { uid: want[i], at: i }, phase: 'reorder', why: '' };
      }
    }

    /* v1.178:⑥ 催蛋 / 靛莓果整段删除 —— 托管不再自己喂果（普通果 / 靛莓果都不喂），
     * 全部交给「培育屋监测」的自动吃果催蛋 / 先喂靛莓果。托管只负责换人、训练、
     * 把闪光亲代按预测号位摆进屋；喂果的时序（含「下一颗吃果闪先喂靛莓果」）由监测
     * 那边统一判定，免得两套实现互相抢、把会闪的 k 冲掉。 */
    if (holdPlain) {
      return {
        op: '', phase: 'hold-train',
        why: '「培育屋监测」暂停催蛋中（' + (hold.short || '普通亲代') + '）：这颗蛋按时间生，喂果交给监测'
      };
    }

    /* ⑦ 没事干：把「为什么」讲清楚（按「最可能卡住玩家的」排先后）
     * v1.137：layShort 提到「没有百变怪」前面 —— 训练队里百变怪本来就在场外，
     * 这时候该说的是「果子不够生蛋，先练级」，不是「没有百变怪」。 */

    /* v1.174:名单里没有未满级的替补、屋里还留着满级成员时,把原因讲明白 ——
     * 不然玩家看到「屋里 4 只一动不动」会以为托管卡住了。 */
    if (keepFullTrain) {
      return {
        op: '', phase: 'keep-full',
        why: '名单里没有未满级的替补:屋里的 ' + trainFullInPen +
          ' 只满级先留着不换下去(名单里一出现未满级的会自动顶上)'
      };
    }
    var why = '';
    if (!cfg.train.length && !cfg.parents.length) why = '名单是空的：先在下面添加宝可梦';
    else if (layShort) why = '蛋位空着，但这颗蛋还差 ' + mins(layShort.remain) + '，手上的果子只够补 ' +
      mins(layShort.cap) + '：先把号位让给「要训练」的，等果子够生蛋再换回蛋亲代';
    else if (parents.length && !ditto) why = '没有百变怪：放不了蛋，只能练级';
    else if (parents.length && !space) why = keep > 0
      ? ('孵化器已填到催蛋上限 ' + eggs.length + '/' + incub + '（留 ' + keep + ' 个空蛋位）：等蛋孵出来')
      : '孵化器满了：等蛋孵出来（或先收蛋）';
    else if (parents.length && slots < 2) why = '培育屋只有 1 个位置：要 2 个才能生蛋';
    else if (!want.length) why = '名单里的人现在都用不上（都在队伍里 / 满级 / 生不了蛋）';
    else why = '已按名单排好，等着就行';
    return { op: '', phase: 'idle', why: why, layShort: !!layShort };
  }

  function paceMs() {
    var cfg = D.cfg || DEFAULT_CFG();
    if (cfg.pace === 0) return 400;
    return PACE_MIN + Math.floor(Math.random() * (PACE_MAX - PACE_MIN));
  }

  /* ---------------- 一拍 ---------------- */
  function tick() {
    if (D.busy) return Promise.resolve();
    if (!D.cfg || !D.cfg.on) return Promise.resolve();
    if (Date.now() < D.nextAt) return Promise.resolve();
    D.busy = true;
    var ext = nsCfg() || {};
    /* v1.120：读监测的运行时暂停态（原来那条「已暂停：和「培育屋监测」的移出百变怪冲突」
     * 整段删掉 —— 监测不再拽百变怪，冲突从根上没了，改成这边自己少放蛋亲代）。 */
    ext.hold = nsHold();
    /* v1.121：「催蛋留几个空蛋位」—— 蛋位「满」的口径和监测的 eggCap() 对齐 */
    ext.keepSlots = nsKeepSlots();
    /* v1.137：监测是不是「果子攒够一颗蛋再喂」—— 是的话这边才按「果子够不够」切队伍 */
    ext.feedFull = nsFeedFull();
    /* v1.125：监测正在喂果时这一拍不换人 */
    ext.feeding = nurseryFeeding();
    return info().then(function (inf) {
      if (!inf || !inf.ok) {
        setStatus('读不到培育屋：' + (D.infoErr || '未连接'), 'err');
        D.nextAt = Date.now() + 4000;
        return null;
      }
      var step = decide(inf, ext);
      /* v1.125：记下这一拍的结论，「培育屋监测」靠它判断换人干完没有 */
      D.step = step || null; D.stepAt = Date.now();
      if (!step || !step.op) {
        /* v1.135：别只说「待命」—— 屋里坐着谁就说什么（玩家原话：
         * 「在训练，就在训练，在用蛋亲代孵蛋就正在蛋亲代孵蛋」）。 */
        setStatus(idleText(inf, D.cfg || DEFAULT_CFG()), 'on');
        D.why = (step && step.why) || '';
        D.nextAt = Date.now() + 2500;
        return null;
      }
      setStatus(phaseText(step, inf), 'on');
      var wait = Math.max(0, paceMs() - (Date.now() - D.actAt));
      return new Promise(function (res) { root.setTimeout(res, wait); }).then(function () {
        D.actAt = Date.now();
        D.nextAt = Date.now() + paceMs();
        /* v1.125：决定之后、动手之前，监测可能刚开始吃果 —— 差这一拍就会把
         * 「换人前」那批人的蛋催出来。这一步只往后挪一拍，不记日志（免得刷屏），
         * 催蛋停下来（BERRY.busy 转假）后下一拍接着换。收蛋照旧放行。 */
        if (step.op !== 'hatch' && nurseryFeeding()) {
          setStatus('等「培育屋监测」喂完果再换人', 'on');
          D.why = '「培育屋监测」正在吃果催蛋：换人往后挪一拍';
          return null;
        }
        return op(Object.assign({ op: step.op }, step.args || {})).then(function (r) {
          if (!r || !r.ok) {
            note('「' + phaseText(step, inf) + '」没成：' + ((r && r.text) || '没有回执'), 'warn');
            setStatus('上一步没成：' + ((r && r.text) || '没有回执'), 'warn');
            return null;
          }
          afterStep(step, r, inf);
          return null;
        });
      });
    }).then(function (x) {
      D.busy = false;
      return x;
    }, function (e) {
      D.busy = false;
      note('内部错误：' + ((e && e.message) || e), 'warn');
    });
  }

  /* ---------------- v1.135：待命时也要说清「现在在干什么」 ----------------
   * 玩家原话：「运行状态不能只显示待命，在训练，就在训练，在用蛋亲代孵蛋就
   * 正在蛋亲代孵蛋」。所以这里直接看培育屋里坐着的是谁：
   *   · 有蛋亲代（名单里的 parents）+ 百变怪 → 正在蛋亲代孵蛋（几只）
   *   · 只有要训练的（名单里的 train）→ 正在训练（几只）
   *   · 屋里没有名单上的人（排队等蛋位 / 等蛋孵出来 / 名单是空的）→ 待命，
   *     具体原因仍然由 decides() 的 why 写在下面那行说明里。
   * 训练与蛋亲代同时在屋里（换人的过渡拍）按「孵蛋」说，因为这时蛋确实在生。 */
  function idleText(inf, cfg) {
    var res = (inf && inf.pen && Array.isArray(inf.pen.residents)) ? inf.pen.residents : [];
    var tSet = {}, pSet = {}, i;
    (cfg.train || []).forEach(function (u) { tSet[String(u)] = 1; });
    (cfg.parents || []).forEach(function (u) { pSet[String(u)] = 1; });
    var nT = 0, nP = 0, ditto = false;
    for (i = 0; i < res.length; i++) {
      var r = res[i];
      if (!r) continue;
      if (num(r.id, 0) === DITTO) { ditto = true; continue; }
      var u2 = String(r.uid);
      if (pSet[u2]) nP++;
      else if (tSet[u2]) nT++;
    }
    if (nP) {
      return '正在蛋亲代孵蛋' + (nP > 1 ? '（' + nP + ' 只）' : '') + (ditto ? '' : ' · 0 号位没百变怪');
    }
    if (nT) return '正在训练' + (nT > 1 ? '（' + nT + ' 只）' : '');
    return '待命';
  }

  function phaseText(step, inf) {
    var byUid = indexPool(inf);
    var nm = function (uid) {
      var m = byUid[String(uid)];
      return m ? ('#' + m.id) : '这只';
    };
    if (step.op === 'hatch') return '收蛋';
    if (step.op === 'put') return '把 ' + nm(step.args.uid) + ' 放进培育屋';
    if (step.op === 'out') return '把 ' + nm(step.args.uid) + ' 领回仓库';
    if (step.op === 'swap') return '用 ' + nm(step.args.uid) + ' 换下 ' + nm(step.args.out);
    if (step.op === 'reorder') return '调整培育屋里的顺序';
    if (step.op === 'berry') return '吃果催蛋';
    if (step.op === 'myrte') return '喂靛莓果';
    return '待命';
  }

  function afterStep(step, r, inf) {
    var byUid = indexPool(inf);
    var nm = function (uid) { var m = byUid[String(uid)]; return m ? ('#' + m.id) : '这只'; };
    if (step.op === 'hatch') {
      D.stats.hatch++;
      var newNm = (r.mon && r.mon.id) ? ('#' + r.mon.id) : '新宝可梦';
      if (r.dup) {
        /* 游戏自己对「重复只」的处理就是转成家族经验（不收进仓库），这里只是如实记一笔 */
        note('收了一颗蛋：' + newNm + ' 图鉴里已经有了（游戏按重复只处理，转成家族经验）');
      } else if (r.mon && r.mon.shiny) {
        D.stats.shiny++;
        note('蛋孵出来了：' + newNm + ' 是异色！', 'good');
      } else if (r.isNew) {
        D.stats.eggs++;
        note('蛋孵出来了：' + newNm + ' 图鉴新增一只', 'good');
      } else {
        note('收了一颗蛋：' + newNm);
      }
    } else if (step.op === 'put') {
      D.stats.put++;
      note('放进培育屋：' + nm(step.args.uid));
    } else if (step.op === 'out') {
      D.stats.out++;
      note('领回仓库：' + nm(step.args.uid));
    } else if (step.op === 'swap') {
      D.stats.swap++;
      note('换人：' + nm(step.args.uid) + ' 替下 ' + nm(step.args.out));
    } else if (step.op === 'reorder') {
      D.stats.reorder++;
    } else if (step.op === 'berry') {
      D.stats.berry++;
      var mins = Math.round(num(r.gained) / 60000);
      note('吃了 1 颗果子' + (mins > 0 ? ('，产蛋提前 ' + mins + ' 分钟') : ''));
    } else if (step.op === 'myrte') {
      D.stats.myrte++;
      note('喂了靛莓果：下一颗蛋的异色率 ×2');
    }
    storeSet(LOG_KEY, D.events.slice(0, 20));
  }

  /* ---------------- 名单编辑 ---------------- */
  function uniq(arr) {
    var out = [], seen = {};
    for (var i = 0; i < arr.length; i++) {
      var v = String(arr[i] || '');
      if (!v || seen[v]) continue;
      seen[v] = 1;
      out.push(v);
    }
    return out;
  }

  function sanitizeCfg(patch) {
    var base = D.cfg || DEFAULT_CFG();
    var out = {
      on: base.on, train: (base.train || []).slice(), parents: (base.parents || []).slice(),
      pace: base.pace === 0 ? 0 : 1
    };
    if (!patch || typeof patch !== 'object') return out;
    if (patch.on != null) out.on = !!patch.on;
    if (patch.pace != null) out.pace = Number(patch.pace) === 0 ? 0 : 1;
    if (Array.isArray(patch.train)) out.train = uniq(patch.train.map(String)).slice(0, MAX_TRAIN);
    if (Array.isArray(patch.parents)) out.parents = uniq(patch.parents.map(String)).slice(0, MAX_PARENTS);
    return out;
  }

  function config(patch) {
    var before = D.cfg || DEFAULT_CFG();
    D.cfg = sanitizeCfg(patch);
    storeSet(CFG_KEY, D.cfg);
    if (patch && patch.on != null && !!patch.on !== !!before.on) {
      if (patch.on) {
        D.actAt = 0; D.nextAt = 0; D.infoAt = 0;
        /* v1.125：刚开还没 decide 过 → switching() 报「还没定型」，监测会先等一读 */
        D.step = null; D.stepAt = 0;
        note('培育屋托管已开启');
        setStatus('已开启，正在读培育屋…', 'on');
      } else {
        note('培育屋托管已关闭');
        setStatus('未开启', 'off');
      }
    }
    return Object.assign({}, D.cfg);
  }

  function start() {
    config({ on: true });
    tick();
    return { ok: true, text: '培育屋托管已开启', cfg: Object.assign({}, D.cfg) };
  }
  function stop(text) {
    config({ on: false });
    if (text) note(text);
    return { ok: true, text: text || '培育屋托管已关闭', cfg: Object.assign({}, D.cfg) };
  }

  function add(kind, uid) {
    var k = kind === 'parents' ? 'parents' : 'train';
    var cur = (k === 'parents' ? (D.cfg.parents || []) : (D.cfg.train || [])).slice();
    var u = String(uid || '');
    if (!u) return { ok: false, text: '没给 uid' };
    if (cur.indexOf(u) >= 0) return { ok: true, text: '已经在名单里了', cfg: Object.assign({}, D.cfg) };
    if (k === 'parents' && cur.length >= MAX_PARENTS) cur.pop();     // 亲代最多 3 只，挤掉最后一个
    cur.push(u);
    var patch = {}; patch[k] = cur;
    config(patch);
    return { ok: true, text: '已加入名单', cfg: Object.assign({}, D.cfg) };
  }

  function del(kind, uid) {
    var k = kind === 'parents' ? 'parents' : 'train';
    var cur = (k === 'parents' ? (D.cfg.parents || []) : (D.cfg.train || [])).slice();
    var u = String(uid || '');
    var ix = cur.indexOf(u);
    if (ix < 0) return { ok: true, text: '不在名单里', cfg: Object.assign({}, D.cfg) };
    cur.splice(ix, 1);
    var patch = {}; patch[k] = cur;
    config(patch);
    return { ok: true, text: '已移出名单', cfg: Object.assign({}, D.cfg) };
  }

  function move(kind, uid, dir) {
    var k = kind === 'parents' ? 'parents' : 'train';
    var cur = (k === 'parents' ? (D.cfg.parents || []) : (D.cfg.train || [])).slice();
    var u = String(uid || '');
    var ix = cur.indexOf(u);
    if (ix < 0) return { ok: false, text: '不在名单里' };
    var step = Number(dir) < 0 ? -1 : 1;
    var to = clamp(ix + step, 0, cur.length - 1);
    if (to === ix) return { ok: true, text: '已经在最' + (step < 0 ? '前' : '后') + '了', cfg: Object.assign({}, D.cfg) };
    cur.splice(ix, 1);
    cur.splice(to, 0, u);
    var patch = {}; patch[k] = cur;
    config(patch);
    return { ok: true, text: '顺序已调整', cfg: Object.assign({}, D.cfg) };
  }

  /* v1.117：`propose()`（一键「推荐」）已按反馈删除 —— 名单完全由玩家自己挑；
   * 候选列表仍按「异色 → 等阶 → 等级」排序（见 popup.js 的 pencyPickHtml），只是不再自动填名单。 */

  function clear() {
    D.stats = { put: 0, out: 0, hatch: 0, shiny: 0, eggs: 0, berry: 0, myrte: 0, swap: 0, reorder: 0 };
    D.events = [];
    storeSet(LOG_KEY, []);
    return { ok: true, text: '统计与日志已清零' };
  }

  function refresh() {
    return info(true).then(function (inf) {
      return { ok: !!inf, text: inf ? '已重新读取培育屋' : (D.infoErr || '读不到培育屋') };
    });
  }

  /* ---------------- 对外状态 ---------------- */
  function state() {
    var inf = D.info;
    var now = Date.now();
    /* 面板每秒来问一次：数据旧了就顺手要一份新的（不阻塞这条回执） */
    if (now - D.infoAt > 2000) { try { info(); } catch (e) { /* ignore */ } }
    if (!D.nsCfg || now - D.nsCfgAt > 15000) { try { nsCfg(); } catch (e2) { /* ignore */ } }
    var ext = D.nsCfg || {};
    var cfg = D.cfg || DEFAULT_CFG();
    var ks = nsKeepSlots();
    /* v1.131：亲代每行要显示「现在几号位 + 下一颗闪光 + 闪光家族 X / Y」。
     * v1.132：号位改成**培育屋真实行号**（0 / 1 / 2 / 3，0 号位是百变怪），
     * 和玩家在屋里看到的一行一行对得上；预测的 1..N 编号先过 slotMapOf 换算。
     * 「下一颗闪光」= 预测里最近一颗落在这个号位上的「闪光亲代 / 吃果闪光亲代」。 */
    function blankOf(u) {
      return {
        uid: String(u), id: 0, level: 0, shiny: false, rank: 0,
        lays: false, noEgg: false, inPen: false, team: false, known: false
      };
    }
    var trainView = inf ? resolveList(inf, cfg.train) : (cfg.train || []).map(blankOf);
    var parentView = inf ? resolveList(inf, cfg.parents) : (cfg.parents || []).map(blankOf);
    var nextBySlot = {};
    (function () {
      var N = root.PCG_NURSERY;
      var nx = null;
      try { nx = (N && typeof N.nextShiny === 'function') ? N.nextShiny() : null; } catch (e9) { nx = null; }
      var rows = (nx && nx.eachList) || [];
      var smap = slotMapOf(inf);
      rows.slice().sort(function (a, b) { return num(a && a.k, 0) - num(b && b.k, 0); })
        .forEach(function (r) {
          if (!r || !r.parent || r.parent.slot == null) return;
          if (r.kind !== 'parent' && r.kind !== 'parentBx') return;
          var raw = num(r.parent.slot, 0);
          var sl = Object.prototype.hasOwnProperty.call(smap, raw) ? smap[raw] : null;
          if (sl == null) return;
          if (!nextBySlot[sl]) nextBySlot[sl] = { k: num(r.k, 0), kind: r.kind };
        });
    })();
    (function () {
      var slotMap = penSlots(inf);
      for (var pi = 0; pi < parentView.length; pi++) {
        var pm = parentView[pi];
        pm.slot = Object.prototype.hasOwnProperty.call(slotMap, String(pm.uid)) ? slotMap[String(pm.uid)] : null;
        var fs = famState(pm.id);
        pm.famDone = !!(fs && fs.done);
        pm.famGot = fs ? fs.got : 0;
        pm.famTotal = fs ? fs.total : 0;
        var nx2 = (pm.slot != null) ? nextBySlot[pm.slot] : null;
        pm.nextK = nx2 ? nx2.k : null;
        pm.nextKind = nx2 ? nx2.kind : '';
      }
    })();
    var st = {
      ok: !!inf,
      on: !!cfg.on,
      status: D.status,
      tone: D.tone,
      why: D.why,
      cfg: Object.assign({}, cfg),
      stats: Object.assign({}, D.stats),
      events: D.events.slice(0, 12),
      lists: {
        train: trainView,
        parents: parentView
      },
      pool: inf ? (inf.pool || []) : [],
      pen: inf ? inf.pen : null,
      items: inf ? (inf.items || {}) : {},
      flags: inf ? (inf.flags || {}) : {},
      ext: {
        autoHatch: !!ext.autoHatch, eggTakeAll: !!ext.eggTakeAll,
        eggBerry: !!ext.eggBerry, skipPlain: !!ext.skipPlain,
        /* v1.121：催蛋留几个空蛋位 / 对应的蛋槽上限（面板的「蛋亲代」说明按这个写） */
        keepSlots: ks,
        eggCap: (function () {
          var inc = Math.max(1, num(inf && inf.pen && inf.pen.open && inf.pen.open.eggs, 1));
          return Math.max(0, inc - ks);
        })(),
        /* v1.120：监测现在暂停催蛋吗（面板据此显示「这一拍只放要训练的」） */
        hold: (function () { var h = nsHold(); return h ? { kind: h.kind, k: h.k, short: h.short, penHold: true } : null; })(),
        /* v1.125：这一拍还有没有换人要干（监测的催蛋靠它让路） */
        switching: switching().switching,
        /* v1.137：这一拍是不是「果子不够生一颗蛋 → 先让要训练的练级」
         * （培育屋那张卡的「一句人话」按它写：果子够了一颗蛋就自动切回蛋亲代） */
        layShort: !!(D.step && D.step.layShort),
        feedFull: nsFeedFull()
      },
      err: D.infoErr || ''
    };
    return st;
  }

  function load() {
    storeGet(CFG_KEY, function (saved) {
      D.cfg = sanitizeCfg(saved || {});
      if (!saved) storeSet(CFG_KEY, D.cfg);
      storeGet(LOG_KEY, function (logs) {
        if (Array.isArray(logs)) D.events = logs.slice(0, LOG_MAX);
        D.loaded = true;
        /* v1.135：**不管托管开没开，页面一起来就先读一遍培育屋** ——
         * 面板上的两份名单和候选池本来就是「打开就该有」的东西，
         * 以前只在「已开启」时才读，于是没开托管的玩家得先点一下开关才看得到宝可梦。
         * 读不读得到只跟游戏页有没有加载完有关，跟这个开关无关。 */
        if (D.cfg.on) setStatus('已开启，正在读培育屋…', 'on');
        prefetchInfo();
        if (D.cfg.on) { info().then(function () { tick(); }); }
      });
    });
  }
  load();

  try {
    if (root.setInterval) {
      root.setInterval(function () {
        try { tick(); } catch (e) { /* ignore */ }
      }, 1400);
    }
  } catch (e) { /* 非浏览器环境 */ }

  root.PCG_PENCY = {
    state: state,
    config: config,
    start: start,
    stop: stop,
    add: add,
    del: del,
    move: move,
    clear: clear,
    refresh: refresh,
    /* v1.125：「培育屋监测」读这个决定「能不能喂果」——换人没干完就先别喂 */
    switching: switching,
    CFG_KEY: CFG_KEY,
    LOG_KEY: LOG_KEY,
    /* 下载版：纯判定逻辑导出来给沙箱测试（不参与线上流程） */
    _test: {
      decide: decide,
      sanitizeCfg: sanitizeCfg,
      resolveList: resolveList,
      indexPool: indexPool,
      phaseText: phaseText,
      /* v1.131：亲代排位（预测号位 / 家族满没满）与果子够不够的判定
       * v1.132：号位换算（slotMapOf，预测 1..N → 屋里真实行号）与靛莓果闸（bxNextHit） */
      orderParents: orderParents, predSlots: predSlots, penSlots: penSlots, slotMapOf: slotMapOf,
      bxNextHit: bxNextHit,
      famState: famState, mins: mins,
      /* v1.135：待命时的「正在训练 / 正在蛋亲代孵蛋」文案（沙箱逐分支验） */
      idleText: idleText,
      nsKeepSlots: nsKeepSlots,
      nsFeedFull: nsFeedFull,
      switching: switching,
      nurseryFeeding: nurseryFeeding,
      tick: tick,
      D: D,
      setInfo: function (i) {
        /* v1.135：外部塞进来一份「刚读到的」数据时，序号也往前走一格，
         * 让还在路上的旧回执作废（沙箱用它模拟「页面的回执晚到」）。 */
        D.infoSeq = (D.infoSeq || 0) + 1;
        D.info = i; D.infoAt = Date.now();
      },
      reset: function () { D.busy = false; D.nextAt = 0; D.actAt = 0; D.stats = { put: 0, out: 0, hatch: 0, shiny: 0, eggs: 0, berry: 0, myrte: 0, swap: 0, reorder: 0 }; D.events = []; }
    }
  };
})(typeof window !== 'undefined' ? window : this);
