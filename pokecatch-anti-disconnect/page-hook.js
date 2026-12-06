/* Poke'Catch 防掉线助手 —— 页面脚本（MAIN world，跑在游戏自己的 JS 环境里）
 *
 * 第一百二十一批：协调「最小化保持在线」与「离线补算」——保活优先，卡死兜底。
 * 保活开着时继续伪造 document.hidden=false / visibilityState='visible' / hasFocus()=true，
 * 游戏在后台照常跑在线收益（这是插件第一项功能的核心价值），并且不再拦截
 * visibilitychange（游戏主动发的事件照常响应）。另加「卡死看门狗」：真在后台且
 * 长时间没有任何进度心跳（帧/网络/WS 消息都不动）时，临时撤销伪造、派发一次
 * visibilitychange 让游戏走 ue(0) 离线补算兜底，随后恢复伪造。默认在线收益，
 * 只有进度真的卡死才补算——两者不再互相打架。
 *
 *   1. 观察 WebSocket（只观察不拦截），把状态写进 <html data-pcg="...">；
 *   2. 【核心】最小化保持在线（只保活，不改可见状态）：
 *        - 放行 visibilitychange / webkitvisibilitychange，让游戏能触发离线补算
 *        - 拦掉窗口级的 blur / pagehide / freeze 事件（防掉线）
 *        - 把 requestAnimationFrame 在“真的被最小化”时接管成定时器驱动，
 *          这样游戏的渲染循环不会因为浏览器停掉 rAF 而整个停摆
 *   3. 收到内容脚本的指令时，派发 online 事件、清理“假在线”的 Supabase 连接；
 *      同时记下网络请求成功的时间（内容脚本用它判断“网页其实没掉线，不用刷新”）。
 */
(function () {
  'use strict';

  if (window.__PCG_HOOK__) return;
  window.__PCG_HOOK__ = true;

  var doc = document;

  /* ---------------- 0. 先抓住“原生”句柄，后面靠它判断真实状态 ---------------- */
  var NativeWS = window.WebSocket;
  var nativeFetch = window.fetch;
  var nativeRAF = window.requestAnimationFrame;
  var nativeCAF = window.cancelAnimationFrame;

  if (typeof nativeRAF !== 'function') {
    nativeRAF = function (cb) { return setTimeout(function () { cb(Date.now()); }, 16); };
  }
  if (typeof nativeCAF !== 'function') {
    nativeCAF = function (id) { clearTimeout(id); };
  }

  var hiddenDesc = null;
  var stateDesc = null;
  try {
    hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
      || Object.getOwnPropertyDescriptor(HTMLDocument.prototype, 'hidden');
    stateDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
      || Object.getOwnPropertyDescriptor(HTMLDocument.prototype, 'visibilityState');
  } catch (e) { /* ignore */ }

  function reallyHidden() {
    try {
      if (hiddenDesc && hiddenDesc.get) return !!hiddenDesc.get.call(doc);
    } catch (e) { /* ignore */ }
    try { return doc.hidden === true; } catch (e2) { return false; }
  }

  /* ---------------- 状态对象（内容脚本通过 data-pcg 读取） ---------------- */
  var state = {
    total: 0,          // 累计建立过的 WebSocket 数
    open: 0,           // 当前 OPEN 的连接数
    lastCloseAt: 0,    // 最后一次断开时间
    lastMsgAt: 0,      // 最后一次收到消息的时间
    lastCloseCode: 0,  // close code（1000 正常 / 1006 异常）
    lastCloseClean: 1,
    spoof: 0,          // 最小化保持在线是否生效
    off: 0,            // v1.122：保活撑不住、已主动交给游戏离线结算（1 = 已放弃伪造）
    hidNow: 0,         // v1.122：此刻是否真的在后台（原生可见性，不受伪造影响）
    fb: 0,             // 由定时器接管的动画帧计数（说明确实在最小化状态下继续跑）
    hid: 0,            // 累计处于“真·最小化/隐藏”状态的秒数，用来验证接管确实在工作
    netOk: 0,          // 成功的网络请求数（fetch / XHR 都在数）
    netFail: 0,        // 失败的网络请求数
    lastNetAt: 0,      // 最后一次请求成功的时间——判断“游戏到底还连不连得上网”
    ready: 1
  };

  var live = [];          // [{ ws, lastMsgAt }]
  var lastPublished = '';

  function publish() {
    var open = 0;
    var newestMsg = 0;
    for (var i = 0; i < live.length; i++) {
      var item = live[i];
      if (item.ws && item.ws.readyState === 1) open++;
      if (item.lastMsgAt > newestMsg) newestMsg = item.lastMsgAt;
    }
    state.open = open;
    state.lastMsgAt = newestMsg;

    var payload = JSON.stringify(state);
    if (payload === lastPublished) return;
    // document_start 时 <html> 可能还没建出来，所以每次都现取一遍
    var node = doc.documentElement;
    if (!node) return;
    lastPublished = payload;
    try {
      node.setAttribute('data-pcg', payload);
    } catch (e) { /* 写不进去也不影响游戏 */ }
  }

  /* ---------------- 1. WebSocket 观察 ---------------- */
  function track(ws) {
    var item = { ws: ws, lastMsgAt: Date.now() };
    for (var i = 0; i < live.length; i++) {
      if (live[i].ws === ws) return item;
    }
    live.push(item);

    try {
      ws.addEventListener('message', function () {
        item.lastMsgAt = Date.now();
      });
      ws.addEventListener('open', function () {
        item.lastMsgAt = Date.now();
        publish();
      });
      ws.addEventListener('close', function (ev) {
        state.lastCloseAt = Date.now();
        state.lastCloseCode = (ev && typeof ev.code === 'number') ? ev.code : 1006;
        state.lastCloseClean = (ev && ev.wasClean) ? 1 : 0;
        for (var j = live.length - 1; j >= 0; j--) {
          if (live[j].ws === ws) live.splice(j, 1);
        }
        publish();
      });
      ws.addEventListener('error', function () {
        state.lastCloseAt = Date.now();
        publish();
      });
    } catch (e) { /* ignore */ }

    publish();
    return item;
  }

  if (typeof NativeWS === 'function') {
    try {
      var Wrapped = function (url, protocols) {
        var ws = arguments.length >= 2 ? new NativeWS(url, protocols) : new NativeWS(url);
        state.total++;
        track(ws);
        return ws;
      };
      Wrapped.prototype = NativeWS.prototype;
      Wrapped.CONNECTING = 0;
      Wrapped.OPEN = 1;
      Wrapped.CLOSING = 2;
      Wrapped.CLOSED = 3;
      window.WebSocket = Wrapped;
    } catch (e) { /* ignore */ }
  }

  /* ---------------- 1a3. 团体战实时数据抓取（v1.70）----------------
   * 游戏每天各地区的异色团体战 boss 由云端 RPC raid_days 下发，游戏自己在
   * 后台定时拉取（每 30 秒），与玩家是否切到团体战页无关。boss 数据只存在于
   * 闭包里的 Ie.days，隔离世界读不到。这里在 MAIN world 的 fetch 包装里把
   * /rest/v1/rpc/raid_days 响应 clone 一份解析，写到 <html data-pcg-raidlive>，
   * 隔离世界的 content.js 就能实时读到——插件自己读，玩家无需切页。
   * 返回体: {from, days:{"YYYY-MM-DD":{regionKey:bossId,...}}, today, draw, drawFrom, drawN, error?}
   * 只 clone、只读，不改游戏拿到的响应。 */
  var lastRaidJson = '';
  var savedRaidLive = null;   /* v1.73：当前已写入的完整数据，用于防止残缺响应覆盖 */
  /* v1.73：把「解析 + 写到 data-pcg-raidlive」抽成公共函数，被动抓包与主动拉取共用。
   * 返回 slim 对象供判断数据是否更全（地区数越多越全）。 */
  function saveRaidLive(data) {
    try {
      var d = data;
      if (d && !d.days && d.data) d = d.data;      /* supabase rpc 可能包一层 {data:...} */
      if (!d || typeof d !== 'object' || d.error) return null;
      var days = (d.days && typeof d.days === 'object') ? d.days : {};
      var slim = {
        at: Date.now(),
        from: d.from || null,
        days: days,
        today: d.today || '',
        draw: d.draw || null,
        drawFrom: d.drawFrom || null,
        drawN: Number(d.drawN) || 0
      };
      /* v1.73：别让「只有抽中地区」的残缺响应盖掉「全地区」的完整数据。
       * 以 days 里的 boss 条目总数衡量完整度；换天（today 变了）则直接采用。 */
      function bossCount(dd) {
        var n = 0;
        for (var k in dd) {
          if (!Object.prototype.hasOwnProperty.call(dd, k)) continue;
          var dayMap = dd[k];
          if (dayMap && typeof dayMap === 'object') {
            for (var r in dayMap) if (Object.prototype.hasOwnProperty.call(dayMap, r) && dayMap[r]) n++;
          }
        }
        return n;
      }
      if (savedRaidLive && savedRaidLive.today === slim.today && bossCount(days) < bossCount(savedRaidLive.days)) {
        return savedRaidLive;   /* 新数据更残缺，保留旧的完整数据 */
      }
      var json = JSON.stringify(slim);
      if (json === lastRaidJson) return slim;
      lastRaidJson = json;
      savedRaidLive = slim;
      var node = doc.documentElement;
      if (node) node.setAttribute('data-pcg-raidlive', json);
      raidCacheWrite(slim);   /* 第一百二十三批：落盘，页面重载时直接还原、不再请求 */
      return slim;
    } catch (e) { return null; }
  }
  function captureRaidDays(url, res) {
    try {
      var u = String(url || '');
      if (u.indexOf('raid_days') < 0) return;
      if (!res || typeof res.clone !== 'function') return;
      res.clone().json().then(function (data) {
        saveRaidLive(data);
      }).catch(function () { /* 解析失败不影响游戏 */ });
    } catch (e) { /* ignore */ }
  }

  /* ---------------- 1a4. v1.73：插件主动拉取全地区团体战数据 ----------------
   * 根因：游戏「各地区当天的 boss」是本地确定性算出来的；云端 raid_days 只有玩家
   * 切进团体战页、且当天首次（Ue→sync，带 5 分钟节流）才会用 with_all:true 拉全地区。
   * 插件旧版只被动 clone 它凑巧看到的响应 —— 不切页就永远等不到全地区数据。
   * 这里改为插件自己按同样的参数主动、只读地请求 raid_days(with_all:true)：
   * 凭据（base / apikey / Bearer token / 地区键）从游戏自己发出的 supabase 请求里抓，
   * 不写库、不改存档、不发指令，纯读。玩家无需切页，游戏也完全无感。
   *
   * 第一百二十三批（玩家要求「异色团体战倒计时刷新前不要再问服务器」）：
   *   · 拉回来的数据连同「下次刷新时刻」一起存进 localStorage；
   *   · 一个刷新周期（巴黎 0 点 → 次日 0 点）只请求一次；页面重载（断线自愈 /
   *     启动失败 / 版本重启）时先把上次的数据还原到 <html data-pcg-raidlive>，
   *     插件 UI 用本地时钟自己倒计时，全程零请求；
   *   · 只有本地时钟走过下次刷新点之后，才再请求一次。
   *   · 旧版每 20 秒无条件拉 raid_days（单页约 180 次/小时、多标签叠加）是服务器
   *     过载重启的根因，v1.89 已移除周期性请求，这批再把「每次启动都拉一次」也去掉。 */
  var raidPulled = false;
  var REGION_KEYS = ['kanto', 'johto', 'hoenn', 'sinnoh', 'unova'];

  /* ---------------- 1a5. 团体战数据的本地缓存与倒计时（第一百二十三批） ----------------
   * 缓存里存的是最近一次成功拉到的 slim 数据（days/today/draw/...）+ until。
   * until = 下一个巴黎 0 点的时间戳，也就是游戏换天的时刻。 */
  var RAID_CACHE_LS = 'pcgRaidLiveV1';
  var RAID_PULL_LS = 'pcgRaidPullV1';

  /* v1.180 修复:raidSupa 这个「从游戏请求里抄下来的 supabase 凭据」容器
   * **从来没被定义过** —— captureRaidCred() 里 base/key/bearer/regs/at 全是
   * 往一个不存在的变量上写,而它整体裹在 try/catch 里,报错被静默吞掉。
   * 结果是:凭据永远攒不下来 → pullRaidAll() 第一句 `!raidSupa.base` 直接返回
   * → 游戏页永远拉不到当天各地区的异色 boss → 面板「今日团体战」只能一直显示
   * 「正在从游戏实时读取今日团体战数据...」。
   * 这里把它补成模块级对象(shape 与各处用法一致)。 */
  var raidSupa = { base: '', key: '', bearer: '', regs: null, at: 0 };

  /* 下一个巴黎 0 点的时间戳（游戏自己按巴黎日期换天） */
  function parisResetMs() {
    try {
      var fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Paris', hour12: false,
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
      var p = {};
      fmt.formatToParts(new Date()).forEach(function (x) {
        if (x.type !== 'literal') p[x.type] = x.value;
      });
      var used = (Number(p.hour) % 24) * 3600 + Number(p.minute) * 60 + Number(p.second);
      var left = 86400 - used;
      return Date.now() + (left > 0 ? left : 86400) * 1000;
    } catch (e) { return 0; }
  }
  /* 读缓存：只有「还没到下次刷新点」才算有效，过期就当没有 */
  function raidCacheRead() {
    try {
      var raw = localStorage.getItem(RAID_CACHE_LS);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.days || typeof o.days !== 'object') return null;
      if (!(Number(o.until) > Date.now())) return null;
      return o;
    } catch (e) { return null; }
  }
  /* 写缓存：顺手记下「本周期已经请求过服务器」 */
  function raidCacheWrite(slim) {
    try {
      var until = parisResetMs();
      if (!until || !slim) return;
      var o = JSON.parse(JSON.stringify(slim));
      o.until = until;
      localStorage.setItem(RAID_CACHE_LS, JSON.stringify(o));
      localStorage.setItem(RAID_PULL_LS, JSON.stringify({ at: Date.now(), until: until }));
    } catch (e) { /* ignore */ }
  }

  /* 从游戏 fetch 的 init 里抓 supabase 凭据与 rpc body。init 可能是对象或 Request。 */
  function captureRaidCred(url, init) {
    try {
      /* 第一个参数可能是字符串 URL，也可能是 Request 对象 */
      var u;
      if (url && typeof url === 'object' && url.url) u = String(url.url);
      else u = String(url || '');
      if (!u || u.indexOf('/rest/v1/') < 0) return;
      if (u.indexOf('raid_days') >= 0) {
        /* 记下游戏自己用的地区键（以后游戏加新区也能跟上） */
        try {
          var body = init && (init.body || (init._bodyInit));
          if (typeof body === 'string' && body.indexOf('regs') >= 0) {
            var o = JSON.parse(body);
            if (o && Array.isArray(o.regs) && o.regs.length) raidSupa.regs = o.regs.slice();
          }
        } catch (e) {}
      }
      var headers = (init && init.headers) || null;
      if (!headers && url && typeof url === 'object' && url.headers) headers = url.headers;
      var key = '', bearer = '';
      if (headers) {
        if (typeof headers.forEach === 'function') {
          headers.forEach(function (v, k) {
            var kk = String(k).toLowerCase();
            if (kk === 'apikey') key = String(v);
            else if (kk === 'authorization') bearer = String(v);
          });
        } else if (typeof headers === 'object') {
          Object.keys(headers).forEach(function (k) {
            var kk = String(k).toLowerCase();
            if (kk === 'apikey') key = String(headers[k]);
            else if (kk === 'authorization') bearer = String(headers[k]);
          });
        }
      }
      /* supabase-js 也允许在 URL query 里带 apikey，兜底取一次 */
      if (!key) {
        var km = u.match(/[?&]apikey=([^&]+)/);
        if (km) { try { key = decodeURIComponent(km[1]); } catch (e) { key = km[1]; } }
      }
      if (key) {
        /* base = scheme://host（截到 /rest/v1 之前） */
        var bm = u.match(/^(https?:\/\/[^/]+)\/rest\/v1\//);
        if (bm) raidSupa.base = bm[1];
        var wasEmpty = !raidSupa.key;
        raidSupa.key = key;
        if (bearer) raidSupa.bearer = bearer;
        raidSupa.at = Date.now();
        /* 第一次拿到凭据就立刻拉一次 + 起定时器，不必等下一轮 */
        if (wasEmpty && raidSupa.base) startRaidPull();
      }
    } catch (e) { /* ignore */ }
  }

  /* 主动只读拉取全地区数据。只在拿到游戏凭据、游戏启动时各拉一次；失败静默。 */
  function pullRaidAll() {
    try {
      if (!raidSupa.base || !raidSupa.key) return;     /* 还没看到游戏的 supabase 请求 */
      if (Date.now() - raidSupa.at > 2 * 3600 * 1000) return;  /* 凭据太旧，弃用 */
      var regs = raidSupa.regs && raidSupa.regs.length ? raidSupa.regs : REGION_KEYS;
      var url = raidSupa.base + '/rest/v1/rpc/raid_days';
      var hdr = {
        'apikey': raidSupa.key,
        'content-type': 'application/json',
        'content-profile': 'public'
      };
      if (raidSupa.bearer) hdr['authorization'] = raidSupa.bearer;
      var init = {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ regs: regs, with_all: true })
      };
      /* 用原生 fetch，绝走不到我们的包装器，不污染 netOk / WS 判定 */
      var p = nativeFetch(url, init);
      if (p && typeof p.then === 'function') {
        p.then(function (res) {
          if (res && typeof res.json === 'function') return res.json();
          return null;
        }).then(function (data) {
          if (data) saveRaidLive(data);
        }).catch(function () { /* 只读拉取失败无副作用 */ });
      }
    } catch (e) { /* ignore */ }
  }
  /* 第一百二十三批：启动时先看本地缓存 —— 本刷新周期内已经有数据就直接还原，
   * 一次网络请求都不发；没有缓存 / 已经过了下次刷新点，才真正请求一次。
   * 拿到数据后 UI 用本地时钟倒计时，等过了刷新点（巴黎 0 点）才会再请求。 */
  function startRaidPull() {
    if (raidPulled) return;
    raidPulled = true;
    var cached = raidCacheRead();
    if (cached) {
      try {
        var node = doc.documentElement;
        var restore = JSON.parse(JSON.stringify(cached));
        /* at 刷成本次还原时间：content.js 的 6 小时陈旧保护只针对「拿不到新版数据」，
         * 当天缓存本身是有效的，不该被当成过期丢掉。 */
        restore.at = Date.now();
        delete restore.until;
        if (node) node.setAttribute('data-pcg-raidlive', JSON.stringify(restore));
        savedRaidLive = restore;
        lastRaidJson = JSON.stringify(restore);
      } catch (e) { /* ignore */ }
      return;
    }
    pullRaidAll();
  }

  /* ---------------- 1b. 网络请求观察（只记时间，不改请求） ---------------- */
  // 断线判定的第二证据：WebSocket 断了不代表网断了（游戏只是不用那条连接）。
  // 只要游戏还在成功发请求，就说明它没掉线，不该刷新页面。
  try {
    if (typeof nativeFetch === 'function') {
      window.fetch = function () {
        var reqUrl = arguments[0] && (arguments[0].url || arguments[0]);
        /* v1.73：抓游戏 supabase 请求里的凭据，供插件自己只读拉取全地区团体战数据 */
        try { captureRaidCred(arguments[0], arguments[1]); } catch (e) { /* ignore */ }
        var p = nativeFetch.apply(this, arguments);
        if (p && typeof p.then === 'function') {
          return p.then(function (res) {
            state.netOk++;
            state.lastNetAt = Date.now();
            publish();
            try { captureRaidDays(reqUrl, res); } catch (e) { /* ignore */ }
            return res;
          }, function (err) {
            state.netFail++;
            publish();
            throw err;
          });
        }
        return p;
      };
    }
  } catch (e) { /* 改不动就算了，只是少一个旁证 */ }

  try {
    var NativeXHR = window.XMLHttpRequest;
    if (typeof NativeXHR === 'function') {
      var wrapXhr = function () {
        var x = new NativeXHR();
        try {
          x.addEventListener('loadend', function () {
            if (x.status >= 200 && x.status < 400) { state.netOk++; state.lastNetAt = Date.now(); }
            else if (x.status >= 400) state.netFail++;
            publish();
          });
        } catch (e) { /* ignore */ }
        return x;
      };
      wrapXhr.prototype = NativeXHR.prototype;
      window.XMLHttpRequest = wrapXhr;
    }
  } catch (e) { /* ignore */ }

  /* ---------------- 1c. 精灵图 → 图鉴号（战斗属性提示用） ---------------- */
  // 游戏把精灵图画进 canvas、裁掉透明边之后 toDataURL，所以战斗里那个 <img> 的 src
  // 是一串 data:image/png;base64,…，光看 src 根本认不出是哪一只（敌方尤其）。
  // 这里在 MAIN world 里把线串起来：
  //   资产路径 assets/pokemon/<id>.png → 那个 Image 记下 id
  //   → 它被 drawImage 画进 canvas 时，id 也记到 canvas 上
  //   → toDataURL 出来的那串 URL 和 id 一起存进表
  //   → 之后谁被设上这串 URL，就在它身上打 data-pcg-id="<id>"
  // 内容脚本只用读属性，不用跟页面脚本通信。
  try {
    var spriteIds = Object.create(null);        // dataURL → 图鉴号
    var spriteMeta = Object.create(null);       // dataURL → { id, shiny }
    var idFromPath = function (s) {
      var m = /assets\/pokemon\/(?:[\w-]+\/)*(\d+)[\w-]*\.png/.exec(s);
      if (!m) m = /\/(\d+)[\w-]*\.png(?:[?#]|$)/.exec(s);
      return m ? Number(m[1]) : 0;
    };
    /* 第五批「闪光战斗守卫」的第二个信号：
     * 游戏给闪光宝可梦用的资源路径是 assets/pokemon/shiny/<id>.png，
     * 但战斗里那个 <img> 的 src 常常是裁切后的 canvas dataURL，光看路径认不出来。
     * 下面把「路径 → canvas → dataURL → img」这条链上的 shiny 标记一路带过去，
     * 内容脚本只要读 data-pcg-shiny 就能知道场上是不是闪光。 */
    var shinyFromPath = function (s) { return /\/shiny\//.test(s) || /[?&]shiny=1/.test(s); };
    var srcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (srcDesc && srcDesc.get && srcDesc.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        enumerable: srcDesc.enumerable,
        get: function () { return srcDesc.get.call(this); },
        set: function (v) {
          try {
            var s = String(v == null ? '' : v);
            var id = 0, shiny = false;
            if (s.indexOf('data:image') === 0) {
              var meta = spriteMeta[s];
              if (meta) { id = meta.id; shiny = !!meta.shiny; }
              else id = spriteIds[s] || 0;
            } else if (s.indexOf('assets/') >= 0) {
              id = idFromPath(s);
              shiny = shinyFromPath(s);
            }
            this.__pcgId = id || this.__pcgId;
            this.__pcgShiny = shiny;
            if (id) this.setAttribute('data-pcg-id', String(id));
            if (shiny) this.setAttribute('data-pcg-shiny', '1');
            else this.removeAttribute('data-pcg-shiny');
          } catch (e) { /* 只是标记，失败不影响游戏 */ }
          return srcDesc.set.call(this, v);
        }
      });
    }
    var ctxProto = window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype;
    if (ctxProto && ctxProto.drawImage) {
      var nativeDraw = ctxProto.drawImage;
      ctxProto.drawImage = function () {
        try {
          var im = arguments[0];
          if (im && im.__pcgId && this.canvas) {
            this.canvas.__pcgId = im.__pcgId;
            this.canvas.__pcgShiny = !!im.__pcgShiny;
          }
        } catch (e) { /* ignore */ }
        return nativeDraw.apply(this, arguments);
      };
    }
    var nativeDataUrl = window.HTMLCanvasElement && HTMLCanvasElement.prototype.toDataURL;
    if (nativeDataUrl) {
      HTMLCanvasElement.prototype.toDataURL = function () {
        var url = nativeDataUrl.apply(this, arguments);
        try {
          if (this.__pcgId && url) {
            spriteIds[url] = this.__pcgId;
            spriteMeta[url] = { id: this.__pcgId, shiny: !!this.__pcgShiny };
          }
        } catch (e) { /* ignore */ }
        return url;
      };
    }
  } catch (e) { /* 页面环境不对就跳过，属性牌会退回读 src */ }

  /* ---------------- 2. 最小化保持在线 ---------------- */
  var spoofOn = false;      // 此刻是否真的在伪造（给 rAF 接管 / 事件拦截用）
  var wantSpoof = false;    // 玩家面板上的开关（content.js 发来的意愿）
  var gaveUp = false;       // v1.122：撑不住了，已主动放弃伪造、交给离线结算

  // 2a. 拦掉“窗口被隐藏 / 失焦”这类事件：只挡窗口级的，输入框自己的 blur 不碰
  function blockWindowEvent(ev) {
    if (!spoofOn) return;
    if (!ev.isTrusted) return;   // 只挡浏览器自己发的（我们合成的 focus 之类要放行）
    var t = ev.target;
    if (t !== doc && t !== window && t !== doc.documentElement && t !== doc.body) return;
    try {
      ev.stopImmediatePropagation();
    } catch (e) { /* ignore */ }
  }

  /* 第一百二十一批：visibilitychange 依旧不拦 —— 游戏等的就是这个事件结算离线
   * 收益；拦了它，document.hidden 为真时游戏会永远卡在 await visibilitychange。
   * 卡死看门狗要用它做兜底补算，更不能拦。 */
  var BLOCKED = ['pagehide', 'freeze', 'blur', 'focus'];
  for (var b = 0; b < BLOCKED.length; b++) {
    window.addEventListener(BLOCKED[b], blockWindowEvent, true);
  }

  // 2b. rAF 接管：真被最小化时，浏览器会完全停掉 requestAnimationFrame，
  //     游戏的循环一停就会判定“你不在了”。这里换成 16ms 定时器驱动，逻辑照跑。
  var fallbackPending = {};
  var fallbackNextId = 1000000000; // 用很大的 id，避免和原生 rAF 的 id 撞车

  function fallbackEnabled() {
    return spoofOn && reallyHidden();
  }

  function tickFallback() {
    // rAF 被接管时，每帧回调都要用“现在”当时间戳，游戏按它算 deltaTime
    return performance && performance.now ? performance.now() : Date.now();
  }

  try {
    window.requestAnimationFrame = function (cb) {
      if (typeof cb !== 'function' || !fallbackEnabled()) {
        return nativeRAF.call(window, cb);
      }
      var id = fallbackNextId++;
      fallbackPending[id] = setTimeout(function () {
        delete fallbackPending[id];
        if (!spoofOn) return;
        state.fb++;
        try {
          cb(tickFallback());
        } catch (e) {
          try { console.error('[防掉线] 动画帧回调出错', e); } catch (e2) { /* ignore */ }
        }
      }, 16);
      return id;
    };

    window.cancelAnimationFrame = function (id) {
      if (fallbackPending[id] !== undefined) {
        clearTimeout(fallbackPending[id]);
        delete fallbackPending[id];
        return;
      }
      nativeCAF.call(window, id);
    };
  } catch (e) { /* 改不动就只靠事件拦截 */ }

  // 2c. 可见状态伪造的开关（第一百二十一批：保活优先，恢复伪造）
  //     fakeFront=true 时把页面钉成「前台」，游戏后台继续拿在线收益；
  //     卡死看门狗判断进度停摆时会临时摘掉伪造（fakeFront=false）走一次离线补算。
  var fakeFront = false;
  function applyFake(on) {
    on = !!on;
    if (on === fakeFront) return;
    fakeFront = on;
    try {
      if (on) {
        /* 只在原型访问器存在时钉死；拿不到描述符就退回自有属性，双重保险 */
        if (hiddenDesc && hiddenDesc.get && hiddenDesc.configurable !== false) {
          Object.defineProperty(doc, 'hidden', { configurable: true, get: function () { return false; } });
        } else {
          try { Object.defineProperty(doc, 'hidden', { configurable: true, get: function () { return false; } }); } catch (e) {}
        }
        if (stateDesc && stateDesc.get) {
          Object.defineProperty(doc, 'visibilityState', { configurable: true, get: function () { return 'visible'; } });
        } else {
          try { Object.defineProperty(doc, 'visibilityState', { configurable: true, get: function () { return 'visible'; } }); } catch (e2) {}
        }
        var nativeFocus = doc.hasFocus;
        try { doc.hasFocus = function () { return true; }; } catch (e3) {}
      } else {
        try { delete doc.hidden; } catch (e4) {}
        try { delete doc.visibilityState; } catch (e5) {}
        try { delete doc.hasFocus; } catch (e6) {}
      }
    } catch (e7) { /* ignore */ }
  }

  function setSpoof(on) {
    on = !!on;
    wantSpoof = on;
    gaveUp = false;                 // 玩家重新开一次，就重新给保活机会
    state.off = 0;
    if (on === spoofOn) return;
    spoofOn = on;
    state.spoof = on ? 1 : 0;
    if (on) {
      applyFake(true);          // 保活开 → 钉成前台，拿在线收益
      resetWatchdog();
    } else {
      applyFake(false);         // 保活关 → 交还原生，切后台正常结算离线收益
      Object.keys(fallbackPending).forEach(function (k) {
        try { clearTimeout(fallbackPending[k]); } catch (e) { /* ignore */ }
        delete fallbackPending[k];
      });
    }
    publish();
  }

  /* v1.122：撑不住就认输，把游戏交还给离线结算。
   * 为什么要有这一步：浏览器对真·隐藏标签页的定时器节流（隐藏 5 分钟后能压到
   * 1 分钟 1 次）是绕不过去的，伪造 document.hidden 骗不到节流。继续钉着前台
   * 只会两头落空 —— 在线收益因为帧率塌了几乎不涨，离线补算又因为「游戏以为你
   * 在前台」永远不触发，玩家看到的就是「最小化久了等于白挂」。
   * 所以连续几轮卡死之后主动摘掉伪造、派发一次 visibilitychange，让游戏按它
   * 自己的离线规则结算（切回来就补齐）；等页面真的回到前台，再重新打开保活。 */
  function giveUpSpoof() {
    if (!spoofOn || gaveUp) return;
    gaveUp = true;
    spoofOn = false;
    state.spoof = 0;
    state.off = 1;
    applyFake(false);                 // 真实可见性交还给浏览器
    Object.keys(fallbackPending).forEach(function (k) {
      try { clearTimeout(fallbackPending[k]); } catch (e) { /* ignore */ }
      delete fallbackPending[k];
    });
    try { doc.dispatchEvent(new Event('visibilitychange')); } catch (e) { /* ignore */ }
    wd.fixing = false;
    wd.stalls = 0;
    wd.cooling = 0;
    try { console.info('[防掉线] 后台连续跑不动，已停止「最小化保持在线」，交给游戏离线收益结算'); } catch (e2) { /* ignore */ }
    try {
      doc.documentElement.setAttribute('data-pcg-off', JSON.stringify({ at: Date.now() }));
    } catch (e3) { /* ignore */ }
    publish();
  }

  /* 回到前台（原生可见）就重新把保活打开：面板开关还开着，只是刚才放弃了 */
  function maybeResumeSpoof() {
    if (!gaveUp || !wantSpoof) return;
    if (reallyHidden()) return;
    gaveUp = false;
    state.off = 0;
    setSpoof(true);
  }

  /* ---------------- 2d. 卡死看门狗（第一百二十一批） ----------------
   * 保活钉成前台后，理论上游戏一直在拿在线收益；但极端情况下（浏览器把后台
   * 定时器节流到近乎停摆、rAF 接管没跑起来）游戏进度会卡死。这里在真·后台
   * 监测「进度心跳」：帧数 fb / 成功请求 netOk / WS 消息 lastMsgAt 三者若连续
   * STALL_MS 都没进展，就判定卡死 → 临时摘掉伪造、派发 visibilitychange，
   * 让游戏走一次 ue(0) 离线补算兜底；补算后恢复伪造继续拿在线收益。
   * 只有「保活确实卡死」才触发，正常情况下绝不打断在线收益。 */
  var STALL_MS = 120000;      // 2 分钟没有任何心跳进展算卡死
  var WATCH_DOG_MS = 5000;    // 每 5 秒查一次
  /* v1.122：连续几轮「补算了还是没进展」就承认这台机器/这个浏览器不给后台跑，
   * 主动转离线收益（否则会一直干耗：既没在线收益、也不走离线结算）。 */
  var GIVEUP_STALLS = 2;      // 默认 2 轮 ≈ 4 分钟完全没有进度就交还离线
  var wd = { fb: -1, net: -1, msg: 0, since: 0, cooling: 0, fixing: false, stalls: 0 };
  function resetWatchdog() {
    wd.since = 0; wd.cooling = 0; wd.fixing = false;
    wd.fb = state.fb; wd.net = state.netOk; wd.msg = state.lastMsgAt;
  }
  function fireOfflineFallback() {
    /* 临时交还原生可见状态（真·后台 hidden=true），派发事件触发游戏补算，
     * 几秒后恢复伪造。用 sessionStorage 去重，避免同一轮后台反复补算。 */
    var stamp = 'pcgOfflineFix_' + String(Date.now());
    try {
      if (sessionStorage.getItem('pcgOfflineFixAt') &&
          Date.now() - Number(sessionStorage.getItem('pcgOfflineFixAt')) < 60000) return;
      sessionStorage.setItem('pcgOfflineFixAt', String(Date.now()));
      sessionStorage.setItem('pcgOfflineFixLast', stamp);
    } catch (e) { /* ignore */ }
    /* v1.122：这一轮补算之后大概率还是跑不动 —— 数一下连续几轮，够数就交还离线 */
    wd.stalls++;
    if (wd.stalls >= GIVEUP_STALLS) { giveUpSpoof(); return; }
    logOfflineFix();
    applyFake(false);
    try { doc.dispatchEvent(new Event('visibilitychange')); } catch (e) {}
    wd.fixing = true;
    setTimeout(function () {
      if (spoofOn) applyFake(true);   // 补算窗口过后恢复伪造，继续在线收益
      wd.fixing = false;
      resetWatchdog();
      wd.cooling = Date.now();
    }, 4000);
  }
  function logOfflineFix() {
    try { console.info('[防掉线] 进度长时间无进展，触发一次离线收益补算兜底'); } catch (e) {}
    try {
      var payload = JSON.stringify({ offlineFixAt: Date.now() });
      doc.documentElement.setAttribute('data-pcg-fix', payload);
    } catch (e) {}
  }
  function watchdogTick() {
    if (!spoofOn || wd.fixing) return;
    if (!reallyHidden()) { resetWatchdog(); return; }   // 前台：不需要补算
    if (wd.cooling && Date.now() - wd.cooling < STALL_MS) return;
    var progressed = (state.fb !== wd.fb) || (state.netOk !== wd.net) || (state.lastMsgAt > wd.msg);
    if (progressed) {
      wd.fb = state.fb; wd.net = state.netOk; wd.msg = state.lastMsgAt;
      wd.since = 0;
      wd.stalls = 0;          // v1.122：又跑起来了，连续卡死轮次清零
      return;
    }
    if (!wd.since) { wd.since = Date.now(); return; }
    if (Date.now() - wd.since >= STALL_MS) fireOfflineFallback();
  }
  setInterval(watchdogTick, WATCH_DOG_MS);
  resetWatchdog();

  /* ---------------- 3. 每秒上报 ---------------- */
  setInterval(function () {
    try {
      for (var i = live.length - 1; i >= 0; i--) {
        var rs = live[i].ws.readyState;
        if (rs === 2 || rs === 3) live.splice(i, 1);
      }
    } catch (e) { /* ignore */ }
    var rh = reallyHidden();
    state.hidNow = rh ? 1 : 0;   // v1.122：给内容脚本一份可靠的「真在后台」信号
    if (rh) state.hid++;
    else maybeResumeSpoof();     // v1.122：回到前台就把刚才放弃的保活重新拉起来
    publish();
  }, 1000);

  publish();

  /* ---------------- 4. 接收内容脚本指令 ---------------- */
  function isSupabase(url) {
    return /supabase\.(co|in)|realtime/i.test(String(url || ''));
  }

  function hardReconnect() {
    var now = Date.now();
    for (var i = live.length - 1; i >= 0; i--) {
      var item = live[i];
      var ws = item.ws;
      if (!ws || !isSupabase(ws.url)) continue;
      var stale = ws.readyState === 1 && now - item.lastMsgAt > 75000;
      if (ws.readyState === 1 && !stale) continue;
      try { ws.close(); } catch (e) { /* ignore */ }
    }
  }

  function softReconnect() {
    try { window.dispatchEvent(new Event('online')); } catch (e) { /* ignore */ }
    try { window.dispatchEvent(new Event('focus')); } catch (e) { /* ignore */ }
  }

  window.addEventListener('pcg-cmd', function (ev) {
    var cmd = '';
    try { cmd = String((ev && ev.detail) || ''); } catch (e) { cmd = ''; }

    if (cmd === 'reconnect') {
      softReconnect();
      setTimeout(function () { hardReconnect(); }, 1500);
    } else if (cmd === 'reconnect-hard') {
      hardReconnect();
      softReconnect();
    } else if (cmd === 'spoof:1') {
      setSpoof(true);
    } else if (cmd === 'spoof:0') {
      setSpoof(false);
    } else if (cmd === 'ping') {
      publish();
    }
  });

  // 调试入口：控制台里 window.__PCG_STATE__ 看实时计数
  try {
    Object.defineProperty(window, '__PCG_STATE__', { get: function () { return state; } });
  } catch (e) { /* ignore */ }
})();
