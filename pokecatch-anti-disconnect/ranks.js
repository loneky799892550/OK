/* Poke'Catch 防掉线助手 —— 本系「威力 / 综合」两块排行榜（唯一数据源）
 *
 * 为什么要有这一层：
 *   原来插件里只有一张「本系威力榜」——按本系最强招的期望伤害排队，弹窗里画一遍、
 *   游戏详情页的徽章后面写一句「第 N 名 战力 xxxxx」。玩家要的是同一份表能看两种口径：
 *     · 威力榜：本系招打出去的期望伤害（原来那张表）；
 *     · 综合榜：既打得动、又扛得住 —— 输出 × 耐久，属性内第一名记 100 分。
 *   两个榜的名次要能在游戏里同时看到（「威力 第2名 · 综合 第4名」），还能点开看完整榜单。
 *
 * 数据全部来自 stab.js（D.rank / D.mv / D.val / D.bs / D.rr / D.nm / D.ty），这里只做换算，
 * 不新增任何外部数据文件，所以游戏发新版、stab-live.js 重算完榜单，这边自动跟着变。
 *
 * 口径（与 stab.js 一致，100 级、不闪光、无星级加成）：
 *   期望伤害 val = 有效威力 × 命中% / 100 × 本系 1.5 × 攻击(或特攻)
 *      攻击(特攻) = 2 × 种族值 + 5                    （游戏 statsOf 的 100 级形式）
 *   耐久 bulk = HP × (防御 + 特防)
 *      HP   = 2 × 种族值 + 110      （游戏 zt(s).hp：floor(2×base×lv/100) + lv + 10，lv=100）
 *      防御 = 2 × 种族值 + 5，特防同理
 *   输出分 o = 100 × val / 本属性最高 val          → 该属性第一 = 100
 *   耐久分 b = 100 × bulk / 本属性最高 bulk        → 该属性最肉 = 100
 *   综合分 c = 100 × (o × b) / 本属性最高 (o × b)  → 该属性第一 = 100
 *     （两个都强才拿高分：输出满分配耐久 50 分，综合只有 50；这样「纸炮台」不会
 *       靠着高输出霸榜，和玩家肉眼直觉一致。）
 *
 * 界面上的「期望值」按原始伤害显示：52406 就写 52406（v1.139 按玩家要求改回原值，
 * 不再 ÷1000 显示成 52.4）；切换按钮后的算式文案也跟着改。
 */
(function (root) {
  'use strict';

  var R = root.PCG_RANKS = root.PCG_RANKS || {};
  R.V = 3;

  var MODE_DMG = 'dmg';
  var MODE_COMP = 'comp';
  var MODE_TEXT = { dmg: '威力', comp: '综合' };
  R.MODE = { DMG: MODE_DMG, COMP: MODE_COMP };
  R.MODE_TEXT = MODE_TEXT;

  function D() { return root.PCG_STAB || null; }

  /* 榜单缓存：stab-live.js 重算后 D.liveHash / D.liveAt 会变，缓存自动失效 */
  var cache = {};
  function stamp() {
    var d = D();
    if (!d) return '';
    return String(d.liveHash || 'static') + '#' + String(d.liveAt || 0);
  }

  R.tzh = function (type) {
    var d = D();
    return (d && d.tzh && d.tzh[type]) || type;
  };
  R.color = function (type) {
    var d = D();
    return (d && d.color && d.color[type]) || '#888';
  };
  R.order = function () {
    var d = D();
    return (d && d.order) ? d.order.slice() : [];
  };

  /* v1.138：弹窗两榜都挂上游戏原生立绘 + 稀有度徽章。
   * 稀有度口径与面板里的 table.stab 完全一致：stab.js 的 D.rr（0~4）→ 游戏 CONFIG.TIERS
   * 的中文档位与配色，不另造一套数据。 */
  var RARE_ZH = ['常见', '少见', '稀有', '传说', '独一无二'];
  var RARE_COLOR = ['#9aa4b1', '#3b82f6', '#a855f7', '#f5c518', '#ff5fa2'];
  R.rarityInfo = function (tier) {
    var n = Math.max(0, Math.min(RARE_ZH.length - 1, Number(tier) || 0));
    return { zh: RARE_ZH[n], color: RARE_COLOR[n] };
  };
  /* 与 popup.js 的 monArtUrls 同一套地址：主域大图 → 主域 sprite → 备用域大图 → 备用域 sprite。
   * 这里在影子树里直接绑 error 事件，不用内联 onerror（MV3 不允许）。 */
  var ART_HOSTS = ['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev'];
  function artUrls(id) {
    var n = Number(id) || 0;
    var out = [];
    if (!n) return out;
    for (var i = 0; i < ART_HOSTS.length; i++) {
      out.push(ART_HOSTS[i] + '/assets/pokemon/art/still/' + n + '.png');
      out.push(ART_HOSTS[i] + '/assets/pokemon/' + n + '.png');
    }
    return out;
  }
  function artNode(id) {
    var img = document.createElement('img');
    img.className = 'art';
    img.alt = '';
    img.setAttribute('data-id', String(id));
    var urls = artUrls(id);
    img.src = urls.length ? urls[0] : '';
    if (urls.length > 1) {
      var i = 0;
      img.addEventListener('error', function () {
        i += 1;
        if (i < urls.length) img.src = urls[i];
        else img.style.visibility = 'hidden';
      });
    } else if (!urls.length) {
      img.style.visibility = 'hidden';
    }
    return img;
  }
  /* 两条榜的算式，直接写在切换按钮后面，玩家不用再翻说明 */
  R.formula = function (mode) {
    return mode === MODE_COMP
      ? '综合榜：输出分 = 本系期望 ÷ 本属性最高期望 × 100；耐久分 = HP×(防御+特防) ÷ 本属性最高 × 100；综合分 = 输出 × 耐久 ÷ 本属性最高 × 100（都是 100 级、不闪光；命中率按游戏规则：威力 ≤40 必中、≥150 恒定 80%、中间线性折算）'
      : '威力榜：期望伤害 = 有效威力 × 命中% × 本系 1.5 × 能力值（物理看攻击 / 特殊看特攻，Lv100 = 种族值×2+5，HP = 种族值×2+110）；期望值按原值显示（如 52406）';
  };

  /* 归一化分数夹到 0..100：两个完全相同的数相除偶尔会飘出 100.00000000000001，
   * 界面上看着像「超过满分」，夹一下最省事。 */
  function clamp100(v) {
    v = Number(v) || 0;
    if (v < 0) return 0;
    if (v > 100) return 100;
    return v;
  }

  /* 耐久值（千为单位的量级，只为比较大小，不参与其它计算） */
  function bulkOf(d, id) {
    var bs = d.bs && d.bs[id];
    if (!bs || bs.length < 6) return 0;
    var hp = 2 * Number(bs[0] || 0) + 110;
    var def = 2 * Number(bs[2] || 0) + 5;
    var spd = 2 * Number(bs[4] || 0) + 5;
    var v = hp * (def + spd);
    return v > 0 ? v / 1000 : 0;
  }

  function build(type) {
    var d = D();
    if (!d || !d.rank || !d.mv || !d.val) return null;
    var list = d.rank[type];
    if (!list || !list.length) return null;

    var rows = [], i, j, maxVal = 0, maxBulk = 0, maxProd = 0;
    for (i = 0; i < list.length; i++) {
      var it = list[i];
      var m = it && d.mv[it[1]];
      if (!m) continue;
      var val = d.val(it[1], it[2]);
      var bulk = bulkOf(d, it[0]);
      /* v1.139：综合榜按玩家要求改看 HP / 防御 / 特防三项 100 级实际能力值，
       * 口径与 stab.js 的 statsOf / zt 一致（HP=种族×2+110，防/特防=种族×2+5）。 */
      var bs = d.bs && d.bs[it[0]];
      var hasBs = !!(bs && bs.length >= 6);
      rows.push({
        id: Number(it[0]) || 0,
        name: (d.nm && d.nm[it[0]]) || ('#' + it[0]),
        rare: (d.rr && d.rr[it[0]] != null) ? Number(d.rr[it[0]]) : 0,
        key: it[1], mv: m[3], pw: Number(m[0]) || 0, acc: Number(m[1]) || 0,
        cat: m[2] ? 'phys' : 'spec', stat: Number(it[2]) || 0,
        hp: hasBs ? (2 * (Number(bs[0]) || 0) + 110) : 0,
        def: hasBs ? (2 * (Number(bs[2]) || 0) + 5) : 0,
        spd: hasBs ? (2 * (Number(bs[4]) || 0) + 5) : 0,
        val: val, bulk: bulk
      });
      if (val > maxVal) maxVal = val;
      if (bulk > maxBulk) maxBulk = bulk;
    }
    if (!rows.length) return null;

    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      r.o = maxVal > 0 ? clamp100(100 * r.val / maxVal) : 0;
      r.b = maxBulk > 0 ? clamp100(100 * r.bulk / maxBulk) : 0;
      r.prod = r.o * r.b;
      if (r.prod > maxProd) maxProd = r.prod;
    }
    for (i = 0; i < rows.length; i++) {
      var r2 = rows[i];
      r2.c = maxProd > 0 ? clamp100(100 * r2.prod / maxProd) : 0;
      /* 兼容旧读数的参考字段：v1.139 起界面直接用 val 原值，不再 ÷1000 */
      r2.dmg = r2.val;
    }

    /* 威力榜：按本系期望伤害从高到低 */
    var byDmg = rows.slice().sort(function (a, b) {
      if (Math.abs(b.val - a.val) > 1e-9) return b.val - a.val;
      return a.id - b.id;
    });
    /* 综合榜：按综合分从高到低，同分先看输出 */
    var byComp = rows.slice().sort(function (a, b) {
      if (Math.abs(b.c - a.c) > 1e-9) return b.c - a.c;
      if (Math.abs(b.o - a.o) > 1e-9) return b.o - a.o;
      return a.id - b.id;
    });

    var byId = {};
    for (j = 0; j < byDmg.length; j++) byDmg[j].rankD = j + 1;
    for (j = 0; j < byComp.length; j++) byComp[j].rankC = j + 1;
    for (j = 0; j < rows.length; j++) byId[rows[j].id] = rows[j];

    return { type: type, total: rows.length, byDmg: byDmg, byComp: byComp, byId: byId };
  }

  function table(type) {
    var st = stamp();
    var hit = cache[type];
    if (hit && hit.st === st) return hit.data;
    var data = build(type);
    cache[type] = { st: st, data: data };
    return data;
  }

  /* 某个属性的整张榜：mode = 'dmg' | 'comp'，n 为取前几名（不传则全给） */
  R.list = function (type, mode, n) {
    var t = table(type);
    if (!t) return [];
    var src = (mode === MODE_COMP) ? t.byComp : t.byDmg;
    var out = [], i, r;
    var lim = (n == null) ? src.length : Math.min(Number(n) || 0, src.length);
    for (i = 0; i < lim; i++) {
      r = src[i];
      out.push({
        rank: (mode === MODE_COMP) ? r.rankC : r.rankD,
        rankD: r.rankD, rankC: r.rankC,
        id: r.id, name: r.name, rare: r.rare,
        key: r.key, mv: r.mv, pw: r.pw, acc: r.acc, cat: r.cat, stat: r.stat,
        hp: r.hp, def: r.def, spd: r.spd,
        val: r.val, dmg: r.dmg, o: r.o, b: r.b, c: r.c, bulk: r.bulk
      });
    }
    return out;
  };

  R.total = function (type) {
    var t = table(type);
    return t ? t.total : 0;
  };

  /* 单只宝可梦在某个属性的两个名次 */
  R.of = function (id, type) {
    var t = table(type);
    if (!t) return null;
    var r = t.byId[Number(id) || 0];
    if (!r) return null;
    return {
      type: type, total: t.total, rankD: r.rankD, rankC: r.rankC,
      key: r.key, mv: r.mv, pw: r.pw, acc: r.acc, cat: r.cat, stat: r.stat,
      hp: r.hp, def: r.def, spd: r.spd,
      val: r.val, dmg: r.dmg, o: r.o, b: r.b, c: r.c, bulk: r.bulk
    };
  };

  /* 一只宝可梦在每个能排上的属性里的两个名次（顺序跟 D.order / 属性徽章一致） */
  R.mon = function (id) {
    var out = [], ord = R.order(), i, o;
    for (i = 0; i < ord.length; i++) {
      o = R.of(id, ord[i]);
      if (o) out.push(o);
    }
    return out;
  };

  /* 排行值 → 界面文字（v1.139）：威力榜原值整数，综合榜一位小数 */
  R.numText = function (mode, row) {
    if (!row) return '—';
    if (mode === MODE_COMP) return (Number(row.c) || 0).toFixed(1);
    return String(Math.round(Number(row.val != null ? row.val : row.dmg) || 0));
  };

  /* ------------------------------------------------------------------ *
   * 游戏页内的排行榜弹窗
   *   玩家点详情页那颗「威力 第3名　综合 第2名」的芯片时弹出来：
   *   这个属性的完整榜单，威力 / 综合 两个页签切换，当前宝可梦高亮。
   *   只在游戏页（隔离世界）用得到，popup 里调用也不会出错。
   *
   * v1.110 按玩家反馈整块重做（表格 + 遮罩），但真机上「宝可梦」那一列
   *   仍旧是空白：截图放大后能看清那是一条**不透明的面板底色竖条**，
   *   正好盖住整列 —— 游戏页自己的样式/表格粘性表头的绘制把它盖掉了，
   *   光给格子写 color 治不了。
   *
   * v1.111 因此改成「影子树 + CSS Grid」：
   *   ① 整个弹窗塞进 attachShadow 的影子根里，游戏页的样式一条都进不来
   *      （此前 6 处对齐、字体、定位全被游戏页的 td/th 规则干扰）；
   *   ② 不再用 <table>，改成 .hr / .r 两排 grid —— 没有表格粘性表头那套
   *      绘制怪象，粘性表头换成普通 div，滚动吸顶照旧；
   *   ③ 名字列给 1.45fr 且允许换行，雷电云（灵兽形态）这类长名整行显示；
   *      颜色除了 CSS 变量，再压一层内联字面量，变量没继承上也看得见；
   *   ④ 列按玩家要求：宝可梦 / 本系招式 / 能力值（特攻 250）/ 命中 / 期望值，
   *      期望值**不除以 1000**（52406 就写 52406）；
   *   ⑤ 页签、× 、Esc、点背景、点行高亮全部保留；事件只在冒泡阶段截，
   *      按钮先收到，事件冒到遮罩再拦下，不连带把游戏卡片关掉。
   * ------------------------------------------------------------------ */
  var M = R.modal = {};
  var hostEl = null;
  var docCssDone = false;

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }

  /* 主题色字面量：影子树能继承 --pcg-*，但名字列被盖过，这里再兜一层真颜色 */
  function lit() {
    var T = root.PCG_THEME, sc = 'dark', v = null;
    try { sc = (T && T.scheme) ? T.scheme() : 'dark'; } catch (e) { sc = 'dark'; }
    try { v = (T && T.VARS) ? (T.VARS[sc] || T.VARS.dark) : null; } catch (e2) { v = null; }
    function g(k, d) { return (v && v[k]) || d; }
    return {
      text: g('pnl-text', '#fff7f3'),
      mvn: g('mvn-text', '#f2e8e2'),
      dim: g('mvn-dim', 'rgba(255,247,243,.45)'),
      ft: g('ft-text', 'rgba(255,247,243,.60)'),
      gold: g('gold', '#ffb07a')
    };
  }

  /* 只有「游戏页里的芯片可点」这一条是打在游戏 DOM 上的，留在文档层 */
  function docCss() {
    if (docCssDone) return;
    docCssDone = true;
    var st = document.createElement('style');
    st.id = 'pcg-rank-css';
    st.textContent = '.pcg-stab .pcg-chip{cursor:pointer!important;}';
    (document.head || document.documentElement).appendChild(st);
  }

  function shadowCss() {
    return [
      /* v1.143：弹窗两榜分列——威力榜看命中 / 能力值，综合榜看 HP / 防御 / 特防，
       * 都不再堆满 11 列；手机竖屏也能完整看到最右的期望值 / 综合分。 */
      '.pnl{width:min(860px,100%);max-height:100%;box-sizing:border-box;display:flex;flex-direction:column;',
      'border:1px solid var(--pcg-pnl-border,rgba(255,255,255,.12));border-radius:14px;overflow:hidden;',
      'background:var(--pcg-pnl-bg1,#231d1b);color:var(--pcg-pnl-text,#fff7f3);',
      'box-shadow:0 18px 50px var(--pcg-pnl-shadow,rgba(0,0,0,.55));',
      'font:12px/1.35 system-ui,-apple-system,"Microsoft YaHei","PingFang SC",sans-serif;}',
      '.hd{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:9px 12px;',
      'background:var(--pcg-hd-bg,rgba(255,122,69,.24));border-bottom:1px solid var(--pcg-hd-line,rgba(255,255,255,.10));}',
      '.hd b{font-size:13px;font-weight:900;}',
      '.tty{font-size:11px;font-weight:800;padding:2px 8px;border-radius:6px;color:#111114;',
      'background:var(--pcg-orange,#ff7a45);}',
      '.x{margin-left:auto;background:none;border:0;cursor:pointer;font:400 20px/1 inherit;padding:0 4px;',
      'color:var(--pcg-ft-text,rgba(255,247,243,.60));-webkit-tap-highlight-color:transparent;}',
      '.x:hover{color:var(--pcg-orange,#ff7a45);}',
      '.sub{flex:0 0 auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 12px 4px;}',
      '.b{font-size:11.5px;font-weight:800;padding:4px 12px;border-radius:8px;cursor:pointer;font-family:inherit;',
      'border:1px solid var(--pcg-tabs-line,rgba(255,255,255,.10));background:var(--pcg-tabs-bg,rgba(0,0,0,.32));',
      'color:var(--pcg-tb-text,#d6c6be);-webkit-tap-highlight-color:transparent;}',
      '.b.on{background:var(--pcg-tb-on-bg,#ff7a45);border-color:var(--pcg-tb-on-bg,#ff7a45);',
      'color:var(--pcg-tb-on-text,#fff);box-shadow:0 3px 10px var(--pcg-tb-on-shadow,rgba(0,0,0,.35));}',
      '.note{margin-left:auto;font-size:10.5px;color:var(--pcg-ft-text,rgba(255,247,243,.60));}',
      /* v1.138：按钮后一整行是当前榜的算式，切榜时跟着换；窄屏也保留（原来 .note 会被藏掉） */
      '.fx{flex:1 1 100%;min-width:0;font-size:10px;line-height:1.45;color:var(--pcg-ft-text,rgba(255,247,243,.60));',
      'padding:2px 0 3px;overflow-wrap:anywhere;}',
      '.fx b{color:var(--pcg-orange,#ff7a45);font-weight:800;}',
      '.body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px 10px 12px;}',
      /* 威力榜 8 列：# / 立绘 / 宝可梦 / 稀有度 / 本系招式 / 命中率 / 能力值 / 期望值
       * v1.147：压缩最小列宽 —— 11.x 时代有玩家窗口宽度刚好卡在断点之间，
       * 最后一列被顶出弹窗右缘（综合分 / 期望值看不见）。现在最小总宽 ~340px，
       * 任何视口都放得下。 */
      '.hr,.r{display:grid;grid-template-columns:18px 18px minmax(64px,1.3fr) 40px minmax(64px,1fr) 32px 44px 56px;',
      'column-gap:4px;align-items:center;box-sizing:border-box;padding:2px 8px;}',
      /* 综合榜 9 列：# / 立绘 / 宝可梦 / 稀有度 / 本系招式 / HP / 防御 / 特防 / 综合分 */
      '.pnl.comp .hr,.pnl.comp .r{grid-template-columns:18px 18px minmax(64px,1.3fr) 40px minmax(64px,1fr) 32px 32px 32px 50px;}',
      '.hr{position:sticky;top:-1px;z-index:3;background:var(--pcg-pnl-bg1,#231d1b);',
      'border-bottom:1px solid var(--pcg-cell-line,rgba(255,255,255,.09));',
      'font-size:10.5px;font-weight:700;color:var(--pcg-ft-text,rgba(255,247,243,.60));}',
      '.r{border-bottom:1px solid var(--pcg-row-line,rgba(255,255,255,.08));font-size:11.5px;',
      'color:var(--pcg-pnl-text,#fff7f3);}',
      '.r.me{background:var(--pcg-row-cur,rgba(96,165,250,.22));border-radius:8px;}',
      '.r.top{background:var(--pcg-row-top1,rgba(255,122,69,.28));border-radius:8px;}',
      '.rk{text-align:right;font-variant-numeric:tabular-nums;color:var(--pcg-ft-text,rgba(255,247,243,.60));}',
      '.n{min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:break-word;line-height:1.25;}',
      /* v1.141：立绘缩到 18×18 配合紧凑行；稀有度胶囊照游戏配色 */
      '.art{display:block;width:18px;height:18px;object-fit:contain;image-rendering:auto;}',
      '.rare span{display:inline-block;max-width:100%;padding:1px 5px;border:1px solid var(--rc,#9aa4b1);',
      'border-radius:8px;color:var(--rc,#9aa4b1);font-size:9.5px;font-weight:800;line-height:1.25;',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;}',
      '.m{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--pcg-mvn-text,#f2e8e2);}',
      '.m i{font-style:normal;margin-left:4px;color:var(--pcg-mvn-dim,rgba(255,247,243,.45));}',
      '.a{white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--pcg-mvn-dim,rgba(255,247,243,.45));}',
      '.v{text-align:right;font-weight:800;white-space:nowrap;font-variant-numeric:tabular-nums;',
      'color:var(--pcg-gold,#ffb07a);}',
      /* v1.143：命中 / 能力值只在威力榜，HP / 防御 / 特防只在综合榜，居中、等宽数字 */
      '.acc,.stat,.hp,.def,.spd{text-align:center;white-space:nowrap;font-size:10.5px;',
      'font-variant-numeric:tabular-nums;}',
      '.acc,.stat{color:var(--pcg-mvn-dim,rgba(255,247,243,.45));}',
      '.hp,.def,.spd{color:var(--pcg-mvn-text,#f2e8e2);}',
      '.r.me .n,.r.me .m{font-weight:800;}',
      /* 手机（Kiwi / 狐狸 / 竖屏）窄得多：缩字号和列宽，名字仍允许换行，不横向滚 */
      /* v1.147：中间档（521-700px，笔记本半屏窗口常落在这）——两档断点之间
       * 不再直接跳到宽列，保证最后一列永远在弹窗里。 */
      '@media (max-width:700px){',
      '.hr,.r{grid-template-columns:15px 16px minmax(48px,1.2fr) 30px minmax(46px,1fr) 26px 38px 46px;}',
      '.pnl.comp .hr,.pnl.comp .r{grid-template-columns:15px 16px minmax(48px,1.2fr) 30px minmax(46px,1fr) 26px 26px 26px 42px;}',
      '.hr,.r{column-gap:3px;padding:2px 6px;font-size:10.5px;}',
      '.art{width:16px;height:16px;}',
      '}',
      '@media (max-width:520px){',
      '.hr,.r{grid-template-columns:16px 17px minmax(52px,1.2fr) 34px minmax(58px,1fr) 27px 40px 46px;}',
      '.pnl.comp .hr,.pnl.comp .r{grid-template-columns:15px 16px minmax(48px,1.2fr) 30px minmax(52px,1fr) 24px 24px 24px 40px;}',
      '.hr,.r{column-gap:2px;padding:2px 4px;font-size:9px;}',
      '.art{width:16px;height:16px;}.rare span{font-size:8.5px;padding:1px 2px;}',
      '.acc,.stat,.hp,.def,.spd{font-size:9px;}',
      '.hd{padding:7px 10px;}.hd b{font-size:12px;}.b{font-size:10.5px;padding:3px 8px;}',
      '.body{padding:2px 5px 10px;}.note{display:none;}.fx{font-size:9px;flex-basis:100%;}',
      '}'
    ].join('');
  }

  function close() {
    if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
    hostEl = null;
    try { document.removeEventListener('keydown', onKey, true); } catch (e) { /* ignore */ }
  }
  /* 弹窗开着的时候键盘也归它：Esc 关掉，其它键不要让游戏热键跟着动 */
  function onKey(e) {
    if (!hostEl) return;
    var k = e.key || '';
    if (k === 'Escape' || k === 'Esc' || e.keyCode === 27) { close(); }
    try { e.stopPropagation(); } catch (e1) { /* ignore */ }
    try { e.preventDefault(); } catch (e2) { /* ignore */ }
  }

  M.close = close;
  M.isOpen = function () { return !!hostEl; };

  M.open = function (type, monId, mode) {
    if (!type) return;
    var t = table(type);
    if (!t) return;
    if (typeof document === 'undefined' || !document.body) return;
    docCss();
    close();

    var cur = (mode === MODE_COMP) ? MODE_COMP : MODE_DMG;
    var me = Number(monId) || 0;
    var L = lit();

    /* 遮罩就是宿主本身：fixed 铺满，点空白处（composedPath()[0] === host）关掉 */
    var host = document.createElement('div');
    host.id = 'pcg-rank-ov';
    host.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;' +
      'background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:14px;';
    try { if (root.PCG_THEME) root.PCG_THEME.applyHost(host); } catch (e) { /* ignore */ }
    if (!root.PCG_THEME) {
      /* 没有主题模块时给一套深色兜底，别让面板变成透明字 */
      host.style.setProperty('--pcg-pnl-bg1', '#231d1b');
      host.style.setProperty('--pcg-pnl-text', '#fff7f3');
      host.style.setProperty('--pcg-mvn-text', '#f2e8e2');
      host.style.setProperty('--pcg-mvn-dim', 'rgba(255,247,243,.5)');
      host.style.setProperty('--pcg-ft-text', 'rgba(255,247,243,.6)');
      host.style.setProperty('--pcg-gold', '#ffb07a');
      host.style.setProperty('--pcg-orange', '#ff7a45');
      host.style.setProperty('--pcg-row-cur', 'rgba(96,165,250,.22)');
      host.style.setProperty('--pcg-row-top1', 'rgba(255,122,69,.28)');
      host.style.setProperty('--pcg-row-line', 'rgba(255,255,255,.08)');
      host.style.setProperty('--pcg-cell-line', 'rgba(255,255,255,.09)');
      host.style.setProperty('--pcg-tabs-bg', 'rgba(0,0,0,.32)');
      host.style.setProperty('--pcg-tabs-line', 'rgba(255,255,255,.10)');
      host.style.setProperty('--pcg-tb-text', '#d6c6be');
      host.style.setProperty('--pcg-tb-on-bg', '#ff7a45');
      host.style.setProperty('--pcg-tb-on-text', '#ffffff');
      host.style.setProperty('--pcg-tb-on-shadow', 'rgba(0,0,0,.35)');
      host.style.setProperty('--pcg-hd-bg', 'rgba(255,122,69,.24)');
      host.style.setProperty('--pcg-hd-line', 'rgba(255,255,255,.10)');
      host.style.setProperty('--pcg-pnl-border', 'rgba(255,255,255,.12)');
      host.style.setProperty('--pcg-pnl-shadow', 'rgba(0,0,0,.55)');
    }

    var sr = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var sty = document.createElement('style');
    sty.textContent = shadowCss();
    sr.appendChild(sty);

    var pnl = el('div', 'pnl');

    var hd = el('div', 'hd');
    hd.appendChild(el('b', null, '本系排行榜'));
    var tty = el('span', 'tty', R.tzh(type));
    try { tty.style.background = R.color(type); } catch (e) { /* ignore */ }
    hd.appendChild(tty);
    var x = el('button', 'x', '×');
    x.type = 'button';
    x.title = '关闭（Esc）';
    x.onclick = function (ev) {
      try { ev.stopPropagation(); } catch (e0) { /* ignore */ }
      close();
    };
    hd.appendChild(x);
    pnl.appendChild(hd);

    var sub = el('div', 'sub');
    var bD = el('button', 'b', '威力榜');
    var bC = el('button', 'b', '综合榜');
    bD.type = 'button'; bC.type = 'button';
    sub.appendChild(bD);
    sub.appendChild(bC);
    var note = el('span', 'note', '');
    sub.appendChild(note);
    /* v1.138：算式挂在两个切换按钮后面（整行），切威力/综合时跟着变 */
    var fx = el('div', 'fx');
    sub.appendChild(fx);
    pnl.appendChild(sub);

    var body = el('div', 'body');
    pnl.appendChild(body);

    function cell(cls, txt, color) {
      var e = el('span', cls, txt);
      if (color) e.style.color = color;
      return e;
    }

    function paint() {
      bD.classList.toggle('on', cur === MODE_DMG);
      bC.classList.toggle('on', cur === MODE_COMP);
      /* v1.143：两榜各看各的列：威力榜留命中 / 能力值，综合榜留 HP / 防御 / 特防 */
      pnl.classList.toggle('comp', cur === MODE_COMP);
      note.textContent = '共 ' + t.total + ' 只';
      /* 算式：加粗榜名 + 完整口径，玩家不用再回 README 找 */
      fx.textContent = '';
      var fxb = el('b', null, cur === MODE_COMP ? '综合榜：' : '威力榜：');
      fx.appendChild(fxb);
      fx.appendChild(document.createTextNode(R.formula(cur).replace(/^[^：]*：/, '')));
      body.textContent = '';
      /* v1.143：威力榜不占 HP / 防御 / 特防三列；综合榜不占命中率 / 能力值两列。
       * 切换时列数变了，但宝可梦 / 招式 / 最右数值的位置保持一致。 */
      var comp = cur === MODE_COMP;
      var cols = ['#', '', '宝可梦', '稀有度', '本系招式'];
      /* v1.147：本系招式表头原来误用 .n（名字列样式），和数据的 .m 类不一致；
       * 统一成 .m，表头和数据永远同构。 */
      var headCls = ['rk', 'art', 'n', 'rare', 'm'];
      if (comp) {
        cols = cols.concat(['HP', '防御', '特防', '综合分']);
        headCls = headCls.concat(['hp', 'def', 'spd', 'v']);
      } else {
        cols = cols.concat(['命中率', '能力值', '期望值']);
        headCls = headCls.concat(['acc', 'stat', 'v']);
      }
      var hr = el('div', 'hr');
      cols.forEach(function (h, i) { hr.appendChild(cell(headCls[i], h)); });
      body.appendChild(hr);

      var rows = (cur === MODE_COMP) ? t.byComp : t.byDmg;
      rows.forEach(function (r) {
        var rk = (cur === MODE_COMP) ? r.rankC : r.rankD;
        var row = el('div', 'r' + (r.id === me ? ' me' : (rk === 1 ? ' top' : '')));
        row.appendChild(cell('rk', String(rk)));
        /* v1.138：游戏原生立绘 + 稀有度徽章，口径与面板表格那两列一致 */
        row.appendChild(artNode(r.id));
        /* 名字：CSS 变量 + 内联字面量双保险，长名换行整行显示 */
        row.appendChild(cell('n', r.name, L.text));
        var rareBox = el('span', 'rare');
        var ri = R.rarityInfo(r.rare);
        var rarePill = el('span', null, ri.zh);
        rarePill.style.setProperty('--rc', ri.color);
        rarePill.title = '稀有度：' + ri.zh;
        rareBox.appendChild(rarePill);
        row.appendChild(rareBox);
        var m = el('span', 'm');
        m.style.color = L.mvn;
        m.appendChild(document.createTextNode(r.mv));
        var mi = el('i', null, r.pw + (r.cat === 'phys' ? ' 物' : ' 特'));
        mi.style.color = L.dim;
        m.appendChild(mi);
        row.appendChild(m);
        /* v1.143：两榜分列——威力榜留命中 / 能力值，综合榜留 HP / 防御 / 特防 */
        if (comp) {
          row.appendChild(cell('hp', r.hp ? String(r.hp) : '—', L.text));
          row.appendChild(cell('def', r.def ? String(r.def) : '—', L.text));
          row.appendChild(cell('spd', r.spd ? String(r.spd) : '—', L.text));
        } else {
          row.appendChild(cell('acc', Math.round(r.acc) + '%', L.dim));
          row.appendChild(cell('stat', (r.cat === 'phys' ? '攻击' : '特攻') + r.stat, L.dim));
        }
        row.appendChild(cell('v', R.numText(cur, r), L.gold));
        body.appendChild(row);
      });
      /* 当前宝可梦滚到视野里（延后一拍，等布局算完再滚） */
      try {
        setTimeout(function () {
          var hot = body.querySelector('.r.me');
          if (hot && hot.scrollIntoView) hot.scrollIntoView({ block: 'center' });
        }, 40);
      } catch (e) { /* ignore */ }
    }

    bD.onclick = function (ev) {
      try { ev.stopPropagation(); } catch (e0) { /* ignore */ }
      cur = MODE_DMG;
      paint();
    };
    bC.onclick = function (ev) {
      try { ev.stopPropagation(); } catch (e0) { /* ignore */ }
      cur = MODE_COMP;
      paint();
    };
    paint();

    sr.appendChild(pnl);
    document.body.appendChild(host);
    hostEl = host;

    /* 点遮罩空白处关掉：影子树里的点击在宿主上会被重定向成 host 本身，
     * 所以用 composedPath() 的第一段判断「点的是不是遮罩自己」。 */
    host.addEventListener('click', function (ev) {
      var p = (ev && ev.composedPath) ? ev.composedPath() : [];
      if (p.length && p[0] === host) close();
    }, false);
    /* 只在**冒泡阶段**截事件：捕获阶段截 = 弹窗自己的按钮（页签 / ×）还没收到
     * 就被拦下 → 点了没反应；冒泡阶段截 = 按钮先处理完，事件冒到遮罩再拦住，
     * 不继续冒到游戏页，也就不会顺手把游戏自己的详情卡 / 面板关掉。 */
    try {
      ['click', 'mousedown', 'pointerdown', 'pointerup', 'wheel', 'touchstart']
        .forEach(function (k) {
          host.addEventListener(k, function (e) { try { e.stopPropagation(); } catch (e1) { /* ignore */ } }, false);
        });
    } catch (e) { /* ignore */ }
    try { document.addEventListener('keydown', onKey, true); } catch (e) { /* ignore */ }
  };

})(typeof window !== 'undefined' ? window : this);
