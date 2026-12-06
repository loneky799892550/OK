/* Poke'Catch 防掉线助手 —— 统一悬浮看板（第二十五批）
 *
 * 全部自动化任务 / 日常监测功能共用同一套看板外观：
 * 跟游戏里的「伤害统计面板」是同一张卡——深色渐变底 + 金色数字 +
 * 顶栏折叠 / 拖动，配色走 theme.js 的 --pcg-* 变量。
 *
 * 第三十四批：最后一处例外（道具 / 树果自己画的那套）也并进来了，
 * 并把「地下通道」补上，所以现在这一张卡覆盖六个功能：
 *   图鉴捕捉 dex / 传说追踪 leg / 稀有道具刷取 item / 树果刷取 berry /
 *   联盟刷钱 farm / 黑市扫货 market / 地下通道 ug
 *
 * 约定：
 *   1. 功能启动时才出现，停止就自动收起来（调用方 stop 里 hide()）。
 *   2. 顶栏可以拖动，位置与折叠状态按 key 记在 chrome.storage.local（pcgHudUi）。
 *   3. 没拖动过的面板按开启顺序从右下角往上叠，不会互相盖住。
 *   4. 只读状态、只画 DOM；不碰游戏存档、不抢页面。
 *   5. 【第四十三批】默认侧可以选：panel(key, title, { side:'left' }) 就停左下角。
 *      左右两侧各自排队让位；换侧时旧的拖动坐标自动作废一次，
 *      免得面板还挂在以前那一侧。图鉴 / 路闪看板走的是左侧。
 *   6. 【第五十一批】顶栏右边多一个 ×：点它就关掉这块看板；传了 opts.onClose 的
 *      功能会顺手把任务停掉（八个自动化任务都传了，免得任务还在跑却看不见进度）。
 *      点过 × 的卡片在本次运行里不再自动冒出来，等任务停一次、下次重开才照常显示。
 *
 * 用法：
 *   var hud = window.PCG_HUD.panel('dex', '图鉴捕捉', { side: 'left', onClose: stop });
 *   hud.set({ star: '●', cells: [['已捕获', 3, 'gold'], ['清单', 12]],
 *             rows: [{ nm: '皮卡丘', val: '62%' }], foot: '正在捕捉 · 第 5 章' });
 *   hud.show();
 *   hud.hide();
 */
(function (root) {
  'use strict';

  if (!root || root.PCG_HUD) return;

  var UI_KEY = 'pcgHudUi';
  var panels = {};
  var optsMap = {};      // { market: { onRow: fn } } —— 第三十批：行可点
  var ui = {};           // { dex: { x, y, fold }, ... }
  var uiLoaded = false;
  var uiWaiting = [];    // 存储还没读回来时先挂着的面板

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 配色与排版跟伤害统计面板（content.js dmgCss）刻意保持一致 */
  function css() {
    return [
      '.pnl{width:264px;max-width:calc(100vw - 20px);box-sizing:border-box;',
      'background:linear-gradient(168deg,var(--pcg-pnl-bg1,#3a2f29) 0%,var(--pcg-pnl-bg2,#231d1b) 46%,var(--pcg-pnl-bg3,#191413) 100%);',
      'border:1px solid var(--pcg-pnl-border,rgba(255,255,255,.12));border-radius:16px;',
      'box-shadow:0 14px 34px var(--pcg-pnl-shadow,rgba(0,0,0,.55));',
      'color:var(--pcg-pnl-text,#e8ecf4);font:12px/1.35 "Microsoft YaHei","PingFang SC",system-ui,sans-serif;',
      'overflow:hidden;user-select:none}',
      '.hd{display:flex;align-items:center;gap:6px;padding:8px 9px 7px 10px;',
      'background:linear-gradient(90deg,var(--pcg-hd-bg,rgba(255,122,69,.24)),rgba(255,122,69,0) 68%);',
      'border-bottom:1px solid var(--pcg-hd-line,rgba(255,255,255,.10));',
      'box-shadow:inset 3px 0 0 #ff7a45;',
      'cursor:move}',
      '.hd b{flex:1 1 auto;min-width:0;font-size:12px;letter-spacing:.7px;font-weight:900;',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.hd .star{flex:0 0 auto;color:var(--pcg-gold,#ffd76a);font-weight:900;font-size:11px}',
      '.fold{flex:0 0 20px;width:20px;height:20px;border:0;border-radius:999px;cursor:pointer;',
      'background:var(--pcg-fold-bg,rgba(0,0,0,.26));color:var(--pcg-fold-text,#fff3ec);font:800 13px/1 inherit;padding:0}',
      /* 第五十一批：顶栏右侧多一个 ×，一点就把这个自动化任务停掉（没在跑就只收起卡片）。
       * 样式跟折叠键同款，hover 变红，省得跟「收起」点混。 */
      '.cls{flex:0 0 20px;width:20px;height:20px;border:0;border-radius:999px;cursor:pointer;',
      'background:var(--pcg-fold-bg,rgba(0,0,0,.26));color:var(--pcg-fold-text,#fff3ec);',
      'font:700 13px/1 inherit;padding:0;display:flex;align-items:center;justify-content:center}',
      '.cls:hover{background:var(--pcg-cls-bg,#c0392b);color:#fff}',
      /* 第五十九批：可选页签（培育屋的「监测 / 预测」），样式跟伤害统计的
       * .tabs/.tb 一模一样；只有 panel() 传了 opts.tabs 才渲染，其余看板不受影响。
       * 两页内容用 body[data-tab] 控制显隐，不动各区块自己的 display 逻辑。
       * v1.104：做成真正的分段开关 —— 浅灰/深墨的槽 + 橘色渐变的选中块，
       * 选中态用渐变（background-image）而不是纯色，避免再被别处的白底顶掉导致「白字白底」。 */
      '.tabs{display:flex;gap:2px;flex:0 0 auto;padding:3px;border-radius:999px;',
      'background:var(--pcg-tabs-bg,rgba(0,0,0,.30));border:1px solid var(--pcg-tabs-line,rgba(255,255,255,.10))}',
      '.tb{border:0;background:transparent;color:var(--pcg-tb-text,#c6b6ae);font:800 10.5px/1 inherit;',
      'padding:5px 9px;border-radius:999px;cursor:pointer;font-family:inherit;letter-spacing:.2px;',
      'white-space:nowrap;-webkit-tap-highlight-color:transparent;',
      'transition:background-color .14s ease,color .14s ease,box-shadow .14s ease}',
      '.tb:hover{color:var(--pcg-tb-hover,#fff3ec)}',
      '.tb.on{background-image:var(--pcg-grad-orange,linear-gradient(135deg,#ff9a60,#f0602c));',
      'background-color:var(--pcg-orange,#ff7a45);color:#fff;font-weight:900;',
      'box-shadow:0 2px 6px var(--pcg-tb-on-shadow,rgba(255,122,69,.42))}',
      /* v1.111：培育屋「预测」页与「监测」页此前大小差一圈 ——
       * 预测页只剩下面那条蛋序列（行距又挤、底色是一整块纯白），窗子比监测页
       * 矮一截、里面也看不出插件主题。
       * 现在两页共用同一套骨架与高度节奏：监测页独有的「蛋列表 / 收益胶囊」照旧
       * 只在监测页显示，页脚（累计统计与当前开关状态）两页都留着；序列表本身
       * 改成「一格一卡」的暖色卡片，10 颗蛋的高度与监测页那几行基本齐平，
       * 深浅主题下内部都铺满插件配色。 */
      '.body.tabbed[data-tab="watch"] .seq{display:none !important}',
      '.body.tabbed[data-tab="seq"] .grid,',
      '.body.tabbed[data-tab="seq"] .rows,',
      '.body.tabbed[data-tab="seq"] .chips{display:none !important}',
      /* v1.111：box-sizing 统一成 border-box —— 下面用 min-height 拉齐两页高度，
       * 量到的是「含内边距的总高」，不是 border-box 就会多撑出一圈。 */
      '.body{padding:7px 8px 8px;box-sizing:border-box}',
      '.body.hide{display:none}',
      '.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}',
      /* 第三十八批：cell.wide = 通栏一格（现在没有功能在用，留着给需要两列宽的那格） */
      '.cell.wide{grid-column:1 / -1}',
      /* 第五十八批：seq = 独立一栏的「蛋序列预测」，逐颗完整列出（序号/k/号位/亲代→基础形态/档位/概率）。
       * 悬浮窗自身始终是深色渐变底，标签用固定亮色系，深浅主题下都清晰。 */
      /* v1.111：整块换成一格一卡的暖色卡片 —— 底板走 --pcg-pnl-bg2（浅色奶油 / 深色暖墨），
       * 每颗蛋一张白卡（--pcg-card-bg + --pcg-cell-line 描边），正在产的那颗蓝底描绿边。
       * 预测页内部因此和上面的摘要格、监测页的卡片是同一套插件配色，不再是一整块白底。 */
      '.seq{margin-top:6px;border:1px solid var(--pcg-cell-line,rgba(255,255,255,.08));border-radius:14px;',
      'background:var(--pcg-pnl-bg2,rgba(0,0,0,.26));padding:5px 6px 6px}',
      '.seq .sq-t{color:var(--pcg-gold,#ffd76a);font-weight:800;font-size:10.5px;margin-bottom:4px}',
      '.seq .sq-r{display:flex;align-items:center;gap:5px;padding:2px 6px;font-size:10px;line-height:1.3;',
      'background:var(--pcg-card-bg,rgba(0,0,0,.26));border:1px solid var(--pcg-cell-line,rgba(255,255,255,.08));',
      'border-radius:10px;margin-top:3px}',
      '.seq .sq-t+.sq-r{margin-top:0}',
      /* 第五十九批：名字不再撑满整行，档位标签紧跟在宝可梦名字后，概率用 auto 外边距推到行尾 */
      '.seq .sq-n{flex:0 1 auto;min-width:0;overflow-wrap:anywhere;color:var(--pcg-pnl-text,#e8ecf4)}',
      '.seq .sq-p{flex:0 0 auto;margin-left:auto;color:var(--pcg-lv-text,#8b93a7);font-variant-numeric:tabular-nums}',
      '.seq .sq-tag{flex:0 0 auto;font-style:normal;font-weight:700;font-size:9px;line-height:1;',
      'padding:1px 5px;border-radius:8px;white-space:nowrap;border:1px solid}',
      '.seq .sq-tag.sq-gray{color:#b8c0d0;border-color:#6b7488;background:rgba(154,164,184,.12)}',
      '.seq .sq-tag.sq-green{color:#a9db7a;border-color:#7cb342;background:rgba(124,179,66,.14)}',
      '.seq .sq-tag.sq-gold{color:#ffd76a;border-color:#d4af37;background:rgba(212,175,55,.14)}',
      '.seq .sq-tag.sq-red{color:#ff9a92;border-color:#d9534f;background:rgba(217,83,79,.13)}',
      /* v1.107：四档按稀有度递进；v1.108 按玩家指定改成 深紫 → 淡紫 → 橙金 → 槟金，
       * 和插件面板里的胶囊标签同一套色（橙金玫瑰 / 紫玫瑰两套主题色）。 */
      '.seq .sq-tag.sq-t1{color:#fff;border-color:#7a3fd0;font-weight:900;background:linear-gradient(100deg,#a56cf0,#7a3fd0);text-shadow:0 1px 2px rgba(46,10,86,.55)}',
      '.seq .sq-tag.sq-t2{color:#59309c;border-color:#b18ae0;font-weight:800;background:linear-gradient(100deg,#f5edff,#e2ccff)}',
      '.seq .sq-tag.sq-t3{color:#7a4400;border-color:#e3922b;font-weight:800;background:linear-gradient(100deg,#ffeab4,#ffc169);text-shadow:0 1px 0 rgba(255,248,220,.7)}',
      '.seq .sq-tag.sq-t4{color:#8a6a24;border-color:#dcc08a;font-weight:700;background:linear-gradient(100deg,#fffaf0,#f6e9d2)}',
      /* 旧类名兜底映射到新梯度 */
      '.seq .sq-tag.sq-goldart{color:#7a4400;border-color:#e3922b;font-weight:800;background:linear-gradient(100deg,#ffeab4,#ffc169);text-shadow:0 1px 0 rgba(255,248,220,.7)}',
      '.seq .sq-tag.sq-graygold{color:#8a6a24;border-color:#dcc08a;font-weight:700;background:linear-gradient(100deg,#fffaf0,#f6e9d2)}',
      '.seq .sq-empty{color:var(--pcg-mvn-dim,#6b7488);font-size:10px;padding:3px 0}',
      /* v1.103：正在产的那一颗（k = 已产蛋数）蓝底 + 绿色「当前」，跟插件面板一致 */
      '.seq .sq-r.cur{background:var(--pcg-row-cur,rgba(59,130,246,.16));border-color:var(--pcg-cur-line,rgba(70,180,110,.45))}',
      '.seq .sq-r.cur .sq-n{font-weight:700}',
      '.seq .sq-cur{flex:0 0 auto;margin-right:4px;font-style:normal;font-weight:800;font-size:9px;line-height:1;',
      'padding:2px 5px;border-radius:8px;white-space:nowrap;',
      'color:var(--pcg-cur-text,#2f8f4e);background:var(--pcg-cur-wash,rgba(70,180,110,.16));border:1px solid var(--pcg-cur-line,rgba(70,180,110,.45))}',
      /* 第四十九批：标题折行时（比如「受天气/时段限制 无法捕捉」）数字要贴底，
       * 不然同一行左边那格的数字会吊在标题下面，两格看着不对齐。 */
      '.cell{background:var(--pcg-card-bg,rgba(0,0,0,.26));border:1px solid var(--pcg-cell-line,rgba(255,255,255,.06));border-radius:12px;padding:6px 8px;min-width:0;',
      'display:flex;flex-direction:column;justify-content:flex-start}',
      '.cell small{display:block;color:var(--pcg-lv-text,#8b93a7);font-size:10px;line-height:1.3}',
      '.cell b{display:block;margin-top:auto;font-size:12.5px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.cell b.gold{color:var(--pcg-gold,#ffd76a)}',
      /* v1.136：行改成「一行一卡」——跟插件面板里的名单同一种圆角描边，
       * 不再用一条条分隔线，一眼能数清有几行，也不会糊成一片。
       * 结构与文案不变，只是把每一行单独框起来。 */
      '.rows{margin-top:6px;display:flex;flex-direction:column;gap:0}',
      '.rw{display:flex;align-items:center;gap:6px;padding:5px 8px;font-size:11px;',
      'border:1px solid var(--pcg-cell-line,rgba(255,255,255,.08));border-radius:10px;',
      'background:var(--pcg-card-bg,rgba(0,0,0,.26))}',
      '.rw+.rw{border-top:1px solid var(--pcg-cell-line,rgba(255,255,255,.08));margin-top:4px}',
      '.rw .nm{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.rw .sub{flex:0 0 auto;white-space:nowrap;color:var(--pcg-lv-text,#8b93a7);font-size:10px}',
      '.rw .val{flex:0 0 auto;white-space:nowrap;color:var(--pcg-gold,#ffd76a);font-weight:700;font-variant-numeric:tabular-nums}',
      '.empty{color:var(--pcg-mvn-dim,#6b7488);font-size:11px;padding:4px 2px}',
      /* 第五十六批：chips = 弹窗里那排「经验糖果XL ×11」紧凑胶囊。
       * 道具 / 树果看板原来用 rows 只画前 4 行，后面的收获全被漏掉；
       * 改成一排会自己换行的胶囊，全部收益都看得见，深浅主题都跟看板走。 */
      '.chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}',
      '.chips .cp{display:inline-flex;align-items:center;gap:4px;max-width:100%;',
      'padding:2px 8px;border:1px solid var(--pcg-cell-line,rgba(255,255,255,.10));border-radius:999px;',
      'background:var(--pcg-card-bg,rgba(0,0,0,.26));font-size:10.5px;',
      'color:var(--pcg-pnl-text,#e8ecf4)}',
      '.chips .cp .nm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.chips .cp i{font-style:normal;font-weight:700;color:var(--pcg-gold,#ffd76a)}',
      '.chips .empty{color:var(--pcg-mvn-dim,#6b7488);font-size:11px;padding:4px 2px}',
      /* 第三十批：rows.pick = 这一栏的行可以点（黑市：点超价的宝可梦就加进意向表） */
      '.rows.pick .rw{cursor:pointer;border-radius:10px}',
      '.rows.pick .rw:hover{background:var(--pcg-hd-bg,rgba(255,255,255,.05));border-color:var(--pcg-orange,#ff7a45)}',
      '.rw.add .nm{color:var(--pcg-gold,#ffd76a)}',
      '.rw.add .sub{color:var(--pcg-gold,#ffd76a);opacity:.75}',
      /* 第三十四批：rw.sh = 这一行是闪光（培育屋的蛋），名字描金 */
      '.rw.sh .nm{color:var(--pcg-gold,#ffd76a);font-weight:700}',
      /* v1.95：rw.warn = 这一行是「暂停 / 等一会儿」（培育屋催蛋暂停），暖橙色提醒 */
      '.rw.warn .nm{color:var(--pcg-warn,#ffa06a);font-weight:700}',
      '.rw.warn .sub{color:var(--pcg-warn,#ffa06a);opacity:.8}',
      /* 第二十九批：rowsHl = 正在追踪的那几只给一层更显眼的底色，
       * 跟伤害统计面板的置顶行用同一组 --pcg-row-top* 渐变，深浅主题都自动适配。 */
      '.rows.hl .rw{background:linear-gradient(90deg,var(--pcg-row-top1,rgba(255,122,69,.28)),',
      'var(--pcg-row-top2,rgba(255,122,69,.02)));border-radius:10px;padding:5px 8px;margin-top:4px;',
      'border-color:var(--pcg-cur-line,rgba(255,122,69,.30))}',
      '.rows.hl .rw+.rw{border-top:0}',
      '.rows.hl .rw .nm{font-weight:700}',
      /* 第三十八批：rw.plain = 这一行虽然挂在 rowsHl 的组里，但不要底色
       * （图鉴看板只给「正在前往」上高亮，排队等追踪的几只保持干净） */
      '.rows.hl .rw.plain{background:var(--pcg-card-bg,rgba(0,0,0,.26));padding:5px 8px;margin-top:4px}',
      '.rows.hl .rw.plain .nm{font-weight:400}',
      '.rows.hl .rw.plain+.rw.plain{border-top:1px solid var(--pcg-cell-line,rgba(255,255,255,.05))}',
      '.ft{margin-top:7px;padding-top:6px;border-top:1px solid var(--pcg-hd-line,rgba(255,255,255,.10));',
      'color:var(--pcg-ft-text,#8b93a7);font-size:10px;line-height:1.35}',
      '.ft.on{color:var(--pcg-gold,#ffd76a)}',
      /* 第八十九批：手机浏览器（Kiwi / Edge Canary）适配 ——
       * 触摸屏上 20px 的折叠 / 关闭键根本点不准，字号也偏小。
       * 只改 pointer:coarse 的机器，桌面一点不受影响。 */
      '@media (pointer:coarse){',
      '.pnl{width:290px;font-size:12.5px}',
      /* 顶栏要能拖动：告诉浏览器这里的手势别拿去滚页面 */
      '.hd{padding:9px 9px 8px;touch-action:none}',
      '.hd b{font-size:12px}',
      '.fold,.cls{flex:0 0 26px;width:26px;height:26px;border-radius:7px;font-size:14px}',
      '.tb{font-size:11.5px;padding:7px 10px}',
      '.tabs{padding:3px}',
      '.body{padding:8px 9px 9px}',
      '.cell small{font-size:10.5px}.cell b{font-size:12.5px}',
      '.rw{font-size:11.5px;padding:5px 2px}',
      '.seq .sq-r{font-size:11px;padding:4px 0}',
      '.seq .sq-tag{font-size:10px}',
      '.chips .cp{font-size:11px;padding:3px 8px}',
      '.ft{font-size:10.5px}',
      '}'
    ].join('');
  }

  function loadUi() {
    if (uiLoaded) return;
    try {
      if (!root.chrome || !chrome.storage || !chrome.storage.local) { uiLoaded = true; return; }
      chrome.storage.local.get(UI_KEY, function (o) {
        var v = (o && o[UI_KEY]) || {};
        if (v && typeof v === 'object') ui = v;
        uiLoaded = true;
        while (uiWaiting.length) {
          var fn = uiWaiting.shift();
          try { fn(); } catch (e) { /* ignore */ }
        }
      });
    } catch (e) { uiLoaded = true; }
  }

  function saveUi() {
    try {
      if (!root.chrome || !chrome.storage || !chrome.storage.local) return;
      var o = {};
      o[UI_KEY] = ui;
      chrome.storage.local.set(o, function () { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }

  function clampPos(p, host) {
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    var w = (host && host.offsetWidth) || 264;
    var h = (host && host.offsetHeight) || 120;
    var maxX = Math.max(0, (root.innerWidth || 1200) - w - 4);
    var maxY = Math.max(0, (root.innerHeight || 800) - h - 4);
    return { x: Math.max(0, Math.min(maxX, p.x)), y: Math.max(0, Math.min(maxY, p.y)) };
  }

  /* 第三十四批：好几个功能可能同时开着（黑市不再互斥、地下通道还会和别的并跑），
   * 没拖动过的面板就从右下角往上叠：把自己之前已经亮着、又还在默认位置的面板
   * 高度全部让开，谁也盖不住谁。拖动过（offset 有值）的不参与排队。
   * 第四十三批：左 / 右两侧各自排队——左边的面板只给左边的让位。 */
  function autoBottom(key, side) {
    var base = 118;
    var list = Object.keys(panels);
    for (var i = 0; i < list.length; i++) {
      if (list[i] === key) break;
      var p = panels[list[i]];
      if (!p || typeof p.info !== 'function') continue;
      var inf = null;
      try { inf = p.info(); } catch (e) { inf = null; }
      if (!inf || !inf.shown || inf.offset) continue;
      if (side && inf.side && inf.side !== side) continue;
      base += (inf.h || 0) + 8;
    }
    return base;
  }

  /* 第三十四批：某张看板高度变了（折叠 / 展开 / 行数变了 / 刚显示 / 刚收起），
   * 其它还在默认位置的面板要跟着重新排一次，否则会留下空洞或者压在一起。 */
  function reflow(skipKey) {
    Object.keys(panels).forEach(function (k) {
      if (k === skipKey) return;
      var p = panels[k];
      if (!p || typeof p.place !== 'function') return;
      var inf = null;
      try { inf = p.info(); } catch (e) { inf = null; }
      if (!inf || !inf.shown || inf.offset) return;
      try { p.place(); } catch (e) { /* ignore */ }
    });
  }

  function panel(key, title, opts) {
    if (opts) optsMap[key] = opts;
    if (panels[key]) {
      if (title) panels[key].title = title;
      return panels[key];
    }

    /* 第四十三批：看板默认停在哪一侧。opts.side = 'left' 就靠左（图鉴 / 路闪用，
     * 右边常被游戏自己的按钮和别的看板占着），默认还是右下角。 */
    var side = (opts && opts.side === 'left') ? 'left' : 'right';

    /* 第五十九批：可选页签。opts.tabs = [{ k, t }, ...]；只有传了才渲染页签栏，
     * 培育屋用它切「监测 / 预测」。没传的看板行为跟之前一模一样。 */
    var tabs = (opts && Array.isArray(opts.tabs) && opts.tabs.length) ? opts.tabs : null;
    var defTab = tabs ? tabs[0].k : null;

    var st = {
      key: key,
      title: title || key,
      side: side,
      tabs: tabs,
      tab: defTab,
      host: null, body: null, star: null, titleEl: null, grid: null, seq: null, rows: null, chips: null, foot: null,
      tabsEl: null,
      /* 第五十一批：closed = 玩家刚点了 ×。亮着的时候点一下就不再自动冒出来，
       * 直到这个任务真的停过一次（hide() 会把 closed 清掉），下次重新开才照常显示。 */
      closed: false,
      fold: false, shown: false, sig: '', snap: null, drag: null, offset: null
    };

    function applyTheme() {
      try {
        if (root.PCG_THEME && st.host) root.PCG_THEME.applyHost(st.host);
      } catch (e) { /* ignore */ }
    }

    function place() {
      if (!st.host || !st.host.style) return;
      var pos = st.offset;
      if (!pos) {
        st.host.style.top = 'auto';
        /* 底部留出游戏自己那排按钮（自动 / 加速）的高度；
         * 同时躲开同一侧已经在默认位置上的其它看板（autoBottom） */
        st.host.style.bottom = autoBottom(key, st.side) + 'px';
        if (st.side === 'left') {
          st.host.style.right = 'auto';
          st.host.style.left = '12px';
        } else {
          st.host.style.left = 'auto';
          st.host.style.right = '12px';
        }
        return;
      }
      var p = clampPos(pos, st.host);
      st.host.style.right = 'auto';
      st.host.style.bottom = 'auto';
      st.host.style.left = (p ? p.x : 12) + 'px';
      st.host.style.top = (p ? p.y : 120) + 'px';
    }

    function build() {
      if (st.host && st.host.isConnected) return st.host;
      if (!root.document || !document.createElement || !document.body) return null;
      var hostEl = document.createElement('div');
      hostEl.id = 'pcg-' + key + '-hud';
      hostEl.style.cssText = 'position:fixed;right:12px;bottom:118px;z-index:2147481000;display:none;';
      applyTheme();
      var sr = hostEl.attachShadow ? hostEl.attachShadow({ mode: 'open' }) : hostEl;
      var sty = document.createElement('style');
      sty.textContent = css();
      sr.appendChild(sty);
      var pnl = document.createElement('div');
      pnl.className = 'pnl';
      /* v1.164：地下通道那张卡一行要放「主题 / 层数 / 剩余 / 完成时间」四样，
       * 264px 塞不下（名字会被压成「槽位 1 · …」）。只给这张卡放宽，别的看板不变。 */
      if (key === 'ug') pnl.style.width = '330px';
      /* 第五十九批：有页签时，顶栏放「页签 + 星标 + 标题(短板) + 折叠 + 关闭」；
       * 没页签的看板保持原来「星标 + 标题 + 折叠 + 关闭」。 */
      var tabsHtml = '';
      if (st.tabs) {
        tabsHtml = '<span class="tabs">' + st.tabs.map(function (tb) {
          return '<button class="tb" type="button" data-k="' + esc(tb.k) + '"' +
            (tb.t ? ' title="' + esc(tb.t) + '"' : '') + '>' + esc(tb.t || tb.k) + '</button>';
        }).join('') + '</span>';
      }
      pnl.innerHTML = '<div class="hd" title="按住拖动 · 双击复位到默认位置">' +
        '<span class="star"></span>' + '<b>' + esc(st.title) + '</b>' + tabsHtml +
        '<button class="fold" type="button" title="收起 / 展开">–</button>' +
        /* v1.90：opts.clsTitle 可自定义 × 提示（培育屋改成了「暂时关闭」语义） */
        '<button class="cls" type="button" title="' +
        esc((opts && opts.clsTitle) || '关闭（停止这个任务并收起看板）') + '">×</button></div>' +
        '<div class="body"><div class="grid"></div><div class="seq"></div><div class="rows"></div>' +
        '<div class="chips"></div><div class="ft"></div></div>';
      sr.appendChild(pnl);
      document.body.appendChild(hostEl);
      st.host = hostEl;
      st.pnl = pnl;
      st.star = sr.querySelector ? sr.querySelector('.hd .star') : null;
      st.titleEl = sr.querySelector ? sr.querySelector('.hd b') : null;
      st.body = sr.querySelector ? sr.querySelector('.body') : null;
      st.grid = sr.querySelector ? sr.querySelector('.grid') : null;
      st.seq = sr.querySelector ? sr.querySelector('.seq') : null;
      st.rows = sr.querySelector ? sr.querySelector('.rows') : null;
      st.chips = sr.querySelector ? sr.querySelector('.chips') : null;
      st.foot = sr.querySelector ? sr.querySelector('.ft') : null;

      /* 第三十批：行点击 → 交给调用方（opts.onRow(key, snap)）。
       * 只有带 data-k 的行才会触发，其它看板的行为完全不变。 */
      if (st.rows && st.rows.addEventListener) {
        st.rows.addEventListener('click', function (ev) {
          var t = ev && ev.target;
          var row = (t && t.closest) ? t.closest('.rw') : null;
          if (!row) return;
          var k = row.getAttribute ? row.getAttribute('data-k') : '';
          if (!k) return;
          var o = optsMap[key];
          if (o && typeof o.onRow === 'function') {
            try { o.onRow(k, st.snap || {}); } catch (e2) { /* ignore */ }
          }
        });
      }

      var btn = sr.querySelector ? sr.querySelector('.fold') : null;
      if (btn && btn.addEventListener) {
        btn.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          st.fold = !st.fold;
          ui[key] = Object.assign({}, ui[key] || {}, { fold: st.fold });
          if (st.offset) ui[key].x = st.offset.x, ui[key].y = st.offset.y;
          saveUi();
          paint(true);
        });
      }
      /* 第五十九批：页签点击 -> 切换当前页，持久化，并按新高度重排 */
      if (st.tabs) {
        var tabsEl = sr.querySelector ? sr.querySelector('.tabs') : null;
        st.tabsEl = tabsEl;
        if (tabsEl && tabsEl.addEventListener) {
          tabsEl.addEventListener('click', function (ev) {
            var b = ev && ev.target && ev.target.closest ? ev.target.closest('.tb') : null;
            if (!b) return;
            if (ev.stopPropagation) ev.stopPropagation();
            var k = b.getAttribute ? b.getAttribute('data-k') : '';
            if (!k || k === st.tab) return;
            st.tab = k;
            ui[key] = Object.assign({}, ui[key] || {}, { tab: k });
            if (st.offset) { ui[key].x = st.offset.x; ui[key].y = st.offset.y; }
            saveUi();
            paint(true);
          });
        }
      }
      bindDrag(pnl, sr);

      /* 第五十一批：× = 关掉这块看板。带 onClose 的功能（八个自动化任务都带）
       * 顺手把任务本身停掉——不然任务还在跑，玩家却看不到任何进度。
       * 顺序要紧：先让 onClose 跑（它内部会 hide()，把 closed 清掉），
       * 再把 closed 立起来，这样下一轮 tick 的 show() 不会又把卡片弹回来。 */
      var xb = sr.querySelector ? sr.querySelector('.cls') : null;
      if (xb && xb.addEventListener) {
        xb.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          if (ev && ev.preventDefault) ev.preventDefault();
          close();
        });
      }

      if (uiLoaded) applyUi();
      else uiWaiting.push(applyUi);
      return hostEl;
    }

    function applyUi() {
      var saved = ui[key] || {};
      st.fold = !!saved.fold;
      /* 第五十九批：恢复页签；存档里的 tab 必须在当前 tabs 里，否则退回默认页 */
      if (st.tabs) {
        var valid = false;
        for (var ti = 0; ti < st.tabs.length; ti++) {
          if (st.tabs[ti].k === saved.tab) { valid = true; break; }
        }
        st.tab = valid ? saved.tab : defTab;
      }
      st.offset = (typeof saved.x === 'number' && typeof saved.y === 'number')
        ? { x: saved.x, y: saved.y } : null;
      /* 第四十三批：默认侧换了（图鉴看板从右下角改到左下角）时，旧坐标是按右侧
       * 记的、照搬会挂在右上角——一次性作废，回到新的默认侧；之后再拖照旧记。 */
      if (saved.side !== st.side) {
        st.offset = null;
        ui[key] = Object.assign({}, saved, { side: st.side });
        delete ui[key].x;
        delete ui[key].y;
        saveUi();
      }
      place();
      paint(true);
    }

    /* 第五十九批：改成和「伤害统计」面板一模一样的拖动方式——
     * pointer 事件优先（手机上 mousedown 要等抬手才补发，拖着拖着变成划页面）；
     * move/up 只在按下后临时挂到 document 的 capture 阶段，抬起即移除：
     * 冒泡阶段的常驻监听会被游戏页面抢先 stopPropagation，导致手机拖不动。 */
    function bindDrag(pnl, sr) {
      var hd = sr.querySelector ? sr.querySelector('.hd') : null;
      if (!hd || !hd.addEventListener) return;
      var dragEv = root.PointerEvent
        ? { down: 'pointerdown', move: 'pointermove', up: 'pointerup' }
        : { down: 'mousedown', move: 'mousemove', up: 'mouseup' };
      var start = function (ev) {
        /* 页签 / 折叠 / 关闭这些按钮不触发拖动 */
        if (ev.target && ev.target.closest && ev.target.closest('button')) return;
        if (ev.button != null && ev.button !== 0) return;
        var r = st.host.getBoundingClientRect();
        st.drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top, w: r.width, h: r.height };
        st.offset = { x: r.left, y: r.top };
        document.addEventListener(dragEv.move, move, true);
        document.addEventListener(dragEv.up, end, true);
        if (ev.preventDefault) ev.preventDefault();
      };
      var move = function (ev) {
        if (!st.drag) return;
        var x = ev.clientX - st.drag.dx;
        var y = ev.clientY - st.drag.dy;
        st.offset = { x: x, y: y };
        place();
      };
      var end = function () {
        if (!st.drag) return;
        st.drag = null;
        document.removeEventListener(dragEv.move, move, true);
        document.removeEventListener(dragEv.up, end, true);
        var p = clampPos(st.offset, st.host);
        if (p) st.offset = p;
        ui[key] = Object.assign({}, ui[key] || {}, { x: st.offset.x, y: st.offset.y });
        saveUi();
        place();
      };
      hd.addEventListener(dragEv.down, start);
      /* 第三十四批：万一拖到屏幕边上看不见了，双击顶栏就复位回右下角默认位置 */
      hd.addEventListener('dblclick', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        if (ev && ev.stopPropagation) ev.stopPropagation();
        st.offset = null;
        if (ui[key]) { delete ui[key].x; delete ui[key].y; }
        saveUi();
        place();
        reflow(key);
      });
    }

    /* 第五十一批：× 的落地动作 —— 先让调用方把任务停掉（opts.onClose），
     * 再收起卡片并立起 closed 标记，免得下一轮 tick 的 show() 又弹回来。 */
    function close() {
      var o = optsMap[key], fn = o && o.onClose;
      if (typeof fn === 'function') {
        try { fn(); } catch (e) { /* ignore：停不下来也至少把卡片收起 */ }
      }
      st.closed = true;
      st.shown = false;
      if (st.host && st.host.style) st.host.style.display = 'none';
      reflow(key);
    }

    function cellHtml(c) {
      var gold = c[2] === 'gold' ? ' class="gold"' : '';
      var wide = c[3] === 'wide' ? ' wide' : '';
      /* 第四十九批：标题里写 \n 就换成 <br>——半格宽放不下「受天气/时段限制 无法捕捉」，
       * 让它自己折行会断成「…无法捕 / 捉」这种单字孤行，手动断开更好看。 */
      return '<div class="cell' + wide + '"><small>' +
        esc(c[0]).replace(/\r?\n/g, '<br>') + '</small>' +
        '<b' + gold + '>' + esc(c[1]) + '</b></div>';
    }

    /* v1.111：培育屋「监测 / 预测」两页内容一长一短，切页时窗子会跟着缩一截，
     * 看着就是「两张卡大小不一致」。这里把两页各量一次，取高的那个做成 .body 的
     * 最小高度 —— 来回切都是同一个高度，内容短的那页底部留白也是插件主题底色。
     * 量的时候临时改 data-tab 让两页分别显形，同一个 JS 任务里改回来，不会闪。
     * 两个坑：
     *   ① 面板刚显示、还没排好版时宽度可能是 0，这时量出来的高度是「一个字一行」
     *      的离谱值（几千像素）—— 宽度不够就先不量，等下一拍再试。
     *   ② 视口刚起来那一刻 100vw 可能只有几十像素，max-width 会把面板压扁，
     *      同样量不准；也用宽度兜一道。
     * 返回值 = 这一拍有没有真的量成功（没成功会挂一个延时重试）。 */
    function syncTabHeight() {
      if (!st.tabs || !st.body || !st.body.getBoundingClientRect || !st.body.setAttribute) return true;
      var bd = st.body;
      var pw = 0;
      try { pw = (st.pnl && st.pnl.getBoundingClientRect) ? (st.pnl.getBoundingClientRect().width || 0) : 0; } catch (e0) { pw = 0; }
      if (!pw || pw < 140) return false;          // 还没排好版 → 让调用方下一拍再量
      var old = bd.getAttribute ? bd.getAttribute('data-tab') : null;
      try {
        bd.style.minHeight = '';
        bd.setAttribute('data-tab', 'watch');
        var hW = bd.getBoundingClientRect().height || 0;
        bd.setAttribute('data-tab', 'seq');
        var hS = bd.getBoundingClientRect().height || 0;
        var h = Math.max(hW, hS);
        /* 上限兜底：真量出几千像素就说明这拍不可信，宁可不撑 */
        if (h > 60 && h < 1600) bd.style.minHeight = Math.ceil(h) + 'px';
      } catch (e) { /* 量不到就不撑 —— 退回「各自高度」的原样 */ }
      if (old) bd.setAttribute('data-tab', old);
      return true;
    }

    function paint(force) {
      var s = st.snap || {};
      if (st.titleEl && st.titleEl.textContent !== st.title) st.titleEl.textContent = st.title;
      if (st.star) st.star.textContent = s.star == null ? '' : String(s.star);
      /* 第五十九批：body 加 tabbed/data-tab 让 CSS 控制两页显隐；页签高亮同步 */
      if (st.body) {
        st.body.className = 'body' + (st.tabs ? ' tabbed' : '') + (st.fold ? ' hide' : '');
        if (st.tabs) st.body.setAttribute('data-tab', st.tab);
      }
      if (st.tabsEl) {
        var tbs = st.tabsEl.querySelectorAll ? st.tabsEl.querySelectorAll('.tb') : [];
        for (var tbi = 0; tbi < tbs.length; tbi++) {
          var tk = tbs[tbi].getAttribute ? tbs[tbi].getAttribute('data-k') : '';
          if (tbs[tbi].classList) tbs[tbi].classList.toggle('on', tk === st.tab);
        }
      }
      var sig = JSON.stringify([st.fold, st.tab, s.star, s.cells, s.seq, s.rows, s.chips, s.chipsEmpty,
        s.foot, s.footOn, s.rowsHl, s.rowsClick]);
      if (!force && sig === st.sig) return;
      st.sig = sig;
      /* 折起来时 body 一收起高度就变了：自己重排，也叫其它默认位置的面板跟着补位 */
      if (st.fold) {
        if (st.shown && !st.drag && !st.offset) place();
        reflow(key);
        return;
      }
      if (st.grid) {
        var cells = s.cells || [];
        st.grid.innerHTML = cells.length ? cells.map(cellHtml).join('') : '';
        st.grid.style.display = cells.length ? 'grid' : 'none';
      }
      /* 第五十八批：seq = 独立一栏，逐颗完整列出蛋序列预测（培育屋用） */
      if (st.seq) {
        var sq = s.seq || null;
        var sqHtml = '';
        if (sq && (sq.title || (sq.lines && sq.lines.length))) {
          if (sq.title) sqHtml += '<div class="sq-t">' + esc(sq.title) + '</div>';
          if (sq.lines && sq.lines.length) {
            sqHtml += sq.lines.map(function (L) {
              /* 第五十九批：档位标签后置到宝可梦名字之后（名字→标签→概率）
                 v1.103：正在产的那一颗加 cur 类（蓝底），「当前」小标放在概率前面 */
              return '<div class="sq-r' + (L.cur ? ' cur' : '') + '">' +
                '<span class="sq-n">' + esc(L.n) + '</span>' +
                (L.tag ? '<i class="sq-tag ' + esc(L.cls || 'sq-gray') + '">' + esc(L.tag) + '</i>' : '') +
                (L.p ? '<span class="sq-p">' + (L.cur ? '<i class="sq-cur">当前</i>' : '') + esc(L.p) + '</span>' : '') +
                '</div>';
            }).join('');
          } else if (sq.empty) {
            sqHtml += '<div class="sq-empty">' + esc(sq.empty) + '</div>';
          }
        }
        st.seq.innerHTML = sqHtml;
        st.seq.style.display = sqHtml ? 'block' : 'none';
      }
      if (st.rows) {
        var rows = s.rows || [];
        var rowCls = 'rows' + (s.rowsHl ? ' hl' : '') + (s.rowsClick ? ' pick' : '');
        if (st.rows.className !== rowCls) st.rows.className = rowCls;
        st.rows.innerHTML = rows.length ? rows.map(function (r) {
          return '<div class="rw' + (r.w ? ' ' + esc(r.w) : '') +
            (r.plain ? ' plain' : '') + '"' +
            (r.k ? ' data-k="' + esc(r.k) + '"' : '') +
            (r.t ? ' title="' + esc(r.t) + '"' : '') + '>' +
            '<span class="nm">' + esc(r.nm) + '</span>' +
            (r.sub ? '<span class="sub">' + esc(r.sub) + '</span>' : '') +
            (r.val == null || r.val === '' ? '' : '<span class="val">' + esc(r.val) + '</span>') + '</div>';
        }).join('') : (s.empty ? '<div class="empty">' + esc(s.empty) + '</div>' : '');
        st.rows.style.display = (rows.length || s.empty) ? 'block' : 'none';
      }
      if (st.chips) {
        var cps = s.chips || [];
        st.chips.innerHTML = cps.length ? cps.map(function (c) {
          return '<span class="cp"><span class="nm">' + esc(c.nm) + '</span>' +
            (c.val == null || c.val === '' ? '' : '<i>' + esc(c.val) + '</i>') + '</span>';
        }).join('') : (s.chipsEmpty ? '<span class="empty">' + esc(s.chipsEmpty) + '</span>' : '');
        st.chips.style.display = (cps.length || s.chipsEmpty) ? 'flex' : 'none';
      }
      if (st.foot) {
        st.foot.textContent = s.foot == null ? '' : String(s.foot);
        st.foot.className = 'ft' + (s.footOn ? ' on' : '');
        st.foot.style.display = s.foot ? 'block' : 'none';
      }
      /* 折起来 / 展开后高度差很多，默认位置的要重新给后面的人让位 */
      /* v1.111：先把两页高度拉齐，再算摆放位置（不然摆完又变高，位置会飘） */
      if (st.tabs && !syncTabHeight() && !st.fitTimer) {
        /* 这一拍面板还没排好版（宽度为 0），过一小会儿再量一次 */
        st.fitTimer = setTimeout(function () {
          st.fitTimer = 0;
          try {
            if (syncTabHeight()) reflow(key);
          } catch (e) { /* ignore */ }
        }, 160);
      }
      if (st.shown && !st.drag && !st.offset) place();
      reflow(key);
    }

    var api = {
      key: key,
      set: function (snap) {
        st.snap = snap || {};
        if (!st.shown) return api;
        build();
        paint(false);
        return api;
      },
      show: function () {
        loadUi();
        if (!build()) return api;
        if (st.closed) return api;      // 第五十一批：玩家点过 ×，这次运行里不再自动冒出来
        st.shown = true;
        st.host.style.display = 'block';
        applyTheme();
        place();
        if (uiLoaded) paint(true);
        reflow(key);
        return api;
      },
      hide: function () {
        /* 第五十一批：hide 代表「这个任务不跑了」，顺手把 × 的关闭标记撤掉，
         * 下次重新开任务时看板照常出现。 */
        st.closed = false;
        st.shown = false;
        if (st.host) st.host.style.display = 'none';
        reflow(key);            // 它让出来的位置，下面的面板要补上
        return api;
      },
      /* 第五十一批：给调用方 / 冒烟测试用的显式关闭（跟点 × 同一条路） */
      close: function () { close(); return api; },
      /* 是不是被玩家点 × 收起了（还没被 hide 重置） */
      closed: function () { return !!st.closed; },
      visible: function () { return !!st.shown; },
      el: function () { return st.host; },
      /* 重新摆一次（reflow 用它让别的面板跟着重排） */
      place: function () { place(); return api; },
      /* 给 autoBottom 用的最小快照：有没有亮着、是不是还在默认位置、多高、哪一侧 */
      info: function () {
        return {
          shown: !!st.shown,
          fold: !!st.fold,
          side: st.side,
          offset: st.offset ? { x: st.offset.x, y: st.offset.y } : null,
          h: (st.host && st.host.offsetHeight) || 0
        };
      }
    };
    panels[key] = api;
    return api;
  }

  var API = {
    panel: panel,
    keys: function () { return Object.keys(panels); },
    drop: function (key) {
      var p = panels[key];
      if (!p) return;
      try {
        var el = p.el();
        if (el && el.parentNode) el.parentNode.removeChild(el);
      } catch (e) { /* ignore */ }
      delete panels[key];
    },
    hideAll: function () {
      Object.keys(panels).forEach(function (k) { panels[k].hide(); });
    },
    /* 第五十一批：把每张卡都按「点了 ×」处理（先停任务再收起） */
    closeAll: function () {
      Object.keys(panels).forEach(function (k) {
        try { panels[k].close(); } catch (e) { /* ignore */ }
      });
    }
  };

  root.PCG_HUD = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : this);
