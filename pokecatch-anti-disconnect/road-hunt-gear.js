/* Poke'Catch 伊布助手 —— 路闪辅助(v1.179)
 *
 * 这个文件只做三件事,全部围绕「路闪」这一条主线:
 *
 *   一、自适应草丛定位(喂给 road-hunt.js)
 *       指定路闪捕捉的老逻辑是「k 还剩 lead 场就切去目标章」,但切过去之后
 *       只能靠 dex-hunter 自己一节一节找草丛 —— 目标在章节中间、甚至靠后时,
 *       这段走路时间白白消耗掉本该用来撞闪光的 k。
 *       这里按离线出没表(spawns)算:
 *         · 这只宝可梦在**哪些章**刷得出来,每章的期望出没率多少;
 *         · 只在「无天气 / 时段 / 季节限制」的出没点里挑(base 池里有的才叫无条件);
 *         · 这一章里从第一片草丛开始数,第几个野生刷新点(lane)才是它;
 *         · 到站需要消耗多少 k(前面几片草丛 × 每片草丛的野怪数);
 *       于是「提前量」不再是拍的 5 场,而是 = 走到目标草丛要消耗的 k + 余量。
 *
 *   二、悬浮窗看板
 *       把上面算出来的「去第几章 · 第几片草丛 · 还差多少 k 到站 · 到站后还差多少」
 *       直接画在游戏页上,拖动 / 折叠走 hud-panel 的同一套。
 *
 *   三、路闪提前暂停(与指定路闪捕捉互斥)
 *       到提前场次停掉互斥任务，把队伍成员换回 PC，通过侧栏重新挑战。
 *       确认空队冒险页后才提示「即将路闪」，不改变地图循环设置。
 *
 * 只读存档 / 离线表,写自己的 chrome.storage;点页面一律走游戏自己的开关
 * (.pg-loop 的 role=switch),不碰存档、不改存档字段。
 */
(function (root) {
  'use strict';
  if (!root || root.PCG_ROAD_GEAR) return;

  var CFG_KEY = 'pcgRoadGearV1';

  /* ------------------------------------------------------------------ *
   * 0. 配置
   * ------------------------------------------------------------------ *
   * pauseLead 是「路闪提前暂停」的提前量(场),默认 30;
   * pauseOn 是它自己的开关,和「指定路闪捕捉」互斥(content 那边统一拦)。 */
  var DEFAULT = {
    pauseOn: false,
    pauseLead: 30,
    hud: true,
    /* autoLead = 自适应提前量。true 时 ignore cfg.lead,由草丛距离算。 */
    autoLead: true,
    /* 手动兜底:autoLead 算不出来(数据缺 / 该章没解锁)时用这个 */
    manualLead: 30
  };
  var cfg = Object.assign({}, DEFAULT);

  var S = {
    /* ---- 自适应定位结果 ---- */
    ready: false, why: '',
    target: '', targetId: 0, targetName: '',
    chapter: -1, chapterLabel: '', step: -1, stepLabel: '',
    laneIndex: 0,          // 本章第几片草丛(1 起)
    laneTotal: 0,          // 本章一共几片能刷出它的草丛
    lanePct: 0,            // 选中那一片的出没率
    costK: 0,              // 从章节入口走到那片草丛要消耗多少场
    leadNeed: 0,           // 自适应提前量 = costK + 余量
    spots: [],             // 全部候选(给面板 / 看板列)
    /* ---- 路闪提前暂停 ---- */
    pauseOn: false, pausePhase: 'idle', pauseNote: '',
    pauseLead: 30, pauseAt: 0, pauseAskK: null, pauseFiredFor: null,
    pauseTries: 0
  };

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d == null ? 0 : d); }
  function txt(v) { return String(v == null ? '' : v).trim(); }
  function data() { return root.PCG_DEX_DATA || null; }
  function dx() { return root.PCG_DEX || null; }
  function rs() { return root.PCG_ROAD_SHINY || null; }
  function hunt() { return root.PCG_ROAD_HUNT || null; }
  function save() {
    try { return root.PCG_SAVE && root.PCG_SAVE.read(); } catch (e) { return null; }
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ------------------------------------------------------------------ *
   * 1. 出没点筛选:只要「无天气 / 时段 / 季节限制」的那些
   * ------------------------------------------------------------------ *
   * spawns 行的字段(见 dex-data.js 头部注释):
   *   conds   条件池里权重 > 0 的条件(rain / storm / sun / snow / sand / fog / night ...)
   *   only=1  基础池里没有它,只在条件池出现 → 这些条件是硬限制,排除
   *   off     base 里有它,但这些条件下权重被写成 0 → 说明它本身是无条件物种(留着)
   *   seasons 季节限定(合众),有就排除(用户要求:无季节限制)
   *
   * 所以「无任何限制」= !only && !seasons。off 不算限制,它只说明某些天气刷不到,
   * 但这只本身在 base 池里 —— 任何天气都可能遇到,正是我们要的。 */
  function unrestricted(sp) {
    if (!sp) return false;
    if (num(sp.only, 0) === 1) return false;                     // 只在条件池里出现
    if (Array.isArray(sp.seasons) && sp.seasons.length) return false;  // 季节限定
    return true;
  }

  /* 章节里这一只的「野生刷新点序号」。
   * 游戏的时间线是按 STORY.CHAPTERS[ch].steps 顺序生成的:
   *   · 每个 wild 步骤生成 w 个野生刷新点(w = 该步野怪数);
   *   · 训练家 / 道具 / 治疗步不消耗野生点。
   * 所以「第几片草丛」= 这一步之前所有 wild 步的 w 之和 + 1。
   * 同一章里一只宝可梦可能在好几处地段刷出来,按时间线顺序各算一片。 */
  function laneOf(ch) {
    var D = data();
    if (!D || typeof D.chapter !== 'function') return null;
    var c = D.chapter(ch);
    if (!c || !Array.isArray(c.st)) return null;
    var lane = 0, out = [];
    for (var i = 0; i < c.st.length; i++) {
      var st = c.st[i] || {};
      var w = num(st.w, 0);
      if (w > 0) {
        out.push({ step: i, w: w, laneFrom: lane + 1, laneTo: lane + w,
          label: st.n || ('第 ' + (i + 1) + ' 节') });
        lane += w;
      }
    }
    return { steps: out, total: lane };
  }

  /* ------------------------------------------------------------------ *
   * 2. 核心:算「这只宝可梦最该去哪一章的哪一片草丛」
   * ------------------------------------------------------------------ *
   * 排序口径(用户要求:优先出没概率高 + 无天气 / 时段 / 季节限制):
   *   1 只取 unrestricted() 的出没点;一个都没有 → 退回「全部出没点」并标注,
   *     这样季节限定 / 天气限定的宝可梦照样能用(只是没法挑「无条件」的)。
   *   2 章节要已解锁(可以进去)。
   *   3 同一章里取**出没率最高**的那一片,作为这一章的代表。
   *   4 章与章之间:**先比出没率**(用户口径「优先出没概率高」),
   *     概率并列(差 < 0.5 个百分点)时才比「走到这片草丛要消耗多少场」——
   *     同样概率当然是靠前的更划算。
   *   5 出没率与距离都一样的,取章节靠前的(解锁早、等级够)。
   *
   * 为什么不能纯按概率:概率最高的那片如果排在第 30 片草丛,走到它就把 k
   * 全部吃掉了,到站时闪光已经过去。所以「概率优先」配一个「并列看距离」,
   * 剩下的交给提前量(提前量本身就会把走过去的场数算进去)。 */
  function planFor(id, saveNow) {
    var D = data();
    if (!D) return { ready: false, why: '离线图鉴数据表没加载,刷新一次游戏页' };
    if (!id) return { ready: false, why: '先填要捕捉的宝可梦' };
    var spawns = (typeof D.spawnsOf === 'function') ? (D.spawnsOf(id) || []) : [];
    if (!spawns.length) {
      return { ready: false, why: (D.name ? D.name(id) : ('#' + id)) + ' 没有野外出没点(需要进化 / 孵蛋 / 任务获取)' };
    }
    var unlocked = num((saveNow && saveNow.adv && saveNow.adv.unlocked), 0);
    var clean = [], any = [];
    for (var i = 0; i < spawns.length; i++) {
      var sp = spawns[i];
      if (!sp) continue;
      var ch = num(sp.ch, -1), step = num(sp.step, -1);
      if (ch < 0 || step < 0) continue;
      /* 没野生池的步骤(只有训练家 / 剧情)不算草丛 —— 跟 dex-hunter 的 stepHasWild 同口径 */
      if (typeof D.hasWild === 'function' && !D.hasWild(ch, step)) continue;
      var lay = laneOf(ch);
      if (!lay) continue;
      var hitLane = null;
      for (var k = 0; k < lay.steps.length; k++) {
        if (lay.steps[k].step === step) { hitLane = lay.steps[k]; break; }
      }
      if (!hitLane) continue;
      var row = {
        ch: ch,
        chapterLabel: (typeof D.chapterName === 'function') ? D.chapterName(ch) : ('第 ' + (ch + 1) + ' 章'),
        chapterRegion: (typeof D.chapterRegion === 'function') ? D.chapterRegion(ch) : '',
        step: step,
        stepLabel: (typeof D.stepName === 'function') ? (D.stepName(ch, step) || hitLane.label) : hitLane.label,
        /* 第几片草丛:这一节在整章野生刷新点里的起止 */
        laneFrom: hitLane.laneFrom,
        laneTo: hitLane.laneTo,
        /* 走到这一片之前要打掉的野生数 = laneFrom - 1 */
        costK: Math.max(0, hitLane.laneFrom - 1),
        laneTotal: lay.total,
        pct: num(sp.pct, 0),
        conds: Array.isArray(sp.conds) ? sp.conds.slice(0) : [],
        only: num(sp.only, 0) === 1,
        seasons: Array.isArray(sp.seasons) ? sp.seasons.slice(0) : [],
        open: ch <= unlocked
      };
      row.clean = unrestricted(sp);
      any.push(row);
      if (row.clean) clean.push(row);
    }
    var pool = clean.length ? clean : any;
    var usedFallback = !clean.length;
    if (!pool.length) {
      return { ready: false, why: '这只宝可梦的野外出没点都不在任何可刷的章节里' };
    }
    /* 只在已解锁的章节里挑;一个都没解锁就退全部(面板提示「地图未开放」) */
    var open = pool.filter(function (r) { return r.open; });
    var usable = open.length ? open : pool;
    var locked = !open.length;

    /* 同一章里只留「出没率最高」的那一片;
     * 概率一样时留靠前的(走得少,到站更准)。 */
    var bestOfCh = {};
    for (var j = 0; j < usable.length; j++) {
      var r = usable[j];
      var cur = bestOfCh[r.ch];
      if (!cur || r.pct > cur.pct + 1e-9 ||
          (Math.abs(r.pct - cur.pct) <= 1e-9 && r.laneFrom < cur.laneFrom)) {
        bestOfCh[r.ch] = r;
      }
    }
    var ranked = Object.keys(bestOfCh).map(function (k2) { return bestOfCh[k2]; });
    var PCT_TIE = 0.005;      // 概率差 0.5 个百分点以内算并列
    ranked.sort(function (a, b) {
      /* 先按「无条件」优先(有条件的那批只在兜底时才会进来) */
      if (!!b.clean !== !!a.clean) return (b.clean ? 1 : 0) - (a.clean ? 1 : 0);
      /* 再按出没率(用户口径:优先概率高) */
      if (Math.abs(b.pct - a.pct) > PCT_TIE) return b.pct - a.pct;
      /* 概率并列 → 走到的场数少的优先 */
      if (a.costK !== b.costK) return a.costK - b.costK;
      /* 最后按章节靠前 */
      return a.ch - b.ch;
    });

    var pick = ranked[0];
    pick.allSpots = usable.slice(0).sort(function (a, b) {
      if (a.ch !== b.ch) return a.ch - b.ch;
      return a.laneFrom - b.laneFrom;
    });
    pick.ranked = ranked;
    pick.locked = locked;
    pick.usedFallback = usedFallback;
    pick.cleanCount = clean.length;
    pick.anyCount = any.length;
    return pick;
  }

  /* 自适应提前量:
   *   要提前多少场开始往目标草丛走?
   *   = 走到那片草丛要消耗的 k(costK)
   *   + 余量(进章 / 找草丛 / 战斗动画的缓冲,按 3 场给)
   *   下限 3(再小就没意义了 —— 一进章就已经过了),上限 99。
   * 这样当 k 还剩 leadNeed 场时出发,走到草丛那一刻差不多正好用掉 costK,
   * 剩下的就都是「在目标草丛里撞 k」。 */
  function leadOf(pick) {
    if (!pick || pick.ready === false) return cfg.manualLead;
    var costK = num(pick.costK, 0);
    var margin = 3;
    var lead = costK + margin;
    if (lead < 3) lead = 3;
    if (lead > 99) lead = 99;
    return Math.round(lead);
  }

  /* ------------------------------------------------------------------ *
   * 3. 状态快照(给面板 / 看板 / road-hunt 共用)
   * ------------------------------------------------------------------ */
  function snapshot() {
    var saveNow = save();
    var R = rs();
    var curK = null, nextGap = null;
    if (R && saveNow) {
      try {
        var b = R.wildBase(saveNow);
        if (b && b.ready) curK = b.base;
      } catch (e) { /* ignore */ }
    }
    var tgt = txt(cfg.pauseTarget || '');
    /* 目标优先取「指定路闪捕捉」填的那只(两个功能是配套的) */
    var H = hunt();
    if (H && typeof H.state === 'function') {
      try {
        var hs = H.state();
        if (hs && hs.targetName) tgt = hs.target || hs.targetName;
      } catch (e) { /* ignore */ }
    }
    var pick = tgt ? planFor(resolveId(tgt), saveNow) : { ready: false, why: '还没填要捕捉的宝可梦' };
    S.ready = !!pick && pick.ready !== false;
    S.why = S.ready ? '' : ((pick && pick.why) || '');
    if (S.ready) {
      S.targetId = resolveId(tgt);
      S.targetName = (data() && data().name && data().name(S.targetId)) || tgt;
      S.chapter = pick.ch;
      S.chapterLabel = pick.chapterLabel;
      S.step = pick.step;
      S.stepLabel = pick.stepLabel;
      S.laneIndex = pick.laneFrom;
      S.laneTotal = pick.laneTotal;
      S.lanePct = pick.pct;
      S.costK = pick.costK;
      S.spots = pick.allSpots || [];
      S.autoLead = leadOf(pick);
    } else {
      S.spots = [];
      S.autoLead = cfg.manualLead;
    }
    S.target = tgt;
    S.curK = curK;
    S.leadNeed = cfg.autoLead === false ? cfg.manualLead : S.autoLead;
    S.locked = !!(pick && pick.locked);
    S.usedFallback = !!(pick && pick.usedFallback);
    S.cfg = { pauseOn: cfg.pauseOn, pauseLead: cfg.pauseLead, hud: cfg.hud,
      autoLead: cfg.autoLead, manualLead: cfg.manualLead };
    S.pauseLead = cfg.pauseLead;
    return S;
  }
  function resolveId(t) {
    var D = dx();
    if (!D || !D.util) return 0;
    var ids = [];
    try {
      ids = typeof D.util.wantIds === 'function' ? D.util.wantIds(t) : (D.util.resolveIds ? D.util.resolveIds(t) : []);
    } catch (e) { ids = []; }
    return num(ids && ids[0], 0);
  }

  /* ------------------------------------------------------------------ *
   * 4. 游戏原生开关:章节循环键 / 联盟循环键
   * ------------------------------------------------------------------ *
   * 游戏自己在每个章节行里画了一颗循环键(角色是 role=switch):
   *   <span class="pg-loop on" data-loop="12" role="switch" aria-checked="true">
   * 联盟那一行是 data-loop="L"。点它就是游戏自己的 toggleLoop ——
   * 跟玩家手点完全等价,插件不碰存档、不改任何字段。
   *
   * 注意:这颗键只在**地图页**渲染(而且当前地区的列表里才有)。
   * 所以要操作它,得先打开地图、必要时切到对应地区。 */
  function loopEl(key) {
    try {
      return document.querySelector('.pg-loop[data-loop="' + key + '"]');
    } catch (e) { return null; }
  }
  function loopOn(el) {
    if (!el) return false;
    return el.classList.contains('on') || el.getAttribute('aria-checked') === 'true';
  }
  /* v1.182:只点**一次**。
   * 以前这里 .click() 之后又手调一次 onclick —— 两下正好把开关翻回去
   * (点开→点关),于是「关循环」看着点过了、实际一颗没关,
   * 「开联盟」也是同一个毛病。.click() 本身就会派发到 onclick,
   * 对 span 也一样(role=switch 不拦合成点击),所以只留最基本的那一次。 */
  function tapLoop(el) {
    if (!el) return false;
    try {
      if (typeof el.click === 'function') { el.click(); return true; }
      if (typeof el.onclick === 'function') {
        el.onclick(new MouseEvent('click', { bubbles: true }));
        return true;
      }
      return false;
    } catch (e) { return false; }
  }
  /* 把地图上**所有**章节的循环键关掉。只动 on 的那些,省的触发游戏重绘。
   * 注意:游戏的地图一次只渲染**当前地区**的章节行,别的地区要切过去才有 ——
   * 所以这里做两遍:先清当前地区,再依次切到另外四个地区各清一遍
   * (allRegions 默认 true;单地区清理留给只需要「本地区干净」的场合)。
   * 这是异步的:切地区要等游戏重绘。 */
  var ALL_REGIONS = ['kanto', 'johto', 'hoenn', 'sinnoh', 'unova'];
  /* 把这一屏上**所有**循环键关掉。
   * v1.182 重写:游戏点一下循环键就会整片重绘地图(节点被换掉),
   * 以前先 snapshot 元素数组再逐个点 —— 第一下点完,剩下的全成了
   * 脱离文档的旧节点,点了等于没点。所以现在按「key 清单」走,
   * 每关一颗都重新查一次页面,并且回读确认真的关掉了。 */
  function clearLoopsHere() {
    var out = { tried: 0, off: 0, keys: [], missed: [] };
    var keys = [];
    try {
      var els = document.querySelectorAll('.pg-loop[data-loop]');
      for (var i = 0; i < els.length; i++) {
        var k = els[i].getAttribute('data-loop');
        if (k != null && keys.indexOf(k) < 0) keys.push(k);
      }
    } catch (e) { return out; }
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      /* 联盟那颗键不在这步关 —— 「关全部循环」指章节循环,联盟是下一步要**打开**的。
       * 以前一起关,后面再打开也算对;但中间任何一步失败就变成「联盟也关了」,
       * 玩家看到的正是「既不取消循环、也不勾联盟」。 */
      if (String(key)[0] === 'L') continue;
      var el = null;
      try { el = document.querySelector('.pg-loop[data-loop="' + key + '"]'); }
      catch (e2) { el = null; }
      if (!el || !loopOn(el)) continue;          // 已经是关的(或这一轮没渲染出来)
      out.tried++;
      if (!tapLoop(el)) { out.missed.push(key); continue; }
      /* 回读:重绘会把节点换掉,必须按 key 重新取 */
      var after = null;
      try { after = document.querySelector('.pg-loop[data-loop="' + key + '"]'); }
      catch (e3) { after = null; }
      if (after && loopOn(after)) out.missed.push(key);
      else { out.off++; out.keys.push(key); }
    }
    return out;
  }
  async function clearAllLoops(deep) {
    var total = { tried: 0, off: 0, regions: 0, missed: [] };
    var first = clearLoopsHere();
    total.tried += first.tried; total.off += first.off; total.regions = 1;
    if (first.missed && first.missed.length) total.missed = total.missed.concat(first.missed);
    if (deep === false) return total;
    /* 深清:切地区逐个清。切之前先记下当前地区,清完尽量切回来。 */
    for (var i = 0; i < ALL_REGIONS.length; i++) {
      var ok = await showRegion(ALL_REGIONS[i]);
      if (!ok) continue;
      await sleep(260);
      var r = clearLoopsHere();
      total.tried += r.tried; total.off += r.off; total.regions++;
      if (r.missed && r.missed.length) total.missed = total.missed.concat(r.missed);
    }
    return total;
  }
  /* 玩家此刻停在哪张地区卡上(读不到就退回存档里的章节所属地区) */
  function currentRegionKey() {
    try {
      var a = document.querySelector('.rg.active[data-rg]');
      if (a) return String(a.getAttribute('data-rg'));
    } catch (e) { /* ignore */ }
    try {
      var MC = root.PCG_MAP_CYCLE;
      if (MC && typeof MC.regionNow === 'function') {
        var r = MC.regionNow(save());
        if (r) return String(r);
      }
    } catch (e2) { /* ignore */ }
    return '';
  }
  /* 联盟那颗循环键的 data-loop 不恒为 "L"。游戏的 loopKey():
   *   关都 → "L";城都 / 丰缘 / 神奥 / 合众 → "L:johto" / "L:hoenn" / "L:sinnoh" / "L:unova"
   * 以前只查 "L",在关都以外一颗都找不到,'联盟循环没点上' 就是这么来的。 */
  function leagueLoopEl() {
    try {
      var el = loopEl('L');
      if (el) return el;
      var all = document.querySelectorAll('.pg-loop[data-loop^="L"]');
      return (all && all.length) ? all[0] : null;
    } catch (e) { return null; }
  }
  /* 打开联盟那一颗循环键(需要地图停在有联盟的区域) */
  function setLeagueLoop(on) {
    var el = leagueLoopEl();
    if (!el) return false;
    var want = on !== false;
    if (loopOn(el) === want) return true;
    /* 点一下游戏自己的开关,再回读确认 —— 重绘会把节点换掉,不能拿旧引用判断 */
    if (!tapLoop(el)) return false;
    var again = leagueLoopEl();
    if (again) return loopOn(again) === want;
    return true;
  }

  /* 打开地图页。地图标签 / 返回键的写法跟 content.js 里的 legOpenMap 一致。 */
  async function openMap() {
    try {
      if (typeof root.PCG_SCREEN_HOST === 'object' && root.PCG_SCREEN_HOST.hold) {
        root.PCG_SCREEN_HOST.hold('roadgear', 20000);
      }
    } catch (e) { /* ignore */ }
    var act = activeScreen();
    if (act === 'map') return true;
    var tab = document.querySelector('#tabs [data-screen="map"]') ||
      document.querySelector('#side [data-screen="map"]');
    if (tab) { try { tab.click(); } catch (e) { /* ignore */ } await sleep(600); }
    if (activeScreen() !== 'map') {
      /* 冒险页右上角那颗地图键 */
      var btn = document.querySelector('#chapter-btn, #map-btn, .map-btn');
      if (btn) { try { btn.click(); } catch (e2) { /* ignore */ } await sleep(600); }
    }
    return activeScreen() === 'map';
  }
  function activeScreen() {
    try {
      var el = document.querySelector('.screen.active');
      if (!el || !el.id) return '';
      return String(el.id).replace(/^screen-/, '');
    } catch (e) { return ''; }
  }
  /* 切到某个地区的地图列表(.rg[data-rg] 那张卡) */
  async function showRegion(rg) {
    if (!rg) return false;
    var card = null;
    try {
      card = document.querySelector('.rg.open[data-rg="' + rg + '"]') ||
        document.querySelector('.rg[data-rg="' + rg + '"]:not(.locked)');
    } catch (e) { card = null; }
    if (!card) return false;
    if (!card.classList.contains('active')) {
      try { card.click(); } catch (e2) { /* ignore */ }
      await sleep(500);
    }
    return true;
  }

  /* 进联盟页面:点联盟那一行(.mp-row[data-ch="L"]),详情页就展开。
   * 详情页里那颗「再次挑战联盟」是游戏自己的按钮,这里只负责把页面切过去,
   * 不替玩家开打(用户要的就是「把页面停在联盟,人自己点」)。 */
  async function openLeaguePage() {
    if (!await openMap()) return { ok: false, why: '地图页打不开' };
    var row = findLeagueRow();
    if (!row) {
      /* 当前地区没有联盟行 → 依次试五个地区。
       * 切完地区游戏会重绘,等一拍再查。 */
      var regs = ['kanto', 'johto', 'hoenn', 'sinnoh', 'unova'];
      for (var i = 0; i < regs.length; i++) {
        await showRegion(regs[i]);
        await sleep(320);
        row = findLeagueRow();
        if (row) break;
      }
    }
    if (!row) return { ok: false, why: '这张地图上找不到联盟入口' };
    try {
      if (!row.classList.contains('sel')) { row.click(); await sleep(500); }
    } catch (e4) { /* ignore */ }
    return { ok: true };
  }
  /* 联盟那一行:data-ch 恒为 "L"。
   * 注意列表可能是折叠的(.mp-list 里按章分组),所以别限定在一个容器里。 */
  function findLeagueRow() {
    try {
      return document.querySelector('.mp-row[data-ch="L"]');
    } catch (e) { return null; }
  }

  /* ------------------------------------------------------------------ *
   * 5. 路闪提前暂停
   * ------------------------------------------------------------------ *
   * 触发条件:k 距离下一个闪光点还剩 <= pauseLead 场,且这一次 k 还没处理过。
   * 停止互斥任务 → 队伍成员逐只拖入 PC → 侧栏重新挑战 → 确认冒险空队提示。
   * 到点还没闪:下一颗 k 还没到、但当前这颗已经过去 → 自己取消,不挂着。
   */
  var PAUSE_LOCK = false;
  var pauseEpoch = 0;
  function protectedBattle() {
    var guard = root.PCG_SHINY_GUARD;
    return !guard || typeof guard.blocked !== 'function' || guard.blocked();
  }
  function dragToPC(slot, grid) {
    function center(el) {
      var r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) throw Error('队伍或 PC 拖放区不可见');
      return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    }
    function pointer(el, type, point) {
      el.dispatchEvent(new PointerEvent(type, Object.assign({ bubbles: true, pointerId: 181,
        pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1 }, point)));
    }
    var from = center(slot), to = center(grid);
    pointer(slot, 'pointerdown', from);
    try { pointer(document, 'pointermove', to); }
    finally { pointer(document, 'pointerup', to); }
  }
  async function firePause(k) {
    if (!cfg.pauseOn || PAUSE_LOCK || S.pauseAskK === k || S.pauseFiredFor === k || protectedBattle()) return;
    PAUSE_LOCK = true;
    var epoch = pauseEpoch;
    S.pauseAskK = k;
    S.pausePhase = 'firing';
    S.pauseNote = '正在换下队伍成员';
    S.pauseAt = Date.now();
    function guardStep() {
      if (!cfg.pauseOn || epoch !== pauseEpoch) throw Error('暂停操作已取消');
      if (protectedBattle()) throw Error('闪光保护中，已停止操作');
    }
    async function waitFor(read, why) {
      for (var i = 0; i < 31; i++) {
        guardStep();
        var value = read();
        if (value) return value;
        if (i < 30) await sleep(80);
      }
      throw Error(why);
    }
    function slots() { return document.querySelector('#screen-team.active #team-slots'); }
    function restart() { return document.querySelector('#side-chapter [data-side-restart]'); }
    try {
      root.PCG_EXCLUSIVE_STOP('roadgear');
      if (hunt() && hunt().state().armed) throw Error('指定路闪捕捉仍在运行');
      if (root.PCG_SCREEN_HOST && root.PCG_SCREEN_HOST.hold) root.PCG_SCREEN_HOST.hold('roadgear', 30000);
      guardStep();
      if (!restart()) throw Error('侧栏没有重新挑战入口');
      if (!slots()) document.querySelector('#tabs [data-screen="team"]').click();
      await waitFor(slots, '队伍页未打开');
      for (;;) {
        guardStep();
        var list = slots(), member = list && list.querySelector('.slot.filled[data-team-uid]');
        if (!member) {
          if (!list || !list.children.length || !Array.from(list.children).every(function (el) { return el.matches('.slot.empty'); })) throw Error('未确认队伍槽位全空');
          break;
        }
        var uid = member.dataset.teamUid;
        dragToPC(member, document.querySelector('#screen-team.active #pc-grid'));
        await waitFor(function () { return slots() && !Array.from(slots().querySelectorAll('[data-team-uid]')).some(function (el) { return el.dataset.teamUid === uid; }); }, '成员未换下，请检查 PC 容量');
      }
      guardStep();
      var button = restart();
      if (!button) throw Error('侧栏重新挑战入口已消失');
      button.click();
      await waitFor(function () { return document.querySelector('#screen-adventure.active #adv-empty:not([hidden])'); }, '重新挑战后未确认空队冒险页');
      guardStep();
      S.pauseFiredFor = k;
      S.pausePhase = 'fired';
      S.pauseNote = '队伍已换下，已停在空队冒险页';
      toastWarn('即将路闪:k=' + k, S.pauseNote);
    } catch (e) {
      if (!cfg.pauseOn || epoch !== pauseEpoch) return;
      S.pausePhase = 'error';
      S.pauseNote = '切换失败:' + ((e && e.message) || e);
      toastWarn('路闪提前暂停出错', S.pauseNote);
    } finally {
      PAUSE_LOCK = false;
      try {
        if (typeof root.PCG_SCREEN_HOST === 'object' && root.PCG_SCREEN_HOST.free) {
          root.PCG_SCREEN_HOST.free('roadgear');
        }
      } catch (e2) { /* ignore */ }
    }
  }

  /* 页面上的提示条(用游戏自己的 #toasts 容器)。
   * v1.182:样式自己带 —— 以前 .pcg-roadgear-toast 只写在 popup.css 里,
   * 那是弹窗的样式表,游戏页根本没有,所以提示条出来了也是一行裸文字,
   * 看着像「没弹」。这里把样式一次性注进 <head>,只注一次。 */
  function toastCss() {
    if (document.getElementById('pcg-roadgear-toast-css')) return;
    try {
      var st = document.createElement('style');
      st.id = 'pcg-roadgear-toast-css';
      st.textContent =
        '.pcg-roadgear-toast{padding:9px 12px;border-radius:10px;font-size:12px;' +
        'line-height:1.55;background:rgba(24,20,10,.96);color:#f4e6c0;' +
        'border:1px solid rgba(255,196,64,.55);box-shadow:0 6px 20px rgba(0,0,0,.45);' +
        'margin-top:8px;max-width:min(420px,86vw);animation:pcgRgToast .22s ease-out}' +
        '.pcg-roadgear-toast b{display:block;font-size:12.5px;margin-bottom:2px;color:#ffcf5c}' +
        '.pcg-roadgear-toast span{display:block;font-size:10.5px;opacity:.85}' +
        '@keyframes pcgRgToast{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { /* ignore */ }
  }
  function toastWarn(title, sub) {
    toastCss();
    try {
      var host = document.getElementById('toasts');
      if (!host) return;
      var el = document.createElement('div');
      el.className = 'pcg-roadgear-toast';
      el.innerHTML = '<b>' + esc(title) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '');
      host.appendChild(el);
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 9000);
    } catch (e) { /* ignore */ }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  /* 每秒检查一次:只在暂停开着 + k 快到的时候动手 */
  function pauseTick() {
    if (!cfg.pauseOn) { S.pauseOn = false; return; }
    S.pauseOn = true;
    if (PAUSE_LOCK) return;
    var saveNow = save();
    var R = rs();
    if (!saveNow || !R) return;
    var sc = null;
    try { sc = R.scan(saveNow, 40); } catch (e) { return; }
    if (!sc || !sc.ready) return;

    /* 收尾:已经处理过的那颗 k 被走过去了(base 越过它)——
     * 不管最后闪没闪,这次任务都结束了,清掉等下一颗,免得一直挂着。 */
    if (S.pauseFiredFor != null && sc.base > S.pauseFiredFor) {
      S.pausePhase = 'wait'; S.pauseFiredFor = null;
    }

    /* 下一个闪光点(不看加成档位 —— 提前暂停是「可能闪」就停,不做档位筛选)。
     * 只认 base 之后的点:k < base 说明这一颗已经走过了,不能再拿它触发。 */
    var merged = sc.merged || [];
    var first = null;
    for (var mi = 0; mi < merged.length; mi++) {
      if (num(merged[mi].k, -1) >= sc.base) { first = merged[mi]; break; }
    }
    if (!first) { S.pausePhase = 'wait'; S.pauseNote = '这一段没扫到闪光点'; return; }

    /* 同一颗 k 已经动过手 → 不动第二次 */
    if (S.pauseFiredFor === first.k || S.pauseAskK === first.k) return;

    var gap = num(first.gap, 9999);
    var lead = Math.max(1, num(cfg.pauseLead, 30));
    if (S.pausePhase !== 'fired') {
      S.pausePhase = gap <= lead ? 'ready' : 'wait';
      S.pauseNote = gap <= lead
        ? ('还差 ' + gap + ' 场就闪(k=' + first.k + '),到提前量了')
        : ('还差 ' + gap + ' 场(k=' + first.k + '),提前 ' + lead + ' 场时自动暂停');
    }
    if (gap <= lead) firePause(first.k);
  }

  /* ------------------------------------------------------------------ *
   * 6. 悬浮窗看板
   * ------------------------------------------------------------------ */
  var hud = null;
  /* v1.188:× 改成「暂时关闭」——和伤害统计 / 培育屋看板同一条路:
   * 只把卡片藏起来,预测照常算、路闪捕捉 / 提前暂停照常跑、配置一项都不动;
   * 玩家在插件里动「在游戏页显示路闪预测卡」或刷新游戏页就重新显示。
   * 以前这里是 cfg.hud=false + persist(),等于玩家点一下 × 就把开关永久关掉,
   * 面板里那颗勾也一起被取消 —— 和伤害统计的手感完全不一样。 */
  var hudSoftClosed = false;
  function hudClosed() { return hudSoftClosed; }
  function hudReopen() { hudSoftClosed = false; }

  /* 预测卡独立于任务;目标所需条件与当前实际加成分开显示。 */
  function hudPaint() {
    if (!cfg.hud) { if (hud) hud.hide(); hudSoftClosed = false; return; }
    /* 玩家点过 × → 这一拍只藏不弹。hud-panel 的 close() 已经把卡片收起来了,
     * 这里直接返回,下一拍也不会把它弹回来。 */
    if (hudSoftClosed) return;
    var H = root.PCG_HUD;
    if (!H || typeof H.panel !== 'function') return;
    if (!hud) {
      hud = H.panel('roadgear', '路闪预测', {
        side: 'left',
        clsTitle: '暂时关闭(动插件里的路闪预测卡开关或刷新游戏页会重新显示)',
        onClose: function () { hudSoftClosed = true; }
      });
    }
    var saveNow = save(), R = rs();
    var sc = null;
    if (R && saveNow) { try { sc = R.scan(saveNow, 20); } catch (e) { sc = null; } }
    var ready = !!(sc && sc.ready);
    var base = ready ? sc.base : null;
    /* 下一颗闪光:merged 按「还差多少场」升序,取 base 之后的第一个 */
    var first = null;
    if (ready) {
      var merged = sc.merged || [];
      for (var fi = 0; fi < merged.length; fi++) {
        if (num(merged[fi].k, -1) >= sc.base) { first = merged[fi]; break; }
      }
    }
    // 命中自身的条件来自预测器,不用当前加成反推。
    var tierText = first ? (first.label || '未知') : '—';
    var stack = document.getElementById('buff-stack');
    var fruitText = !stack ? '未知' : stack.querySelector('.buff-pill[data-k="starf-berry"]') ? '已吃' : '未吃';
    /* v1.188:当前地区图鉴要带地区名和「异色×2」状态 —— 照游戏图鉴页的写法,
     * 例如「合众 异色×2」。集齐才是 ×2;没集齐就报还差几只,读不到就写「未知」。 */
    var dexText = '未知';
    var regLabel = '', regMult = null;
    var chapter = saveNow && saveNow.adv && saveNow.adv.chapter;
    var MC = root.PCG_MAP_CYCLE;
    if (Number.isInteger(chapter) && chapter >= 0 && saveNow.dex && typeof saveNow.dex === 'object' && MC && MC.regionNow) {
      var curReg = MC.regionNow(saveNow);
      var regs = ready ? sc.regions : (R && R.regions ? R.regions(saveNow) : []);
      var reg = curReg && Array.isArray(regs) ? regs.find(function (r) { return r.key === curReg; }) : null;
      if (reg && reg.total > 0 && typeof reg.complete === 'boolean') {
        regLabel = reg.label || curReg;
        regMult = reg.complete ? 2 : 1;
        dexText = reg.complete
          ? (regLabel + ' 异色×2')
          : (regLabel + ' 差' + num(reg.left, reg.total - reg.have) + '只');
      }
    }

    /* 正在执行的任务:两个都在跑就两个都写上 */
    var HUNT = root.PCG_ROAD_HUNT;
    var hs = null;
    try { hs = HUNT && HUNT.state ? HUNT.state() : null; } catch (e4) { hs = null; }
    var tasks = [];
    if (hs && hs.armed) tasks.push('指定路闪捕捉');
    if (cfg.pauseOn) tasks.push('路闪提前暂停');
    var taskText = tasks.length ? tasks.join(' + ') : '无';

    /* v1.188:所需加成要能一眼看出「还缺哪一档」——
     * 目标需要 N 档,玩家现在有 M 档,缺就直说差哪一项(异色果 / 图鉴异色×2)。 */
    var needTier = first ? num(first.tier, 0) : -1;
    var tierShow = tierText;
    if (needTier > 0) {
      var haveFruit = fruitText === '已吃';
      var haveDex = regMult === 2;
      var have = (haveFruit ? 1 : 0) + (haveDex ? 1 : 0);
      if (have < needTier) {
        var miss = [];
        if (!haveFruit) miss.push('异色果');
        if (!haveDex) miss.push('图鉴异色×2');
        tierShow = tierText + ' · 缺' + miss.join('/');
      }
    }

    var cells = [
      ['当前 K', base == null ? '—' : Number(base).toLocaleString('en-US'), ready ? 'gold' : ''],
      ['下一路闪剩余', first ? first.gap + ' 场' : '—'],
      ['异色果', fruitText], ['当前地图图鉴', dexText]
    ];
    var rows = [{ nm: '所需加成', val: tierShow }, { nm: '当前任务', val: taskText }];
    var foot = !ready ? (sc && sc.why || '等待路闪预测数据') : (sc.note || '');
    hud.set({
      star: ready ? '●' : '○',
      cells: cells,
      rows: rows,
      rowsHl: tasks.length > 0,
      empty: ready ? '' : (S.why || '还没读到游戏存档'),
      foot: foot,
      footOn: tasks.length > 0
    });
    hud.show();
  }
  root.PCG_ROAD_GEAR_HUD = hudPaint;

  /* ------------------------------------------------------------------ *
   * 7. 配置读写
   * ------------------------------------------------------------------ */
  function loadConfig(cb) {
    try {
      chrome.storage.local.get(CFG_KEY, function (o) {
        var v = o && o[CFG_KEY];
        if (v && typeof v === 'object') {
          if (typeof v.pauseOn === 'boolean') cfg.pauseOn = v.pauseOn;
          if (v.pauseLead != null) cfg.pauseLead = Math.max(1, Math.min(500, Math.floor(num(v.pauseLead, 30))));
          if (typeof v.hud === 'boolean') cfg.hud = v.hud;
          if (typeof v.autoLead === 'boolean') cfg.autoLead = v.autoLead;
          if (v.manualLead != null) cfg.manualLead = Math.max(1, Math.min(99, Math.floor(num(v.manualLead, 30))));
          if (typeof v.pauseTarget === 'string') cfg.pauseTarget = v.pauseTarget;
        }
        if (cb) cb();
      });
    } catch (e) { if (cb) cb(); }
  }
  function persist() {
    try {
      var o = {}; o[CFG_KEY] = {
        pauseOn: !!cfg.pauseOn, pauseLead: num(cfg.pauseLead, 30),
        hud: !!cfg.hud, autoLead: cfg.autoLead !== false,
        manualLead: num(cfg.manualLead, 30), pauseTarget: txt(cfg.pauseTarget)
      };
      chrome.storage.local.set(o, function () { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }
  function config(patch) {
    patch = patch || {};
    if (patch.pauseOn === false && cfg.pauseOn) {
      pauseEpoch++; S.pauseAskK = null; S.pauseFiredFor = null;
      S.pausePhase = 'idle'; S.pauseNote = '';
    }
    if (typeof patch.pauseOn === 'boolean') cfg.pauseOn = patch.pauseOn;
    if (patch.pauseLead != null) cfg.pauseLead = Math.max(1, Math.min(500, Math.floor(num(patch.pauseLead, 30))));
    if (typeof patch.hud === 'boolean') {
      cfg.hud = patch.hud;
      /* v1.188:勾回「在游戏页显示路闪预测卡」= 明确要它出现,
       * 顺便撤掉点 × 那次留下的软关闭标记(hud-panel 自己也存了一份 st.closed,
       * 只能靠 hide() 撤),否则勾了开关卡片还是不出来。 */
      if (patch.hud) { hudSoftClosed = false; if (hud) { try { hud.hide(); } catch (e) { /* ignore */ } } }
    }
    if (typeof patch.autoLead === 'boolean') cfg.autoLead = patch.autoLead;
    if (patch.manualLead != null) cfg.manualLead = Math.max(1, Math.min(99, Math.floor(num(patch.manualLead, 30))));
    if (typeof patch.pauseTarget === 'string') cfg.pauseTarget = patch.pauseTarget;
    persist();
    return publicCfg();
  }
  function publicCfg() {
    return { pauseOn: !!cfg.pauseOn, pauseLead: num(cfg.pauseLead, 30),
      hud: !!cfg.hud, autoLead: cfg.autoLead !== false,
      manualLead: num(cfg.manualLead, 30), pauseTarget: txt(cfg.pauseTarget) };
  }

  /* ------------------------------------------------------------------ *
   * 8. 对外接口
   * ------------------------------------------------------------------ */
  function state() {
    var s = snapshot();
    hudPaint();
    return {
      ready: !!s.ready, why: s.why || '',
      target: s.target || '', targetId: num(s.targetId, 0), targetName: s.targetName || '',
      chapter: num(s.chapter, -1), chapterLabel: s.chapterLabel || '',
      step: num(s.step, -1), stepLabel: s.stepLabel || '',
      laneIndex: num(s.laneIndex, 0), laneTotal: num(s.laneTotal, 0),
      lanePct: num(s.lanePct, 0), costK: num(s.costK, 0),
      autoLead: num(s.autoLead, 0), leadNeed: num(s.leadNeed, 0),
      curK: s.curK == null ? null : num(s.curK, 0),
      locked: !!s.locked, usedFallback: !!s.usedFallback,
      spots: (s.spots || []).slice(0, 20),
      cfg: publicCfg(),
      pause: {
        on: !!cfg.pauseOn, phase: S.pausePhase, note: S.pauseNote,
        lead: num(cfg.pauseLead, 30), firedFor: S.pauseFiredFor
      }
    };
  }

  function startPause() {
    if (!rs()) return { ok: false, text: '路闪预测模块没加载,刷新一次游戏页' };
    root.PCG_EXCLUSIVE_STOP('roadgear');
    cfg.pauseOn = true; persist();
    if (!PAUSE_LOCK && S.pauseAskK == null) {
      S.pausePhase = 'wait'; S.pauseNote = '已开启,等 k 接近';
    }
    ensureTimer();
    return { ok: true, text: '已开启路闪提前暂停:提前 ' + num(cfg.pauseLead, 30) + ' 场换下队伍并重新挑战' };
  }
  function stopPause() {
    var was = cfg.pauseOn;
    pauseEpoch++; S.pauseAskK = null;
    cfg.pauseOn = false; persist();
    S.pausePhase = 'idle'; S.pauseNote = '';
    S.pauseFiredFor = null;
    hudPaint();
    return { ok: true, text: was ? '已停止路闪提前暂停' : '路闪提前暂停没在运行' };
  }

  var timer = null;
  function ensureTimer() {
    if (timer) return;
    timer = setInterval(function () {
      try { pauseTick(); } catch (e) { /* ignore */ }
      try { hudPaint(); } catch (e2) { /* ignore */ }
    }, 1000);
  }

  loadConfig(function () {
    ensureTimer();
    setTimeout(function () { try { hudPaint(); } catch (e) { /* ignore */ } }, 2500);
  });

  root.PCG_ROAD_GEAR = {
    state: state, config: config, publicCfg: publicCfg,
    /* 自适应草丛定位 —— road-hunt 直接调用 */
    planFor: planFor, leadOf: leadOf, laneOf: laneOf, unrestricted: unrestricted,
    /* 游戏侧的循环键 / 联盟 / 地图 */
    clearAllLoops: clearAllLoops, setLeagueLoop: setLeagueLoop,
    leagueLoopEl: leagueLoopEl, currentRegionKey: currentRegionKey,
    openLeaguePage: openLeaguePage, openMap: openMap, showRegion: showRegion,
    loopEl: loopEl, loopOn: loopOn, tapLoop: tapLoop,
    /* 路闪提前暂停 */
    startPause: startPause, stopPause: stopPause, pauseTick: pauseTick,
    firePause: firePause,
    hudPaint: hudPaint,
    /* v1.188:× 的「暂时关闭」标记 —— 面板开关变化 / 相关消息里用它撤掉 */
    hudClosed: hudClosed, hudReopen: hudReopen,
    CFG_KEY: CFG_KEY,
    _test: { laneOf: laneOf, unrestricted: unrestricted, leadOf: leadOf, planFor: planFor }
  };
})(typeof window !== 'undefined' ? window : globalThis);