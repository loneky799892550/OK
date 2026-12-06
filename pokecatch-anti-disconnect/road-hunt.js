/* Poke'Catch 伊布助手 —— 指定路闪捕捉(v1.179 重做)
 *
 * 老逻辑(v1.177)的问题:算好「哪一场 k 会闪」以后,只要 k 还剩 lead 场
 * (默认 5)就切去目标宝可梦的刷新章节,剩下交给 dex-hunter 自己一节一节找草丛。
 * 目标一旦在章节中间偏后,这段走路就把本该用来撞闪光的 k 白白吃掉了 ——
 * 到草丛时 k 已经过去,于是「这一颗没抓到,等下一颗」无限循环。
 *
 * v1.179 的三处改动:
 *
 *   1 复用「指定捕捉闪光宝可梦」的捕捉逻辑。
 *     以前只用 mode:'target' + untilShiny,现在把它的几个关键行为一起搬过来用:
 *     condFirst(条件已生效的地点优先)、reroll(错过刷新点就切图重抽)、
 *     waitCond(条件没生效就在原地等,不瞎跑)。也就是说这一路捕捉和玩家
 *     手动开「指定捕捉闪光宝可梦」跑的是同一个引擎、同一套参数。
 *
 *   2 提前量自适应(road-hunt-gear.js 算)。
 *     算出这只宝可梦「在目标章节里第几片草丛最容易撞上(无天气 / 时段 / 季节限制
 *     且出没率最高)」,以及「走到那片草丛要消耗多少场 k」——
 *     提前量 = 走到的场数 + 3 场余量。于是出发时机是「正好走到草里时 k 也到了」,
 *     而不是拍一个 5 场。
 *
 *   3 只在**到达该场**才前往。
 *     老逻辑 k 一接近就进章;现在进章的时机由上面的提前量决定,进章后还盯着
 *     「k 是否已经到站」—— 没到站就让引擎在草丛里刷,到站那一下正好撞。
 *     进早了会等,进晚了会记一次未中、等下一颗(和以前一样)。
 *
 * 写自己的 chrome.storage;实际点页面依旧全交给 dex-hunter,
 * 所以和它一样受闪光守卫 / 页面租约 / 互斥保护。
 */
(function (root) {
  'use strict';
  if (root.PCG_ROAD_HUNT) return;

  var CFG_KEY = 'pcgRoadHuntV1';
  /* v1.179:lead 默认改 0 = 自适应。0 时用 gear.leadOf() 算出来的值。
   * v1.188:feedBefore 默认 true —— 切图捕捉前按目标所需加成自动补果
   * (需要两种加成时补星桃果;「任一」而该地区图鉴未集齐时也补星桃果)。 */
  var DEFAULT = { target: '', lead: 0, autoLead: true, feedBefore: true };
  var cfg = { target: '', lead: 0, autoLead: true, feedBefore: true };

  var S = {
    armed: false, phase: 'idle', note: '未开启',
    targetId: 0, targetName: '', region: '', regionComplete: false,
    addons: 0, tierMax: 0,
    baseK: null, aimK: null, aimGap: null, aimTier: 0,
    /* v1.188:真实加成状态 + 补果计划 */
    bonus: null, liveAddons: null, aim: null,
    feedPlan: '', feedWhy: '', feed: '',
    /* v1.179:自适应定位的现场数据 */
    plan: null, leadUsed: 0, laneIndex: 0, laneTotal: 0, lanePct: 0, costK: 0,
    chapter: -1, chapterLabel: '', stepLabel: '',
    leadAsk: null,          // 计划进章时的 k 目标(用于判「进早了还是进晚了」)
    tries: 0, wins: 0, loot: null, at: 0
  };
  var SNAP = {};        // 开抓前的闪光实例快照
  var timer = null;
  var busyStarting = false;

  function num(v, d) { v = Number(v); return isFinite(v) ? v : (d == null ? 0 : d); }
  function data() { return root.PCG_DEX_DATA || null; }
  function dx() { return root.PCG_DEX || null; }
  function rs() { return root.PCG_ROAD_SHINY || null; }
  function gear() { return root.PCG_ROAD_GEAR || null; }
  function save() {
    try { return root.PCG_SAVE && root.PCG_SAVE.read(); } catch (e) { return null; }
  }
  function log(t) { S.note = String(t || ''); }

  /* ---------------- 配置 ---------------- */
  function loadConfig(cb) {
    try {
      chrome.storage.local.get(CFG_KEY, function (o) {
        var v = o && o[CFG_KEY];
        if (v && typeof v === 'object') {
          cfg.target = typeof v.target === 'string' ? v.target : '';
          /* v1.179:0 / 缺省 = 自适应;>0 = 玩家手填的提前量 */
          if (v.lead != null) cfg.lead = Math.max(0, Math.min(99, Math.floor(num(v.lead, 0))));
          if (typeof v.autoLead === 'boolean') cfg.autoLead = v.autoLead;
          if (typeof v.feedBefore === 'boolean') cfg.feedBefore = v.feedBefore;
        }
        if (cb) cb();
      });
    } catch (e) { if (cb) cb(); }
  }
  function persist() {
    try {
      var o = {}; o[CFG_KEY] = { target: cfg.target, lead: cfg.lead, autoLead: cfg.autoLead,
        feedBefore: cfg.feedBefore !== false };
      chrome.storage.local.set(o, function () { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }
  function config(patch) {
    patch = patch || {};
    if (typeof patch.target === 'string') cfg.target = patch.target;
    if (patch.lead != null) cfg.lead = Math.max(0, Math.min(99, Math.floor(num(patch.lead, 0))));
    if (typeof patch.autoLead === 'boolean') cfg.autoLead = patch.autoLead;
    if (typeof patch.feedBefore === 'boolean') cfg.feedBefore = patch.feedBefore;
    /* 选了具体场次就不再自适应;反过来也一样 */
    if (patch.lead != null && patch.autoLead == null) cfg.autoLead = num(patch.lead, 0) === 0;
    persist();
    return publicCfg();
  }
  function publicCfg() {
    return { target: cfg.target, lead: cfg.lead, autoLead: cfg.autoLead,
      feedBefore: cfg.feedBefore !== false };
  }

  /* ---------------- 目标解析 / 加成档位 ---------------- */
  function resolveTarget(text) {
    var D = dx(), U = D && D.util;
    if (!U) return { id: 0, name: text || '' };
    var ids = [];
    try {
      ids = typeof U.wantIds === 'function' ? U.wantIds(text) : (U.resolveIds ? U.resolveIds(text) : []);
    } catch (e) { ids = []; }
    var id = num(ids[0], 0);
    var nm = (data() && data().name && data().name(id)) || text || '';
    return { id: id, name: nm };
  }

  /* 加成档位:异色果(×2) + 目标地区图鉴集齐(×2)。
   * tier0/1/2 分别需要 0/1/2 档加成,所以「可闪」的条件就是 tier <= addons。
   *
   * v1.188 重做:以前 fruit 直接写死 1(默认「开抓前一定喂上果」),
   * 于是不管玩家有没有果、喂没喂上,addons 都至少是 1 —— 清单里就只能看到
   * 「无加成」和「一种加成」,需要两种加成的行永远被跳过,看着就是「只识别到无加成」。
   * 现在改成读**当下真实状态**:
   *   fruitActive —— #buff-stack 上有没有异色果(starf-berry)药丸;
   *   dexActive   —— 目标地区图鉴是否真的集齐(异色×2 已生效);
   *   feedKnown   —— 是否打算/已经补果(feedBefore 开着且还补得动)。
   * addons 取「现在就有」+「马上会补上」的下限,既不虚报也不漏判。
   */
  function bonusState(id, regions, saveNow) {
    var R = rs(), D = data();
    var region = '', complete = null;
    if (D && typeof D.regionOf === 'function') region = String(D.regionOf(id) || '');
    var list = regions || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].key === region) { complete = list[i].complete; break; }
    }
    /* 图鉴加成:complete 可能为 null(地区表读不出来 → 未知,不猜) */
    var dexActive = complete === true ? 1 : 0;
    var dexUnknown = complete !== true && complete !== false;
    /* 异色果:读游戏页面自己的 buff 药丸,读不到就算未知 */
    var fruitActive = null;
    try {
      var stack = typeof document !== 'undefined' && document.getElementById
        ? document.getElementById('buff-stack') : null;
      if (stack) {
        fruitActive = !!stack.querySelector('.buff-pill[data-k="starf-berry"]');
      }
    } catch (e) { fruitActive = null; }
    /* 现在真正生效的档数;未知的加成不当成已有 */
    var live = (fruitActive === true ? 1 : 0) + dexActive;
    return {
      region: region, complete: complete, dexActive: !!dexActive, dexUnknown: dexUnknown,
      fruitActive: fruitActive, live: live, addons: live,
      /* 兼容老字段 */
      addons_legacy: live, fruit: (fruitActive === true ? 1 : 0)
    };
  }
  /* 保留老函数名给测试与外部调用,内部改用 bonusState(把「会补果」也算进去)。 */
  function addonsOf(id, regions, saveNow) {
    var b = bonusState(id, regions, saveNow);
    var willFeed = (cfg.feedBefore !== false);
    var addons = b.live;
    /* 打算补果、且现在还没吃上 → 出发时至少会有 1 档(果是出发前补的,不是现在) */
    if (willFeed && b.fruitActive !== true) addons = Math.max(addons, 1 + (b.dexActive ? 1 : 0));
    return { addons: addons, region: b.region, complete: b.complete === true,
      live: b.live, dexActive: b.dexActive, dexUnknown: b.dexUnknown,
      fruitActive: b.fruitActive, willFeed: willFeed,
      feedFruit: willFeed && b.fruitActive !== true };
  }

  /* 从预测清单里挑「加成档位下真会闪」的最近一颗。
   * scan 是纯计算(只动它自己的缓存),不会改面板的显示行数。 */
  function aimOf(sc, addons) {
    var list = (sc && sc.merged) || [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (num(it.tier, 9) <= addons) return it;
    }
    return null;
  }

  /* ---------------- 自适应草丛定位 ---------------- */
  /* 每次 tick 重算一份计划(纯计算,便宜),失败就退回老口径 «全部出没点» */
  function planNow(saveNow, id) {
    var G = gear();
    if (!G || typeof G.planFor !== 'function') return null;
    try {
      var p = G.planFor(id, saveNow);
      return (p && p.ready !== false) ? p : null;
    } catch (e) { return null; }
  }
  /* 实际用哪个提前量:
   *   自适应 → 走到的场数 + 余量(gear 算);
   *   手填   → cfg.lead。
   * 自适应算不出来时退回手填值,再不行退回 30。 */
  function leadFor(plan) {
    if (cfg.autoLead || !num(cfg.lead, 0)) {
      if (plan) {
        var G = gear();
        if (G && typeof G.leadOf === 'function') {
          var v = Math.round(num(G.leadOf(plan), 0));
          if (v > 0) return v;
        }
      }
      return num(cfg.lead, 0) || 30;
    }
    return Math.max(1, num(cfg.lead, 0));
  }

  /* ---------------- 战利品 ---------------- */
  function findFresh(saveNow, id, keys) {
    var box = [];
    if (saveNow && Array.isArray(saveNow.mons)) box = box.concat(saveNow.mons);
    for (var i = 0; i < box.length; i++) {
      var m = box[i];
      if (!m || num(m.id, 0) !== id) continue;
      var key = String(m.uid || '');
      if (!key) key = id + '@' + num(m.lv != null ? m.lv : m.level, 0);
      if (!keys[key]) continue;
      return {
        id: id,
        name: (data() && data().name && data().name(id)) || ('#' + id),
        level: num(m.lv != null ? m.lv : (m.level != null ? m.level : m.lvl), 0),
        gender: m.gender || m.g || '',
        nature: m.nature || '',
        ability: m.ability || '',
        uid: String(m.uid || ''),
        shiny: true, at: Date.now()
      };
    }
    return null;
  }
  function shinyMap(saveNow) {
    var D = dx(), U = D && D.util;
    if (!U || !U.shinyInstances) return {};
    try { return U.shinyInstances(saveNow) || {}; } catch (e) { return {}; }
  }
  function freshKeys(base, now, id) {
    var D = dx(), U = D && D.util;
    if (!U || !U.shinyNewKeys) {
      var out = [];
      for (var k in now) if (Object.prototype.hasOwnProperty.call(now, k) && !base[k]) out.push(k);
      return out;
    }
    try { return U.shinyNewKeys(base || {}, now || {}, id) || []; } catch (e) { return []; }
  }

  /* ---------------- 启动抓取 ---------------- */
  /* v1.188:切图前补果。
   * 规则(用户口径):
   *   · 这一颗需要「两种加成」(异色果 + 图鉴集齐)→ 补星桃果;
   *   · 这一颗「任一种加成」够、但目标地区图鉴**没有**异色×2 → 补星桃果;
   *   · 图鉴已有异色×2、且这一颗只要一种加成 → 不用补(补了也白费一颗果);
   *   · 无加成就闪的 k → 也不用补。
   * 补果只把星桃果加进「自动喂食」候选(content 的 feedTick 下一拍去点游戏背包里的
   * 果子),不写存档、不改任何存档字段 —— 和以前 ensureShinyFeed 同一条路。 */
  function feedNeed(tier, b) {
    if (cfg.feedBefore === false) return { need: false, why: '参数已关闭' };
    if (!b) return { need: false, why: '状态未知' };
    if (b.fruitActive === true) return { need: false, why: '异色果已在生效' };
    var t = num(tier, 0);
    if (t >= 2) return { need: true, why: '这一颗要两种加成' };
    if (t === 1) {
      if (b.dexActive) return { need: false, why: '图鉴异色×2 已生效,一种加成够' };
      if (b.dexUnknown) return { need: true, why: '图鉴是否异色×2 未知,先补保险' };
      return { need: true, why: '图鉴没有异色×2,需要异色果补上' };
    }
    return { need: false, why: '无加成就会闪' };
  }
  function feedShiny() {
    try {
      if (typeof root.PCG_ROAD_FEED === 'function') root.PCG_ROAD_FEED('路闪指定捕捉');
      return true;
    } catch (e) { return false; }
  }
  /* v1.179:启动参数与「指定捕捉闪光宝可梦」对齐 —— 同一个引擎、同一套关键行为。
   * 老版本只给 mode / target / untilShiny / reroll,漏了 condFirst 与「等条件」的
   * 实际取值 —— 于是同一只宝可梦,从这里开和从图鉴卡开,跑出来是两个样子。
   *
   * 注意 dex-hunter 的 sanitize:mode!=='rotom' 时它把 waitCond 从
   * **dexWaitCond** 同步过来,直接传 waitCond 会被覆盖 —— 所以这里传 dexWaitCond。
   * condFirst / reroll / untilShiny 是 !! 转换,传 true 即可。
   *
   * dexWaitCond 这里钉 true(比图鉴卡那颗开关的默认值更保守):自适应定位优先挑
   * 「无天气 / 时段 / 季节限制」的出没点,所以绝大多数情况这项都用不上;只有当这只
   * 宝可梦**一个无限制出没点都没有**(比如球菇那种季节限定)而退回全部出没点时,
   * 它才会起作用 —— 那时「条件没生效就原地等」是正确的,否则引擎会当成没得抓而
   * 自动停,路闪捕捉反复空启。 */
  function huntOpts() {
    return {
      mode: 'target',
      target: cfg.target,
      untilShiny: true,
      reroll: true,
      condFirst: true,
      /* 条件没生效就原地等(仅在退回「有条件出没点」时才用得上) */
      dexWaitCond: true,
      region: S.region || 'all'
    };
  }
  function startHunt(id, aim, saveNow, plan) {
    var D = dx();
    if (!D || busyStarting) return;
    busyStarting = true;
    try {
      SNAP = shinyMap(saveNow);
      S.aimK = aim.k; S.aimGap = aim.gap; S.aimTier = num(aim.tier, 0);
      /* v1.188:按这一颗真正需要的档位决定补不补果,并且把「补了什么」记进状态 */
      var fd = feedNeed(aim.tier, S.bonus || null);
      S.feed = fd.need ? 'fed' : (cfg.feedBefore === false ? 'off' : 'skip');
      S.feedWhy = fd.why;
      if (fd.need) feedShiny();
      var r = D.start(huntOpts());
      if (r && typeof r.then === 'function') {
        r.then(function () { busyStarting = false; }, function () { busyStarting = false; });
      } else { busyStarting = false; }
      S.phase = 'hunting';
      S.leadAsk = aim.k;
      var where = plan
        ? ('第 ' + (plan.ch + 1) + ' 章 · ' + plan.stepLabel + ' · 第 ' + plan.laneFrom + ' 片草丛')
        : '目标章节';
      log('已切到「' + S.targetName + '」(' + where + '),正在等第 ' + aim.k + ' 场闪光' +
        (fd.need ? ' · 已补异色果(' + fd.why + ')' : ''));
    } catch (e) {
      busyStarting = false;
      S.phase = 'error';
      log('启动抓取失败:' + ((e && e.message) || e));
    }
  }

  /* ---------------- 每秒调度 ---------------- */
  function tick() {
    if (!S.armed) return;
    try { oneTick(); } catch (e) {
      S.phase = 'error';
      log('调度出错:' + ((e && e.message) || e));
    }
  }
  function oneTick() {
    var saveNow = save();
    if (!saveNow) { S.phase = 'wait'; log('还没读到游戏存档'); return; }
    var R = rs(), D = dx();
    if (!R || !D) { S.phase = 'error'; log('预测 / 捕捉模块没加载,刷新一次游戏页'); return; }

    var ids = resolveTarget(cfg.target);
    if (!ids.id) { S.phase = 'error'; log('「' + cfg.target + '」没对上图鉴,填中文名或图鉴号'); return; }
    S.targetId = ids.id; S.targetName = ids.name;

    /* v1.179:先算自适应定位,再拿它决定提前量 */
    var plan = planNow(saveNow, ids.id);
    S.plan = plan;
    if (plan) {
      S.chapter = plan.ch;
      S.chapterLabel = plan.chapterLabel || ('第 ' + (plan.ch + 1) + ' 章');
      S.stepLabel = plan.stepLabel || '';
      S.laneIndex = plan.laneFrom;
      S.laneTotal = plan.laneTotal;
      S.lanePct = plan.pct;
      S.costK = plan.costK;
    }
    var lead = leadFor(plan);
    S.leadUsed = lead;

    /* 预测 60 场,够挑到 tier<=加成数 的那几颗 */
    var sc = R.scan(saveNow, 60);
    if (!sc || !sc.ready) { S.phase = 'wait'; log((sc && sc.why) || '预测还没准备好'); return; }
    S.baseK = sc.base;

    var ad = addonsOf(ids.id, sc.regions || [], saveNow);
    S.addons = ad.addons; S.region = ad.region; S.regionComplete = ad.complete;
    S.tierMax = ad.addons;
    S.bonus = ad;
    S.liveAddons = ad.live;
    S.aim = null;
    var aim = aimOf(sc, ad.addons);
    S.aimK = aim ? aim.k : null;
    S.aimGap = aim ? aim.gap : null;
    S.aimTier = aim ? num(aim.tier, 0) : 0;
    /* v1.188:把这一颗到底要不要补果、补的理由,预先算好给面板/悬浮窗显示 */
    if (aim) {
      S.aim = { k: aim.k, gap: aim.gap, tier: num(aim.tier, 0) };
      var fd0 = feedNeed(aim.tier, ad);
      S.feedPlan = fd0.need ? 'need' : 'skip';
      S.feedWhy = fd0.why;
    } else {
      S.feedPlan = 'none';
    }
    S.at = Date.now();

    var dexState = null;
    try { dexState = D.state(); } catch (e) { dexState = null; }
    var running = !!(dexState && dexState.running);

    if (running) {
      /* 抓到目标闪光了吗?只看本轮新增实例,历史闪光图鉴不算。 */
      var keys = freshKeys(SNAP, shinyMap(saveNow), ids.id);
      var loot = keys.length ? findFresh(saveNow, ids.id, keys) : null;
      if (loot) {
        S.loot = loot; S.wins++;
        try { D.stop('抓到闪光 ' + loot.name + ',路闪指定捕捉完成'); } catch (e) {}
        S.armed = false;
        S.phase = 'won';
        log('✨ 抓到闪光 ' + loot.name + ' #' + loot.id + ',路闪指定捕捉已停止');
        return;
      }
      /* 这一颗 k 已经过去还没抓到 → 失败,等下一颗 */
      if (aim && sc.base > aim.k) {
        S.tries++;
        try { D.stop('这一颗闪光 k 没抓到目标,等下一颗预测 k'); } catch (e) {}
        S.aimK = null; S.aimGap = null; S.leadAsk = null;
        S.phase = 'wait';
        log('第 ' + S.tries + ' 次没抓到目标,正等下一颗预测 k');
        return;
      }
      S.phase = 'hunting';
      /* v1.179:进章后额外报告「到站还差几场 / 第几片草丛」,让人能看出到底在干嘛 */
      var tail = plan
        ? (' · 目标草丛 第 ' + plan.laneFrom + ' 片(' + pctText(plan.pct) + ')')
        : '';
      log('捕捉中:目标 ' + S.targetName + ' · 还差 ' +
        (aim ? aim.gap : '?') + ' 场到闪光 k' + (aim ? '(k=' + aim.k + ')' : '') + tail);
      return;
    }

    /* 没在跑:k 接近提前量就开抓 */
    if (!aim) { S.phase = 'wait'; log('这一段没扫到能闪的 k,等下一批预测'); return; }
    if (num(aim.gap, 999) <= lead) {
      startHunt(ids.id, aim, saveNow, plan);
      return;
    }
    S.phase = 'wait';
    /* v1.188:状态行只报能用的信息(还差多少场 / 需要什么 / 补不补果),不再堆一长串 */
    var featxt = feedNeed(aim.tier, ad);
    log('等 k 接近:还差 ' + aim.gap + ' 场到 k=' + aim.k +
      '(' + describeTier(aim.tier) + ',' + describeAddons(ad.addons) + ')' +
      (featxt.need ? ' · 出发时补异色果' : ''));
  }

  function pctText(v) {
    return (Math.round(num(v, 0) * 10000) / 100) + '%';
  }
  function describeTier(t) {
    return t === 0 ? '无加成也闪' : (t === 1 ? '需一种加成' : '需两种加成');
  }
  function describeAddons(n) {
    return n === 0 ? '目前没有加成' : (n === 1 ? '当前一种加成' : '当前两种加成');
  }

  /* ---------------- 对外 ---------------- */
  function start() {
    if (S.armed) return { ok: false, text: '路闪指定捕捉已经在开着' };
    var ids = resolveTarget(cfg.target);
    if (!ids.id) return { ok: false, text: '先填要捕捉的宝可梦(中文名 / 图鉴号)' };
    if (!dx() || !rs()) return { ok: false, text: '预测 / 捕捉模块没加载,刷新一次游戏页' };
    /* 先算一次计划,把「第几章第几片、提前多少」当场告诉玩家 */
    var saveNow = save();
    var plan = saveNow ? planNow(saveNow, ids.id) : null;
    var lead = leadFor(plan);
    S.armed = true; S.phase = 'wait'; S.tries = 0; S.loot = null;
    S.feedPlan = ''; S.feedWhy = ''; S.feed = ''; S.bonus = null; S.liveAddons = null;
    S.leadAsk = null;
    SNAP = {};
    if (plan) {
      S.chapter = plan.ch;
      S.chapterLabel = plan.chapterLabel || ('第 ' + (plan.ch + 1) + ' 章');
      S.stepLabel = plan.stepLabel || '';
      S.laneIndex = plan.laneFrom; S.laneTotal = plan.laneTotal;
      S.lanePct = plan.pct; S.costK = plan.costK;
    }
    var where = plan
      ? ('· 目标:第 ' + (plan.ch + 1) + ' 章「' + (plan.chapterLabel || '') + '」' +
        (plan.stepLabel ? (' / ' + plan.stepLabel) : '') +
        ' 第 ' + plan.laneFrom + ' 片草丛(' + pctText(plan.pct) + ')')
      : '';
    log('已开启:k 还差 ' + lead + ' 场时出发' + where);
    if (timer) clearInterval(timer);
    timer = setInterval(tick, 1000);
    tick();
    return {
      ok: true,
      text: '已开启路闪指定捕捉:目标「' + ids.name + '」' + (plan
        ? ('→ 第 ' + (plan.ch + 1) + ' 章 第 ' + plan.laneFrom + ' 片草丛,提前 ' + lead + ' 场')
        : (',提前 ' + lead + ' 场切章'))
    };
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    var was = S.armed;
    S.armed = false;
    if (was) {
      var D = dx();
      try { if (D && D.state().running) D.stop('路闪指定捕捉已手动停止'); } catch (e) {}
      log('已停止路闪指定捕捉');
    }
    return { ok: true, text: was ? '路闪指定捕捉已停止' : '路闪指定捕捉没在运行' };
  }
  function state() {
    return {
      armed: S.armed, phase: S.phase, note: S.note,
      target: cfg.target, lead: S.leadUsed || cfg.lead, autoLead: cfg.autoLead,
      feedBefore: cfg.feedBefore !== false,
      targetId: S.targetId, targetName: S.targetName,
      region: S.region, regionComplete: S.regionComplete,
      addons: S.addons, tierMax: S.tierMax,
      baseK: S.baseK, aimK: S.aimK, aimGap: S.aimGap, aimTier: S.aimTier,
      /* v1.188:真实加成状态(给面板 / 悬浮窗判断「要不要补果」) */
      liveAddons: S.liveAddons == null ? null : S.liveAddons,
      dexActive: S.bonus ? !!S.bonus.dexActive : null,
      dexUnknown: S.bonus ? !!S.bonus.dexUnknown : null,
      fruitActive: S.bonus ? S.bonus.fruitActive : null,
      feedPlan: S.feedPlan || '', feedWhy: S.feedWhy || '', feed: S.feed || '',
      /* v1.179 新增 */
      chapter: S.chapter, chapterLabel: S.chapterLabel, stepLabel: S.stepLabel,
      laneIndex: S.laneIndex, laneTotal: S.laneTotal, lanePct: S.lanePct, costK: S.costK,
      tried: S.tries, wins: S.wins, loot: S.loot, at: S.at
    };
  }

  root.PCG_ROAD_HUNT = {
    state: state, config: config, start: start, stop: stop, tick: tick,
    CFG_KEY: CFG_KEY,
    _test: { addonsOf: addonsOf, bonusState: bonusState, feedNeed: feedNeed,
      aimOf: aimOf, resolveTarget: resolveTarget,
      findFresh: findFresh, freshKeys: freshKeys, describeTier: describeTier,
      huntOpts: huntOpts, leadFor: leadFor }
  };
  loadConfig();
})(typeof window !== 'undefined' ? window : globalThis);