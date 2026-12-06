/* Poke'Catch 防掉线助手 —— 本系威力「动态重算」引擎（v1.64）
 *
 * 目标：每次游戏页启动，读取当前线上 bundle，解析出最新的
 *   POKEDEX / FORMS / MOVES / CONFIG 常量，按游戏自己的算法重算
 *   全部宝可梦（含所有形态，各自独立）每个本系属性的最强招式排名，
 *   再原地覆盖 window.PCG_STAB，让弹窗榜单与详情页徽章永远跟随游戏版本。
 *
 * 纯读取游戏公开的 bundle 文本，不碰存档、不改游戏 DOM、不改游戏逻辑。
 * 复刻算法来自游戏 bundle 的 mainMove(Ya)/learnOf(Ba)/moveAcc(sa)/aa(power)
 * 与 CONFIG 常量；与 stab.js 静态榜口径一致（100 级、能力值 2*种族+5）。
 * v1.161：威力链补上 SIGNATURE_POWER（专属招式表），与游戏招式面板显示一致。
 */
(function (root) {
  'use strict';

  var ORDER = ['normal','fire','water','grass','electric','ice','fighting','poison',
    'ground','flying','psychic','bug','rock','ghost','dragon','dark','steel','fairy'];

  /* 形态中文名：全部取自游戏自带语言包（lang_zh）的原版译名，按 slug 精确映射。
   * 这样榜单里多形态宝可梦显示的是游戏里玩家看到的中文（如「盖诺赛克特（水流卡带）」），
   * 而不是英文 slug（genesect-douse）。新增形态只需在这里补一行即可。 */
  var FORM_ZH = {
    /* 阿尔宙斯 16 石板形态 —— 用属性中文（与游戏石板形态一致） */
    'arceus-fire':'火','arceus-water':'水','arceus-grass':'草','arceus-electric':'电',
    'arceus-ice':'冰','arceus-fighting':'格斗','arceus-poison':'毒','arceus-ground':'地面',
    'arceus-flying':'飞行','arceus-psychic':'超能','arceus-bug':'虫','arceus-rock':'岩石',
    'arceus-ghost':'幽灵','arceus-dragon':'龙','arceus-dark':'恶','arceus-steel':'钢',
    /* 洛托姆 5 形态 */
    'rotom-heat':'加热形态','rotom-wash':'清洗形态','rotom-frost':'结冰形态',
    'rotom-fan':'旋转形态','rotom-mow':'切割形态',
    /* 盖诺赛克特 4 卡带形态 */
    'genesect-douse':'水流卡带','genesect-shock':'闪电卡带',
    'genesect-burn':'火焰卡带','genesect-chill':'冰冻卡带',
    /* 其它单形态 */
    'castform-sunny':'太阳的样子','castform-rainy':'雨水的样子','castform-snowy':'雪云的样子',
    'deoxys-attack':'攻击形态','deoxys-defense':'防御形态','deoxys-speed':'速度形态',
    'burmy-sandy':'砂土蓑衣','burmy-trash':'垃圾蓑衣',
    'wormadam-sandy':'砂土蓑衣','wormadam-trash':'垃圾蓑衣',
    'shellos-east':'东海','gastrodon-east':'东海',
    'giratina-origin':'起源形态','shaymin-sky':'天空形态',
    'tornadus-therian':'灵兽形态','thundurus-therian':'灵兽形态','landorus-therian':'灵兽形态',
    'kyurem-black':'暗黑酋雷姆','kyurem-white':'焰白酋雷姆',
    'meloetta-pirouette':'舞步形态'
  };
  /* 这些形态在游戏里的「形态名」本身已是完整中文名（不是接在本体名后的后缀），
   * 直接整体显示，避免出现「酋雷姆（暗黑酋雷姆）」这种重复。 */
  var FORM_FULL = {
    'kyurem-black': '暗黑酋雷姆', 'kyurem-white': '焰白酋雷姆'
  };
  /* 取形态中文后缀：优先精确映射，其次按 slug 段回退到属性中文，最后才用英文段。 */
  function formZhSlug(slug, types, D) {
    if (!slug) return '';
    if (FORM_ZH[slug]) return FORM_ZH[slug];
    var parts = slug.split('-');
    var tail = parts.length > 1 ? parts.slice(1).join('-') : slug;
    /* 属性形态回退：arceus-xxx / 任意 -属性 直接翻成属性中文 */
    if (D && D.tzh && D.tzh[tail]) return D.tzh[tail];
    return tail;
  }

  /* ---------- 通用：按括号配对截取一段字面量（支持 {}[], 字符串与转义） ---------- */
  function balanced(src, start, open, close) {
    var depth = 0, ins = null, esc = false, k = start;
    if (src.charAt(start) !== open) return -1;
    for (; k < src.length; k++) {
      var c = src.charAt(k);
      if (ins) {
        if (esc) { esc = false; }
        else if (c === '\\') { esc = true; }
        else if (c === ins) { ins = null; }
      } else {
        if (c === '"' || c === "'" || c === '`') ins = c;
        else if (c === open) depth++;
        else if (c === close) { depth--; if (depth === 0) return k; }
      }
    }
    return -1;
  }

  /* 把 JS 对象字面量安全转成可解析结构：这里只做「取值」不做 eval。 */
  function grabRaw(src, marker, open, close) {
    var i = src.indexOf(marker);
    if (i < 0) return null;
    var j = i + marker.length;
    var k = balanced(src, j, open || '{', close || '}');
    if (k < 0) return null;
    return src.slice(j, k + 1);
  }

  /* 解析数字数组如 [40,150,80] / [.35,.35,.15,.15] —— 改为合法 JS 求值（仅数字） */
  function numArray(raw) {
    if (!raw) return null;
    var m = raw.match(/[\d.]+/g);
    return m ? m.map(Number) : null;
  }

  /* 解析 {key:num,...} 或 {"key":num,...}（key 可带引号、可含连字符） */
  function numMap(raw) {
    var out = {};
    if (!raw) return out;
    var re = /(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*:\s*(-?[\d.]+)/g, m;
    while ((m = re.exec(raw))) out[m[1] || m[2] || m[3]] = Number(m[4]);
    return out;
  }

  /* 解析字符串数组 ["a","b",...] */
  function strArray(raw) {
    var out = [];
    if (!raw) return out;
    var re = /"([^"]+)"/g, m;
    while ((m = re.exec(raw))) out.push(m[1]);
    return out;
  }

  /* 把 {name:"..",type:"..",power:n,acc:n,cat:".."} 形式的对象取成结构 */
  function parseMoves(raw) {
    var out = {};
    if (!raw) return out;
    var re = /(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*:\s*\{name:"((?:[^"\\]|\\.)*)",type:"([a-z]+)",power:([\d.]+),acc:([\d.]+),cat:"(\w+)"\}/g, m;
    while ((m = re.exec(raw))) {
      var key = m[1] || m[2] || m[3];
      out[key] = { name: m[4], type: m[5], power: Number(m[6]), acc: Number(m[7]), cat: m[8] };
    }
    return out;
  }

  /* 解析 POKEDEX=[...] 基础表（649 条），逐条目切块。 */
  function parseDex(raw) {
    var out = {};
    if (!raw) return out;
    var starts = [], re = /\{id:(\d+),name:"/g, m;
    while ((m = re.exec(raw))) starts.push({ id: Number(m[1]), pos: m.index });
    for (var s = 0; s < starts.length; s++) {
      var id = starts[s].id, a = starts[s].pos;
      var b = (s + 1 < starts.length) ? starts[s + 1].pos : raw.length;
      var chunk = raw.slice(a, b);
      var h = /\{id:\d+,name:"(?:[^"\\]|\\.)*",key:"([^"]*)",types:(\[[^\]]*\]),stats:\{([^}]*)\}/.exec(chunk);
      if (!h) continue;
      var types = strArray(h[2]);
      var stats = {};
      numMap(h[3]); // not used; parse below
      var sp = /([a-z]+):([\d.]+)/g, sm;
      while ((sm = sp.exec(h[3]))) stats[sm[1]] = Number(sm[2]);
      /* learn 表 */
      var learn = [];
      var li = chunk.indexOf('learn:[');
      if (li >= 0) {
        var lj = balanced(chunk, li + 'learn='.length, '[', ']');
        if (lj > 0) {
          var lraw = chunk.slice(li + 'learn='.length, lj + 1);
          var lr = /\[(\d+),"([^"]+)"\]/g, lm;
          while ((lm = lr.exec(lraw))) learn.push([Number(lm[1]), lm[2]]);
        }
      }
      var capM = /captureRate:([\d.]+)/.exec(chunk);
      out[id] = {
        id: id, key: h[1], types: types, stats: stats, learn: learn,
        capture: capM ? Number(capM[1]) : 45,
        legendary: /legendary:!0|legendary:true/.test(chunk),
        mythical: /mythical:!0|mythical:true/.test(chunk),
        baby: /baby:!0|baby:true/.test(chunk),
        unique: /unique:!0|unique:true/.test(chunk)
      };
    }
    return out;
  }

  /* 解析 EVOLUTIONS={id:[{to:n,...},...],...} —— 取 from -> [to...] */
  function parseEvol(raw) {
    var out = {};
    if (!raw) return out;
    var re = /(\d+):\[([^\]]*)\]/g, m;
    while ((m = re.exec(raw))) {
      var tos = [], t = /to:(\d+)/g, tm;
      while ((tm = t.exec(m[2]))) tos.push(Number(tm[1]));
      out[Number(m[1])] = tos;
    }
    return out;
  }

  /* 解析 FORMS=function(){const g=[...]; ... return {...}}() 里的形态定义数组 g。
   * 形态条目里含 .map(...) 展开（洛托姆/阿尔宙斯/盖盖虫），这里按游戏的展开规则补齐。 */
  function parseForms(src) {
    var fi = src.indexOf('FORMS=');
    if (fi < 0) return [];
    /* v1.82：游戏 bundle 重新 minify 后，FORMS 函数里的数组变量从 `const g=[`
     * 变成了 `const y=[`（变量名随每次构建随机）。此前写死 'const g=[' 导致新版
     * 完全匹配不到、parseForms 返回 0 个形态，动态榜单丢失全部 45 个形态——
     * 正是 v1.64/v1.65 形态功能的「失效」根因。改为正则兼容任意变量名：
     *   FORMS=function(){const <var>=[ ... ]
     * 同时兼容 `let`/`var` 与可选空格，往后游戏再改变量名也不会失效。 */
    var tail = src.slice(fi, fi + 120);
    var fm = /=function\(\)\s*\{\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*\[/.exec(tail);
    if (!fm) return [];
    /* fm.index 是 =function 在 tail 里的起点；数组 '[' 是匹配串的最后一个字符 */
    var arrStart = fi + fm.index + fm[0].length - 1;   // 指向 '['
    var arrEnd = balanced(src, arrStart, '[', ']');
    if (arrEnd < 0) return [];
    var raw = src.slice(arrStart, arrEnd + 1);

    var forms = [];
    /* 显式 {id:nnnnn,base:nnn,slug:"...",...} 条目 —— 取 id/base/types, 可选 stats/move/moves/plate/techno */
    var objRe = /\{id:(\d+),base:(\d+),slug:"([^"]*)"[^}]*\}/g, om;
    while ((om = objRe.exec(raw))) {
      var seg = om[0];
      var f = { id: Number(om[1]), base: Number(om[2]), slug: om[3] };
      var tm = /types:(\[[^\]]*\])/.exec(seg);
      f.types = tm ? strArray(tm[1]) : null;
      var stm = /stats:\{([^}]*)\}/.exec(seg);
      if (stm) { var st = {}; var re2 = /([a-z]+):([\d.]+)/g, z; while ((z = re2.exec(stm[1]))) st[z[1]] = Number(z[2]); f.stats = st; }
      var mv = /move:"([^"]+)"/.exec(seg); if (mv) f.move = mv[1];
      var mvs = /moves:\[([^\]]*)\]/.exec(seg); if (mvs) f.moves = strArray(mvs[1]);
      var pl = /plate:"([^"]+)"/.exec(seg); if (pl) f.plate = pl[1];
      var th = /techno:"([^"]+)"/.exec(seg); if (th) f.techno = th[1];
      forms.push(f);
    }
    /* .map 展开的三大类 */
    /* 洛托姆 47901+ : [["heat","Chaleur","fire","overheat"],...] */
    addMapped(forms, raw, 'rotom', 47901, 5, 3, function (parts, i) {
      return { id: 47901 + i, base: 479, slug: 'rotom-' + parts[0],
        types: ['electric', parts[2]], stats: { hp: 50, atk: 65, def: 107, spa: 105, spd: 107, spe: 86 }, move: parts[3] };
    });
    /* 阿尔宙斯 49301+ : [["fire","Feu"],...] */
    addMapped(forms, raw, 'arceus', 49301, 16, 2, function (parts, i) {
      return { id: 49301 + i, base: 493, slug: 'arceus-' + parts[0], types: [parts[0]], plate: parts[0] };
    });
    /* 盖盖虫 64901+ : [["douse","Aqua","water"],...] */
    addMapped(forms, raw, 'genesect', 64901, 4, 3, function (parts, i) {
      return { id: 64901 + i, base: 649, slug: 'genesect-' + parts[0], types: ['bug', 'steel'], techno: parts[2] };
    });
    /* 去重 */
    var seen = {}, out = [];
    for (var i = 0; i < forms.length; i++) { if (!seen[forms[i].id]) { seen[forms[i].id] = 1; out.push(forms[i]); } }
    return out.sort(function (a, b) { return a.id - b.id; });
  }

  function addMapped(forms, raw, tag, startId, count, nparts, make) {
    /* 先找到 "...[...].map( ... id:<startId>+xxx" 这一段，再从段首数组里取子数组。 */
    var re = /\.\.\.\[[\s\S]{0,600}?\]\.map\([\s\S]{0,300}?id:(\d+)\+\w+/g, m;
    while ((m = re.exec(raw))) {
      if (Number(m[1]) !== startId) continue;
      /* m[0] 以 "...[ 开头；截取到第一个 ].map" 为止，即数组字面量部分 */
      var seg = m[0];
      var endArr = seg.indexOf('].map');
      var arrLiteral = seg.slice(3, endArr + 1);   // 去掉 "..."，保留 [ ... ]
      var rows = [], rr = /\[((?:"(?:[^"\\]|\\.)*",?)+)\]/g, rm;
      while ((rm = rr.exec(arrLiteral))) {
        var vals = strArray(rm[1]);
        if (vals.length >= nparts) rows.push(vals);
      }
      if (rows.length !== count) continue;
      for (var i = 0; i < rows.length; i++) forms.push(make(rows[i], i));
      return;
    }
  }

  /* ---------- 重算 ---------- */
  function rebuild(src, baseD) {
    var dexRaw = grabRaw(src, 'POKEDEX=', '[', ']');
    var movRaw = grabRaw(src, 'MOVES=', '{', '}');
    var evolRaw = grabRaw(src, 'EVOLUTIONS=', '{', '}');
    var dex = parseDex(dexRaw || '');
    var moves = parseMoves(movRaw || '');
    var evol = parseEvol(evolRaw || '');

    /* CONFIG 常量 */
    var accCurve = numArray(grabRaw(src, 'ACC_CURVE:', '[', ']')) || [40, 150, 80];
    var ovr = numMap(grabRaw(src, 'MOVE_POWER_OVERRIDES:', '{', '}'));
    /* v1.161：专属招式威力表（SIGNATURE_POWER）—— 神圣之火 160 / 气旋攻击 150 /
     * 根源波动 160 / 亚空裂斩 140 / 时光咆哮 140 / 精神击破 130 / 熔岩风暴 140 /
     * 薄雾球・洁净光芒・神秘之剑・圣剑 130。游戏 bundle 的威力函数 aa(k,ge) 是
     * 「SIGNATURE_POWER 优先 → MOVE_POWER_OVERRIDES → MULTI_HIT → MOVES.power」，
     * 招式详情面板显示的威力就是走这条链（神圣之火显示 160、命中率按 160 过
     * ACC_CURVE 得 80%）。旧引擎漏了第一级，专属招式一律按 MOVES 原始威力 100 算，
     * 凤王 / 炎帝的本系榜首因此错成了闪焰冲锋。 */
    var mhRaw = grabRaw(src, 'MULTI_HIT:', '{', '}') || '';
    var mh = parseMultiHit(mhRaw);
    var sig = numMap(grabRaw(src, 'SIGNATURE_POWER:', '{', '}'));
    var black = strArray(grabRaw(src, 'MOVE_BLACKLIST:', '[', ']'));
    var odds = numArray(grabRaw(src, 'MULTI_HIT_ODDS:', '[', ']')) || [0.35, 0.35, 0.15, 0.15];

    /* stab.js 静态数据里额外的黑名单（游戏运行时的 MOVE_BLACKLIST 仅 14 条，
     * 静态榜还额外排除：同归于尽/临别礼物/薄雾炸裂/绝对零度等）——沿用静态口径保持一致。 */
    var extraBlack = ['memento', 'misty-explosion', 'explosion', 'self-destruct'];
    var blackSet = {};
    for (var bi = 0; bi < black.length; bi++) blackSet[black[bi]] = 1;
    for (var bj = 0; bj < extraBlack.length; bj++) blackSet[extraBlack[bj]] = 1;

    /* 展开形态进 dex：每个形态作为独立 id 的宝可梦 */
    var forms = parseForms(src);
    var formMeta = {};
    for (var fi = 0; fi < forms.length; fi++) {
      var f = forms[fi];
      var baseEntry = dex[f.base];
      if (!baseEntry) continue;
      var feat = {
        id: f.id, key: f.slug, base: f.base,
        types: f.types || baseEntry.types,
        stats: f.stats || baseEntry.stats,
        learn: baseEntry.learn.slice(),
        capture: baseEntry.capture,
        legendary: baseEntry.legendary, mythical: baseEntry.mythical,
        baby: baseEntry.baby, unique: baseEntry.unique
      };
      /* 属性石板：judgment -> judgment-<plate>；盖盖虫：techno-blast -> techno-blast-<techno> */
      if (f.plate) {
        feat.learn = feat.learn.map(function (p) { return [p[0], p[1] === 'judgment' ? 'judgment-' + f.plate : p[1]]; });
        ensureMove(moves, 'judgment-' + f.plate, f.plate);
      }
      if (f.techno) {
        feat.learn = feat.learn.map(function (p) { return [p[0], p[1] === 'techno-blast' ? 'techno-blast-' + f.techno : p[1]]; });
        ensureMove(moves, 'techno-blast-' + f.techno, f.techno);
      }
      /* 形态专属招式（洛托姆各属性招式 / 骑拉帝纳 / 谢米 / 酋雷姆等） */
      var extra = [];
      if (f.move) extra.push(f.move);
      if (f.moves) extra = extra.concat(f.moves);
      for (var e = 0; e < extra.length; e++) feat.learn.push([50, extra[e]]);
      dex[f.id] = feat;
      formMeta[f.id] = f;
    }

    /* 招式有效威力（v1.161：完整复刻游戏 aa(k,ge) 的优先级链）
     * SIGNATURE_POWER → MOVE_POWER_OVERRIDES → MULTI_HIT → MOVES.power。
     * 排名口径跟游戏招式详情面板一致（专属招式按专属威力算，如神圣之火 160）。 */
    function effPower(k) {
      if (sig[k] != null) return sig[k];
      if (ovr[k] != null) return ovr[k];
      var p = moves[k] ? moves[k].power : 0;
      if (mh[k] == null) return p;
      var v = mh[k];
      if (typeof v === 'number') return p * v;
      if (Array.isArray(v)) { var sum = 0; for (var i = 0; i < v.length; i++) sum += v[i]; return sum; }
      if (v === '2-5') return p * (odds[0]*2 + odds[1]*3 + odds[2]*4 + odds[3]*5);
      return p * v;
    }
    function accOf(p, rawAcc) {
      if (p <= 0) return rawAcc;
      var lo = accCurve[0], hi = accCurve[1], cap = accCurve[2];
      return 100 - (100 - cap) * Math.min(1, Math.max(0, (p - lo) / (hi - lo)));
    }
    /* 招式池 = 自己 learn + 进化链前面形态的 learn（复刻 learnOf 的简化口径，与静态榜一致） */
    function learnPool(pid) {
      var pool = {}, chain = [pid], cur = pid, seen = {};
      while (true) {
        var parent = null;
        for (var f in evol) {
          var tos = evol[f];
          if (tos.indexOf(cur) >= 0) { parent = Number(f); break; }
        }
        if (parent == null || seen[parent]) break;
        seen[parent] = 1; chain.push(parent); cur = parent;
      }
      for (var ci = 0; ci < chain.length; ci++) {
        var entry = dex[chain[ci]];
        if (!entry) continue;
        for (var li = 0; li < entry.learn.length; li++) pool[entry.learn[li][1]] = 1;
      }
      return pool;
    }

    /* 生成新 rank：每只每个属性只保留期望值最高的本系招式 */
    var rank = {};
    for (var oi = 0; oi < ORDER.length; oi++) rank[ORDER[oi]] = [];
    var mvOut = {};
    /* v1.110：静态 bs 表里没有的种族值（游戏后加的新形态 / 新图鉴号）在这里补一份，
     * 供综合榜算耐久。老版本只在 applyTo 里给「形态」补 bs，且弹窗那条路根本没补 ——
     * 于是焰白 / 暗黑酋雷姆、骑拉帝纳（起源）这些多形态宝可梦在综合榜里 bulk=0，
     * 综合分被算成 0 直接沉底（威力榜却正常）。现在按「静态表缺谁补谁」统一产出。 */
    var bsOut = {};
    var ids = Object.keys(dex).map(Number).sort(function (a, b) { return a - b; });
    for (var di = 0; di < ids.length; di++) {
      var id = ids[di], entry = dex[id];
      /* v1.110：静态 bs 表里没有这只（游戏后加的新形态 / 新图鉴号）→ 用图鉴种族值补一份，
       * 综合榜的耐久分要用它。静态表里已有的不重复产出，避免把档案撑大。 */
      if ((!baseD.bs || !baseD.bs[id]) && entry.stats && Number(entry.stats.hp) > 0) {
        bsOut[id] = [Number(entry.stats.hp) || 0, Number(entry.stats.atk) || 0,
          Number(entry.stats.def) || 0, Number(entry.stats.spa) || 0,
          Number(entry.stats.spd) || 0, Number(entry.stats.spe) || 0];
      }
      var types = {}, ti;
      for (ti = 0; ti < entry.types.length; ti++) types[entry.types[ti]] = 1;
      var pool = learnPool(id);
      var best = {};  // type -> {val,key,stat,pw,acc,cat}
      for (var key in pool) {
        if (!Object.prototype.hasOwnProperty.call(pool, key)) continue;
        if (blackSet[key]) continue;
        var M = moves[key];
        if (!M || M.cat === 'status') continue;
        var pw = effPower(key);
        if (pw <= 0) continue;
        if (!types[M.type]) continue;  // 本系
        var a = Math.round(accOf(pw, M.acc) * 100) / 100;
        var isPhys = M.cat === 'phys' ? 1 : 0;
        var stat = 2 * (isPhys ? (entry.stats.atk || 0) : (entry.stats.spa || 0)) + 5;
        var val = Math.round(pw * a / 100 * 1.5 * stat * 100) / 100;
        /* 招式表（含中文名：优先用静态表，形态专属招式回退英文名） */
        var oldM = baseD.mv && baseD.mv[key];
        var zh = (oldM && oldM[3]) || M.name;
        /* 形态专属招式（techno-blast-fire / judgment-fire 等）静态表可能只有英文名，
         * 回退到基础招式的中文名（techno-blast → 高科技光炮），保证榜单可读。 */
        if (zh === key || /^[a-z-]+$/.test(zh)) {
          var dash = key.lastIndexOf('-');
          var baseKey = key.indexOf('judgment-') === 0 ? 'judgment' :
                        key.indexOf('techno-blast-') === 0 ? 'techno-blast' :
                        (dash > 0 ? key.slice(0, dash) : '');
          var baseM = (baseD.mv && baseD.mv[baseKey]) || null;
          if (baseM && baseM[3] && !/^[a-z-]+$/.test(baseM[3])) zh = baseM[3];
        }
        mvOut[key] = [Math.round(pw * 100) / 100, a, isPhys, zh];
        if (!best[M.type] || val > best[M.type].val) {
          best[M.type] = { val: val, key: key, stat: stat };
        }
      }
      for (var bt in best) {
        if (rank[bt]) rank[bt].push([id, best[bt].key, best[bt].stat]);
      }
    }
    for (var rk in rank) {
      rank[rk].sort(function (x, y) {
        var vx = mvOut[x[1]] ? mvOut[x[1]][0] * mvOut[x[1]][1] / 100 * 1.5 * x[2] : 0;
        var vy = mvOut[y[1]] ? mvOut[y[1]][0] * mvOut[y[1]][1] / 100 * 1.5 * y[2] : 0;
        return vy - vx;
      });
    }

    return { rank: rank, mv: mvOut, forms: forms, bs: bsOut };
  }

  function parseMultiHit(raw) {
    var out = {};
    if (!raw) return out;
    var re = /(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*:\s*(\[[^\]]*\]|"[^"]*"|[\d.]+)/g, m;
    while ((m = re.exec(raw))) {
      var key = m[1] || m[2] || m[3], v = m[4];
      if (v.charAt(0) === '[') {
        var parts = numArray(v); out[key] = parts || [];
      } else if (v.charAt(0) === '"') {
        out[key] = v.slice(1, -1);
      } else {
        out[key] = Number(v);
      }
    }
    return out;
  }

  function ensureMove(moves, key, typeOverride) {
    if (moves[key]) return;
    var src = key.indexOf('judgment-') === 0 ? 'judgment' : 'techno-blast';
    var base = moves[src];
    if (!base) return;
    moves[key] = { name: base.name, type: typeOverride, power: base.power, acc: base.acc, cat: base.cat };
  }

  /* 把重算结果原地注入到一个 PCG_STAB 兼容对象上（保留函数与中文名等元数据） */
  function applyTo(D, result, src) {
    if (!D || !result) return false;
    D.rank = result.rank;
    /* 合并招式表：保留静态表里未被动态覆盖的旧招式（形态专属 key 等） */
    var merged = {};
    if (D.mv) for (var k in D.mv) merged[k] = D.mv[k];
    for (var nk in result.mv) merged[nk] = result.mv[nk];
    /* 统一修正：中文名仍是英文 key 的（如 techno-blast-fire），回退到基础招式中文名 */
    for (var mk in merged) {
      var arr = merged[mk];
      if (!Array.isArray(arr) || !arr[3] || !/^[a-z0-9-]+$/.test(String(arr[3]))) continue;
      var bk = mk.indexOf('judgment-') === 0 ? 'judgment' :
               mk.indexOf('techno-blast-') === 0 ? 'techno-blast' :
               (mk.lastIndexOf('-') > 0 ? mk.slice(0, mk.lastIndexOf('-')) : '');
      var bm = merged[bk];
      if (bm && bm[3] && !/^[a-z0-9-]+$/.test(String(bm[3]))) arr[3] = bm[3];
    }
    D.mv = merged;
    /* v1.110：把重算时补出来的种族值（新形态 / 新图鉴号）也并进 D.bs，
     * 综合榜的耐久分、还有伤害统计里按 b×level 估算总血量都要用它。 */
    if (result.bs) {
      if (!D.bs) D.bs = {};
      for (var bsid in result.bs) {
        if (!Object.prototype.hasOwnProperty.call(result.bs, bsid)) continue;
        if (!D.bs[bsid] || !D.bs[bsid].length) D.bs[bsid] = result.bs[bsid].slice();
      }
    }
    /* 中文名：给新形态补名。形态后缀一律用游戏自带中文（FORM_ZH），
     * 且强制刷新为最新映射（旧缓存里可能残留英文 slug 名）。 */
    if (!D.nm) D.nm = {};
    for (var fi = 0; fi < result.forms.length; fi++) {
      var f = result.forms[fi];
      var baseName = D.nm[f.base] || ('#' + f.base);
      var formSuffix = formZhSlug(f.slug, f.types, D);
      if (FORM_FULL[f.slug]) D.nm[f.id] = FORM_FULL[f.slug];
      else if (formSuffix) D.nm[f.id] = baseName + '（' + formSuffix + '）';
      else if (!D.nm[f.id]) D.nm[f.id] = baseName;
      if (D.ty && !D.ty[f.id]) D.ty[f.id] = f.types || [];
      if (D.bs && !D.bs[f.id]) {
        var b = D.bs[f.base] || [90, 90, 90, 90, 90, 90];
        D.bs[f.id] = f.stats ? [f.stats.hp, f.stats.atk, f.stats.def, f.stats.spa, f.stats.spd, f.stats.spe] : b.slice();
      }
      /* 稀有度：形态继承本体（盖诺赛克特本体是传说=3，四个卡带形态都要显示传说）。
       * 无论旧缓存里形态 rr 是什么，一律强制按本体覆盖，避免落到「常见」。 */
      if (D.rr) {
        var br = D.rr[f.base];
        D.rr[f.id] = br != null ? br : 3;
      }
    }
    D.liveAt = Date.now();
    D.live = true;
    return true;
  }

  /* 从 bundle 源码完整重建并注入（可直接在 Node 里用 global.window 测试） */
  function compute(src, D) {
    var result = rebuild(src, D || root.PCG_STAB || {});
    applyTo(D || root.PCG_STAB, result, src);
    return result;
  }

  var API = {
    rebuild: rebuild,
    applyTo: applyTo,
    compute: compute,
    parseDex: parseDex,
    parseMoves: parseMoves,
    parseForms: parseForms,
    ORDER: ORDER
  };
  root.PCG_STAB_LIVE = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
