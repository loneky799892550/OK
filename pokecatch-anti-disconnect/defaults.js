/* Poke'Catch 防掉线助手 —— 共享配置（唯一数据源）
 *
 * 基于 v1.9.68 基线重构：content_scripts（隔离世界）和 popup.html 都以普通 <script> 加载，
 * 两边通过 window.PCG_CONFIG 读取，不再各自维护一份 DEFAULT_SETTINGS。
 * Service Worker 不加载本文件：它不写默认值，只读自己需要的那一个字段。
 *
 * 改默认设置、消息类型、存档键、关键选择器时，只改这里。
 */
(function (root) {
  'use strict';

  var VERSION = '1.188';

  /* 与 v1.9.68 的 content.js 逐项对齐：1.9.68 新增的刷钱 / 起点层数 / 收藏 /
   * 战斗属性提示。v1.132 起 ugCheckSec / ugSecV 已删除。
   * 第一百零八批：autoModal（「沉浸通关模式」）按玩家要求改回**默认关**，
   * cfgV 升到 4 做一次性迁移，把老存档里第 100 批强制打开的值统一关掉一次。
   * 第一百一十八批：吃树果相关自动化全部默认关，cfgV 升到 5 再做一次迁移，
   * 把老存档里被强制打开的果实 / 顺手喂果开关统一关一次。
   * 第一百一十九批：按玩家要求删掉「自动喂食总开关」(autoFeed)，喂不喂只由
   * feedItems 里每格开关决定；版本号规则：新增 UI 页面 1.X，修 bug 1.X.Y。 */
  var DEFAULTS = {
    keepAlive: true,        // 静音保活
    antiIdle: true,         // 反挂机活跃
    autoReconnect: true,    // 断线自动重连
    autoReload: true,       // 长时间断线自动刷新
    autoRetryBoot: true,    // 加载失败自动重试
    autoContinue: true,     // 标题页自动点「继续」
    /* v1.183:游戏 v0.5.18x 起不再每 15 分钟自动存盘,顶部那颗存档按钮(在线保存)
     * 成了唯一入口。这里默认开着,由 content.js 的 saveTick() 按时点它。
     * 间隔取 5 分钟:比游戏的云保存冷却(15 分钟)短很多,不会把冷却撞满;
     * 真正写盘失败时游戏自己会提示,不需要插件重试。 */
    autoSaveOn: true,
    autoSaveEveryMin: 5,    // 定时保存间隔(分钟)
    autoModal: false,       // 第一百零八批「沉浸通关模式」：默认关（玩家要求），要自己去面板打开
                            /* 第一百一十三批：不止默认关 —— 每次浏览器 / 扩展重启都会被后台
                             * （background.js 的 onStartup / onInstalled）写回 false，
                             * 面板里打开只在本次会话有效，见 forceRiskOff()。 */
    keepSystemAwake: false, // 阻止系统休眠
    keepVisible: false,     // 第一百一十三批「最小化也保持在线」：玩家要求改默认关（风险项，标红提示）
    /* v1.144：检测更新；v1.146：更新源内置（Gitee 仓库的 update.json 清单直链）。
     * v1.150：**只提示、不自动下载**（玩家要求）—— 后台不再用 downloads API，
     * 电脑点「一键覆盖安装」走更新页，手机点「下载新版本压缩包」走直链。
     * 这个键留作兼容不再使用，真正生效的是 background.js 的 UPD_FEED_URL。 */
    updateFeedUrl: 'https://gitee.com/chicken-man/gitee-plugin-update/raw/master/update.json',
    updateAutoCheck: true,  // 自动检查：每 6 小时拉一次清单（浏览器启动时也会查一次）
    /* 第一百一十九批：已删除「自动喂食总开关」(autoFeed)，没有任何总闸；
       喂不喂完全由 feedItems 里每格开关决定，默认全部不勾。 */
    autoUnderground: false, // 地下通道默认关，点「一键派遣」才启动
    /* v1.132：ugCheckSec / ugSecV（派遣奖励检查间隔）整项删除 —— 玩家要求只在探险
       完成时去看一次，不再按固定间隔轮询。老存档里残留的这两个键不再读、也不再写。 */
    ugDoneDay: '',          // 今天次数用完（巴黎日期）
    ugArmed: false,         // 点过「一键派遣」，刷新后自动恢复
    ugSkipParty: true,      // 不派当前出战队伍
    ugAutoClose: true,      // 战利品弹窗自动关掉
    ugFrom: 0,              // 起点层数：0/1 跟随游戏，2+ 由插件改
    legendaryId: '',        // 当前正在追的游走神兽（多只时由队列自动推进）
    /* v1.143：传说追踪支持多选。legendaryIds 是玩家勾选的队列（点击先后），
     * legSort 决定捕捉顺序：pick 勾选顺序 / asc 图鉴号升序 / desc 图鉴号降序。 */
    legendaryIds: [],       // 多选队列：图鉴号数组
    legSort: 'pick',        // pick / asc / desc
    legArmed: false,        // 点过「立即前往」才算在追
    autoRaid: false,        // 异色团体战自动连战
    dmgOn: true,            // 伤害统计面板
    battleInfo: true,       // 战斗属性提示
    autoFarm: false,        // 刷钱：打完一轮自动重开同一章（1.9.68）
    /* 第五十九批：联盟刷钱三档 —— 「打到第几位就切走重开」。
     * uncleared（默认）：打完 4 天王切走，永远不打冠军 —— 联盟没通关时训练家是
     *                    1.8 倍赏金，靠的就是「别把冠军打掉」；
     * top3            ：打完第 3 位切走；
     * cleared         ：连冠军一起打完再重开。 */
    farmMode: 'uncleared',  // uncleared / top3 / cleared / giant（v1.87 巨人洞窟）
    /* 第一百一十三批：收藏功能整套删除（玩家要求）。
     * v1.110：连「按钮自定义」那张卡片也删了 —— 仓库「整理按钮」「可等阶按钮」
     * 有 bug 不生效，整套代码移除（favTidyOn / rankOn 两个键不再存在）。
     * favOn / favPinOn / favFilterOn 三个键继续「留档」——content / popup 每次加载
     * 都强制按 false 处理，界面里也没有入口，收藏星、☆ 收藏 按钮、只看收藏、
     * 收藏置顶、自定义筛选全部不再生效。 */
    favOn: false,           // 已删除：收藏功能（星星 / ☆ 收藏 / 只看收藏）
    favPinOn: false,        // 已删除：收藏置顶
    favFilterOn: false,     // 已删除：自定义筛选（仓库）
    /* 第八批:闪光守卫收进「页面自动化」,content.applySettings() 会把状态推给它。
     * v1.183:图鉴「未捕捉」筛选整条功能已删除(玩家要求),dexFilterOn 不再存在。 */
    shinyGuardOn: true,
    /* 第八十四批：图鉴详情卡「进化」那一排点同家族其它形态 → 关掉现在这张卡、
     * 直接打开点的那一只。默认开（纯玩家手势，不参与任何自动化）。
     * 第八十六批：同一个开关也管「仓库 / 队伍里点开的那张卡」的「家族」那一排。 */
    dexJumpOn: true,
    /* v1.139：游戏页右侧那颗「打开完整插件面板」的悬浮钮（可拖动）。
     * 面板「页面自动化」里有开关，关掉后游戏页不再画这颗钮，抽屉也立刻收起。 */
    dockOn: true,
    /* 第八十七批曾有「图鉴捕捉自动吃果」独立开关（dexAutoFeed）：
     * v1.140 已并入「指定捕捉闪光宝可梦」模式（启动时自动把蔓莓果 + 谜芝果
     * 加进候选）；v1.145 按玩家要求把这个参数整个删除，不再有独立开关。 */
    /* v1.105：传说追踪原来还有一个「开始追踪时顺手喂两种果子」的独立开关
     * （legAutoFeed），按玩家要求整条功能删除，默认值里也不再保留这个键。 */
    /* 第二十五批：原来四张卡片各有一条「刷新游戏页后接着刷 / 接着扫 / 接着跑」，
     * 现在合并成页面自动化里这一条总开关，默认开。关掉后刷新页面不自动恢复任何任务。 */
    resumeOn: true,
    /* 第二十五批：六张互斥卡片的游戏页内悬浮看板总闸；
     * 功能启动才出现，停止就自动收起（看板本身还能折叠 / 拖动）。
     * 第三十四批：地下通道补上看板（ugHud），所有看板统一成同一张卡。
     * 第五十五批：曾改成默认关。
     * 第六十三批：**改回默认开** —— 图鉴捕捉 / 传说追踪 / 联盟刷钱 三张卡跟着
     * 「自动化任务」一起默认勾选（地下通道 ugHud 不在这六张任务卡里，维持默认关）。
     * hudV 是一次性迁移标记：<3 的老存档第一次升级时统一打开一次。 */
    dexHud: true,
    /* v1.173:特殊捕捉有自己的悬浮看板开关(以前跟图鉴共用 dexHud)。 */
    spHud: true,
    legHud: true,
    farmHud: true,
    ugHud: false,
    /* 第五十八批：定点循环（promo 版整块搬过来的 orb.js）。
     * 默认模式是「定点」，但 pointCh 还没选，所以点开始会提示先选章节 / 点位；
     * 想用上游那几套预设（宝珠 / 白金宝珠 / 洛托姆 / 树果 / 玛娜菲蛋）就在面板里换。
     * orbOn = 「刷新页面后自动继续」，orbArmed = 这一轮真的在跑。 */
    orbOn: false,
    orbArmed: false,
    orbMode: 'point',       // orb / griseous / rotom / berry / egg / point
    orbGriseous: false,     // 顺带刷白金宝珠
    orbHud: true,           // 定点循环的悬浮看板（第六十三批起跟其它任务卡一样默认勾选）
    rotomForm: 0,           // 刷洛托姆：形态下标 0-4
    pointRegion: 'kanto',
    pointCh: -1,            // 定点：章节下标（-1 = 没选）
    pointCh2: -1,           // 尘土双章：第二章节下标
    dustDual: false,        // 尘土双章：在两章之间轮换，刷尘土野怪
    /* 第六十五批：pointStep 是「时间线第几个点」的下标（0 起，= 游戏右上角 x / 总数 的 x - 1），
     * 不再是章节数据的步骤下标 —— 下载版引擎按节点下标定位，步骤下标会整整点偏一段。
     * 联盟章仍写 101-105（打到第几位，105 = 冠军）。 */
    pointStep: -1,
    hudV: 3,                // <3 = 老存档里任务卡看板开关还停在「默认关」
    /* cfgV：v1.89 升到 6 —— <6 = 老存档里 5 个收藏开关（收藏 / 置顶 / 自定义筛选 /
     * 整理 / 可等阶）还被强开着，升级后一次性全部关掉；<5 的吃树果迁移照旧逐级执行。
     * v1.143 升到 8：<8 = 老存档里「未捕捉」筛选还开着，升级后统一关一次。 */
    cfgV: 8
  };

  // 消息类型集中在这里，避免三个上下文里手写字符串拼错
  var MSG = {
    GET_STATE: 'pcg-get-state',
    SETTINGS: 'pcg-settings',
    RECONNECT: 'pcg-reconnect-now',
    UG_NOW: 'pcg-ug-now',
    UG_STOP: 'pcg-ug-stop',
    LEG_NOW: 'pcg-leg-now',
    LEG_STOP: 'pcg-leg-stop',
    RAID_NOW: 'pcg-raid-now',
    RAID_STOP: 'pcg-raid-stop',
    FARM_NOW: 'pcg-farm-now',
    FARM_STOP: 'pcg-farm-stop',
    FAV_CLEAR: 'pcg-fav-clear',
    /* 第五十八批「定点循环」：orb.js 是独立 content script，用自己的三个消息名 */
    ORB_STATE: 'pcg-orb-state',
    ORB_NOW: 'pcg-orb-now',
    ORB_STOP: 'pcg-orb-stop',
    ORB_CLEAR: 'pcg-orb-clear',
    /* 第十二批：一键「保留重复」（全部宝可梦家族） */
    KEEPDUP: 'pcg-keepdup',
    KEEPDUP_STATUS: 'pcg-keepdup-status',
    /* 刷新游戏页统一走后台 pcg-page-reload；
     * 旧版「连接诊断 / 一键刷新」脚手架（pcg-diagnose、pcg-reload-clear、pcg-reload-flag）
     * 经定位并非根因，已在 v1.16.8 删除，相关常量一并移除。 */
    PAGE_RELOAD: 'pcg-page-reload',
    DEX_SCAN: 'pcg-dex-scan',       // 只扫描，不开始捕捉（第二批）
    DEX_START: 'pcg-dex-start',
    DEX_STOP: 'pcg-dex-stop',
    DEX_CONFIG: 'pcg-dex-config',
    /* v1.177:指定路闪捕捉 —— 目标宝可梦 + 提前量的配置 / 开始 / 停止 */
    ROAD_HUNT_CONFIG: 'pcg-roadhunt-config',
    ROAD_HUNT_START: 'pcg-roadhunt-start',
    ROAD_HUNT_STOP: 'pcg-roadhunt-stop',
    /* v1.179:路闪辅助 —— 自适应草丛定位 / 悬浮窗 / 路闪提前暂停 */
    ROAD_GEAR_CONFIG: 'pcg-roadgear-config',
    ROAD_GEAR_STATE: 'pcg-roadgear-state',
    ROAD_GEAR_PAUSE_START: 'pcg-roadgear-pause-start',
    ROAD_GEAR_PAUSE_STOP: 'pcg-roadgear-pause-stop',
    /* 第六批：游戏图鉴页「未捕捉」筛选项（与筛选状态同步） */
    /* 第八十四批：图鉴详情卡「同家族跳转」开关 */
    DEX_JUMP: 'pcg-dex-jump',
    /* 第三批「培育屋监测」：配置 / 立即重读 / 清零观测统计 */
    NURSERY_CONFIG: 'pcg-nursery-config',
    NURSERY_REFRESH: 'pcg-nursery-refresh',
    NURSERY_CLEAR: 'pcg-nursery-clear',
    /* 第四批「黑市扫货」：意向表增删改、配置、开始 / 停止 / 立即扫描 / 清零观测 */
    MARKET_SCAN: 'pcg-market-scan',
    MARKET_START: 'pcg-market-start',
    MARKET_STOP: 'pcg-market-stop',
    MARKET_CONFIG: 'pcg-market-config',
    MARKET_RULES: 'pcg-market-rules',
    MARKET_CLEAR: 'pcg-market-clear',
    /* 第五批：闪光战斗守卫 / 道具重复刷取 / 树果刷取 */
    SHINY_CONFIG: 'pcg-shiny-config',
    SHINY_CLEAR: 'pcg-shiny-clear',
    ITEM_SCAN: 'pcg-item-scan',
    ITEM_START: 'pcg-item-start',
    ITEM_STOP: 'pcg-item-stop',
    ITEM_CONFIG: 'pcg-item-config',
    ITEM_CLEAR: 'pcg-item-clear',
    /* v1.129：BERRY_*（树果刷取）整块删除 —— 功能已按玩家要求移除 */
    CLEAR_LOG: 'pcg-clear-log',
    STATUS: 'pcg-status',
    SYNC: 'pcg-sync'
  };

  var SAVE_KEY = 'gachamon-save-v1';

  /* v1.112：官方换了新主页 https://pokecatch-online.app/，三个域名都认
   * （新域名排最前；旧的 netlify.app / pages.dev 继续保留）。 */
  var GAME_PATTERNS = [
    'https://pokecatch-online.app/*',
    'https://pokecatch-online.netlify.app/*',
    'https://pokecatch-online.pages.dev/*'
  ];

  var GAME_URL_RE = /^https:\/\/pokecatch-online\.(app|netlify\.app|pages\.dev)\//;

  /* 关键选择器适配层。
   * 游戏频繁发版，DOM 一改自动化就碎。这里把最要紧的选择器收拢成一张表：
   * 新增功能请优先用 PCG_CONFIG.sel('key')，改版时只改这张表即可。
   * 存量代码里的硬编码选择器保持原样，后续按模块逐步迁移。 */
  var SELECTORS = {
    app: '#app',
    nav: '#tabs, #side',
    screenActive: '.screen.active',
    modal: '#modal-root .modal, .modal',
    bagPanel: '#bag-panel',
    buffStack: '#buff-stack',
    ugRoot: '#ug-root',
    ugBay: '.ug-bay',
    evtPick: '#evt-pick',
    raidScreen: '#screen-raid',
    raidCard: '.rc-card[data-rc]',
    mapRow: '.mp-row[data-ch]',
    enemySlot: '#enemy-slot',
    teamRail: '#team-rail',
    arenaFx: '#arena-fx',
    battleLog: '#battle-log',
    bootFail: '#boot-fail',
    zonePanel: '#zone-panel',
    dexCard: '.dexcard-modal',
    /* 第二批「图鉴捕捉」用到的地图 / 图鉴格子选择器。
     * 游戏发版改了 DOM，优先改这里而不是散落在 dex-hunter.js 里。 */
    dexMapScreen: '#screen-map',
    dexMapTab: '#tabs [data-screen="map"]',
    dexAdvTab: '#tabs [data-screen="adventure"]',
    dexRegionCard: '.rg.open[data-rg]',
    dexRegionAny: '.rg[data-rg]:not(.depart):not([data-depart])',
    dexMapRow: '.mp-row[data-ch]',
    dexMapDetail: '.pg-info',
    dexDetailClose: '.pg-det-x',
    dexGrid: '.mp-grid',
    dexCell: '[data-dex]',
    dexZoneCond: '.zone-cond',
    dexMapGo: '.mp-go[data-go]',
    dexSpeedBtns: '#speed-btns',
    /* 第六批「未捕捉」筛选：游戏图鉴页的筛选条 / 异色按钮 / 格子列表。
     * 线上 R() 会给 .dex-cell[data-id] 设 hidden，插件只在它之后叠加一层 class，
     * 不碰游戏自己的筛选状态，所以搜索 / 状态 / 属性 / 地区 / 异色都能叠加生效。 */
    dexShinyBtn: '#dex-shiny',
    dexStatusBtn: '#dex-status-btn',
    dexStatusPop: '#dex-status-pop',
    dexRegionList: '#dex-regions',
    dexCellById: '.dex-cell[data-id]',
    /* 第八十四批「图鉴同家族跳转」：详情卡本身 / 卡头 / 右上角 ✕ / 小节 / 进化小节里的格子 /
     * 图鉴页标签。游戏发版改结构只改这七行。
     * 第八十六批：多了「拥有卡」的卡身 .mon-card 与它的「家族」小节 .fam-sec。 */
    dexCardModal: '.modal.dexcard-modal, .dexcard-modal',
    dexCardBox: '.dexcard',
    dexCardHead: '.dc-head',
    dexCardClose: '.dc-x',
    dexCardSec: '.dc-sec',
    dexEvoTile: '.evo',
    dexMonCard: '.mon-card',
    dexFamSec: '.fam-sec',
    dexTab: '#tabs [data-screen="pokedex"]',
    dexCondNow: '.zone-cond.now',
    dexWeatherNow: '[data-weather], .weather-now, .wx-now, #weather-now',
    /* 第三批「培育屋监测」用到的培育屋屏幕 / 蛋卡 / 亲代槽选择器。
     * 数据主要来自存档，DOM 只用来校准时钟和读进度条，游戏改版优先改这里。 */
    penScreen: '#screen-pension',
    penEggs: '#pen-eggs',
    penEggCard: '.pen-egg[data-egg]',
    penEggReady: '.pen-egg.ready[data-egg]:not([disabled])',
    penEggCount: '#pen-egg-n',
    penParents: '#pen-res',
    penParentCard: '.pen-res[data-uid]',
    penParentCount: '#pen-res-n',
    penGauge: '.pen-gauge i',
    penModal: '#modal-root .modal, .modal',
    /* 第四批「黑市扫货」：黑市屏幕、商品卡、过滤器、两道确认弹窗。
     * 商品数据优先读页面 localStorage 的 pokecatch-market-<uid> 缓存（只读），
     * 点击一律落到真实渲染出来的 .mk-item[data-l] 上。 */
    mkScreen: '#screen-market',
    mkRoot: '#market-root',
    mkTab: '#tabs [data-screen="market"]',
    mkSideTab: '#side [data-screen="market"]',
    mkItem: '.mk-item[data-l]',
    mkListTab: '.mk-tabs [data-tab="list"]',
    mkSearch: '#mk-q',
    mkShinyChip: '#mk-sh',
    mkMoney: '.mk-money',
    mkModal: '#modal-root.open .modal.mk-dlg',
    mkModalAny: '#modal-root.open .modal',
    mkBuyBtn: '.modal-actions button.btn.primary',
    mkModalBtns: '.modal-actions button.btn',
    mkModalClose: '.dc-x',
    mkModalPrice: '.mk-price',
    mkScreenActive: '.screen.active',
    /* 第五批「道具 / 树果刷取」：时间线节点、进度计数、敌人槽、奖励飘字。
     * 主数据来自存档 adv.nodes / adv.node / adv.battle，DOM 只是兜底与校准。 */
    fmTimeline: '#timeline',
    fmNode: '#timeline .tl-node',
    fmCurrent: '#timeline .tl-node.current',
    fmCount: '#tl-count',
    fmEnemy: '#enemy-slot .enemy',
    fmToasts: '#toasts',
    fmReward: '#arena .berry-reward',
    fmSpeed: '#speed-btns',
    fmScreenActive: '.screen.active',
    /* 第五批「闪光战斗守卫」：场上敌人与战斗日志 / 提示条 */
    shEnemy: '#enemy-slot .enemy',
    shEnemyImg: '#enemy-slot .enemy img',
    shShinyIco: '#enemy-slot .enemy .shiny-ico',
    shBattleLog: '#battle-log',
    shToasts: '#toasts',
    shModal: '#modal-root.open .modal',
    shScreenTab: '[data-screen]'
  };

  function sel(key) {
    return SELECTORS[key] || '';
  }

  /* ===== 第八十九批：手机浏览器（Kiwi / Edge Canary 等安卓 Chromium 内核）适配 =====
   *
   * 一、存储区兼容层 STORE
   *   桌面 Chrome 一定有 chrome.storage.sync；安卓上各家移植内核实现不一，
   *   有的只给了 local 区。插件里有四十多处直接调 sync，一旦 sync 是 undefined
   *   就会在 content script 里抛 TypeError —— 整块逻辑哑掉，而玩家只会看到「没反应」。
   *   这里统一成一个「有 sync 用 sync、没有退回 local」的区，其它文件开头取
   *   window.PCG_STORE，不再直接碰 chrome.storage.sync。
   *   退回 local 时数据不再跨设备同步，但同一台手机上读写正常，onChanged 照样能收到
   *   （chrome.storage.onChanged 不分 area，两个区都报）。
   *
   * 二、设备判定 MOBILE
   *   UA 里有 Android / iPhone / iPad … 或者指针是「粗的」（触摸屏）就算手机/平板。
   *   平板外接鼠标时 pointer 是 fine、UA 还是 Android，所以两个条件取「或」。
   */
  function pickArea() {
    var s = null;
    try { s = chrome.storage && chrome.storage.sync; } catch (e) { s = null; }
    if (s && typeof s.get === 'function') return s;
    var l = null;
    try { l = chrome.storage && chrome.storage.local; } catch (e2) { l = null; }
    return (l && typeof l.get === 'function') ? l : null;
  }

  /* 什么区都没有（理论上不会发生）时给个空壳，保证调用不炸 */
  function nullArea() {
    return {
      get: function (d, cb) {
        if (typeof cb === 'function') { try { cb(typeof d === 'object' && d ? d : {}); } catch (e) {} }
      },
      set: function (o, cb) { if (typeof cb === 'function') { try { cb(); } catch (e) {} } },
      remove: function (k, cb) { if (typeof cb === 'function') { try { cb(); } catch (e) {} } },
      clear: function (cb) { if (typeof cb === 'function') { try { cb(); } catch (e) {} } }
    };
  }

  var AREA = pickArea();
  var STORE = AREA || nullArea();

  var MOBILE = (function () {
    var ua = '';
    try { ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || ''); } catch (e) { ua = ''; }
    var byUa = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
    var byTouch = false;
    try {
      byTouch = !!(root.matchMedia && root.matchMedia('(pointer: coarse)').matches);
    } catch (e2) { byTouch = false; }
    return {
      ua: ua,
      byUa: byUa,
      byTouch: byTouch,
      /* 有没有拿到真正的 sync 区（false = 已经退回 local） */
      syncArea: !!(AREA && (function () {
        try { return chrome.storage.sync === AREA; } catch (e3) { return false; }
      })()),
      isMobile: function () { return byUa || byTouch; }
    };
  })();

  /* ================= v1.63：全量配置备份的键清单（唯一数据源） =================
   * 旧备份只写 settings 主对象（各种开关），各功能自己的配置参数（图鉴目标、
   * 刷取意向、黑市策略、培育屋、看板位置……）散落在 chrome.storage.local 的
   * 独立键里，从未进备份 —— 重装 / 清数据后全丢，看起来就像「备份没生效」。
   * 这里列出所有「用户设置过、需要跨重装保留」的功能配置键，供 content / popup
   * 两端的备份聚合与恢复共用。
   *
   * 边界（v1.108 按玩家要求改口径）：**所有配置参数都备份，包括自动化任务的
   * 开启状态**。以前为了「重装后别自己跑起来」把 armed / running 清掉，
   * 结果玩家重装插件后每一张卡片都变回「未启动」，得一个一个重新点开。
   * 现在一律原样保留：重装 = 接着上次的状态继续。
   */
  var BACKUP_KEYS = [
    'pcgDexCfgV1',        // 图鉴捕捉：模式 / 目标 / 洛托姆形态 / 速度 / 等待条件
    'pcgDexRunV1',        // 图鉴捕捉：运行标记（决定重装后要不要接着抓）
    /* v1.129：pcgBerryFarm*（树果刷取）已随功能删除，不再备份；
     * 老备份文件里若还有这几项，导入时会被名单过滤掉，不会报错。 */
    'pcgItemFarmCfgV1',   // 稀有道具刷取：意向清单 / 地点
    'pcgItemFarmRunV1',   // 稀有道具刷取：运行标记
    'pcgItemFarmTallyV1', // 稀有道具刷取：累计统计
    'pcgMarketCfgV1',     // 黑市扫货：策略 / 意向表 / 预留
    'pcgNurseryCfgV1',    // 培育屋监测:喂果调教 / 留蛋位 / 预测设置
    'pcgRoadHuntV1',      // v1.177 指定路闪捕捉:目标 + 提前量(v1.179 起 lead=0 为自适应)
    'pcgRoadGearV1',      // v1.179 路闪辅助:悬浮窗 / 路闪提前暂停(提前场次)
    'pcgPenCycleCfgV1',   // v1.116 培育屋托管：要训练 / 蛋亲代名单 + 开关
    'pcgShinyGuardCfgV1', // 闪光战斗守卫
    'pcgDexFilterV1',     // 图鉴「未捕捉」筛选开关
    'pcgDmgUi',           // 伤害面板位置 / 折叠
    'pcgDockPosV1',       // v1.139 游戏页侧边面板悬浮钮的位置（可拖动）
    'pcgHudUi',           // 悬浮看板位置 / 页签 / 折叠
    'pcgUnderForecastUiV1', // 地下预测 UI 状态
    'pcgRecallEnabledV1', // 地下通道「闪光暂停领取」勾选（v1.171 前为「闪光化石召回」，键名沿用）
    'pcgPcOrderV1',       // 仓库自定义排序
    'pcgRaid',            // 团体战连战保留配置（放在 local 区）
    'pcgFavs',            // 收藏表（扩展区那份；页面 localStorage 那份照旧双写）
    'pcgThemeV1',         // 主题（扩展区那份）
    'pcgItemDimV1'        // 道具意向置灰编号
  ];
  /* v1.108：不再强制复位任何标记 —— 留空数组只是为了保留接口，
   * 以后若真有「绝不能迁移」的瞬时字段，往这里加一条即可。 */
  var BACKUP_RESET_FLAGS = [];

  // 在调用 sendResponse 之前隔离坏字段：Chrome 一旦接手回执，序列化失败后再回第二次已来不及。
  function statePacket(state) {
    var out = {}, remaining = 8 * 1024 * 1024;
    Object.keys(state).forEach(function (key) {
      try {
        var json = JSON.stringify(state[key]);
        if (json === undefined) return;
        var limit = Math.min(1024 * 1024, remaining);
        if (json.length > limit) throw Error('状态过大');
        var bytes = json.length * 3 <= limit ? json.length * 3 : new TextEncoder().encode(json).length;
        if (bytes > limit) throw Error('状态过大');
        out[key] = JSON.parse(json);
        remaining -= bytes;
      } catch (e) {
        out[key] = { ready: false, phase: '模块状态异常', why: key + '：' + String(e.message || e).slice(0, 160) };
      }
    });
    return out;
  }

  var API = {
    VERSION: VERSION,
    statePacket: statePacket,
    DEFAULTS: DEFAULTS,
    MSG: MSG,
    SAVE_KEY: SAVE_KEY,
    GAME_PATTERNS: GAME_PATTERNS,
    GAME_URL_RE: GAME_URL_RE,
    SELECTORS: SELECTORS,
    STORE: STORE,
    MOBILE: MOBILE,
    BACKUP_KEYS: BACKUP_KEYS,
    BACKUP_RESET_FLAGS: BACKUP_RESET_FLAGS,
    sel: sel
  };

  root.PCG_CONFIG = API;
  /* 内容脚本 / 弹窗 / 定点循环都从这里拿存储区，别再直接写 chrome.storage.sync */
  root.PCG_STORE = STORE;
  root.PCG_MOBILE = MOBILE;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : this);
