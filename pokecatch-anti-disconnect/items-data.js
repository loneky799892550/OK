/* Poke'Catch 防掉线助手 —— 道具 / 树果静态数据表（v1.19 已含合众）
 *
 * 来源：线上游戏 bundle `app.c742526349.js`，BUILD c8fb8b2e96（2026-11-18 复核：道具格/树果权重与旧版一致，仅按加长后的合众章节重排 step 索引；2026-11-19 v1.54 按 app.b653f23d4a.js / BUILD 6cf929f8d2 复核一致，并新增第 70 章荒野名胜区 egg:636 燃烧虫之蛋：p=0.2、需合众冠军徽章、skies 限「大晴天」；v1.55 新增 berries[].town —— 靛莓果（belue-berry / Baie Myrte）不在地图道具池、只从 CONFIG.TOWN_EVENT 城镇事件掉（70%×1/87，门禁 8 枚地区徽章），配套 townBerryRows() 城镇图与 2 分钟事件冷却模型）
 *   + 官方中文语言包 lang-zh-Hans.8d3acf9e7d.js
 *   + 参考版 v1.9.70 的 66 章中文步骤名
 *
 * 这张表只做「哪张图会掉什么、大概要走几个点」的离线推算，运行时仍以游戏存档
 * `adv.nodes` / `adv.node` / `adv.battle` 和页面 DOM 为准。游戏发版后只需重新生成本文件。
 *
 * 字段速查：
 *   K.itemEvent    —— 道具格出现概率 0.7（CONFIG.ITEM_EVENT_CHANCE）
 *   K.itemWeights  —— 道具格普通池权重（CONFIG.PENSION.BERRIES + ITEM_TABLE）
 *   K.gates        —— 树果解锁所需「本地区已拿徽章数」（CONFIG.BERRY_BADGES）
 *   chapters[].steps[].at —— 该步道具格在整章时间线里的期望下标
 *   spots[]        —— 107 个带道具格的地图点，含所属章节 / 期望步数 / 稀有掉落
 *   rares[]        —— 17 种「指定地图稀有掉落」，含前置宝可梦 / 徽章 / 天空（skies）条件
 *   berries[]      —— 10 种树果，含普通池权重、徽章门槛、效果倍率
 *
 * 第四十批起，运行时不再直接用 rares[].maps 里那条 p 排序，而是走
 * `API.expect()` / `API.rankMaps()`：把 0.7 出格概率、同格 loot 的顺序抢夺、
 * 走到道具格要多少点、切图固定开销一起算成「期望轮数 / 期望点数 / 效率」，
 * 每个道具只用效率最高的那一张图。
 *
 * 第四十一批把同一套口径搬到树果上（`API.berryExpectOf()` / `API.berryMaps()`）：
 *   · 树果走共用普通池，概率 = 0.7 × 普通池份额 × 该树果权重 ÷ 该章池总权重；
 *     普通池份额按 loot 逐条 ∏(1-p) 算，已到手 / 前置不满足的那几条不参与；
 *   · 一章常有 2~5 个道具格，但引擎进图只抓**最早**那个，所以一棵图只算一次
 *     （`API.berrySpots()` 取每章 at 最小的那格），不再把同章的后续步骤当成另一张图。
 */
(function (root) {
  'use strict';
  var DATA = {"build":"c8fb8b2e96","K":{"itemEvent":0.7,"money":36,"stone":10,"itemWeights":{"berry-oran":18,"berry-pecha":8,"berry-sitrus":3,"razz-berry":6,"golden-razz-berry":2,"nanab-berry":2,"enigma-berry":2,"pinap-berry":4,"lansat-berry":4,"starf-berry":0.5},"gates":{"berry-pecha":3,"golden-razz-berry":3,"berry-sitrus":6,"nanab-berry":6,"enigma-berry":6,"starf-berry":8},"speed":[1,2,4],"stepMs":650},"regionZh":{"kanto":"关都","johto":"城都","hoenn":"丰缘","sinnoh":"神奥","unova":"合众"},"ranges":{"kanto":[0,13],"johto":[14,30],"hoenn":[31,47],"sinnoh":[48,65],"unova":[66,83]},"itemFr":{"poke-ball":"Poké Ball","great-ball":"Super Ball","ultra-ball":"Hyper Ball","master-ball":"Master Ball","rare-candy":"Super Bonbon","fire-stone":"Pierre Feu","water-stone":"Pierre Eau","thunder-stone":"Pierre Foudre","leaf-stone":"Pierre Plante","moon-stone":"Pierre Lune","link-cable":"Câble Link","sun-stone":"Pierre Soleil","soothe-bell":"Grelot Zen","kings-rock":"Roche Royale","metal-coat":"Peau Métal","dragon-scale":"Écaille Draco","up-grade":"Améliorator","prism-scale":"Bel'Écaille","deep-sea-tooth":"Dent Océan","deep-sea-scale":"Écaille Océan","shed-shell":"Carapace Mue","shiny-stone":"Pierre Éclat","dusk-stone":"Pierre Nuit","dawn-stone":"Pierre Aube","ice-stone":"Pierre Glace","oval-stone":"Pierre Ovale","reaper-cloth":"Tissu Fauche","razor-claw":"Griffe Rasoir","razor-fang":"Croc Rasoir","protector":"Protecteur","electirizer":"Électriseur","magmarizer":"Magmariseur","event-shard":"Éclat","dome-fossil":"Fossile Dôme","helix-fossil":"Nautile","old-amber":"Vieil Ambre","silph-scope":"Sylphe Scope","root-fossil":"Fossile Racine","claw-fossil":"Fossile Griffe","skull-fossil":"Fossile Crâne","armor-fossil":"Fossile Armure","adamant-orb":"Orbe Adamant","lustrous-orb":"Orbe Perlé","griseous-orb":"Orbe Platiné","rotom-oven":"Four","rotom-washer":"Lave-linge","rotom-fridge":"Frigo","rotom-fan":"Ventilateur","rotom-mower":"Tondeuse","point-card":"Points Combat","nature-capsule":"Capsule Nature","exp-candy-s":"Bonbon Exp. S","exp-candy-m":"Bonbon Exp. M","exp-candy-xl":"Bonbon Exp. XL","exp-candy-big":"Bonbon Exp. Big","coin":"Jetons","gracidea":"Gracidée","soul":"Âme","auroraticket":"Ticketaurora","fr":"Normal","color":"#A8A77A","berry-oran":"Baie Oran","berry-pecha":"Baie Pêcha","berry-sitrus":"Baie Sitrus","razz-berry":"Baie Framby","golden-razz-berry":"Baie Framby dorée","nanab-berry":"Baie Nanab","enigma-berry":"Baie Enigma","pinap-berry":"Baie Nanana","lansat-berry":"Baie Lansat","starf-berry":"Baie Frista","egg:490":"Œuf de Manaphy","cover-fossil":"Cover Fossil","plume-fossil":"Plume Fossil","mystery-candy":"Pokébloc Arc-en-ciel","light-stone":"Galet Blanc","dark-stone":"Galet Noir","burn-drive":"Module Pyro","chill-drive":"Module Cryo","shock-drive":"Module Choc","douse-drive":"Module Aqua","reveal-glass":"Miroir Sacré"},"chapters":[{"ch":0,"fr":"Badge Roche","zh":"灰色徽章","rg":"kanto","badges":0,"home":13,"total":18.8,"steps":[{"i":1,"fr":"Route 1","zh":"1号道路","w":3,"t":0,"before":1,"at":2.5,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Forêt de Jade","zh":"常青森林","w":4,"t":2,"before":8.4,"at":11.4,"item":true,"candy":"","loot":[]}]},{"ch":1,"fr":"Badge Cascade","zh":"蓝色徽章","rg":"kanto","badges":1,"home":0,"total":33.8,"steps":[{"i":2,"fr":"Mont Sélénite","zh":"月见山","w":4,"t":2,"before":6,"at":9,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Pont Pépite","zh":"金球大桥","w":4,"t":5,"before":20.4,"at":24.9,"item":true,"candy":"rc-kanto-1","loot":[]}]},{"ch":2,"fr":"Badge Foudre","zh":"橙色徽章","rg":"kanto","badges":2,"home":1,"total":31.8,"steps":[{"i":1,"fr":"Route 6","zh":"6号道路","w":3,"t":2,"before":5,"at":7.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Océane","zh":"圣特安努号","w":0,"t":3,"before":12.4,"at":13.9,"item":true,"candy":"rc-kanto-2","loot":[]}]},{"ch":3,"fr":"Badge Prisme","zh":"彩虹徽章","rg":"kanto","badges":3,"home":2,"total":27.1,"steps":[{"i":2,"fr":"Grotte","zh":"洞窟","w":4,"t":3,"before":6,"at":9.5,"item":true,"candy":"rc-kanto-3","loot":[]}]},{"ch":4,"fr":"Badge Âme","zh":"粉红徽章","rg":"kanto","badges":4,"home":3,"total":34.2,"steps":[{"i":0,"fr":"Tour Pokémon","zh":"宝可梦塔","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"rc-kanto-4","loot":[]},{"i":5,"fr":"Route 14-15","zh":"14-15号道路","w":3,"t":2,"before":17.4,"at":19.9,"item":true,"candy":"","loot":[]},{"i":7,"fr":"Parc Safari","zh":"狩猎地带","w":5,"t":0,"before":24.8,"at":27.3,"item":true,"candy":"rc-kanto-5","loot":[]}]},{"ch":5,"fr":"Badge Marais","zh":"金色徽章","rg":"kanto","badges":5,"home":4,"total":28.5,"steps":[{"i":2,"fr":"Repaire Rocket","zh":"火箭队基地","w":0,"t":3,"before":7.7,"at":9.2,"item":true,"candy":"rc-kanto-6","loot":[]},{"i":7,"fr":"Sylphe SARL","zh":"西尔佛公司","w":0,"t":3,"before":21.1,"at":22.6,"item":true,"candy":"","loot":[]}]},{"ch":6,"fr":"Badge Volcan","zh":"深红徽章","rg":"kanto","badges":6,"home":5,"total":31.5,"steps":[{"i":3,"fr":"Îles Écume","zh":"双子岛","w":3,"t":3,"before":10.7,"at":13.7,"item":true,"candy":"rc-kanto-7","loot":[]},{"i":6,"fr":"Manoir Pokémon","zh":"宝可梦屋","w":3,"t":3,"before":21.1,"at":24.1,"item":true,"candy":"rc-kanto-8","loot":[]}]},{"ch":7,"fr":"Badge Terre","zh":"绿色徽章","rg":"kanto","badges":7,"home":6,"total":30.2,"steps":[{"i":0,"fr":"Route 21","zh":"21号道路","w":3,"t":3,"before":0,"at":3,"item":true,"candy":"rc-kanto-9","loot":[]},{"i":3,"fr":"Forêt de Jade","zh":"常青森林","w":3,"t":2,"before":14.4,"at":16.9,"item":true,"candy":"","loot":[]},{"i":5,"fr":"Route 22","zh":"22号道路","w":3,"t":1,"before":21.8,"at":23.8,"item":true,"candy":"rc-kanto-10","loot":[]}]},{"ch":8,"fr":"Route Victoire","zh":"冠军之路","rg":"kanto","badges":8,"home":7,"total":21.1,"steps":[{"i":2,"fr":"Route Victoire","zh":"冠军之路","w":3,"t":5,"before":8.7,"at":12.7,"item":true,"candy":"rc-kanto-11","loot":[]}]},{"ch":9,"fr":"Conseil 4 : Olga","zh":"四天王：科拿","rg":"kanto","badges":8,"home":8,"total":6.7,"steps":[]},{"ch":10,"fr":"Conseil 4 : Aldo","zh":"四天王：希巴","rg":"kanto","badges":8,"home":9,"total":6.7,"steps":[]},{"ch":11,"fr":"Conseil 4 : Agatha","zh":"四天王：菊子","rg":"kanto","badges":8,"home":10,"total":6.7,"steps":[]},{"ch":12,"fr":"Conseil 4 : Peter","zh":"四天王：阿渡","rg":"kanto","badges":8,"home":11,"total":6.7,"steps":[]},{"ch":13,"fr":"Maître de la Ligue","zh":"联盟冠军","rg":"kanto","badges":8,"home":12,"total":6.7,"steps":[]},{"ch":14,"fr":"Badge Zéphyr","zh":"飞翼徽章","rg":"johto","badges":0,"home":30,"total":25.9,"steps":[{"i":2,"fr":"Route 29","zh":"29号道路","w":3,"t":0,"before":2.7,"at":4.2,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Routes 30-31","zh":"30-31号道路","w":5,"t":1,"before":8.1,"at":11.1,"item":true,"candy":"","loot":[]},{"i":7,"fr":"Tour Chétiflor","zh":"喇叭芽之塔","w":3,"t":2,"before":17.5,"at":20,"item":true,"candy":"","loot":[]}]},{"ch":15,"fr":"Badge Essaim","zh":"昆虫徽章","rg":"johto","badges":1,"home":14,"total":31.5,"steps":[{"i":1,"fr":"Ruines d'Alpha","zh":"阿露福遗迹","w":4,"t":0,"before":5,"at":7,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Caves Jumelles","zh":"连接洞窟","w":4,"t":2,"before":9.7,"at":12.7,"item":true,"candy":"rc-johto-1","loot":[]},{"i":5,"fr":"Puits Ramoloss","zh":"呆呆兽之井","w":3,"t":3,"before":21.1,"at":24.1,"item":true,"candy":"","loot":[]}]},{"ch":16,"fr":"Badge Plaine","zh":"平原徽章","rg":"johto","badges":2,"home":15,"total":28.8,"steps":[{"i":0,"fr":"Bois aux Chênes","zh":"桐树林","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Route 35","zh":"35号道路","w":4,"t":3,"before":17.4,"at":20.9,"item":true,"candy":"rc-johto-2","loot":[]}]},{"ch":17,"fr":"Badge Brume","zh":"雾徽章","rg":"johto","badges":3,"home":16,"total":33.8,"steps":[{"i":0,"fr":"Parc Naturel","zh":"自然公园","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Tour Cendrée","zh":"烧焦塔","w":4,"t":2,"before":18.4,"at":21.4,"item":true,"candy":"rc-johto-3","loot":[]}]},{"ch":18,"fr":"Badge Choc","zh":"冲击徽章","rg":"johto","badges":4,"home":17,"total":27.8,"steps":[{"i":1,"fr":"Route 39","zh":"39号道路","w":4,"t":3,"before":6,"at":9.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Routes 40-41","zh":"40-41号道路","w":4,"t":3,"before":15.4,"at":18.9,"item":true,"candy":"rc-johto-4","loot":[]}]},{"ch":19,"fr":"Badge Minéral","zh":"钢铁徽章","rg":"johto","badges":5,"home":18,"total":26.8,"steps":[{"i":0,"fr":"Îles Tourbillon","zh":"漩涡列岛","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Phare d'Oliville","zh":"浅葱灯塔","w":3,"t":4,"before":14.4,"at":17.9,"item":true,"candy":"rc-johto-5","loot":[]}]},{"ch":20,"fr":"Lac Colère","zh":"愤怒之湖","rg":"johto","badges":6,"home":19,"total":32.5,"steps":[{"i":2,"fr":"Mont Creuset","zh":"擂钵山","w":4,"t":3,"before":6.7,"at":10.2,"item":true,"candy":"","loot":[]},{"i":8,"fr":"Lac Colère","zh":"愤怒之湖","w":3,"t":2,"before":24.8,"at":27.3,"item":true,"candy":"rc-johto-6","loot":[]}]},{"ch":21,"fr":"Badge Glacier","zh":"冰河徽章","rg":"johto","badges":6,"home":20,"total":26.1,"steps":[{"i":2,"fr":"Repaire Rocket","zh":"火箭队基地","w":3,"t":4,"before":7.7,"at":11.2,"item":true,"candy":"rc-johto-7","loot":[]}]},{"ch":22,"fr":"Tour Radio","zh":"广播塔","rg":"johto","badges":7,"home":21,"total":22.1,"steps":[{"i":1,"fr":"Sous-sol","zh":"地下室","w":3,"t":3,"before":5,"at":8,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Tour Radio","zh":"广播塔","w":3,"t":3,"before":11.7,"at":14.7,"item":true,"candy":"rc-johto-8","loot":[]}]},{"ch":23,"fr":"Badge Lever","zh":"升龙徽章","rg":"johto","badges":7,"home":22,"total":29.5,"steps":[{"i":1,"fr":"Route de Glace","zh":"冰之小径","w":3,"t":2,"before":5,"at":7.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Routes 45-46","zh":"45-46号道路","w":3,"t":2,"before":12.4,"at":14.9,"item":true,"candy":"rc-johto-9","loot":[]},{"i":4,"fr":"Antre du Dragon","zh":"龙之洞","w":3,"t":2,"before":19.1,"at":21.6,"item":true,"candy":"rc-johto-10","loot":[]}]},{"ch":24,"fr":"Route Victoire","zh":"冠军之路","rg":"johto","badges":8,"home":23,"total":24.8,"steps":[{"i":1,"fr":"Route 27","zh":"27号道路","w":3,"t":2,"before":6,"at":8.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Route Victoire","zh":"冠军之路","w":4,"t":3,"before":13.4,"at":16.9,"item":true,"candy":"rc-johto-11","loot":[]}]},{"ch":25,"fr":"Conseil 4 : Clément","zh":"四天王：一树","rg":"johto","badges":8,"home":24,"total":6.7,"steps":[]},{"ch":26,"fr":"Conseil 4 : Koga","zh":"四天王：阿桔","rg":"johto","badges":8,"home":25,"total":6.7,"steps":[]},{"ch":27,"fr":"Conseil 4 : Aldo","zh":"四天王：希巴","rg":"johto","badges":8,"home":26,"total":6.7,"steps":[]},{"ch":28,"fr":"Conseil 4 : Marion","zh":"四天王：梨花","rg":"johto","badges":8,"home":27,"total":6.7,"steps":[]},{"ch":29,"fr":"Maître de la Ligue","zh":"联盟冠军","rg":"johto","badges":8,"home":28,"total":6.7,"steps":[]},{"ch":30,"fr":"Mont Argenté","zh":"白银山","rg":"johto","badges":9,"home":29,"total":27.4,"steps":[{"i":4,"fr":"Mont Argenté","zh":"白银山","w":5,"t":2,"before":14.7,"at":18.2,"item":true,"candy":"rc-johto-12","loot":[]}]},{"ch":31,"fr":"Badge Roche (Hoenn)","zh":"原石徽章","rg":"hoenn","badges":0,"home":47,"total":29.9,"steps":[{"i":2,"fr":"Route 101","zh":"101号道路","w":3,"t":0,"before":2.7,"at":4.2,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Routes 102-103","zh":"102-103号道路","w":5,"t":1,"before":8.1,"at":11.1,"item":true,"candy":"","loot":[]},{"i":7,"fr":"Bois Clémenti","zh":"橙华森林","w":4,"t":2,"before":20.5,"at":23.5,"item":true,"candy":"","loot":[]}]},{"ch":32,"fr":"Badge Poing","zh":"拳头徽章","rg":"hoenn","badges":1,"home":31,"total":25.8,"steps":[{"i":1,"fr":"Tunnel Mérazon","zh":"卡绿隧道","w":3,"t":1,"before":5,"at":7,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Grotte Granite","zh":"石之洞窟","w":4,"t":1,"before":16.4,"at":18.9,"item":true,"candy":"rc-hoenn-1","loot":[]}]},{"ch":33,"fr":"Badge Dynamo","zh":"发电徽章","rg":"hoenn","badges":2,"home":32,"total":29.8,"steps":[{"i":1,"fr":"Épave","zh":"弃船","w":3,"t":1,"before":5,"at":7,"item":true,"candy":"","loot":[{"id":"deep-sea-tooth","p":0.05,"owns":[],"badge":""}]},{"i":5,"fr":"Route 110","zh":"110号道路","w":4,"t":3,"before":18.4,"at":21.9,"item":true,"candy":"rc-hoenn-2","loot":[]}]},{"ch":34,"fr":"Badge Chaleur","zh":"热量徽章","rg":"hoenn","badges":3,"home":33,"total":33.5,"steps":[{"i":3,"fr":"Chemin Ardent","zh":"火焰小径","w":4,"t":0,"before":11.7,"at":13.7,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Route 113","zh":"113号道路","w":3,"t":3,"before":16.4,"at":19.4,"item":true,"candy":"rc-hoenn-3","loot":[]}]},{"ch":35,"fr":"Mont Chimnée","zh":"烟囱山","rg":"hoenn","badges":4,"home":34,"total":17.4,"steps":[{"i":1,"fr":"Chutes Météore","zh":"流星瀑布","w":4,"t":1,"before":5,"at":7.5,"item":true,"candy":"rc-hoenn-4","loot":[]}]},{"ch":36,"fr":"Badge Balance","zh":"平衡徽章","rg":"hoenn","badges":4,"home":35,"total":33.9,"steps":[{"i":0,"fr":"Désert de la Route 111","zh":"111号道路沙漠","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":1,"fr":"Tour Mirage","zh":"幻影之塔","w":3,"t":0,"before":6.7,"at":8.2,"item":true,"candy":"rc-hoenn-5","loot":[]},{"i":4,"fr":"New Lavandia","zh":"新紫堇","w":3,"t":0,"before":14.1,"at":15.6,"item":true,"candy":"","loot":[]},{"i":8,"fr":"Route 104","zh":"104号道路","w":3,"t":2,"before":25.5,"at":28,"item":true,"candy":"","loot":[]}]},{"ch":37,"fr":"Badge Plume","zh":"羽毛徽章","rg":"hoenn","badges":5,"home":36,"total":34.8,"steps":[{"i":1,"fr":"Route 123","zh":"123号道路","w":3,"t":3,"before":5,"at":8,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Route 119","zh":"119号道路","w":4,"t":3,"before":11.7,"at":15.2,"item":true,"candy":"rc-hoenn-6","loot":[]},{"i":6,"fr":"Route 120","zh":"120号道路","w":4,"t":2,"before":24.4,"at":27.4,"item":true,"candy":"rc-hoenn-7","loot":[]}]},{"ch":38,"fr":"Mont Mémoria","zh":"送神山","rg":"hoenn","badges":6,"home":37,"total":36.8,"steps":[{"i":1,"fr":"Parc Safari","zh":"狩猎地带","w":4,"t":0,"before":5,"at":7,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Planque Aqua","zh":"海洋队基地","w":2,"t":3,"before":27.4,"at":29.9,"item":true,"candy":"rc-hoenn-8","loot":[]}]},{"ch":39,"fr":"Badge Esprit","zh":"心灵徽章","rg":"hoenn","badges":6,"home":38,"total":38.8,"steps":[{"i":4,"fr":"Grotte Tréfonds","zh":"浅滩洞穴","w":5,"t":2,"before":18.7,"at":22.2,"item":true,"candy":"rc-hoenn-9","loot":[]},{"i":5,"fr":"Salle de glace","zh":"冰之间","w":4,"t":0,"before":27.4,"at":29.4,"item":true,"candy":"","loot":[{"id":"prism-scale","p":0.05,"owns":[],"badge":""}]}]},{"ch":40,"fr":"La crise","zh":"危机","rg":"hoenn","badges":7,"home":39,"total":28.1,"steps":[{"i":0,"fr":"Planque Magma","zh":"熔岩队基地","w":3,"t":3,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Fonds marins","zh":"海底","w":3,"t":0,"before":14.7,"at":16.2,"item":true,"candy":"rc-hoenn-10","loot":[{"id":"deep-sea-scale","p":0.05,"owns":[],"badge":""}]}]},{"ch":41,"fr":"Badge Pluie","zh":"雨滴徽章","rg":"hoenn","badges":7,"home":40,"total":33.8,"steps":[{"i":1,"fr":"Grotte Origine","zh":"觉醒祠堂","w":3,"t":0,"before":5,"at":6.5,"item":true,"candy":"rc-hoenn-11","loot":[]},{"i":3,"fr":"Routes 129-131","zh":"129-131号道路","w":4,"t":3,"before":14.7,"at":18.2,"item":true,"candy":"","loot":[]}]},{"ch":42,"fr":"Route Victoire","zh":"冠军之路","rg":"hoenn","badges":8,"home":41,"total":24.1,"steps":[{"i":2,"fr":"Route Victoire","zh":"冠军之路","w":6,"t":5,"before":8.7,"at":14.2,"item":true,"candy":"rc-hoenn-12","loot":[]}]},{"ch":43,"fr":"Conseil 4 : Damien","zh":"四天王：花月","rg":"hoenn","badges":8,"home":42,"total":6.7,"steps":[]},{"ch":44,"fr":"Conseil 4 : Spectra","zh":"四天王：芙蓉","rg":"hoenn","badges":8,"home":43,"total":6.7,"steps":[]},{"ch":45,"fr":"Conseil 4 : Glacia","zh":"四天王：波妮","rg":"hoenn","badges":8,"home":44,"total":6.7,"steps":[]},{"ch":46,"fr":"Conseil 4 : Aragon","zh":"四天王：源治","rg":"hoenn","badges":8,"home":45,"total":6.7,"steps":[]},{"ch":47,"fr":"Maître de la Ligue","zh":"联盟冠军","rg":"hoenn","badges":8,"home":46,"total":6.7,"steps":[]},{"ch":48,"fr":"Badge Charbon","zh":"煤炭徽章","rg":"sinnoh","badges":0,"home":65,"total":38.6,"steps":[{"i":2,"fr":"Route 201","zh":"201号道路","w":3,"t":0,"before":2.7,"at":4.2,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Route 202","zh":"202号道路","w":4,"t":1,"before":12.1,"at":14.6,"item":true,"candy":"","loot":[]},{"i":9,"fr":"Entrée de Charbourg","zh":"黑金闸口","w":3,"t":0,"before":24.5,"at":26,"item":true,"candy":"","loot":[]},{"i":11,"fr":"Mine de Charbourg","zh":"黑金炭坑","w":3,"t":2,"before":29.9,"at":32.4,"item":true,"candy":"","loot":[]}]},{"ch":49,"fr":"Badge Forêt","zh":"森林徽章","rg":"sinnoh","badges":1,"home":48,"total":49.9,"steps":[{"i":0,"fr":"Route 204","zh":"204号道路","w":3,"t":2,"before":0,"at":2.5,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Pré de Floraville","zh":"花苑花田","w":3,"t":1,"before":7.4,"at":9.4,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Les Éoliennes","zh":"山谷发电厂","w":3,"t":2,"before":17.1,"at":19.6,"item":true,"candy":"","loot":[]},{"i":7,"fr":"Forêt Vestigion","zh":"百代森林","w":4,"t":2,"before":24.8,"at":27.8,"item":true,"candy":"rc-sinnoh-1","loot":[]},{"i":8,"fr":"Vieux Château","zh":"森之洋馆","w":3,"t":0,"before":32.5,"at":34,"item":true,"candy":"","loot":[]}]},{"ch":50,"fr":"Badge Fantôme","zh":"遗迹徽章","rg":"sinnoh","badges":2,"home":49,"total":34.1,"steps":[{"i":1,"fr":"Grotte Revêche","zh":"迷幻洞窟","w":3,"t":0,"before":6,"at":7.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Mont Couronné","zh":"天冠山","w":4,"t":1,"before":14.7,"at":17.2,"item":true,"candy":"rc-sinnoh-2","loot":[{"id":"adamant-orb","p":0.01,"owns":[480,481,482],"badge":""},{"id":"lustrous-orb","p":0.01,"owns":[480,481,482],"badge":""}]}]},{"ch":51,"fr":"Badge Pavé","zh":"铺石徽章","rg":"sinnoh","badges":3,"home":50,"total":35.5,"steps":[{"i":0,"fr":"Route 209","zh":"209号道路","w":3,"t":3,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Ruines de Bonville","zh":"随意遗迹","w":3,"t":0,"before":14.4,"at":15.9,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Route 215","zh":"215号道路","w":3,"t":3,"before":24.1,"at":27.1,"item":true,"candy":"rc-sinnoh-3","loot":[]}]},{"ch":52,"fr":"Badge Palustre","zh":"湿地徽章","rg":"sinnoh","badges":4,"home":51,"total":51.6,"steps":[{"i":0,"fr":"Hangar Galaxie","zh":"银河仓库","w":0,"t":3,"before":0,"at":1.5,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Tunnel du Ruinemaniac","zh":"遗迹迷隧道","w":3,"t":0,"before":8.7,"at":10.2,"item":true,"candy":"","loot":[]},{"i":4,"fr":"Rive du Lac Courage","zh":"立志湖畔","w":3,"t":2,"before":14.1,"at":16.6,"item":true,"candy":"","loot":[]},{"i":8,"fr":"Grand Marais","zh":"大湿地","w":4,"t":0,"before":27.5,"at":29.5,"item":true,"candy":"rc-sinnoh-4","loot":[]},{"i":10,"fr":"Jardin Trophée","zh":"自豪的后院","w":3,"t":0,"before":39.2,"at":40.7,"item":true,"candy":"","loot":[]}]},{"ch":53,"fr":"Badge Mine","zh":"矿山徽章","rg":"sinnoh","badges":5,"home":52,"total":30.8,"steps":[{"i":0,"fr":"Route 210 (nord)","zh":"210号道路（北）","w":3,"t":3,"before":0,"at":3,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Mont Couronné (Route 211)","zh":"天冠山（211号道路）","w":3,"t":2,"before":14.4,"at":16.9,"item":true,"candy":"rc-sinnoh-5","loot":[]}]},{"ch":54,"fr":"Les Lacs","zh":"三座湖","rg":"sinnoh","badges":6,"home":53,"total":33.5,"steps":[{"i":1,"fr":"Rivage de l'Île de Fer","zh":"钢铁岛海岸","w":3,"t":3,"before":1.7,"at":4.7,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Île de Fer","zh":"钢铁岛","w":4,"t":3,"before":8.4,"at":11.9,"item":true,"candy":"rc-sinnoh-6","loot":[]}]},{"ch":55,"fr":"Badge Glaçon","zh":"冰河徽章","rg":"sinnoh","badges":6,"home":54,"total":37.5,"steps":[{"i":0,"fr":"Mont Couronné (Route 216)","zh":"天冠山（216号道路）","w":3,"t":2,"before":0,"at":2.5,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Route 217","zh":"217号道路","w":4,"t":3,"before":11.7,"at":15.2,"item":true,"candy":"rc-sinnoh-7","loot":[]},{"i":5,"fr":"Rive du Lac Savoir","zh":"睿智湖畔","w":3,"t":2,"before":23.1,"at":25.6,"item":true,"candy":"","loot":[]}]},{"ch":56,"fr":"QG Galaxie","zh":"银河队基地","rg":"sinnoh","badges":7,"home":55,"total":11.4,"steps":[{"i":1,"fr":"QG Galaxie","zh":"银河队基地","w":0,"t":6,"before":1.7,"at":4.7,"item":true,"candy":"rc-sinnoh-8","loot":[]}]},{"ch":57,"fr":"Monde Distorsion","zh":"毁坏的世界","rg":"sinnoh","badges":7,"home":56,"total":24.5,"steps":[{"i":0,"fr":"Mont Couronné","zh":"天冠山","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"","loot":[{"id":"adamant-orb","p":0.01,"owns":[480,481,482],"badge":""},{"id":"lustrous-orb","p":0.01,"owns":[480,481,482],"badge":""}]},{"i":1,"fr":"Mont Couronné enneigé","zh":"积雪的天冠山","w":3,"t":1,"before":6.7,"at":8.7,"item":true,"candy":"","loot":[{"id":"griseous-orb","p":0.01,"owns":[487],"badge":""}]},{"i":5,"fr":"Source Adieu","zh":"送行之泉","w":4,"t":1,"before":15.1,"at":17.6,"item":true,"candy":"rc-sinnoh-9","loot":[]}]},{"ch":58,"fr":"Badge Phare","zh":"灯塔徽章","rg":"sinnoh","badges":7,"home":57,"total":28.5,"steps":[{"i":2,"fr":"Chenal 220","zh":"220号水路","w":3,"t":2,"before":5.7,"at":8.2,"item":true,"candy":"","loot":[{"id":"egg:490","p":0.02,"owns":[],"badge":"Maître Sinnoh"}]},{"i":3,"fr":"Route 221","zh":"221号道路","w":3,"t":2,"before":11.4,"at":13.9,"item":true,"candy":"rc-sinnoh-10","loot":[]}]},{"ch":59,"fr":"Route Victoire","zh":"冠军之路","rg":"sinnoh","badges":8,"home":58,"total":22.8,"steps":[{"i":0,"fr":"Chenal 223","zh":"223号水路","w":4,"t":2,"before":0,"at":3,"item":true,"candy":"","loot":[{"id":"egg:490","p":0.02,"owns":[],"badge":"Maître Sinnoh"}]},{"i":2,"fr":"Route Victoire","zh":"冠军之路","w":6,"t":4,"before":8.4,"at":13.4,"item":true,"candy":"rc-sinnoh-11","loot":[]}]},{"ch":60,"fr":"Conseil 4 : Aaron","zh":"四天王：阿柳","rg":"sinnoh","badges":9,"home":59,"total":6.7,"steps":[]},{"ch":61,"fr":"Conseil 4 : Terry","zh":"四天王：菊野","rg":"sinnoh","badges":9,"home":60,"total":6.7,"steps":[]},{"ch":62,"fr":"Conseil 4 : Adrien","zh":"四天王：大叶","rg":"sinnoh","badges":9,"home":61,"total":6.7,"steps":[]},{"ch":63,"fr":"Conseil 4 : Lucio","zh":"四天王：悟松","rg":"sinnoh","badges":9,"home":62,"total":6.7,"steps":[]},{"ch":64,"fr":"Maître de la Ligue","zh":"联盟冠军","rg":"sinnoh","badges":9,"home":63,"total":6.7,"steps":[]},{"ch":65,"fr":"Mont Abrupt","zh":"严酷山","rg":"sinnoh","badges":10,"home":64,"total":40.9,"steps":[{"i":2,"fr":"Chenal 226","zh":"226号水路","w":3,"t":3,"before":7.7,"at":10.7,"item":true,"candy":"","loot":[{"id":"egg:490","p":0.02,"owns":[],"badge":"Maître Sinnoh"}]},{"i":3,"fr":"Route 227","zh":"227号道路","w":3,"t":3,"before":14.4,"at":17.4,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Route 228","zh":"228号道路","w":4,"t":2,"before":23.8,"at":26.8,"item":true,"candy":"","loot":[]},{"i":7,"fr":"Mont Abrupt","zh":"严酷山","w":4,"t":2,"before":30.5,"at":33.5,"item":true,"candy":"rc-sinnoh-12","loot":[]}]},{"ch":66,"fr":"Badge Triple","zh":"三重徽章","rg":"unova","badges":0,"home":0,"total":0,"steps":[{"i":1,"fr":"Route 1","zh":"1号道路","w":3,"t":0,"before":2.5,"at":4.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Arabelle","zh":"白露","w":0,"t":0,"before":7.5,"at":9.5,"item":true,"candy":"","loot":["mystery-candy"]},{"i":5,"fr":"Route 2","zh":"2号道路","w":3,"t":2,"before":12.5,"at":14.5,"item":true,"candy":"","loot":[]},{"i":8,"fr":"Vestiges du Rêve","zh":"梦的遗迹","w":3,"t":1,"before":20,"at":22,"item":true,"candy":"","loot":[]}]},{"ch":67,"fr":"Badge Basique","zh":"基础徽章","rg":"unova","badges":1,"home":0,"total":0,"steps":[{"i":0,"fr":"Route 3","zh":"3号道路","w":3,"t":2,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":1,"fr":"Veine Souterraine","zh":"地下水脉之穴","w":3,"t":1,"before":2.5,"at":4.5,"item":true,"candy":"","loot":[]}]},{"ch":68,"fr":"Badge Élytre","zh":"飞翔徽章","rg":"unova","badges":2,"home":0,"total":0,"steps":[{"i":0,"fr":"Forêt d'Empoigne","zh":"卷卷森林","w":4,"t":2,"before":0,"at":2,"item":true,"candy":"","loot":[]}]},{"ch":69,"fr":"Château Enfoui","zh":"遗迹城堡","rg":"unova","badges":3,"home":0,"total":0,"steps":[{"i":0,"fr":"Route 4","zh":"4号道路","w":3,"t":2,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":1,"fr":"Désert Délassant","zh":"沙漠度假地","w":0,"t":0,"before":2.5,"at":4.5,"item":false,"candy":"","loot":["cover-fossil","plume-fossil"]},{"i":2,"fr":"Désert Délassant","zh":"沙漠度假地","w":4,"t":2,"before":5,"at":7,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Château Enfoui","zh":"古代城堡","w":3,"t":2,"before":7.5,"at":9.5,"item":true,"candy":"","loot":[]}]},{"ch":70,"fr":"Badge Volt","zh":"雷电徽章","rg":"unova","badges":4,"home":0,"total":0,"steps":[{"i":1,"fr":"Méanville","zh":"雷文市","w":0,"t":0,"before":2.5,"at":4.5,"item":true,"candy":"","loot":["mystery-candy"]},{"i":3,"fr":"Route 5","zh":"5号道路","w":3,"t":2,"before":7.5,"at":9.5,"item":true,"candy":"","loot":[]}]},{"ch":71,"fr":"Badge Sismique","zh":"地震徽章","rg":"unova","badges":5,"home":0,"total":0,"steps":[{"i":0,"fr":"Pont Yoneuve","zh":"帆巴吊桥","w":2,"t":1,"before":0,"at":2,"item":false,"candy":"","loot":[]},{"i":2,"fr":"Hangar Frigorifique","zh":"冷冻仓库","w":3,"t":2,"before":5,"at":7,"item":true,"candy":"","loot":[]}]},{"ch":72,"fr":"Badge Jet","zh":"喷射徽章","rg":"unova","badges":6,"home":0,"total":0,"steps":[{"i":0,"fr":"Route 6","zh":"6号道路","w":3,"t":2,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":1,"fr":"Grotte Électrolithe","zh":"电气石洞穴","w":4,"t":2,"before":2.5,"at":4.5,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Grotte Parsemille","zh":"吹寄洞穴","w":3,"t":1,"before":7.5,"at":9.5,"item":true,"candy":"","loot":[]}]},{"ch":73,"fr":"Badge Stalactite","zh":"石笋徽章","rg":"unova","badges":7,"home":0,"total":0,"steps":[{"i":0,"fr":"Route 7","zh":"7号道路","w":3,"t":2,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":1,"fr":"Tour des Cieux","zh":"天空之塔","w":3,"t":2,"before":2.5,"at":4.5,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Mont Foré","zh":"扭曲山","w":3,"t":2,"before":5,"at":7,"item":true,"candy":"","loot":[]}]},{"ch":74,"fr":"Tour Dragospire","zh":"龙螺旋之塔","rg":"unova","badges":8,"home":0,"total":0,"steps":[{"i":0,"fr":"Tourbière Flocombe","zh":"雪花湿地","w":3,"t":1,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":1,"fr":"Route 8","zh":"8号道路","w":3,"t":2,"before":2.5,"at":4.5,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Tour Dragospire","zh":"龙螺旋之塔","w":3,"t":2,"before":5,"at":7,"item":true,"candy":"","loot":[]}]},{"ch":75,"fr":"Badge Mythe","zh":"神话徽章","rg":"unova","badges":9,"home":0,"total":0,"steps":[{"i":0,"fr":"Route 9","zh":"9号道路","w":3,"t":3,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Janusia","zh":"罗琳镇","w":0,"t":0,"before":5,"at":7,"item":true,"candy":"","loot":["mystery-candy"]}]},{"ch":76,"fr":"Route Victoire","zh":"胜利之路","rg":"unova","badges":10,"home":0,"total":0,"steps":[{"i":0,"fr":"Route 10","zh":"10号道路","w":3,"t":3,"before":0,"at":2,"item":true,"candy":"","loot":[]},{"i":2,"fr":"Route Victoire","zh":"胜利之路","w":6,"t":4,"before":5,"at":7,"item":true,"candy":"","loot":[]}]},{"ch":77,"fr":"Conseil 4 : Anis","zh":"四天王：阿洛","rg":"unova","badges":11,"home":0,"total":0,"steps":[]},{"ch":78,"fr":"Conseil 4 : Pieris","zh":"四天王：梨佳","rg":"unova","badges":12,"home":0,"total":0,"steps":[]},{"ch":79,"fr":"Conseil 4 : Percila","zh":"四天王：越橘","rg":"unova","badges":13,"home":0,"total":0,"steps":[]},{"ch":80,"fr":"Conseil 4 : Kunz","zh":"四天王：卡蒙","rg":"unova","badges":14,"home":0,"total":0,"steps":[]},{"ch":81,"fr":"Palais de N","zh":"N的城堡","rg":"unova","badges":15,"home":0,"total":0,"steps":[]},{"ch":82,"fr":"Ghetis","zh":"魁奇思","rg":"unova","badges":16,"home":0,"total":0,"steps":[]},{"ch":83,"fr":"Grotte Cyclopéenne","zh":"巨人洞窟","rg":"unova","badges":17,"home":0,"total":0,"steps":[{"i":1,"fr":"Route 11","zh":"11号道路","w":3,"t":3,"before":2.5,"at":4.5,"item":false,"candy":"","loot":[]},{"i":2,"fr":"Pont du Hameau","zh":"村庄桥","w":3,"t":2,"before":5,"at":7,"item":true,"candy":"","loot":[]},{"i":3,"fr":"Route 12","zh":"12号道路","w":3,"t":2,"before":7.5,"at":9.5,"item":false,"candy":"","loot":[]},{"i":4,"fr":"Route 13","zh":"13号道路","w":3,"t":2,"before":10,"at":12,"item":true,"candy":"","loot":[]},{"i":6,"fr":"Baie Vaguelone","zh":"涟漪镇","w":3,"t":2,"before":15,"at":17,"item":false,"candy":"","loot":[]},{"i":7,"fr":"Route 14","zh":"14号道路","w":3,"t":2,"before":17.5,"at":19.5,"item":true,"candy":"","loot":[]},{"i":9,"fr":"Route 15","zh":"15号道路","w":3,"t":2,"before":22.5,"at":24.5,"item":false,"candy":"","loot":[]},{"i":10,"fr":"Forêt Blanche","zh":"白森林","w":4,"t":0,"before":25,"at":27,"item":true,"candy":"","loot":[]},{"i":11,"fr":"Ville Noire","zh":"黑城市","w":0,"t":4,"before":27.5,"at":29.5,"item":true,"candy":"","loot":[]},{"i":12,"fr":"Route 16","zh":"16号道路","w":3,"t":2,"before":30,"at":32,"item":false,"candy":"","loot":[]},{"i":13,"fr":"Bois des Illusions","zh":"迷幻森林","w":3,"t":1,"before":32.5,"at":34.5,"item":true,"candy":"","loot":[]},{"i":15,"fr":"Grotte Cyclopéenne","zh":"巨人洞窟","w":4,"t":2,"before":37.5,"at":39.5,"item":true,"candy":"","loot":[]}]}],"spots":[{"key":"0:1","ch":0,"step":1,"fr":"Route 1","zh":"1号道路","rg":"kanto","badges":0,"home":13,"w":3,"t":0,"before":1,"at":2.5,"candy":"","loot":[],"chapterZh":"灰色徽章","chapterFr":"Badge Roche"},{"key":"0:4","ch":0,"step":4,"fr":"Forêt de Jade","zh":"常青森林","rg":"kanto","badges":0,"home":13,"w":4,"t":2,"before":8.4,"at":11.4,"candy":"","loot":[],"chapterZh":"灰色徽章","chapterFr":"Badge Roche"},{"key":"1:2","ch":1,"step":2,"fr":"Mont Sélénite","zh":"月见山","rg":"kanto","badges":1,"home":0,"w":4,"t":2,"before":6,"at":9,"candy":"","loot":[],"chapterZh":"蓝色徽章","chapterFr":"Badge Cascade"},{"key":"1:6","ch":1,"step":6,"fr":"Pont Pépite","zh":"金球大桥","rg":"kanto","badges":1,"home":0,"w":4,"t":5,"before":20.4,"at":24.9,"candy":"rc-kanto-1","loot":[],"chapterZh":"蓝色徽章","chapterFr":"Badge Cascade"},{"key":"2:1","ch":2,"step":1,"fr":"Route 6","zh":"6号道路","rg":"kanto","badges":2,"home":1,"w":3,"t":2,"before":5,"at":7.5,"candy":"","loot":[],"chapterZh":"橙色徽章","chapterFr":"Badge Foudre"},{"key":"2:3","ch":2,"step":3,"fr":"Océane","zh":"圣特安努号","rg":"kanto","badges":2,"home":1,"w":0,"t":3,"before":12.4,"at":13.9,"candy":"rc-kanto-2","loot":[],"chapterZh":"橙色徽章","chapterFr":"Badge Foudre"},{"key":"3:2","ch":3,"step":2,"fr":"Grotte","zh":"洞窟","rg":"kanto","badges":3,"home":2,"w":4,"t":3,"before":6,"at":9.5,"candy":"rc-kanto-3","loot":[],"chapterZh":"彩虹徽章","chapterFr":"Badge Prisme"},{"key":"4:0","ch":4,"step":0,"fr":"Tour Pokémon","zh":"宝可梦塔","rg":"kanto","badges":4,"home":3,"w":4,"t":2,"before":0,"at":3,"candy":"rc-kanto-4","loot":[],"chapterZh":"粉红徽章","chapterFr":"Badge Âme"},{"key":"4:5","ch":4,"step":5,"fr":"Route 14-15","zh":"14-15号道路","rg":"kanto","badges":4,"home":3,"w":3,"t":2,"before":17.4,"at":19.9,"candy":"","loot":[],"chapterZh":"粉红徽章","chapterFr":"Badge Âme"},{"key":"4:7","ch":4,"step":7,"fr":"Parc Safari","zh":"狩猎地带","rg":"kanto","badges":4,"home":3,"w":5,"t":0,"before":24.8,"at":27.3,"candy":"rc-kanto-5","loot":[],"chapterZh":"粉红徽章","chapterFr":"Badge Âme"},{"key":"5:2","ch":5,"step":2,"fr":"Repaire Rocket","zh":"火箭队基地","rg":"kanto","badges":5,"home":4,"w":0,"t":3,"before":7.7,"at":9.2,"candy":"rc-kanto-6","loot":[],"chapterZh":"金色徽章","chapterFr":"Badge Marais"},{"key":"5:7","ch":5,"step":7,"fr":"Sylphe SARL","zh":"西尔佛公司","rg":"kanto","badges":5,"home":4,"w":0,"t":3,"before":21.1,"at":22.6,"candy":"","loot":[],"chapterZh":"金色徽章","chapterFr":"Badge Marais"},{"key":"6:3","ch":6,"step":3,"fr":"Îles Écume","zh":"双子岛","rg":"kanto","badges":6,"home":5,"w":3,"t":3,"before":10.7,"at":13.7,"candy":"rc-kanto-7","loot":[],"chapterZh":"深红徽章","chapterFr":"Badge Volcan"},{"key":"6:6","ch":6,"step":6,"fr":"Manoir Pokémon","zh":"宝可梦屋","rg":"kanto","badges":6,"home":5,"w":3,"t":3,"before":21.1,"at":24.1,"candy":"rc-kanto-8","loot":[],"chapterZh":"深红徽章","chapterFr":"Badge Volcan"},{"key":"7:0","ch":7,"step":0,"fr":"Route 21","zh":"21号道路","rg":"kanto","badges":7,"home":6,"w":3,"t":3,"before":0,"at":3,"candy":"rc-kanto-9","loot":[],"chapterZh":"绿色徽章","chapterFr":"Badge Terre"},{"key":"7:3","ch":7,"step":3,"fr":"Forêt de Jade","zh":"常青森林","rg":"kanto","badges":7,"home":6,"w":3,"t":2,"before":14.4,"at":16.9,"candy":"","loot":[],"chapterZh":"绿色徽章","chapterFr":"Badge Terre"},{"key":"7:5","ch":7,"step":5,"fr":"Route 22","zh":"22号道路","rg":"kanto","badges":7,"home":6,"w":3,"t":1,"before":21.8,"at":23.8,"candy":"rc-kanto-10","loot":[],"chapterZh":"绿色徽章","chapterFr":"Badge Terre"},{"key":"8:2","ch":8,"step":2,"fr":"Route Victoire","zh":"冠军之路","rg":"kanto","badges":8,"home":7,"w":3,"t":5,"before":8.7,"at":12.7,"candy":"rc-kanto-11","loot":[],"chapterZh":"冠军之路","chapterFr":"Route Victoire"},{"key":"14:2","ch":14,"step":2,"fr":"Route 29","zh":"29号道路","rg":"johto","badges":0,"home":30,"w":3,"t":0,"before":2.7,"at":4.2,"candy":"","loot":[],"chapterZh":"飞翼徽章","chapterFr":"Badge Zéphyr"},{"key":"14:4","ch":14,"step":4,"fr":"Routes 30-31","zh":"30-31号道路","rg":"johto","badges":0,"home":30,"w":5,"t":1,"before":8.1,"at":11.1,"candy":"","loot":[],"chapterZh":"飞翼徽章","chapterFr":"Badge Zéphyr"},{"key":"14:7","ch":14,"step":7,"fr":"Tour Chétiflor","zh":"喇叭芽之塔","rg":"johto","badges":0,"home":30,"w":3,"t":2,"before":17.5,"at":20,"candy":"","loot":[],"chapterZh":"飞翼徽章","chapterFr":"Badge Zéphyr"},{"key":"15:1","ch":15,"step":1,"fr":"Ruines d'Alpha","zh":"阿露福遗迹","rg":"johto","badges":1,"home":14,"w":4,"t":0,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"昆虫徽章","chapterFr":"Badge Essaim"},{"key":"15:2","ch":15,"step":2,"fr":"Caves Jumelles","zh":"连接洞窟","rg":"johto","badges":1,"home":14,"w":4,"t":2,"before":9.7,"at":12.7,"candy":"rc-johto-1","loot":[],"chapterZh":"昆虫徽章","chapterFr":"Badge Essaim"},{"key":"15:5","ch":15,"step":5,"fr":"Puits Ramoloss","zh":"呆呆兽之井","rg":"johto","badges":1,"home":14,"w":3,"t":3,"before":21.1,"at":24.1,"candy":"","loot":[],"chapterZh":"昆虫徽章","chapterFr":"Badge Essaim"},{"key":"16:0","ch":16,"step":0,"fr":"Bois aux Chênes","zh":"桐树林","rg":"johto","badges":2,"home":15,"w":4,"t":2,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"平原徽章","chapterFr":"Badge Plaine"},{"key":"16:6","ch":16,"step":6,"fr":"Route 35","zh":"35号道路","rg":"johto","badges":2,"home":15,"w":4,"t":3,"before":17.4,"at":20.9,"candy":"rc-johto-2","loot":[],"chapterZh":"平原徽章","chapterFr":"Badge Plaine"},{"key":"17:0","ch":17,"step":0,"fr":"Parc Naturel","zh":"自然公园","rg":"johto","badges":3,"home":16,"w":4,"t":2,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"雾徽章","chapterFr":"Badge Brume"},{"key":"17:6","ch":17,"step":6,"fr":"Tour Cendrée","zh":"烧焦塔","rg":"johto","badges":3,"home":16,"w":4,"t":2,"before":18.4,"at":21.4,"candy":"rc-johto-3","loot":[],"chapterZh":"雾徽章","chapterFr":"Badge Brume"},{"key":"18:1","ch":18,"step":1,"fr":"Route 39","zh":"39号道路","rg":"johto","badges":4,"home":17,"w":4,"t":3,"before":6,"at":9.5,"candy":"","loot":[],"chapterZh":"冲击徽章","chapterFr":"Badge Choc"},{"key":"18:3","ch":18,"step":3,"fr":"Routes 40-41","zh":"40-41号道路","rg":"johto","badges":4,"home":17,"w":4,"t":3,"before":15.4,"at":18.9,"candy":"rc-johto-4","loot":[],"chapterZh":"冲击徽章","chapterFr":"Badge Choc"},{"key":"19:0","ch":19,"step":0,"fr":"Îles Tourbillon","zh":"漩涡列岛","rg":"johto","badges":5,"home":18,"w":4,"t":2,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"钢铁徽章","chapterFr":"Badge Minéral"},{"key":"19:3","ch":19,"step":3,"fr":"Phare d'Oliville","zh":"浅葱灯塔","rg":"johto","badges":5,"home":18,"w":3,"t":4,"before":14.4,"at":17.9,"candy":"rc-johto-5","loot":[],"chapterZh":"钢铁徽章","chapterFr":"Badge Minéral"},{"key":"20:2","ch":20,"step":2,"fr":"Mont Creuset","zh":"擂钵山","rg":"johto","badges":6,"home":19,"w":4,"t":3,"before":6.7,"at":10.2,"candy":"","loot":[],"chapterZh":"愤怒之湖","chapterFr":"Lac Colère"},{"key":"20:8","ch":20,"step":8,"fr":"Lac Colère","zh":"愤怒之湖","rg":"johto","badges":6,"home":19,"w":3,"t":2,"before":24.8,"at":27.3,"candy":"rc-johto-6","loot":[],"chapterZh":"愤怒之湖","chapterFr":"Lac Colère"},{"key":"21:2","ch":21,"step":2,"fr":"Repaire Rocket","zh":"火箭队基地","rg":"johto","badges":6,"home":20,"w":3,"t":4,"before":7.7,"at":11.2,"candy":"rc-johto-7","loot":[],"chapterZh":"冰河徽章","chapterFr":"Badge Glacier"},{"key":"22:1","ch":22,"step":1,"fr":"Sous-sol","zh":"地下室","rg":"johto","badges":7,"home":21,"w":3,"t":3,"before":5,"at":8,"candy":"","loot":[],"chapterZh":"广播塔","chapterFr":"Tour Radio"},{"key":"22:2","ch":22,"step":2,"fr":"Tour Radio","zh":"广播塔","rg":"johto","badges":7,"home":21,"w":3,"t":3,"before":11.7,"at":14.7,"candy":"rc-johto-8","loot":[],"chapterZh":"广播塔","chapterFr":"Tour Radio"},{"key":"23:1","ch":23,"step":1,"fr":"Route de Glace","zh":"冰之小径","rg":"johto","badges":7,"home":22,"w":3,"t":2,"before":5,"at":7.5,"candy":"","loot":[],"chapterZh":"升龙徽章","chapterFr":"Badge Lever"},{"key":"23:3","ch":23,"step":3,"fr":"Routes 45-46","zh":"45-46号道路","rg":"johto","badges":7,"home":22,"w":3,"t":2,"before":12.4,"at":14.9,"candy":"rc-johto-9","loot":[],"chapterZh":"升龙徽章","chapterFr":"Badge Lever"},{"key":"23:4","ch":23,"step":4,"fr":"Antre du Dragon","zh":"龙之洞","rg":"johto","badges":7,"home":22,"w":3,"t":2,"before":19.1,"at":21.6,"candy":"rc-johto-10","loot":[],"chapterZh":"升龙徽章","chapterFr":"Badge Lever"},{"key":"24:1","ch":24,"step":1,"fr":"Route 27","zh":"27号道路","rg":"johto","badges":8,"home":23,"w":3,"t":2,"before":6,"at":8.5,"candy":"","loot":[],"chapterZh":"冠军之路","chapterFr":"Route Victoire"},{"key":"24:3","ch":24,"step":3,"fr":"Route Victoire","zh":"冠军之路","rg":"johto","badges":8,"home":23,"w":4,"t":3,"before":13.4,"at":16.9,"candy":"rc-johto-11","loot":[],"chapterZh":"冠军之路","chapterFr":"Route Victoire"},{"key":"30:4","ch":30,"step":4,"fr":"Mont Argenté","zh":"白银山","rg":"johto","badges":9,"home":29,"w":5,"t":2,"before":14.7,"at":18.2,"candy":"rc-johto-12","loot":[],"chapterZh":"白银山","chapterFr":"Mont Argenté"},{"key":"31:2","ch":31,"step":2,"fr":"Route 101","zh":"101号道路","rg":"hoenn","badges":0,"home":47,"w":3,"t":0,"before":2.7,"at":4.2,"candy":"","loot":[],"chapterZh":"原石徽章","chapterFr":"Badge Roche (Hoenn)"},{"key":"31:4","ch":31,"step":4,"fr":"Routes 102-103","zh":"102-103号道路","rg":"hoenn","badges":0,"home":47,"w":5,"t":1,"before":8.1,"at":11.1,"candy":"","loot":[],"chapterZh":"原石徽章","chapterFr":"Badge Roche (Hoenn)"},{"key":"31:7","ch":31,"step":7,"fr":"Bois Clémenti","zh":"橙华森林","rg":"hoenn","badges":0,"home":47,"w":4,"t":2,"before":20.5,"at":23.5,"candy":"","loot":[],"chapterZh":"原石徽章","chapterFr":"Badge Roche (Hoenn)"},{"key":"32:1","ch":32,"step":1,"fr":"Tunnel Mérazon","zh":"卡绿隧道","rg":"hoenn","badges":1,"home":31,"w":3,"t":1,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"拳头徽章","chapterFr":"Badge Poing"},{"key":"32:4","ch":32,"step":4,"fr":"Grotte Granite","zh":"石之洞窟","rg":"hoenn","badges":1,"home":31,"w":4,"t":1,"before":16.4,"at":18.9,"candy":"rc-hoenn-1","loot":[],"chapterZh":"拳头徽章","chapterFr":"Badge Poing"},{"key":"33:1","ch":33,"step":1,"fr":"Épave","zh":"弃船","rg":"hoenn","badges":2,"home":32,"w":3,"t":1,"before":5,"at":7,"candy":"","loot":[{"id":"deep-sea-tooth","p":0.05,"owns":[],"badge":""}],"chapterZh":"发电徽章","chapterFr":"Badge Dynamo"},{"key":"33:5","ch":33,"step":5,"fr":"Route 110","zh":"110号道路","rg":"hoenn","badges":2,"home":32,"w":4,"t":3,"before":18.4,"at":21.9,"candy":"rc-hoenn-2","loot":[],"chapterZh":"发电徽章","chapterFr":"Badge Dynamo"},{"key":"34:3","ch":34,"step":3,"fr":"Chemin Ardent","zh":"火焰小径","rg":"hoenn","badges":3,"home":33,"w":4,"t":0,"before":11.7,"at":13.7,"candy":"","loot":[],"chapterZh":"热量徽章","chapterFr":"Badge Chaleur"},{"key":"34:4","ch":34,"step":4,"fr":"Route 113","zh":"113号道路","rg":"hoenn","badges":3,"home":33,"w":3,"t":3,"before":16.4,"at":19.4,"candy":"rc-hoenn-3","loot":[],"chapterZh":"热量徽章","chapterFr":"Badge Chaleur"},{"key":"35:1","ch":35,"step":1,"fr":"Chutes Météore","zh":"流星瀑布","rg":"hoenn","badges":4,"home":34,"w":4,"t":1,"before":5,"at":7.5,"candy":"rc-hoenn-4","loot":[],"chapterZh":"烟囱山","chapterFr":"Mont Chimnée"},{"key":"36:0","ch":36,"step":0,"fr":"Désert de la Route 111","zh":"111号道路沙漠","rg":"hoenn","badges":4,"home":35,"w":4,"t":2,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"平衡徽章","chapterFr":"Badge Balance"},{"key":"36:1","ch":36,"step":1,"fr":"Tour Mirage","zh":"幻影之塔","rg":"hoenn","badges":4,"home":35,"w":3,"t":0,"before":6.7,"at":8.2,"candy":"rc-hoenn-5","loot":[],"chapterZh":"平衡徽章","chapterFr":"Badge Balance"},{"key":"36:4","ch":36,"step":4,"fr":"New Lavandia","zh":"新紫堇","rg":"hoenn","badges":4,"home":35,"w":3,"t":0,"before":14.1,"at":15.6,"candy":"","loot":[],"chapterZh":"平衡徽章","chapterFr":"Badge Balance"},{"key":"36:8","ch":36,"step":8,"fr":"Route 104","zh":"104号道路","rg":"hoenn","badges":4,"home":35,"w":3,"t":2,"before":25.5,"at":28,"candy":"","loot":[],"chapterZh":"平衡徽章","chapterFr":"Badge Balance"},{"key":"37:1","ch":37,"step":1,"fr":"Route 123","zh":"123号道路","rg":"hoenn","badges":5,"home":36,"w":3,"t":3,"before":5,"at":8,"candy":"","loot":[],"chapterZh":"羽毛徽章","chapterFr":"Badge Plume"},{"key":"37:2","ch":37,"step":2,"fr":"Route 119","zh":"119号道路","rg":"hoenn","badges":5,"home":36,"w":4,"t":3,"before":11.7,"at":15.2,"candy":"rc-hoenn-6","loot":[],"chapterZh":"羽毛徽章","chapterFr":"Badge Plume"},{"key":"37:6","ch":37,"step":6,"fr":"Route 120","zh":"120号道路","rg":"hoenn","badges":5,"home":36,"w":4,"t":2,"before":24.4,"at":27.4,"candy":"rc-hoenn-7","loot":[],"chapterZh":"羽毛徽章","chapterFr":"Badge Plume"},{"key":"38:1","ch":38,"step":1,"fr":"Parc Safari","zh":"狩猎地带","rg":"hoenn","badges":6,"home":37,"w":4,"t":0,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"送神山","chapterFr":"Mont Mémoria"},{"key":"38:6","ch":38,"step":6,"fr":"Planque Aqua","zh":"海洋队基地","rg":"hoenn","badges":6,"home":37,"w":2,"t":3,"before":27.4,"at":29.9,"candy":"rc-hoenn-8","loot":[],"chapterZh":"送神山","chapterFr":"Mont Mémoria"},{"key":"39:4","ch":39,"step":4,"fr":"Grotte Tréfonds","zh":"浅滩洞穴","rg":"hoenn","badges":6,"home":38,"w":5,"t":2,"before":18.7,"at":22.2,"candy":"rc-hoenn-9","loot":[],"chapterZh":"心灵徽章","chapterFr":"Badge Esprit"},{"key":"39:5","ch":39,"step":5,"fr":"Salle de glace","zh":"冰之间","rg":"hoenn","badges":6,"home":38,"w":4,"t":0,"before":27.4,"at":29.4,"tide":"low","candy":"","loot":[{"id":"prism-scale","p":0.05,"owns":[],"badge":""}],"chapterZh":"心灵徽章","chapterFr":"Badge Esprit"},{"key":"40:0","ch":40,"step":0,"fr":"Planque Magma","zh":"熔岩队基地","rg":"hoenn","badges":7,"home":39,"w":3,"t":3,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"危机","chapterFr":"La crise"},{"key":"40:3","ch":40,"step":3,"fr":"Fonds marins","zh":"海底","rg":"hoenn","badges":7,"home":39,"w":3,"t":0,"before":14.7,"at":16.2,"candy":"rc-hoenn-10","loot":[{"id":"deep-sea-scale","p":0.05,"owns":[],"badge":""}],"chapterZh":"危机","chapterFr":"La crise"},{"key":"41:1","ch":41,"step":1,"fr":"Grotte Origine","zh":"觉醒祠堂","rg":"hoenn","badges":7,"home":40,"w":3,"t":0,"before":5,"at":6.5,"candy":"rc-hoenn-11","loot":[],"chapterZh":"雨滴徽章","chapterFr":"Badge Pluie"},{"key":"41:3","ch":41,"step":3,"fr":"Routes 129-131","zh":"129-131号道路","rg":"hoenn","badges":7,"home":40,"w":4,"t":3,"before":14.7,"at":18.2,"candy":"","loot":[],"chapterZh":"雨滴徽章","chapterFr":"Badge Pluie"},{"key":"42:2","ch":42,"step":2,"fr":"Route Victoire","zh":"冠军之路","rg":"hoenn","badges":8,"home":41,"w":6,"t":5,"before":8.7,"at":14.2,"candy":"rc-hoenn-12","loot":[],"chapterZh":"冠军之路","chapterFr":"Route Victoire"},{"key":"48:2","ch":48,"step":2,"fr":"Route 201","zh":"201号道路","rg":"sinnoh","badges":0,"home":65,"w":3,"t":0,"before":2.7,"at":4.2,"candy":"","loot":[],"chapterZh":"煤炭徽章","chapterFr":"Badge Charbon"},{"key":"48:6","ch":48,"step":6,"fr":"Route 202","zh":"202号道路","rg":"sinnoh","badges":0,"home":65,"w":4,"t":1,"before":12.1,"at":14.6,"candy":"","loot":[],"chapterZh":"煤炭徽章","chapterFr":"Badge Charbon"},{"key":"48:9","ch":48,"step":9,"fr":"Entrée de Charbourg","zh":"黑金闸口","rg":"sinnoh","badges":0,"home":65,"w":3,"t":0,"before":24.5,"at":26,"candy":"","loot":[],"chapterZh":"煤炭徽章","chapterFr":"Badge Charbon"},{"key":"48:11","ch":48,"step":11,"fr":"Mine de Charbourg","zh":"黑金炭坑","rg":"sinnoh","badges":0,"home":65,"w":3,"t":2,"before":29.9,"at":32.4,"candy":"","loot":[],"chapterZh":"煤炭徽章","chapterFr":"Badge Charbon"},{"key":"49:0","ch":49,"step":0,"fr":"Route 204","zh":"204号道路","rg":"sinnoh","badges":1,"home":48,"w":3,"t":2,"before":0,"at":2.5,"candy":"","loot":[],"chapterZh":"森林徽章","chapterFr":"Badge Forêt"},{"key":"49:2","ch":49,"step":2,"fr":"Pré de Floraville","zh":"花苑花田","rg":"sinnoh","badges":1,"home":48,"w":3,"t":1,"before":7.4,"at":9.4,"candy":"","loot":[{"id":"gracidea","p":0.01,"owns":[492],"badge":""}],"chapterZh":"森林徽章","chapterFr":"Badge Forêt"},{"key":"49:4","ch":49,"step":4,"fr":"Les Éoliennes","zh":"山谷发电厂","rg":"sinnoh","badges":1,"home":48,"w":3,"t":2,"before":17.1,"at":19.6,"candy":"","loot":[],"chapterZh":"森林徽章","chapterFr":"Badge Forêt"},{"key":"49:7","ch":49,"step":7,"fr":"Forêt Vestigion","zh":"百代森林","rg":"sinnoh","badges":1,"home":48,"w":4,"t":2,"before":24.8,"at":27.8,"candy":"rc-sinnoh-1","loot":[],"chapterZh":"森林徽章","chapterFr":"Badge Forêt"},{"key":"49:8","ch":49,"step":8,"fr":"Vieux Château","zh":"森之洋馆","rg":"sinnoh","badges":1,"home":48,"w":3,"t":0,"before":32.5,"at":34,"candy":"","loot":[],"chapterZh":"森林徽章","chapterFr":"Badge Forêt"},{"key":"50:1","ch":50,"step":1,"fr":"Grotte Revêche","zh":"迷幻洞窟","rg":"sinnoh","badges":2,"home":49,"w":3,"t":0,"before":6,"at":7.5,"candy":"","loot":[],"chapterZh":"遗迹徽章","chapterFr":"Badge Fantôme"},{"key":"50:3","ch":50,"step":3,"fr":"Mont Couronné","zh":"天冠山","rg":"sinnoh","badges":2,"home":49,"w":4,"t":1,"before":14.7,"at":17.2,"candy":"rc-sinnoh-2","loot":[{"id":"adamant-orb","p":0.01,"owns":[480,481,482],"badge":""},{"id":"lustrous-orb","p":0.01,"owns":[480,481,482],"badge":""}],"chapterZh":"遗迹徽章","chapterFr":"Badge Fantôme"},{"key":"51:0","ch":51,"step":0,"fr":"Route 209","zh":"209号道路","rg":"sinnoh","badges":3,"home":50,"w":3,"t":3,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"铺石徽章","chapterFr":"Badge Pavé"},{"key":"51:4","ch":51,"step":4,"fr":"Ruines de Bonville","zh":"随意遗迹","rg":"sinnoh","badges":3,"home":50,"w":3,"t":0,"before":14.4,"at":15.9,"candy":"","loot":[],"chapterZh":"铺石徽章","chapterFr":"Badge Pavé"},{"key":"51:6","ch":51,"step":6,"fr":"Route 215","zh":"215号道路","rg":"sinnoh","badges":3,"home":50,"w":3,"t":3,"before":24.1,"at":27.1,"candy":"rc-sinnoh-3","loot":[],"chapterZh":"铺石徽章","chapterFr":"Badge Pavé"},{"key":"52:0","ch":52,"step":0,"fr":"Hangar Galaxie","zh":"银河仓库","rg":"sinnoh","badges":4,"home":51,"w":0,"t":3,"before":0,"at":1.5,"candy":"","loot":[],"chapterZh":"湿地徽章","chapterFr":"Badge Palustre"},{"key":"52:2","ch":52,"step":2,"fr":"Tunnel du Ruinemaniac","zh":"遗迹迷隧道","rg":"sinnoh","badges":4,"home":51,"w":3,"t":0,"before":8.7,"at":10.2,"candy":"","loot":[],"chapterZh":"湿地徽章","chapterFr":"Badge Palustre"},{"key":"52:4","ch":52,"step":4,"fr":"Rive du Lac Courage","zh":"立志湖畔","rg":"sinnoh","badges":4,"home":51,"w":3,"t":2,"before":14.1,"at":16.6,"candy":"","loot":[],"chapterZh":"湿地徽章","chapterFr":"Badge Palustre"},{"key":"52:8","ch":52,"step":8,"fr":"Grand Marais","zh":"大湿地","rg":"sinnoh","badges":4,"home":51,"w":4,"t":0,"before":27.5,"at":29.5,"candy":"rc-sinnoh-4","loot":[],"chapterZh":"湿地徽章","chapterFr":"Badge Palustre"},{"key":"52:10","ch":52,"step":10,"fr":"Jardin Trophée","zh":"自豪的后院","rg":"sinnoh","badges":4,"home":51,"w":3,"t":0,"before":39.2,"at":40.7,"candy":"","loot":[],"chapterZh":"湿地徽章","chapterFr":"Badge Palustre"},{"key":"53:0","ch":53,"step":0,"fr":"Route 210 (nord)","zh":"210号道路（北）","rg":"sinnoh","badges":5,"home":52,"w":3,"t":3,"before":0,"at":3,"candy":"","loot":[],"chapterZh":"矿山徽章","chapterFr":"Badge Mine"},{"key":"53:3","ch":53,"step":3,"fr":"Mont Couronné (Route 211)","zh":"天冠山（211号道路）","rg":"sinnoh","badges":5,"home":52,"w":3,"t":2,"before":14.4,"at":16.9,"candy":"rc-sinnoh-5","loot":[],"chapterZh":"矿山徽章","chapterFr":"Badge Mine"},{"key":"54:1","ch":54,"step":1,"fr":"Rivage de l'Île de Fer","zh":"钢铁岛海岸","rg":"sinnoh","badges":6,"home":53,"w":3,"t":3,"before":1.7,"at":4.7,"candy":"","loot":[],"chapterZh":"三座湖","chapterFr":"Les Lacs"},{"key":"54:2","ch":54,"step":2,"fr":"Île de Fer","zh":"钢铁岛","rg":"sinnoh","badges":6,"home":53,"w":4,"t":3,"before":8.4,"at":11.9,"candy":"rc-sinnoh-6","loot":[],"chapterZh":"三座湖","chapterFr":"Les Lacs"},{"key":"55:0","ch":55,"step":0,"fr":"Mont Couronné (Route 216)","zh":"天冠山（216号道路）","rg":"sinnoh","badges":6,"home":54,"w":3,"t":2,"before":0,"at":2.5,"candy":"","loot":[],"chapterZh":"冰河徽章","chapterFr":"Badge Glaçon"},{"key":"55:2","ch":55,"step":2,"fr":"Route 217","zh":"217号道路","rg":"sinnoh","badges":6,"home":54,"w":4,"t":3,"before":11.7,"at":15.2,"candy":"rc-sinnoh-7","loot":[],"chapterZh":"冰河徽章","chapterFr":"Badge Glaçon"},{"key":"55:5","ch":55,"step":5,"fr":"Rive du Lac Savoir","zh":"睿智湖畔","rg":"sinnoh","badges":6,"home":54,"w":3,"t":2,"before":23.1,"at":25.6,"candy":"","loot":[],"chapterZh":"冰河徽章","chapterFr":"Badge Glaçon"},{"key":"56:1","ch":56,"step":1,"fr":"QG Galaxie","zh":"银河队基地","rg":"sinnoh","badges":7,"home":55,"w":0,"t":6,"before":1.7,"at":4.7,"candy":"rc-sinnoh-8","loot":[],"chapterZh":"银河队基地","chapterFr":"QG Galaxie"},{"key":"57:0","ch":57,"step":0,"fr":"Mont Couronné","zh":"天冠山","rg":"sinnoh","badges":7,"home":56,"w":4,"t":2,"before":0,"at":3,"candy":"","loot":[{"id":"adamant-orb","p":0.01,"owns":[480,481,482],"badge":""},{"id":"lustrous-orb","p":0.01,"owns":[480,481,482],"badge":""}],"chapterZh":"毁坏的世界","chapterFr":"Monde Distorsion"},{"key":"57:1","ch":57,"step":1,"fr":"Mont Couronné enneigé","zh":"积雪的天冠山","rg":"sinnoh","badges":7,"home":56,"w":3,"t":1,"before":6.7,"at":8.7,"candy":"","loot":[{"id":"griseous-orb","p":0.01,"owns":[487],"badge":""}],"chapterZh":"毁坏的世界","chapterFr":"Monde Distorsion"},{"key":"57:5","ch":57,"step":5,"fr":"Source Adieu","zh":"送行之泉","rg":"sinnoh","badges":7,"home":56,"w":4,"t":1,"before":15.1,"at":17.6,"candy":"rc-sinnoh-9","loot":[],"chapterZh":"毁坏的世界","chapterFr":"Monde Distorsion"},{"key":"58:2","ch":58,"step":2,"fr":"Chenal 220","zh":"220号水路","rg":"sinnoh","badges":7,"home":57,"w":3,"t":2,"before":5.7,"at":8.2,"candy":"","loot":[{"id":"egg:490","p":0.02,"owns":[],"badge":"Maître Sinnoh"}],"chapterZh":"灯塔徽章","chapterFr":"Badge Phare"},{"key":"58:3","ch":58,"step":3,"fr":"Route 221","zh":"221号道路","rg":"sinnoh","badges":7,"home":57,"w":3,"t":2,"before":11.4,"at":13.9,"candy":"rc-sinnoh-10","loot":[],"chapterZh":"灯塔徽章","chapterFr":"Badge Phare"},{"key":"59:0","ch":59,"step":0,"fr":"Chenal 223","zh":"223号水路","rg":"sinnoh","badges":8,"home":58,"w":4,"t":2,"before":0,"at":3,"candy":"","loot":[{"id":"egg:490","p":0.02,"owns":[],"badge":"Maître Sinnoh"}],"chapterZh":"冠军之路","chapterFr":"Route Victoire"},{"key":"59:2","ch":59,"step":2,"fr":"Route Victoire","zh":"冠军之路","rg":"sinnoh","badges":8,"home":58,"w":6,"t":4,"before":8.4,"at":13.4,"candy":"rc-sinnoh-11","loot":[],"chapterZh":"冠军之路","chapterFr":"Route Victoire"},{"key":"65:2","ch":65,"step":2,"fr":"Chenal 226","zh":"226号水路","rg":"sinnoh","badges":10,"home":64,"w":3,"t":3,"before":7.7,"at":10.7,"candy":"","loot":[{"id":"egg:490","p":0.02,"owns":[],"badge":"Maître Sinnoh"}],"chapterZh":"严酷山","chapterFr":"Mont Abrupt"},{"key":"65:3","ch":65,"step":3,"fr":"Route 227","zh":"227号道路","rg":"sinnoh","badges":10,"home":64,"w":3,"t":3,"before":14.4,"at":17.4,"candy":"","loot":[],"chapterZh":"严酷山","chapterFr":"Mont Abrupt"},{"key":"65:6","ch":65,"step":6,"fr":"Route 228","zh":"228号道路","rg":"sinnoh","badges":10,"home":64,"w":4,"t":2,"before":23.8,"at":26.8,"candy":"","loot":[],"chapterZh":"严酷山","chapterFr":"Mont Abrupt"},{"key":"65:7","ch":65,"step":7,"fr":"Mont Abrupt","zh":"严酷山","rg":"sinnoh","badges":10,"home":64,"w":4,"t":2,"before":30.5,"at":33.5,"candy":"rc-sinnoh-12","loot":[],"chapterZh":"严酷山","chapterFr":"Mont Abrupt"},{"key":"66:1","ch":66,"step":1,"fr":"Route 1","zh":"1号道路","rg":"unova","badges":0,"home":0,"w":3,"t":0,"before":2.5,"at":4.5,"candy":"","loot":[],"chapterZh":"三重徽章","chapterFr":"Badge Triple"},{"key":"66:3","ch":66,"step":3,"fr":"Arabelle","zh":"白露","rg":"unova","badges":0,"home":0,"w":0,"t":0,"before":7.5,"at":9.5,"candy":"","loot":["mystery-candy"],"chapterZh":"三重徽章","chapterFr":"Badge Triple"},{"key":"66:5","ch":66,"step":5,"fr":"Route 2","zh":"2号道路","rg":"unova","badges":0,"home":0,"w":3,"t":2,"before":12.5,"at":14.5,"candy":"","loot":[],"chapterZh":"三重徽章","chapterFr":"Badge Triple"},{"key":"66:9","ch":66,"step":9,"fr":"Vestiges du Rêve","zh":"梦的遗迹","rg":"unova","badges":0,"home":0,"w":3,"t":1,"before":20,"at":22,"candy":"","loot":[],"chapterZh":"三重徽章","chapterFr":"Badge Triple"},{"key":"67:0","ch":67,"step":0,"fr":"Route 3","zh":"3号道路","rg":"unova","badges":1,"home":0,"w":3,"t":2,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"基础徽章","chapterFr":"Badge Basique"},{"key":"67:1","ch":67,"step":1,"fr":"Veine Souterraine","zh":"地下水脉之穴","rg":"unova","badges":1,"home":0,"w":3,"t":1,"before":2.5,"at":4.5,"candy":"","loot":[],"chapterZh":"基础徽章","chapterFr":"Badge Basique"},{"key":"68:0","ch":68,"step":0,"fr":"Forêt d'Empoigne","zh":"卷卷森林","rg":"unova","badges":2,"home":0,"w":4,"t":2,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"飞翔徽章","chapterFr":"Badge Élytre"},{"key":"69:0","ch":69,"step":0,"fr":"Route 4","zh":"4号道路","rg":"unova","badges":3,"home":0,"w":3,"t":2,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"遗迹城堡","chapterFr":"Château Enfoui"},{"key":"69:1","ch":69,"step":1,"fr":"Désert Délassant","zh":"沙漠度假地","rg":"unova","badges":3,"home":0,"w":0,"t":0,"before":2.5,"at":4.5,"candy":"","loot":[],"chapterZh":"遗迹城堡","chapterFr":"Château Enfoui"},{"key":"69:2","ch":69,"step":2,"fr":"Désert Délassant","zh":"沙漠度假地","rg":"unova","badges":3,"home":0,"w":4,"t":2,"before":5,"at":7,"candy":"","loot":[{"id":"egg:636","p":0.2,"owns":[],"badge":"Maître Unys","skies":["sun"]}],"chapterZh":"遗迹城堡","chapterFr":"Château Enfoui"},{"key":"69:4","ch":69,"step":4,"fr":"Château Enfoui","zh":"古代城堡","rg":"unova","badges":3,"home":0,"w":3,"t":2,"before":7.5,"at":9.5,"candy":"","loot":[{"id":"light-stone","p":0.01,"owns":[],"badge":"Maître Unys"},{"id":"dark-stone","p":0.01,"owns":[],"badge":"Maître Unys"},{"id":"burn-drive","p":0.01,"owns":[649],"badge":""}],"chapterZh":"遗迹城堡","chapterFr":"Château Enfoui"},{"key":"70:2","ch":70,"step":2,"fr":"Méanville","zh":"雷文市","rg":"unova","badges":4,"home":0,"w":0,"t":0,"before":2.5,"at":4.5,"candy":"","loot":["mystery-candy"],"chapterZh":"雷电徽章","chapterFr":"Badge Volt"},{"key":"70:7","ch":70,"step":7,"fr":"Route 5","zh":"5号道路","rg":"unova","badges":4,"home":0,"w":3,"t":2,"before":7.5,"at":9.5,"candy":"","loot":[],"chapterZh":"雷电徽章","chapterFr":"Badge Volt"},{"key":"71:0","ch":71,"step":0,"fr":"Pont Yoneuve","zh":"帆巴吊桥","rg":"unova","badges":5,"home":0,"w":2,"t":1,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"地震徽章","chapterFr":"Badge Sismique"},{"key":"71:3","ch":71,"step":3,"fr":"Hangar Frigorifique","zh":"冷冻仓库","rg":"unova","badges":5,"home":0,"w":3,"t":2,"before":5,"at":7,"candy":"","loot":[{"id":"chill-drive","p":0.01,"owns":[649],"badge":""}],"chapterZh":"地震徽章","chapterFr":"Badge Sismique"},{"key":"72:0","ch":72,"step":0,"fr":"Route 6","zh":"6号道路","rg":"unova","badges":6,"home":0,"w":3,"t":2,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"喷射徽章","chapterFr":"Badge Jet"},{"key":"72:3","ch":72,"step":3,"fr":"Grotte Électrolithe","zh":"电气石洞穴","rg":"unova","badges":6,"home":0,"w":4,"t":2,"before":2.5,"at":4.5,"candy":"","loot":[{"id":"shock-drive","p":0.01,"owns":[649],"badge":""}],"chapterZh":"喷射徽章","chapterFr":"Badge Jet"},{"key":"72:5","ch":72,"step":5,"fr":"Grotte Parsemille","zh":"吹寄洞穴","rg":"unova","badges":6,"home":0,"w":3,"t":1,"before":7.5,"at":9.5,"candy":"","loot":[{"id":"axew-fang","p":0.03,"upTo":10,"until":"axew-nest"}],"chapterZh":"喷射徽章","chapterFr":"Badge Jet"},{"key":"73:0","ch":73,"step":0,"fr":"Route 7","zh":"7号道路","rg":"unova","badges":7,"home":0,"w":3,"t":2,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"石笋徽章","chapterFr":"Badge Stalactite"},{"key":"73:1","ch":73,"step":1,"fr":"Tour des Cieux","zh":"天空之塔","rg":"unova","badges":7,"home":0,"w":3,"t":2,"before":2.5,"at":4.5,"candy":"","loot":[],"chapterZh":"石笋徽章","chapterFr":"Badge Stalactite"},{"key":"73:4","ch":73,"step":4,"fr":"Mont Foré","zh":"扭曲山","rg":"unova","badges":7,"home":0,"w":3,"t":2,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"石笋徽章","chapterFr":"Badge Stalactite"},{"key":"74:0","ch":74,"step":0,"fr":"Tourbière Flocombe","zh":"雪花湿地","rg":"unova","badges":8,"home":0,"w":3,"t":1,"before":0,"at":2,"candy":"","loot":[{"id":"douse-drive","p":0.01,"owns":[649],"badge":""}],"chapterZh":"龙螺旋之塔","chapterFr":"Tour Dragospire"},{"key":"74:1","ch":74,"step":1,"fr":"Route 8","zh":"8号道路","rg":"unova","badges":8,"home":0,"w":3,"t":2,"before":2.5,"at":4.5,"candy":"","loot":[],"chapterZh":"龙螺旋之塔","chapterFr":"Tour Dragospire"},{"key":"74:3","ch":74,"step":3,"fr":"Tour Dragospire","zh":"龙螺旋之塔","rg":"unova","badges":8,"home":0,"w":3,"t":2,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"龙螺旋之塔","chapterFr":"Tour Dragospire"},{"key":"75:0","ch":75,"step":0,"fr":"Route 9","zh":"9号道路","rg":"unova","badges":9,"home":0,"w":3,"t":3,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"神话徽章","chapterFr":"Badge Mythe"},{"key":"75:4","ch":75,"step":4,"fr":"Janusia","zh":"罗琳镇","rg":"unova","badges":9,"home":0,"w":0,"t":0,"before":5,"at":7,"candy":"","loot":["mystery-candy"],"chapterZh":"神话徽章","chapterFr":"Badge Mythe"},{"key":"76:0","ch":76,"step":0,"fr":"Route 10","zh":"10号道路","rg":"unova","badges":10,"home":0,"w":3,"t":3,"before":0,"at":2,"candy":"","loot":[],"chapterZh":"胜利之路","chapterFr":"Route Victoire"},{"key":"76:2","ch":76,"step":2,"fr":"Route Victoire","zh":"胜利之路","rg":"unova","badges":10,"home":0,"w":6,"t":4,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"胜利之路","chapterFr":"Route Victoire"},{"key":"83:1","ch":83,"step":1,"fr":"Route 11","zh":"11号道路","rg":"unova","badges":17,"home":0,"w":3,"t":3,"before":2.5,"at":4.5,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:2","ch":83,"step":2,"fr":"Pont du Hameau","zh":"村庄桥","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":5,"at":7,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:4","ch":83,"step":4,"fr":"Route 12","zh":"12号道路","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":7.5,"at":9.5,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:5","ch":83,"step":5,"fr":"Route 13","zh":"13号道路","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":10,"at":12,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:7","ch":83,"step":7,"fr":"Baie Vaguelone","zh":"涟漪镇","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":15,"at":17,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:8","ch":83,"step":8,"fr":"Route 14","zh":"14号道路","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":17.5,"at":19.5,"candy":"","loot":[{"id":"reveal-glass","p":0.01,"owns":[645],"badge":""}],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:10","ch":83,"step":10,"fr":"Route 15","zh":"15号道路","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":22.5,"at":24.5,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:11","ch":83,"step":11,"fr":"Forêt Blanche","zh":"白森林","rg":"unova","badges":17,"home":0,"w":4,"t":0,"before":25,"at":27,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:12","ch":83,"step":12,"fr":"Ville Noire","zh":"黑城市","rg":"unova","badges":17,"home":0,"w":0,"t":4,"before":27.5,"at":29.5,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:13","ch":83,"step":13,"fr":"Route 16","zh":"16号道路","rg":"unova","badges":17,"home":0,"w":3,"t":2,"before":30,"at":32,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:14","ch":83,"step":14,"fr":"Bois des Illusions","zh":"迷幻森林","rg":"unova","badges":17,"home":0,"w":3,"t":1,"before":32.5,"at":34.5,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"},{"key":"83:16","ch":83,"step":16,"fr":"Grotte Cyclopéenne","zh":"巨人洞窟","rg":"unova","badges":17,"home":0,"w":4,"t":2,"before":37.5,"at":39.5,"candy":"","loot":[],"chapterZh":"巨人洞窟","chapterFr":"Grotte Cyclopéenne"}],"rares":[{"id":"deep-sea-tooth","fr":"Dent Océan","zh":"深海之牙","maps":[{"ch":33,"step":1,"p":0.05,"owns":[],"badge":"","at":7,"wild":3,"trainers":1}],"desc":"珍珠贝→猎斑鱼"},{"id":"prism-scale","fr":"Bel'Écaille","zh":"美丽鳞片","maps":[{"ch":39,"step":5,"p":0.05,"owns":[],"badge":"","at":29.4,"wild":4,"trainers":0,"tide":"low"}],"desc":"丑丑鱼→美纳斯"},{"id":"deep-sea-scale","fr":"Écaille Océan","zh":"深海鳞片","maps":[{"ch":40,"step":3,"p":0.05,"owns":[],"badge":"","at":16.2,"wild":3,"trainers":0}],"desc":"珍珠贝→樱花鱼"},{"id":"adamant-orb","fr":"Orbe Adamant","zh":"金刚宝珠","maps":[{"ch":50,"step":3,"p":0.01,"owns":[480,481,482],"badge":"","at":17.2,"wild":4,"trainers":1},{"ch":57,"step":0,"p":0.01,"owns":[480,481,482],"badge":"","at":3,"wild":4,"trainers":2}],"desc":"帝牙卢卡起源形态"},{"id":"lustrous-orb","fr":"Orbe Perlé","zh":"白玉宝珠","maps":[{"ch":50,"step":3,"p":0.01,"owns":[480,481,482],"badge":"","at":17.2,"wild":4,"trainers":1},{"ch":57,"step":0,"p":0.01,"owns":[480,481,482],"badge":"","at":3,"wild":4,"trainers":2}],"desc":"帕路奇亚起源形态"},{"id":"egg:490","fr":"egg:490","zh":"玛纳霏之蛋 #490","maps":[{"ch":58,"step":2,"p":0.02,"owns":[],"badge":"Maître Sinnoh","at":8.2,"wild":3,"trainers":2},{"ch":59,"step":0,"p":0.02,"owns":[],"badge":"Maître Sinnoh","at":3,"wild":4,"trainers":2},{"ch":65,"step":2,"p":0.02,"owns":[],"badge":"Maître Sinnoh","at":10.7,"wild":3,"trainers":3}],"desc":"孵化玛纳霏"},{"id":"gracidea","fr":"Gracidée","zh":"葛拉西蒂亚花","maps":[{"ch":49,"step":2,"p":0.01,"owns":[492],"badge":"","at":9.4,"wild":3,"trainers":1}],"desc":"谢米→天空形态"},{"id":"light-stone","fr":"Galet Blanc","zh":"光明石","maps":[{"ch":69,"step":4,"p":0.01,"owns":[],"badge":"Maître Unys","at":9.5,"wild":3,"trainers":2}],"desc":"召唤莱希拉姆"},{"id":"dark-stone","fr":"Galet Noir","zh":"黑暗石","maps":[{"ch":69,"step":4,"p":0.01,"owns":[],"badge":"Maître Unys","at":9.5,"wild":3,"trainers":2}],"desc":"召唤捷克罗姆"},{"id":"burn-drive","fr":"Module Pyro","zh":"火焰卡带","maps":[{"ch":69,"step":4,"p":0.01,"owns":[649],"badge":"","at":9.5,"wild":3,"trainers":2}],"desc":"盖诺赛克特火焰形态"},{"id":"chill-drive","fr":"Module Cryo","zh":"冰冻卡带","maps":[{"ch":71,"step":3,"p":0.01,"owns":[649],"badge":"","at":7,"wild":3,"trainers":2}],"desc":"盖诺赛克特冰冻形态"},{"id":"shock-drive","fr":"Module Choc","zh":"闪电卡带","maps":[{"ch":72,"step":3,"p":0.01,"owns":[649],"badge":"","at":4.5,"wild":4,"trainers":2}],"desc":"盖诺赛克特闪电形态"},{"id":"douse-drive","fr":"Module Aqua","zh":"水流卡带","maps":[{"ch":74,"step":0,"p":0.01,"owns":[649],"badge":"","at":2,"wild":3,"trainers":1}],"desc":"盖诺赛克特水流形态"},{"id":"reveal-glass","fr":"Miroir Sacré","zh":"现形镜","maps":[{"ch":83,"step":8,"p":0.01,"owns":[645],"badge":"","at":19.5,"wild":3,"trainers":2}],"desc":"三云神切换形态"},{"id":"egg:636","fr":"egg:636","zh":"燃烧虫之蛋 #636","maps":[{"ch":69,"step":2,"p":0.2,"owns":[],"badge":"Maître Unys","at":7,"wild":4,"trainers":3,"skies":["sun"]}],"desc":"孵化燃烧虫"},{"id":"axew-fang","fr":"Croc brisé","zh":"断牙","needN":10,"doneGift":"axew-nest","desc":"吹寄洞穴集齐10颗引来牙牙","maps":[{"ch":72,"step":5,"p":0.03,"owns":[],"badge":"","at":9.5,"wild":3,"trainers":1}]}],"berries":[{"id":"berry-oran","fr":"Baie Oran","zh":"橙橙果","w":18,"gate":0,"family":"","familyZh":"","mult":0,"buff":false},{"id":"berry-pecha","fr":"Baie Pêcha","zh":"桃桃果","w":8,"gate":3,"family":"","familyZh":"","mult":0,"buff":false},{"id":"berry-sitrus","fr":"Baie Sitrus","zh":"文柚果","w":3,"gate":6,"family":"","familyZh":"","mult":0,"buff":false},{"id":"razz-berry","fr":"Baie Framby","zh":"蔓莓果","w":6,"gate":0,"family":"capture","familyZh":"捕捉","mult":1.25,"buff":true},{"id":"golden-razz-berry","fr":"Baie Framby dorée","zh":"金色蔓莓果","w":2,"gate":3,"family":"capture","familyZh":"捕捉","mult":1.5,"buff":true},{"id":"nanab-berry","fr":"Baie Nanab","zh":"蕉香果","w":2,"gate":6,"family":"rare","familyZh":"稀有","mult":2,"buff":true},{"id":"enigma-berry","fr":"Baie Enigma","zh":"谜芝果","w":2,"gate":6,"family":"dex","familyZh":"图鉴","mult":3,"buff":true},{"id":"pinap-berry","fr":"Baie Nanana","zh":"凰梨果","w":4,"gate":0,"family":"xp","familyZh":"经验","mult":1.25,"buff":true},{"id":"lansat-berry","fr":"Baie Lansat","zh":"兰萨果","w":4,"gate":0,"family":"money","familyZh":"金币","mult":1.25,"buff":true},{"id":"starf-berry","fr":"Baie Frista","zh":"星桃果","w":0.5,"gate":8,"family":"shiny","familyZh":"闪光","mult":2,"buff":true},{"id":"rowap-berry","fr":"Baie Rowap","zh":"莲雾果","w":2,"gate":8,"family":"","familyZh":"","mult":0,"buff":false},{"id":"belue-berry","fr":"Baie Myrte","zh":"靛莓果","w":0,"gate":8,"family":"","familyZh":"","mult":0,"buff":false,"town":1}]};

  /* 第一百一十三批：删掉盖诺赛克特 4 种卡带（火焰 / 冰冻 / 闪电 / 水流）的获取。
   * 这 4 件在面板上原本各占一行（0.7%/趟、前置是拥有盖诺赛克特），
   * 现在整个从稀有道具表里摘掉：面板不再列、旧存档里勾过的也会被
   * item-farmer 的 sanitize() 自动丢掉（它按 DATA.rare(id) 过滤意向表）。
   * 地图 loot 里那 4 条 1% 的掉落记录保留不动 —— 它们是游戏自己的掷骰，
   * 留着算概率才准（不会因为插件不刷就当作不会抢池）。 */
  var DROP_RARE_IDS = { 'burn-drive': 1, 'chill-drive': 1, 'shock-drive': 1, 'douse-drive': 1 };
  DATA.rares = DATA.rares.filter(function (r) {
    return !(r && DROP_RARE_IDS[r.id]);
  });

  var API = DATA;
  API.regionLabel = function (rg) { return DATA.regionZh[rg] || rg; };
  /* 第二十三批：章节 → 地区。切章刷新只允许在本地区里转，选图时要先判断。 */
  API.regionOf = function (ch) {
    var n = Number(ch);
    if (!isFinite(n) || n < 0) return '';
    for (var rg in DATA.ranges) {
      if (!Object.prototype.hasOwnProperty.call(DATA.ranges, rg)) continue;
      var r = DATA.ranges[rg];
      if (n >= r[0] && n <= r[1]) return rg;
    }
    return '';
  };
  /* 某一地区的章节区间 [first, last] */
  API.rangeOf = function (rg) {
    var r = DATA.ranges[rg];
    return r ? [r[0], r[1]] : null;
  };
  API.chapter = function (ch) { return DATA.chapters[ch] || null; };
  API.spot = function (key) {
    for (var i = 0; i < DATA.spots.length; i++) if (DATA.spots[i].key === key) return DATA.spots[i];
    return null;
  };
  API.rare = function (id) {
    for (var i = 0; i < DATA.rares.length; i++) if (DATA.rares[i].id === id) return DATA.rares[i];
    return null;
  };
  API.berry = function (id) {
    for (var i = 0; i < DATA.berries.length; i++) if (DATA.berries[i].id === id) return DATA.berries[i];
    return null;
  };

  /* 第二十七批：道具中文名 = 游戏本体 zh-Hans 语言包里的官方翻译。
   * 之前 itemName() 只认 itemFr 那张法文名表，面板和看板里就会出现
   * 「Éclat ×24」「Bonbon Exp. XL ×12」这种看着像英文的名字；
   * 现在统一走这张表（语言包 items 段 + 其中文对照，共 69 条）。 */
  DATA.itemZh = {
    "poke-ball": "精灵球", "great-ball": "超级球", "ultra-ball": "高级球", "master-ball": "大师球", "rare-candy": "神奇糖果", "fire-stone": "火之石",
    "water-stone": "水之石", "thunder-stone": "雷之石", "leaf-stone": "叶之石", "moon-stone": "月之石", "link-cable": "连接线", "cover-fossil": "甲壳化石", "plume-fossil": "羽毛化石", "mystery-candy": "神奇糖果", "rowap-berry": "莲雾果", "sun-stone": "日之石",
    "soothe-bell": "安抚之铃", "kings-rock": "王者之证", "metal-coat": "金属膜", "dragon-scale": "龙之鳞片", "up-grade": "升级数据", "prism-scale": "美丽鳞片",
    "deep-sea-tooth": "深海之牙", "deep-sea-scale": "深海鳞片", "shed-shell": "美丽空壳", "shiny-stone": "光之石", "dusk-stone": "暗之石", "dawn-stone": "觉醒之石",
    "ice-stone": "冰之石", "oval-stone": "浑圆之石", "reaper-cloth": "灵界之布", "razor-claw": "锐利之爪", "razor-fang": "锐利之牙", "protector": "护具",
    "electirizer": "电力增幅器", "magmarizer": "熔岩增幅器", "event-shard": "碎片", "dome-fossil": "甲壳化石", "helix-fossil": "贝壳化石", "old-amber": "秘密琥珀",
    "silph-scope": "西尔佛检视镜", "root-fossil": "根状化石", "claw-fossil": "爪子化石", "skull-fossil": "头盖化石", "armor-fossil": "盾甲化石", "rotom-oven": "微波炉",
    "rotom-washer": "洗衣机", "rotom-fridge": "冰箱", "rotom-fan": "电风扇", "rotom-mower": "割草机", "point-card": "对战点数", "nature-capsule": "性格胶囊",
    "exp-candy-s": "经验糖果S", "exp-candy-m": "经验糖果M", "exp-candy-xl": "经验糖果XL", "exp-candy-big": "经验糖果特大", "coin": "代币", "gracidea": "葛拉西蒂亚花",
    "auroraticket": "极光船票", "adamant-orb": "金刚宝珠", "lustrous-orb": "白玉宝珠", "griseous-orb": "白金宝珠", "egg:490": "玛纳霏之蛋 #490", "berry-oran": "橙橙果",
    "berry-pecha": "桃桃果", "berry-sitrus": "文柚果", "razz-berry": "蔓莓果", "golden-razz-berry": "金色蔓莓果", "nanab-berry": "蕉香果", "enigma-berry": "谜芝果",
    "pinap-berry": "凰梨果", "lansat-berry": "兰萨果", "starf-berry": "星桃果", "axew-fang": "断牙"
  };

  API.itemName = function (id) {
    var r = API.rare(id), b = API.berry(id);
    if (r) return r.zh;
    if (b) return b.zh;
    return DATA.itemZh[id] || DATA.itemFr[id] || id;
  };
  /* 某个章节的普通池总权重（徽章不够的树果权重按 0 计） */
  API.poolWeight = function (ch) {
    var c = API.chapter(ch), badges = c ? c.badges : 0;
    var sum = DATA.K.money + DATA.K.stone;
    for (var id in DATA.K.itemWeights) {
      if ((DATA.K.gates[id] || 0) <= badges) sum += DATA.K.itemWeights[id];
    }
    return sum;
  };
  /* ---------------- 第四十一批：普通池份额（loot 逐条掷的「没被抢走」概率） ----------------
   * 旧版用 1 - Σp 近似，而且把带 owns 前置的那几条整条跳过 —— 等于假设
   * 「玩家满足前置之后稀有道具就不会再抢池」，实际恰恰相反：前置满足了才轮到它掷，
   * 掷中了照样覆盖普通池（天冠山那两条 1% 的三圣菇宝珠就是这种）。
   * 现在按 bundle 的顺序逐条算 ∏(1-p)：已到手 / 前置不满足 / 徽章不够的那几条不参与。 */
  API.lootMiss = function (spot, opt) {
    var o = opt || {};
    var gift = o.gifted || function () { return false; };
    var okOwn = o.ownsAll || function () { return true; };
    var okBadge = o.hasBadge || function () { return true; };
    var loot = (spot && spot.loot) || [], acc = 1;
    for (var i = 0; i < loot.length; i++) {
      var e = loot[i], eid = (e && e.id) || '';
      if (!eid || gift(eid)) continue;
      var ok = (!e.owns || !e.owns.length || okOwn(e.owns)) &&
        (!e.badge || okBadge(e.badge));
      if (!ok) continue;
      acc *= Math.max(0, 1 - (Number(e.p) || 0));
    }
    return acc;
  };

  /* 道具格给到「这一种 / 这一组」树果的概率（含 70% 出格、loot 抢池）
   * ids 可以传单个 id，也可以传一组（「任意树果」＝全部 10 种）。 */
  API.berryChanceOf = function (spot, ids, opt) {
    var list = Array.isArray(ids) ? ids : (ids ? [ids] : []);
    if (!spot) return 0;
    var total = API.poolWeight(spot.ch);
    if (!total) return 0;
    var w = 0;
    for (var i = 0; i < list.length; i++) {
      var b = API.berry(list[i]);
      if (!b || (b.gate || 0) > spot.badges) continue;     // 徽章不够：权重按 0 计
      w += Number(b.w) || 0;
    }
    if (!(w > 0)) return 0;
    return DATA.K.itemEvent * API.lootMiss(spot, opt) * (w / total);
  };
  API.berryChance = function (spot, id, opt) { return API.berryChanceOf(spot, id, opt); };

  /* 树果的完整期望：单趟概率 / 期望轮数 / 期望点数 / 约几分钟 / 效率
   * 树果走的是共用普通池，同一张图的成本（走到道具格 + 切图）跟稀有道具一样算。 */
  API.berryExpectOf = function (spot, ids, opt) {
    var run = API.berryChanceOf(spot, ids, opt);
    var cost = API.costOf(spot);
    if (!(run > 0)) return { run: 0, cost: cost, runs: 0, nodes: 0, mins: 0, score: 0 };
    var runs = 1 / run;
    var nodes = runs * cost;
    var mins = runs * API.timeOf(spot) / 60000;
    return { run: run, cost: cost, runs: runs, nodes: nodes, mins: mins, score: run / cost };
  };

  /* 每章「最早的那个道具格」—— 引擎进图就是抓这个（scanSaveNodes 的 first）。
   * 一章里常有好几个道具格（最多 5 个），旧的选图把它们当成不同的「地图」，
   * 结果排在后面的那几个永远轮不到，还会把同一章重复列进排行。 */
  var FIRST_SPOT = null;
  API.berrySpots = function () {
    if (FIRST_SPOT) return FIRST_SPOT;
    var byCh = {};
    for (var i = 0; i < DATA.spots.length; i++) {
      var s = DATA.spots[i];
      var cur = byCh[s.ch];
      if (!cur || Number(s.at) < Number(cur.at)) byCh[s.ch] = s;
    }
    var out = [];
    for (var k in byCh) {
      if (Object.prototype.hasOwnProperty.call(byCh, k)) out.push(byCh[k]);
    }
    out.sort(function (a, b) { return a.ch - b.ch; });
    FIRST_SPOT = out;
    return out;
  };
  API.firstSpotOf = function (ch) {
    var arr = API.berrySpots();
    for (var i = 0; i < arr.length; i++) if (arr[i].ch === Number(ch)) return arr[i];
    return null;
  };

  /* 一种（或一组）树果在每张【章】上的获取期望，按效率从高到低 */
  API.berryMaps = function (ids, opt) {
    var list = Array.isArray(ids) ? ids : (ids ? [ids] : []);
    if (!list.length) list = DATA.berries.map(function (b) { return b.id; });
    var spots = API.berrySpots(), out = [];
    for (var i = 0; i < spots.length; i++) {
      var sp = spots[i];
      var e = API.berryExpectOf(sp, list, opt);
      out.push({
        key: sp.key, ch: sp.ch, step: sp.step, spot: sp,
        label: (sp.chapterZh || ('第 ' + (sp.ch + 1) + ' 章')) + ' · ' + (sp.zh || ''),
        rg: sp.rg, at: Number(sp.at) || 0, badges: sp.badges,
        wild: Number(sp.w) || 0, trainers: Number(sp.t) || 0,
        loot: (sp.loot || []).length,
        p: e.run, run: e.run, cost: e.cost, runs: e.runs, nodes: e.nodes,
        mins: e.mins, score: e.score
      });
    }
    out.sort(function (a, b) {
      if (Math.abs(b.score - a.score) > 1e-12) return b.score - a.score;
      return b.run - a.run;
    });
    return out;
  };
  /* 效率分：单位期望步数拿到目标道具的概率，越大越快 */
  API.score = function (spot, p) {
    var steps = Math.max(1, (spot.at || 0) + API.CYCLE_COST);
    return (Number(p) || 0) / steps;
  };

  /* ---------------- 第四十批：单趟掉率 / 获取期望 / 效率 ----------------
   * 「一趟」= 进一次章节、把目标道具格走到并结算，再切走重来。
   *
   * 单趟拿到这只道具的概率 = 0.7（道具格出现，CONFIG.ITEM_EVENT_CHANCE）
   *                          × loot 表里轮到它的概率。
   * loot 表是「顺序逐条掷」的（bundle 里 Object.entries().find）：
   *   · 已经给过的那几条（存档 adv.gifts）直接跳过，不参与、也不抢概率；
   *   · 条件（owns 前置宝可梦 / badge 徽章）不满足的那几条也跳过；
   *   · 从前往后每一条都单独掷一次，**第一条命中的覆盖普通池**，
   *     所以同格排在前面的稀有条目会把后面的机会抢掉（1-p 的折扣）。
   *
   * 一趟的成本 = 道具格在整章时间线里的期望下标 at（要走过多少点）
   *            + CYCLE_COST（进章 / 切走两次点地图的固定开销折算成点数）。
   * 于是：期望轮数 = 1 ÷ 单趟概率；期望点数 = 期望轮数 × 一趟成本；
   *       效率 = 单趟概率 ÷ 一趟成本（越大越值得去）；
   *       期望分钟 = 期望轮数 ×（切图固定 2.2 秒 + at × 每点耗时）。
   * 注：道具格 30% 不出现的那一趟不用走路（引擎读到没这个格就立刻切走），
   *     但切图开销照样付 —— 这一项已经在期望轮数里算进去了。 */
  API.CYCLE_COST = 2.5;
  API.SPEED_MAX = 4;
  /* 第四十一批：切一次图（开地图 → 点章节 → 点前往 → 关详情 → 回冒险页）的固定
   * 时间开销。旧版只把 stepMs 折算成分钟，等于假设切图不要时间，于是「期望 143 轮」
   * 会显示成「约 2 分钟」—— 实际光点地图就不止。现在按实测 2.2 秒一趟算。 */
  API.CYCLE_MS = 2200;
  /* 一趟要花多少毫秒：切图固定开销 + 走过的点数 × 每点耗时（×4 满速） */
  API.timeOf = function (spot) {
    var at = Math.max(0, Number((spot && spot.at) || 0));
    var per = (Number(DATA.K.stepMs) || 650) / API.SPEED_MAX;
    return API.CYCLE_MS + at * per;
  };

  /* loot 表里轮到 id 的概率（不含 0.7 出格概率） */
  API.lootShare = function (spot, id, opt) {
    var o = opt || {};
    var gift = o.gifted || function () { return false; };
    var okOwn = o.ownsAll || function () { return true; };
    var okBadge = o.hasBadge || function () { return true; };
    var loot = (spot && spot.loot) || [];
    var acc = 1;
    for (var i = 0; i < loot.length; i++) {
      var e = loot[i], eid = (e && e.id) || '';
      if (!eid) continue;
      var mine = eid === id;
      if (!mine && gift(eid)) continue;                  // 已到手的那条不再掷，不占概率
      var ok = (!e.owns || !e.owns.length || okOwn(e.owns)) &&
        (!e.badge || okBadge(e.badge));
      if (!ok) { if (mine) return 0; continue; }         // 前置不满足：这条根本不会掉
      var p = Number(e.p) || 0;
      if (mine) return acc * p;
      acc *= Math.max(0, 1 - p);                          // 前面那条抢掉的机会
    }
    return 0;
  };

  API.runChance = function (spot, id, opt) {
    return (Number(DATA.K.itemEvent) || 0) * API.lootShare(spot, id, opt);
  };

  /* 走一趟的期望成本（点数，含切图开销） */
  API.costOf = function (spot) {
    return Math.max(1, (Number((spot && spot.at) || 0)) + API.CYCLE_COST);
  };

  /* 一次到手的完整期望：单趟概率 / 期望轮数 / 期望点数 / 约几分钟（×4 满速 + 切图开销） */
  API.expect = function (spot, id, opt) {
    var run = API.runChance(spot, id, opt);
    var cost = API.costOf(spot);
    if (!(run > 0)) return { run: 0, cost: cost, runs: 0, nodes: 0, mins: 0, score: 0 };
    var runs = 1 / run;
    var nodes = runs * cost;
    var mins = runs * API.timeOf(spot) / 60000;
    return { run: run, cost: cost, runs: runs, nodes: nodes, mins: mins, score: run / cost };
  };

  /* 一个道具的全部掉落图，按期望效率从高到低（第一名就是「只去这张」）
   * v1.108：灵魂这类「整趟结算」的目标改用「每颗几分钟」排序，和引擎的
   * candidatesOf 同一口径 —— 否则面板会写着去 A 图、引擎实际去了 B 图。 */
  API.rankMaps = function (id, opt) {
    var r = API.rare(id);
    if (!r) return [];
    var out = [];
    for (var i = 0; i < r.maps.length; i++) {
      var m = r.maps[i], sp = API.spot(m.ch + ':' + m.step);
      var e = sp ? API.expect(sp, id, opt) : { run: 0, nodes: 0, mins: 0, score: 0 };
      var score = e.score;
      if (r.wild && e.mins > 0) score = 1 / e.mins;   // 每颗要几分钟：越大越快
      out.push({
        ch: m.ch, step: m.step, p: Number(m.p) || 0, tide: API.tideOf(m),
        spot: sp, run: e.run, cost: e.cost, runs: e.runs, nodes: e.nodes,
        mins: e.mins, score: score
      });
    }
    out.sort(function (a, b) {
      if (Math.abs(b.score - a.score) > 1e-12) return b.score - a.score;
      return (b.run - a.run);
    });
    return out;
  };

  /* ---------------- 第二十六批：潮汐门禁 ----------------
   * 对照线上 bundle（app.5a63acc466.js）：STORY.TIDE_MS = 3 小时，
   *   lowTide(t) = Math.floor(t / 3h) % 2 === 0
   * 即有「潮汐」的路线（第二十批那颗冰之间 Salle de glace 就是 tide:"low"）
   * 在涨潮时不参与本章的步骤列表，硬闯也进不去 ——
   * 美丽鳞片正好只掉在这张图，所以刷它必须先等退潮。 */
  API.TIDE_MS = 3 * 3600 * 1000;
  API.tideOf = function (m) {
    var k = (m && m.tide) || '';
    return k === 'low' ? 'low' : '';
  };
  API.lowTide = function (at) {
    var t = Number(at);
    if (!isFinite(t) || t <= 0) t = Date.now();
    return Math.floor(t / API.TIDE_MS) % 2 === 0;
  };
  /* 下一次退潮开始的时刻（现在就是退潮则返回现在） */
  API.nextLowTide = function (at) {
    var t = Number(at);
    if (!isFinite(t) || t <= 0) t = Date.now();
    if (API.lowTide(t)) return t;
    var mod = t % API.TIDE_MS;
    return t + (API.TIDE_MS - mod);
  };
  API.tideOk = function (m, at) {
    var k = API.tideOf(m);
    if (!k) return true;
    return k === 'low' ? API.lowTide(at) : true;
  };
  API.tideLabel = function (m) {
    var k = API.tideOf(m);
    return k === 'low' ? '需退潮（低潮）' : '';
  };

  /* ---------------- v1.54：天空（天气）门禁 ----------------
   * 对照线上 bundle（app.b653f23d4a.js）：带 skies:[...] 的 loot 条目，
   * 游戏判定是 !(mt.skies && !mt.skies.includes(a.WEATHER?.current(章)))
   * —— 天空不在名单里时这条 loot 根本不参与掷骰。燃烧虫之蛋（egg:636）
   * 就只有「大晴天」才从沙漠的沙里冒出来（该章气候 sand:5 / sun:1）。
   * 期望值照常按「大晴天已经开刷」算；现在是不是晴天由 skyOk() 门禁把关。
   * v1.159：天气一律本地确定性计算（PCG_WX / PCG_WXFULL），零请求。 */
  var WX = (typeof window !== 'undefined' && window.PCG_WX) || null;
  /* v1.159：天气按需计算器（weather-full.js）——本地确定性算法，随时可算。
   * weather-full.js 在本文件之后加载，所以用惰性 getter，不能加载期就缓存。 */
  function WXF() { return (typeof window !== 'undefined' && window.PCG_WXFULL) || null; }
  var SKY_ZH = { rain:'雨', storm:'雷暴', sun:'大晴天', sand:'沙暴', snow:'下雪',
    ash:'火山灰', fog:'起雾', blizzard:'暴风雪', breeze:'微风', gale:'狂风' };
  API.skiesOf = function (m) {
    return (m && m.skies && m.skies.length) ? m.skies.slice() : null;
  };
  /* 某章当前的天空 key。v1.159：本地确定性计算（weather-full.js 按需现算），
   * 计算器没就绪再退回 PCG_WX 直算；两者都拿不到返回 undefined，门禁一律放行别硬拦。
   * 返回 null = 已算出「此刻没有特殊天气」（skyOk 据此判不满足）。 */
  API.skyOf = function (ch, at) {
    var WF = WXF();
    if (WF && typeof WF.chapter === 'function') {
      try {
        var c = WF.chapter(ch);
        if (c && c.known) return (c.wxs && c.wxs[0]) || null;
      } catch (e0) { /* 退回直算 */ }
    }
    if (!WX || typeof WX.at !== 'function') return undefined;
    try { return WX.at(ch, WX.slotOf(at == null ? WX.now() : at), WX.slotOf(at == null ? WX.now() : at)); }
    catch (e) { return undefined; }
  };
  API.skyZh = function (k) {
    return k == null ? '常规天气（无特殊天气）' : (WX && WX.zh ? WX.zh(k) : (SKY_ZH[k] || k));
  };
  /* 地图的天空门禁：没写 skies → 恒通过；读不到天气 → 放行（不硬拦） */
  API.skyOk = function (m, at) {
    var k = API.skiesOf(m);
    if (!k) return true;
    if (!WX || typeof WX.at !== 'function') return true;
    var cur = API.skyOf(m.ch, at);
    if (cur == null || cur === undefined) return cur === null ? false : true;
    return k.indexOf(cur) >= 0;
  };
  /* 下一次「大晴天」开始的时刻（现在已是则返回现在；预报不到返回 0）。
   * v1.159：用按需计算器（weather-full.js）的 changes，本地确定性算法。 */
  API.nextSky = function (ch, want, at) {
    var WF = WXF();
    if (WF && typeof WF.chapter === 'function') {
      try {
        var c = WF.chapter(ch);
        if (c && c.known && c.changes && c.changes.length) {
          for (var j = 0; j < c.changes.length; j++) {
            if (c.changes[j].key === want) return Number(c.changes[j].at) || 0;
          }
        }
      } catch (e0) { /* 退回直算 */ }
    }
    if (!WX || typeof WX.changes !== 'function') return 0;
    var list;
    try { list = WX.changes(ch, 8, at, 240) || []; } catch (e) { return 0; }
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === want) return list[i].at;
    }
    return 0;
  };
  API.skyLabel = function (m) {
    var k = API.skiesOf(m);
    if (!k) return '';
    var zh = [];
    for (var i = 0; i < k.length; i++) zh.push(API.skyZh(k[i]));
    return '需' + zh.join(' / ');
  };

  /* ---------------- v1.55：城镇事件（靛莓果唯一来源） ----------------
   * 对照线上 bundle（app.b653f23d4a.js / BUILD 6cf929f8d2）的 CONFIG.TOWN_EVENT：
   *   chance:1，weights {item:70, money:20, rare:10}，
   *   itemWeights 总份数 = 38(expCandy)+5(stone)+13+5+2+4+3+3+3+3+3+1+3+1 = 87，
   *   其中 belue-berry 权重 1 —— 每个城镇节点一次事件里
   *   P(靛莓果) = 70% × 1/87 ≈ 0.805%。
   * 门禁 it()：本地区徽章数 < BERRY_BADGES[belue]=8 → 权重 0（合众要双龙道馆之后），
   * 另有 rowap 要游走神兽解锁、belue 要合众实装 —— 后两条对满进度玩家恒通过。
   * 触发：章节重建节点（进章 / 重新挑战）时，名字在 STORY.TOWNS 名单里的
   * heal 步骤逐个滚事件；同一城镇名一章只滚一次。事件触发有冷却：
   *   townAny（真实时间 2 分钟）+ townAt（游戏时间 10 分钟），存档写 adv.townAny / adv.townAt。
   * 2026-11-19 按章节源数据逐章核对：徽章 ≥8 的合众章节里带 TOWNS 城镇的
   * 只有巨人洞窟一章 —— 双龙市(Janusia) / 涟漪镇(Vaguelone) / 笼目镇(Entrelasque)
   * 三个城镇节点，所以刷靛莓果只有这一张图可选。
   * at 为时间线期望下标的近似值（heal 步 w=t=0，按 +2 计、后续步按野怪/训练家
   * 折算），只影响显示成本；真实节奏由 2 分钟冷却主导。 */
  API.TOWN = {
    P_ITEM: 0.7,                 // weights.item / (item+money+rare) = 70/100
    ITEM_TOTAL: 87,              // TOWN_EVENT.itemWeights 总份数
    BELUE_W: 1,                  // belue-berry 的权重
    COOLDOWN_MS: 2 * 60 * 1000,  // townAny 冷却（真实时间）
    CHAPTERS: [
      { ch: 83, towns: [
        { step: 0, fr: 'Janusia',     zh: '双龙市', at: 2 },
        { step: 6, fr: 'Vaguelone',   zh: '涟漪镇', at: 24.4 },
        { step: 9, fr: 'Entrelasque', zh: '笼目镇', at: 35.4 }
      ] }
    ]
  };
  /* 靛莓果的「掉落图」：一张城镇章 = 一行伪地图。引擎走到最后一个城镇节点
   * （扫描按节点名匹配 spot.fr），路上把本章全部城镇事件收掉，背包差值自动记账。 */
  API.townBerryRows = function () {
    var rows = [];
    var list = API.TOWN.CHAPTERS;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var n = t.towns.length;
      if (!(n > 0)) continue;
      var pOne = API.TOWN.P_ITEM * (API.TOWN.BELUE_W / API.TOWN.ITEM_TOTAL);  // ≈0.805%
      var run = 1 - Math.pow(1 - pOne, n);                                    // 整章一轮命中概率
      var last = t.towns[n - 1];
      var ch = API.chapter(t.ch);
      var spot = {
        key: 'town:' + t.ch + ':' + last.step,
        ch: t.ch, step: last.step,
        fr: last.fr, zh: last.zh, displayZh: '城镇事件 ×' + n,
        rg: (ch && ch.rg) || 'unova',
        badges: (ch && ch.badges) || 0, home: 0,
        w: 0, t: 0, before: last.at, at: last.at,
        candy: '', loot: [],
        chapterZh: (ch && ch.zh) || '', chapterFr: (ch && ch.fr) || ''
      };
      var cost = Math.max(1, last.at + API.CYCLE_COST);
      var runs = run > 0 ? 1 / run : 0;
      /* 冷却主导节奏：一轮至少 2 分钟真实时间（走路再快也得等 townAny 冷却） */
      var cycleMs = Math.max(API.timeOf(spot), API.TOWN.COOLDOWN_MS);
      rows.push({
        key: spot.key, ch: t.ch, step: last.step,
        spot: spot, label: ((ch && ch.zh) || ('第 ' + (t.ch + 1) + ' 章')) + ' · 城镇事件 ×' + n,
        rg: spot.rg, at: last.at, badges: spot.badges,
        wild: 0, trainers: 0, loot: 0, p: run,
        run: run, runs: runs,
        nodes: runs * cost, cost: cost,
        mins: runs * cycleMs / 60000,
        score: run / cost
      });
    }
    return rows;
  };

  /* ================= v1.108：收集灵魂（花岩怪的 108 魂） =================
   * 游戏机制（线上 bundle 的 CONFIG.SOULS + 战斗结算分支，逐条对照）：
   *   打赢一场野生战斗，同时满足下面全部条件才掷 10% 掉 1 颗 soul：
   *     · m.kind === 'wild'（野生）
   *     · !zone（不是传说区那类限定战）
   *     · 还没拿到花岩怪（!gifts.spiritomb）
   *     · 这只野怪带 ghost 属性  ← 所以「效率」= 这张图一趟能碰到几只幽灵系
   *     · 所在地区是神奥
   *     · 背包灵魂 < 108
   *     · 18 只神奥幽灵系都已在图鉴里抓过（Xe.caught.every(dex)）
   *   掉率 CONFIG.SOULS.rate = 0.1
   *
   * 下表是离线按 dex-data 的出现权重算出来的：每章取「幽灵期望 ÷ 走路成本」
   * 最好的那一步，p = 跑这一趟「至少掉 1 颗」的概率（1 − 0.9^期望只数），
   * ghosts = 这趟路上的幽灵系野怪期望只数。
   * 引擎走到第 step 步就打完了路上的野怪，收工切图重开 —— 灵魂不是道具格掉落，
   * 所以这一项走 farm-engine 里的「按步骤等」分支，不去找 loot 格。 */
  API.SOUL = {
    item: 'soul',
    need: 108,
    rate: 0.1,
    region: 'sinnoh',
    type: 'ghost',
    once: 'spiritomb',
    mon: 479,
    monZh: '洛托姆',
    /* 灵魂之塔那颗「收集108个灵魂」步里写死的 18 只（游戏数据原文） */
    ghosts: [92, 93, 94, 200, 429, 302, 353, 354, 355, 356, 477, 292, 425, 426, 478, 479],
    MAPS: [
      { ch: 49, step: 8, p: 0.39454, at: 34, ghosts: 4.762, label: '森之洋馆' },
      { ch: 65, step: 2, p: 0.08383, at: 10.7, ghosts: 0.831, label: '226号水路' },
      { ch: 51, step: 0, p: 0.07872, at: 3, ghosts: 0.778, label: '209号道路' },
      { ch: 53, step: 0, p: 0.06532, at: 3, ghosts: 0.641, label: '210号道路（北）' },
      { ch: 55, step: 5, p: 0.0143, at: 25.6, ghosts: 0.137, label: '睿智湖畔' },
      { ch: 57, step: 5, p: 0.00253, at: 17.6, ghosts: 0.024, label: '送行之泉' }
    ]
  };
  DATA.itemZh.soul = '灵魂';
  if (!API.rares.some(function (r) { return r.id === 'soul'; })) {
    API.rares.push({
      id: 'soul', fr: 'Âme', zh: '灵魂',
      needN: 108, doneGift: 'spiritomb', wild: true,
      desc: '神奥幽灵系野怪 10% 掉一颗，集满 108 颗在灵魂之塔引出花岩怪（需洛托姆）',
      /* 面板小字那一行只放得下两行：完整说明放 title，小字用这句短的 */
      descShort: '幽灵系野怪 10% 掉 1 颗',
      maps: API.SOUL.MAPS.map(function (m) {
        return {
          ch: m.ch, step: m.step, p: m.p,
          owns: [], badge: '', at: m.at, wild: 0, trainers: 0
        };
      })
    });
  }
  /* 灵魂不是道具格掉落：整趟概率直接读表，不套 itemEvent × lootShare 那套 */
  (function () {
    var baseRunChance = API.runChance;
    API.runChance = function (spot, id, opt) {
      var r = id ? API.rare(id) : null;
      if (r && r.wild) {
        if (!spot) return 0;
        for (var i = 0; i < r.maps.length; i++) {
          if (r.maps[i].ch === spot.ch && r.maps[i].step === spot.step) {
            return Number(r.maps[i].p) || 0;
          }
        }
        return 0;
      }
      return baseRunChance(spot, id, opt);
    };
    /* 灵魂这类「按整趟算」的目标，用「每颗灵魂要几分钟」排序更准
     * （切图有 2.2 秒固定开销，浅图的 score 会被高估）。 */
    API.soulCost = function (m) {
      var sp = API.spot(m.ch + ':' + m.step);
      if (!sp) return 0;
      return (Number(m.p) || 0) / Math.max(1, Number(sp.at) || 0);
    };
  })();
  root.PCG_ITEM_DATA = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : this);
