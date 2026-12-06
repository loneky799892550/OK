/* v1.19.0 popup forecasts and per-expedition recall controls. */
(function (root) {
  'use strict';
  var doc = root.document, last = null, lastUg = null, initialized = false, ready = false;
  var options = {tier:0, count:24, filter:'important', bay:'all'}, KEY = 'pcgUnderForecastUiV1';
  var geodeSig = '', runSig = '';
  var transport=null, refreshState=null, drafts=new Map(), notices=new Map(), busy=new Set();
  /* v1.171：勾选框从「闪光化石召回」重做为「闪光暂停领取」——独立常驻开关，对所有槽位生效。
   * 化石闪光由账号序号 k（fixedRoll('fossil', k)）定死后，召回停在几层已经不影响闪光；
   * 真正需要玩家把关的是「领取」这一下：领取才会真正结算化石（fossilN++），把接下来的 k 消耗掉。
   * 勾选后：待领取探险接下来要结算的化石里，只要有会落在闪光 k 上的（不限哪个地区），
   * 游戏页的自动领取就暂停，并提示玩家手动处理。开关状态持久化到 chrome.storage.local
   * （键名沿用旧召回开关 pcgRecallEnabledV1，已纳入配置备份），不依赖地下通道自动派遣功能是否启动。 */
  var RECALL_FLAG='pcgRecallEnabledV1';
  var recallState={notice:'',tone:''};
  var recallEnabled=false;
  /* v1.129：这个勾选以前**只**存弹窗自己的 localStorage —— 而「配置备份」导出的是
   * chrome.storage.local（BACKUP_KEYS 里明明写着 pcgRecallEnabledV1，却从来没读到这里），
   * 所以「导出配置 → 换设备 / 重装 → 导入」之后它永远是关的；清一次浏览数据也一样。
   * 玩家看到的就是「闪光化石召回的按钮总是自己关掉」。
   * 现在主存 chrome.storage.local（纳入配置备份），localStorage 只留作两件事：
   * 老版本升级时的一次性迁移来源 + 存储不可用时的兜底。 */
  function recallStore(){
    try{return (root.chrome && root.chrome.storage && root.chrome.storage.local) || null;}
    catch(e){return null;}
  }
  function readRecallLs(){
    try{return root.localStorage.getItem(RECALL_FLAG)==='1';}catch(e){return false;}
  }
  function writeRecallLs(v){
    try{root.localStorage.setItem(RECALL_FLAG,v?'1':'0');}catch(e){/* ignore */}
  }
  function loadRecallFlag(done){
    var store=recallStore();
    if(!store){recallEnabled=readRecallLs();if(done)done();return;}
    try{
      store.get(RECALL_FLAG,function(o){
        void (root.chrome.runtime && root.chrome.runtime.lastError);
        var v=o && o[RECALL_FLAG];
        if(v===true || v===false){ recallEnabled=v; }
        else {
          /* 没有这个键：老版本只存在 localStorage，搬过来一次 */
          recallEnabled=readRecallLs();
          if(recallEnabled) saveRecallFlag(true);
        }
        if(done)done();
      });
    }catch(e){ recallEnabled=readRecallLs(); if(done)done(); }
  }
  function saveRecallFlag(v){
    recallEnabled=!!v;
    writeRecallLs(recallEnabled);
    var store=recallStore();
    if(!store) return;
    try{
      var o={}; o[RECALL_FLAG]=recallEnabled;
      store.set(o,function(){ void (root.chrome.runtime && root.chrome.runtime.lastError); });
    }catch(e){/* ignore */}
  }
  var TIER = ['普通','较少见','稀有','传说'];
  /* v1.40：晶洞/宝石图标取自游戏 assets（经 game-ui.js）。GUI 在 game-ui.js 里
   * 先于本文件加载；拿不到时安全降级为无图标，绝不影响预测功能。 */
  var GUI = root.PCG_GAME_UI || null;
  function geodeImg(tier, size) {
    if (!GUI || typeof GUI.geodeIcon !== 'function') return '';
    return '<img class="gf-ico" src="' + GUI.geodeIcon(tier) + '" alt=""' +
      (size ? ' style="width:' + size + 'px;height:' + size + 'px"' : '') + '>';
  }
  function gemImg(type, size) {
    if (!GUI || typeof GUI.gemIcon !== 'function') return '';
    return '<img class="gf-gem-ico" src="' + GUI.gemIcon(type) + '" alt=""' +
      (size ? ' style="width:' + size + 'px;height:' + size + 'px"' : '') + '>';
  }
  /* v1.26：「查看掉落」筛选合并进逐层奖励区，选项集中在这里，逐层奖励详情内渲染 */
  var DROP_FILTERS = [['important','有道具、晶洞等的楼层'],['all','所有楼层的掉落'],
    ['geode','含晶洞的楼层'],['fossil','含化石的楼层'],['plate','含石板的楼层'],['item','含道具的楼层']];
  var TYPES = {normal:'一般',fire:'火',water:'水',electric:'电',grass:'草',ice:'冰',
    fighting:'格斗',poison:'毒',ground:'地面',flying:'飞行',psychic:'超能力',bug:'虫',
    rock:'岩石',ghost:'幽灵',dragon:'龙',dark:'恶',steel:'钢',fairy:'妖精'};
  var THEMES = {flooded:'水淹',volcanic:'火山',crystal:'结晶',dark:'幽暗',ancient:'远古',galleries:'坑道'};
  function q(id) { return doc.getElementById(id); }
  function text(id, value) { var el=q(id); if (el) el.textContent=value; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function mon(id) {
    var d=root.PCG_DEX_DATA;
    return d && d.name ? d.name(id) : '#' + id;
  }
  function item(id) {
    var d=root.PCG_ITEM_DATA;
    return d && d.itemName ? d.itemName(id) : id;
  }
  function fmt(n) { return Number(n || 0).toLocaleString('zh-CN'); }
  function duration(ms) {
    var sec=Math.max(0,Math.ceil(ms/1000)), h=Math.floor(sec/3600), m=Math.floor(sec%3600/60);
    return h ? h+'时'+m+'分' : m ? m+'分'+sec%60+'秒' : sec+'秒';
  }
  function time(at) {
    if (!isFinite(at)) return '时间未知';
    return new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  }
  function lootName(e) {
    if (e.k==='money') return '金币 '+fmt(e.n);
    if (e.k==='shards') return '碎片 ×'+fmt(e.n);
    if (e.k==='item') return item(e.id)+' ×1';
    if (e.k==='geode') return TIER[e.t]+'晶洞 ×1';
    if (e.k==='plate') return (TYPES[e.type] || e.type)+'石板（领取时核定）';
    if (e.k==='fossil') return mon(e.id)+' Lv.'+e.lv+'（闪光见结算层预测）';
    return '未知奖励';
  }
  /* v1.130：掉落只在 lootItems() 这一处摊平——纯文本摘要 summary() 和
   * 物品小卡 chipsHtml() 用的是同一份清单，不会出现两套口径对不上。 */
  function lootItems(sum) {
    var out=[];
    if (!sum) return out;
    if (sum.money) out.push({k:'money', n:'金币', v:fmt(sum.money)});
    if (sum.shards) out.push({k:'shards', n:'碎片', v:'×'+fmt(sum.shards)});
    Object.keys(sum.items || {}).forEach(function(id){out.push({k:'item', n:item(id), v:'×'+sum.items[id]});});
    (sum.geodes || []).forEach(function(n,i){if(n) out.push({k:'geode', n:TIER[i]+'晶洞', v:'×'+n});});
    (sum.plates || []).forEach(function(type){out.push({k:'plate', n:(TYPES[type] || type)+'石板', v:'待核定'});});
    var fossils={};
    (sum.fossils || []).forEach(function(f){fossils[f.id]=(fossils[f.id] || 0)+1;});
    Object.keys(fossils).forEach(function(id){out.push({k:'fossil', n:mon(id)+'化石', v:'×'+fossils[id]});});
    return out;
  }
  function summary(sum) {
    var list=lootItems(sum).map(function(it){return it.n+(it.v==='待核定'?'':' '+it.v);});
    if (sum && sum.converted) list.push('含重复石板转晶洞 '+sum.converted+' 个');
    return list.length ? list.join('、') : '暂无奖励';
  }
  function chipsHtml(sum, emptyText) {
    var list=lootItems(sum);
    if (!list.length) return '<p class="uf-none">'+esc(emptyText || '暂无奖励')+'</p>';
    var html='<ul class="uf-chips">'+list.map(function(it){
      return '<li class="uf-chip" data-k="'+it.k+'"><span>'+esc(it.n)+'</span><b>'+esc(it.v)+'</b></li>';
    }).join('')+'</ul>';
    if (sum && sum.converted) html+='<p class="uf-none">含重复石板转晶洞 '+sum.converted+' 个</p>';
    return html;
  }
  /* 只到分钟的时间：11/25 07:10 —— 秒在预览里没有意义，还会把一行撑宽 */
  function dt(at) {
    if (!isFinite(at)) return '时间未知';
    var d=new Date(at), pad=function(n){return (n<10?'0':'')+n;};
    return pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes());
  }
  /* 只要钟点：20:38（进度条右侧的回来时间用） */
  function clockOf(at) {
    if (!isFinite(at)) return '';
    var d=new Date(at), pad=function(n){return (n<10?'0':'')+n;};
    return pad(d.getHours())+':'+pad(d.getMinutes());
  }
  function reset(reason) {
    geodeSig=runSig=''; last=null; lastUg=null;
    /* v1.163：探险预览已经并进地下通道栏，brief-expedition / uf-status 两个节点不存在了 */
    text('brief-geodes','等待读档');
    text('gf-status',reason);
    text('gf-meta','—'); text('gf-next','—'); text('gf-pool','');
    var a=q('gf-rows'), b=q('uf-runs');
    if(a) a.innerHTML='<li class="empty">'+esc(reason)+'</li>';
    if(b) b.innerHTML='<li class="uf-empty">'+esc(reason)+'</li>';
    var rs=q('uf-recall'), rn=q('uf-recall-note'), rl=q('uf-recall-list');
    /* v1.31：勾选是独立常驻开关，读档 / 无数据时也不清空玩家的勾选状态 */
    if(rs){rs.checked=recallEnabled;rs.disabled=false;try{rs.indeterminate=false;}catch(e){}}
    if(rn){rn.textContent=recallEnabled?'开启中：当前没有待领取的化石；探险完成后会先检查再领取':'';rn.setAttribute('data-tone','');}
    if(rl)rl.innerHTML='';
    recallState={notice:'',tone:'',at:0};
  }
  function versionNote(s) {
    /* v1.26：这段「游戏已更新 / 按旧规则 / 本机时钟估算」的免责说明按用户要求整段删除，
     * 不再占用探险预览与晶洞面板的抬头。保留函数占位，调用处照旧传参即可。 */
    return '';
  }
  function renderGeodes(s) {
    var data=s.geodes;
    if (!data || !data.ready) {
      text('gf-status',data && data.why || '晶洞预测不可用');
      text('brief-geodes','等待数据'); text('gf-meta','—'); text('gf-next','—'); text('gf-pool','');
      q('gf-rows').innerHTML='<li class="empty">'+esc(data && data.why || '尚未读到训练师标识')+'</li>';
      geodeSig=''; return;
    }
    var chosen=data.tiers[options.tier], count=options.count;
    var sig=JSON.stringify([data,options.tier,count,s.versionStatus]);
    text('gf-status',versionNote(s));
    text('brief-geodes',TIER[options.tier]+' · 库存 '+fmt(chosen.inventory));
    if(sig===geodeSig) return;
    geodeSig=sig;
    text('gf-meta','已开 '+fmt(chosen.opened)+' 个 · 以下从下一次开始');
    var rows=(chosen.rows || []).slice(0,count), upgrade=rows.find(function(r){return r.to>r.from;});
    text('gf-next',!chosen.ready ? '当前档位无法预测' : options.tier===3 ? '传说档已到顶' : upgrade ?
      '未来第 '+upgrade.offset+' 次升档 → '+TIER[upgrade.to] : '未来 '+count+' 次未出现升档');
    text('gf-pool','当前各档宝石池：'+data.pools.map(function(p,i){return TIER[i]+' '+p.length+' 种';}).join(' / '));
    q('gf-rows').innerHTML=rows.length ? rows.map(function(r){
      var gemType=String(r.key||'').split(':')[0];
      return '<li class="uf-geode-row'+(r.to>r.from?' uf-hit':'')+(!r.inStock?' uf-unstocked':'')+'">'+
        '<span class="uf-order">第 '+r.offset+' 次<small>k='+r.index+'</small></span>'+
        '<span class="uf-main">'+gemImg(gemType,18)+'<b>'+esc(r.name)+'</b><small>'+esc(r.to>r.from ? TIER[r.from]+' → '+TIER[r.to] : '不升档')+
        (r.poolTier!==r.to?' · 宝石池为空，回退至'+TIER[r.poolTier]:'')+'</small></span>'+
        '<span class="uf-badges">'+(r.isNew?'<i class="uf-badge">首次新增</i>':'')+
        '<i class="uf-badge'+(r.inStock?' uf-owned':'')+'">'+(r.inStock?'库存内':'需补充')+'</i></span></li>';
    }).join('') : '<li class="empty">'+esc(chosen.why || '当前宝石池为空')+'</li>';
  }
  function keepRow(row) {
    if(options.filter==='all') return true;
    return row.loot.some(function(e){return options.filter==='important' ?
      e.k!=='money' && e.k!=='shards' : e.k===options.filter;});
  }
  function milestoneText(ms) {
    return (ms || []).map(function(m){return m.floor+'层：'+(m.geode!=null?TIER[m.geode]+'晶洞':m.frame?'外观奖励':'里程碑');}).join('、');
  }
  function runKey(run) {return run.id+'@'+run.start;}
  /* v1.167：可召回闪光层按「还没过、且在本趟可完成范围内」筛一遍。
   * 同一槽位命中多层时只取最靠后的那一层——玩家要的是「多跑层数、最后一层再回」，
   * 早召回等于白跑中间楼层，所以下面所有取层都走这里，别再出现「第一个命中层」。 */
  function usableHits(run) {
    var hits=(run.fossilForecast && run.fossilForecast.ready && run.fossilForecast.hits) || [];
    return hits.filter(function(h){
      return h.floor>=run.current && h.floor>=run.from && h.floor<=run.finalFloor;
    });
  }
  function bestHit(run) {
    var usable=usableHits(run);
    return usable.length ? usable[usable.length-1] : null;
  }
  function nextHit(run) { return bestHit(run); }
  /* v1.171：闪光暂停领取的判定。
   * 领取顺序决定哪份化石占用哪个 k，所以不能按「某一趟的第几块」来判断，要按总量聚合：
   * 待领取（已完成、未召回）探险接下来要结算 N 块化石，无论先领哪一趟，
   * 消耗的都是 [base, base+N) 这一段 k —— outlook 清单里只要有一条落在这段里就暂停。
   * 与 content.js 的 fossilPauseGate() 是同一套规则，两边各算一遍（面板供显示、游戏页供拦截）。 */
  function scopeTxt(hit) {
    if (!hit) return '';
    return hit.all ? '任意地区' : '限图鉴齐地区';
  }
  function pauseInfo(s) {
    var runs=(s.expeditions || []).filter(function(r){
      return r && r.ready && r.done && !r.recalled;
    });
    var fossils=0, slots=[];
    runs.forEach(function(r){
      var f=r.fossilForecast;
      var n=f && f.ready && f.items ? f.items.length : 0;
      if(n){
        fossils+=n;
        slots.push({bay:Number(r.bay), n:n,
          first:f.items[0] && f.items[0].seq!=null ? f.items[0].seq : null,
          names:f.items.map(function(it){return mon(it.id);}).join('/')});
      }
    });
    var o=s.outlook, hit=null;
    if(o && o.ready && fossils){
      for(var i=0;i<o.list.length;i++){
        if(o.list[i].seq - o.base < fossils){hit=o.list[i];break;}
      }
    }
    return {pause:!!hit, hit:hit, fossils:fossils, slots:slots, outlookReady:!!(o && o.ready)};
  }
  /* v1.31：勾选框是独立常驻开关——回显持久化状态，不受预览读档 / 地下派遣开关影响。
   * v1.171：无可暂停目标时说明「没拦东西」的原因；有目标命中闪光 k 时逐条列出
   * 待领取的槽位，让玩家自己决定领取顺序（先领的先占用 k）。 */
  function renderRecall(s) {
    var cb=q('uf-recall'), note=q('uf-recall-note'), list=q('uf-recall-list');
    if(!cb) return;
    var info=pauseInfo(s);
    try{cb.checked=recallEnabled;cb.indeterminate=false;}catch(e){cb.checked=recallEnabled;}
    if(note){
      var txt=recallState.notice;
      if(!txt){
        if(!recallEnabled) txt='关闭中：待领取的化石里只要有会闪光的（按账号序号 k 判定，不限哪个地区），就暂停自动领取并提醒你手动处理';
        else if(info.pause) txt='已拦住：待领取的 '+info.fossils+' 块化石里有 k='+(info.hit?info.hit.seq:'—')+
          ' 会闪光（'+scopeTxt(info.hit)+'），自动领取已暂停；先领的探险先占用 k，想好了自己去游戏里领';
        else if(info.fossils) txt='开启中：待领取的 '+info.fossils+' 块化石都不会落在会闪光的 k 上，照常领取';
        else txt='开启中：当前没有待领取的化石；探险完成后会先检查再领取';
      }
      if(note.textContent!==txt) note.textContent=txt;
      note.setAttribute('data-tone', info.pause && recallEnabled ? 'warn' : (recallState.tone || ''));
    }
    if(list){
      var html='';
      if(info.pause && info.slots.length){
        html=info.slots.map(function(sl){
          return '<li>槽位 '+(sl.bay+1)+' · '+sl.n+' 块化石待领取'+
            (sl.first!=null?' · 首块 k='+sl.first:'')+(sl.names?' · '+esc(sl.names):'')+'（先领的先占用 k）</li>';
        }).join('');
      }
      if(list.innerHTML!==html) list.innerHTML=html;
    }
  }
  /* v1.130：化石结算层改成可折叠小卡——每份化石一行结论 + 一枚状态标。
   * 保留 v1.37 的口径说明：游戏对每份化石在「返回时的已完成层数」逐层掷 fixedRoll，
   * 只有 < 当前闪率才闪光，1/2048 很低，绝大多数趟数本就没有闪光结算层（不是插件失效）。
   * 因此没命中时照实写「扫描了几层 · 本趟命中约百分之几」，「没有 = 正常」看得懂。 */
  function fossilPanel(run,s) {
    var f=run.fossilForecast, control=s.control || {}, key=runKey(run), plan=(control.plans || []).find(function(p){return p.id===run.id && p.start===run.start;});
    var draft=drafts.get(key), hit=nextHit(run);
    if(!draft) {draft={floor:plan?String(plan.floor):hit?String(hit.floor):'',only:plan?plan.requireShiny!==false:true};drafts.set(key,draft);}
    var count=f && f.ready ? f.items.length : 0;
    var html='<details class="uf-fossil" data-fold-id="'+esc(run.id)+'|fossil">'+
      '<summary><span class="uf-fossil-ico" aria-hidden="true">✦</span><b>化石层</b>'+
      '<em>'+(count?count+' 份化石':'本次无化石')+'</em></summary><div class="uf-fossil-body">';
    if(!f || !f.ready) html+='<p class="uf-tip" data-tone="warn">'+esc(f && f.why || '无法计算化石闪光')+'</p>';
    else if(!f.items.length) html+='<p class="uf-none">本次奖励没有化石。</p>';
    else {
      f.items.forEach(function(item){
        var future=item.shinyFloors.filter(function(n){return n>=run.current;}), fixed=item.shinyFloors.indexOf(run.current)>=0;
        var seqNo=item.seq!=null?(item.seq+1):'—';
        /* v1.167：游戏 v0.5.183 起化石闪光由「账号第几份化石」决定，一份化石要么
           注定闪光、要么注定普通，换层数再掷也没用。文案按新机制重写。 */
        var tag=run.done?(fixed?'预测闪光':(item.dropFloor>run.current?'还没拿到':'预测普通'))
          :future.length?'可拿闪光':'普通化石';
        var tone=fixed?'good':future.length?'wait':'off';
        var say=run.done
          ? (item.dropFloor>run.current?'这份化石还没拿到，清单里只有已获得的化石。'
            :fixed?'这份已按闪光结算。<':'这份按普通结算。')
          :item.dropFloor>run.current?'这份化石还没到手，走到第 <b>'+item.dropFloor+'</b> 层才掉落。'
          :fixed?'这份会闪光：走到第 <b>'+item.dropFloor+'</b> 层之后再回来即可拿到。'
          :'这份是普通化石（闪光与否由账号第 '+seqNo+' 份化石决定），再换层数也不会变。';
        html+='<div class="uf-fs"><div class="uf-fs-h"><b>化石 '+(item.index+1)+' · '+esc(mon(item.id))+' Lv.'+item.lv+'</b>'+
          '<span class="uf-fs-tag" data-tone="'+tone+'">'+tag+'</span></div>'+
          '<div class="uf-fs-meta">第 '+item.dropFloor+' 层获得 · 闪率 1/'+Math.round(1/item.rate)+' · 账号第 '+seqNo+' 份</div>'+
          '<p class="uf-fs-say">'+say+'</p></div>';
      });
      /* v1.164：按玩家要求删掉这段「这里不是化石掉落层…」的整句说明 */
    }
    return html+'</div></details>';
  }
  /* v1.163：地下通道的槽位列表与「探险结果预览」合并成一个列表。
   * 以前上半截是槽位（主题 / 第几层 / 还剩多久 / 三只队伍），下半截是预览
   * （主题 / 进度 / 预计结束 / 待领取 / 跑完可得 / 化石 / 逐层），同一个槽位、
   * 同一个层数、同一个回来时间要写两遍。现在一个槽位只渲染一张卡：
   * 探险中的卡头就带「第几层 / 还剩多久」，空闲的卡只留「空闲 · 可派遣」。
   * 槽位侧的数据（主题名与属性、三只队伍、未解锁价格）来自 content.js 的
   * ugSlotsInfo()，预览侧的（进度 / 掉落 / 化石 / 逐层）来自 PCG_UNDERGROUND。 */
  /* v1.163：state.ug.slots 是 ugSlotsInfo() 的信息对象（{perDay,left,slots:[...]}），
     槽位数组在它的 .slots 里。早期写成 (ug && ug.slots) 直接当数组用，卡片会一张都出不来。 */
  function slotsOf(ug) {
    var o = ug && ug.slots;
    if (!o) return [];
    if (Array.isArray(o)) return o;              // 兼容直接传数组的调用方
    return Array.isArray(o.slots) ? o.slots : [];
  }
  function slotOf(ug, bay) {
    var arr = slotsOf(ug);
    for (var i = 0; i < arr.length; i++) if (Number(arr[i].bay) === Number(bay)) return arr[i];
    return null;
  }
  function ugView() { return root.PCG_UG_VIEW || null; }
  /* v1.183:地下总层数。游戏 v0.5.19 已从 300 扩到 500,以后还会再变,
   * 统一从数据表读,读不到才退回 500 —— 别在代码里写死层数。 */
  function fullFloors() {
    var d = root.PCG_UNDER_DATA || null;
    var u = (d && d.underground) || null;
    return (u && Number(u.FLOORS)) || 500;
  }
  function slotTextOf(slot) { var V = ugView(); return (V && V.slotText) ? V.slotText(slot) : ''; }
  /* v1.163：卡头已经写了主题名，这里只取属性标签（slotThemeOf 已不再使用并删除） */
  /* 只要属性标签，不要主题名（卡头已经写了主题名） */
  function slotTypesOf(slot) {
    var th = slot && slot.theme;
    if (!th || !(th.types || []).length) return '';
    var stab = root.PCG_STAB || {};
    var out = (th.types || []).map(function (k) {
      var c = (stab.color && stab.color[k]) || '';
      var n = (stab.tzh && stab.tzh[k]) || k;
      return '<i class="ug-ty"' + (c ? ' style="color:' + c + ';border-color:' + c + '55"' : '') + '>' + esc(n) + '</i>';
    }).join('');
    return out ? '<span class="ug-meta">' + out + '</span>' : '';
  }
  function slotTeamOf(slot) { var V = ugView(); return (V && V.teamHtml) ? V.teamHtml(slot) : ''; }
  /* v1.169：账号级化石闪光线报卡。闪光由账号序号定死，所以不依赖某趟探险——
   * 直接写「当前K 几 · 下一颗闪光再过几块」（v1.171 按玩家要求改短）。按闪率分档（图鉴完成地区 ×2）。 */
  function outlookHtml(s) {
    var o = s.outlook;
    if (!o) return '';
    var head = '<li class="uf-exp" data-st="outlook"><div class="uf-top"><div class="uf-title"><b>化石闪光线报</b><small>';
    if (!o.ready) return head + esc(o.why || '还读不到化石计数') + '</small></div></div></li>';
    /* v1.170：改成蛋预测式逐条清单——每个未来会闪光的 k 一行，右侧徽章标适用范围 */
    var zh = (root.PCG_DEX_DATA && root.PCG_DEX_DATA.regions) || {};
    var dexNames = (o.dexKeys || []).map(function (k) { return (zh[k] && zh[k][2]) || k; }).join('、');
    var rows = o.list.map(function (e) {
      var lead = e.gap === 0 ? '下一块' : '再过 <b>' + e.gap + '</b> 块';
      var badge = e.all
        ? '<span class="uf-ol-badge" data-tone="all">闪光化石</span>'
        : '<span class="uf-ol-badge" data-tone="dex">限图鉴齐地区</span>';
      return '<div class="uf-ol-row">' + lead + ' k=<b>' + e.seq + '</b> → ' +
        esc(e.all ? '任意地区' : (dexNames || '图鉴齐地区')) + badge + '</div>';
    }).join('');
    if (!rows) rows = '<div class="uf-ol-row uf-ol-none">往后 ' + o.horizon + ' 块内没有会闪光的（概率极低，真发生了请反馈）</div>';
    /* v1.171：汇总行按玩家要求改成「当前K X · 下一颗闪光再过 N 块」的简短形式 */
    var sum;
    if (o.list.length) {
      var e0 = o.list[0];
      sum = '当前K ' + o.base + ' · 下一颗闪光' + (e0.gap === 0 ? '下一块就是' : '再过 <b>' + e0.gap + '</b> 块');
    } else {
      sum = '当前K ' + o.base + ' · 往后 ' + o.horizon + ' 块内没有会闪光的';
    }
    return head + sum + '</small></div></div><div class="uf-ol">' + rows + '</div>' +
      '<p class="uf-tip">哪一块会闪光由账号序号定死，跟层数、槽位无关；挖到的化石种类是随机的，列表只标它「挖到就会闪光」的地区范围。图鉴集齐的地区闪率 ×2。</p></li>';
  }
  function renderRuns(s, ug) {
    var allRuns=s.expeditions || [], list=q('uf-runs');
    if(!list) return;
    /* v1.163：槽位下拉按「槽位并集」重建——只有存档预览没有游戏界面时也能选到槽位 */
    var baySel=q('uf-bay');
    var baySet={};
    allRuns.forEach(function(r){baySet[Number(r.bay)]=1;});
    slotsOf(ug).forEach(function(x){if(x && x.bay>=0) baySet[Number(x.bay)]=1;});
    var bayKeys=Object.keys(baySet).map(Number).sort(function(a,b){return a-b;});
    if(baySel){
      var cur=options.bay, wanted=String(cur);
      var html='<option value="all">全部槽位（'+bayKeys.length+'）</option>'+bayKeys.map(function(b){
        return '<option value="'+b+'">槽位 '+(b+1)+'</option>';
      }).join('');
      if(baySel.innerHTML!==html) baySel.innerHTML=html;
      // 选中的槽位若已不存在，回退到全部
      if(cur!=='all' && bayKeys.indexOf(Number(cur))<0){cur='all';options.bay='all';wanted='all';}
      baySel.value=wanted;
    }
    var picked=(options.bay==='all')?bayKeys:bayKeys.filter(function(b){return Number(b)===Number(options.bay);});
    var control=s.control || {};
    /* 槽位侧的字段也进签名：换队 / 主题刷新 / 层数推进时卡要跟着重画 */
    var ugSig=slotsOf(ug).map(function(x){
      return [x.bay,x.kind,x.floor||0,x.full||0,x.cost||'',x.end||0,
        x.theme?(x.theme.key||'')+'/'+(x.theme.name||''):'',
        (x.mons||[]).map(function(m){return m.id+'.'+m.lv+'.'+m.rank+(m.shiny?'s':'');}).join(',')].join(':');
    }).join('|');
    var sig=JSON.stringify([allRuns,ugSig,options.filter,options.bay,s.versionStatus,control.allowed,control.fresh,control.why,control.plans,Array.from(notices),Array.from(busy),s.outlook]);
    if(sig!==runSig) {
      runSig=sig;
      var open={}, scroll={}, focused=doc.activeElement, focusKey='', focusField='';
      if(focused && focused.dataset.field) {var parent=focused.closest('[data-control-key]');if(parent){focusKey=parent.dataset.controlKey;focusField=focused.dataset.field;}}
      list.querySelectorAll('details[data-fold-id]').forEach(function(el){open[el.dataset.foldId]=el.open;});
      list.querySelectorAll('[data-scroll-id]').forEach(function(el){scroll[el.dataset.scrollId]=el.scrollTop;});
      list.innerHTML=picked.length ? picked.map(function(bay){
        return slotCard(Number(bay), s, open, slotOf(ug, bay));
      }).join('')
        : '<li class="uf-empty">还没读到槽位<small>打开一次地下通道页就能读到槽位；派遣之后这里还会显示逐层掉落。</small></li>';
      /* v1.169：账号级化石闪光线报，挂在槽位卡之后、召回记录之前 */
      list.innerHTML+=outlookHtml(s);
      var history=(control.plans || []).filter(function(p){return !allRuns.some(function(r){return r.id===p.id && r.start===p.start;});});
      if(history.length && options.bay==='all') list.innerHTML+='<li class="uf-exp" data-st="hist">'+
        '<div class="uf-top"><div class="uf-title"><b>最近召回记录</b><small>已经不在本次预览里</small></div></div>'+
        history.slice(-4).map(function(p){return '<p class="uf-tip">槽位 '+(p.bay+1)+' · 目标 '+p.floor+' 层：'+esc(p.text)+(p.actualFloor!=null?'（实际 '+p.actualFloor+' 层）':'')+'</p>';}).join('')+'</li>';
      list.querySelectorAll('details[data-fold-id]').forEach(function(el){
        if(el.dataset.foldId in open) el.open=open[el.dataset.foldId];
      });
      list.querySelectorAll('[data-scroll-id]').forEach(function(el){el.scrollTop=scroll[el.dataset.scrollId] || 0;});
      if(focusKey) list.querySelectorAll('[data-control-key]').forEach(function(el){if(el.dataset.controlKey===focusKey){var input=el.querySelector('[data-field="'+focusField+'"]');if(input)input.focus({preventScroll:true});}});
      var V=ugView(); if(V && V.bind) V.bind(list);
    }
    list.querySelectorAll('[data-uf-left]').forEach(function(el){
      if(el.dataset.done==='1'){return;}
      var left=Number(el.dataset.ufLeft)-s.now;
      el.textContent=left>0?'还剩 '+duration(left)+'（'+(el.dataset.ufClock||'')+' 回来）':'该回来了（'+(el.dataset.ufClock||'')+'）';
    });
  }
  /* v1.163：一个槽位一张卡。探险中的走完整卡（进度 / 掉落 / 化石 / 逐层），
   * 空闲、未解锁的走短卡，三种卡都带同样的卡头，列表看着是一行行槽位。 */
  function slotCard(bay, s, open, slot) {
    var run=null;
    (s.expeditions || []).forEach(function(r){if(Number(r.bay)===bay) run=r;});
    if(run && run.ready) return runCard(run, s, open, slot);
    var st=slot ? slot.kind : 'unknown';
    var lane=st==='locked'?'lock':'idle';
    var sub=slot ? slotTextOf(slot) : '还没读到这个槽位';
    var head='<li class="uf-exp" data-st="'+lane+'"><div class="uf-top"><div class="uf-title"><b>槽位 '+(bay+1)+'</b>'+
      '<small>'+esc(sub)+'</small></div>'+(st==='ready'?'<span class="uf-pill" data-st="run">待出发</span>':'')+'</div>'+
      /* v1.163：主题名已写在卡头，这里的徽标只留属性标签（主题名不再重复一遍） */
      (slotTypesOf(slot) || '')+(st==='locked'?'':slotTeamOf(slot))+'</li>';
    if(run && !run.ready) {
      /* 有存档记录但校验不过：别把整张卡吞掉，说明原因 */
      return '<li class="uf-exp" data-st="idle"><div class="uf-top"><div class="uf-title"><b>槽位 '+(bay+1)+'</b>'+
        '<small>'+esc(sub)+'</small></div></div><p class="uf-tip" data-tone="warn">'+esc(run.why||'数据不完整')+'</p></li>';
    }
    return head;
  }
  /* v1.163：一张槽位卡 = 卡头（槽位 + 主题 + 三只队伍 / 状态标）
   * → 进度条（层数 + 回来倒计时）→ 待领取 / 跑完可得 → 化石结算层 → 逐层明细。
   * 以前卡头写「静寂洞窟 · 槽位 3 · 11/23 10:12 出发」，而上一层的槽位列表又写
   * 「探险中 · 第 113 层 · 还剩 4 分钟（20:38 回来）」——同一个槽位、同一个层数、
   * 同一个回来时间写了两遍。现在卡头只留槽位与主题，层数只在进度条出现一次，
   * 倒计时只在进度条右侧出现一次；只有真出事（失败 / 召回 / 跑完）才补一条结论。 */
  function runCard(run, s, open, slot) {
    var bay=Number(run.bay)+1;
    if(!run.ready) return '<li class="uf-exp" data-st="off"><div class="uf-top"><div class="uf-title">'+
      '<b>槽位 '+bay+'</b><small>数据不完整</small></div></div>'+
      '<p class="uf-tip" data-tone="warn">'+esc(run.why)+'</p></li>';
    var done=run.done, recalled=run.recalled, st=recalled?'recall':done?'done':'run';
    var cur=Number(run.current)||0, end=Number(run.finalFloor)||0;
    var pct=end>0?Math.max(0,Math.min(100,cur/end*100)):0;
    var getN=lootItems(run.completed).length, allN=lootItems(run.total).length;
    var themeName=(slot && slot.theme && slot.theme.name) || THEMES[run.theme] || run.theme || '地下探险';
    var html='<li class="uf-exp" data-st="'+st+'">'+
      '<div class="uf-top"><div class="uf-title"><b>槽位 '+bay+' · '+esc(themeName)+'</b>'+
        '<small>'+esc(dt(run.start))+' 出发</small></div>'+
        '<span class="uf-pill" data-st="'+st+'">'+(recalled?'已召回':done?'已结束':'探险中')+'</span></div>'+
      (slotTypesOf(slot) || '')+
      '<div class="uf-prog"><div class="uf-bar'+(done?' is-done':'')+'" role="progressbar" aria-valuemin="0" aria-valuemax="'+end+'" aria-valuenow="'+cur+'">'+
        '<i style="width:'+pct.toFixed(2)+'%"></i></div>'+
        '<div class="uf-prog-meta"><b>'+cur+'<span> / '+end+' 层</span></b><em'+
        (recalled?'':' data-uf-left="'+run.end+'" data-uf-clock="'+esc(clockOf(run.end))+'" data-done="'+(done?'1':'0')+'"')+'>'+
        (recalled?'召回时停在这里':done?'本次结束 · '+esc(dt(run.end)):'')+'</em></div></div>'+
      slotTeamOf(slot);
      /* v1.163：原本这里还有「待领取 / 跑完可得」两格数字，与下面两个区块的标题重复
       * （标题里已写「N 种」），整块删掉，卡里少一行、信息一点不少。 */
    /* 结论条只在「有事情发生」时出现：失败 / 召回 / 跑完全部楼层。
     * 正常进行中不再写「正在第 X 层 · 预计 HH:MM」——那两件事上面已经各写了一次。 */
    var outcome, tone;
    if(recalled){outcome='召回时止于 '+cur+' 层';tone='info';}
    else if(run.lost==='guard'){outcome='守卫战失败';tone='bad';}
    else if(run.lost==='wild'){outcome='普通战斗失败';tone='bad';}
    /* v1.183:游戏 v0.5.19 把地下深度从 300 层扩到 500 层,这里不再写死 300,
     * 直接读数据里的 FLOORS(读不到才退回 500),以后游戏再加深也不用改代码。 */
    else if(run.finalFloor>=(fullFloors())){outcome='跑完全部楼层';tone='good';}
    else if(done){outcome='本次模拟终点';tone='neutral';}
    else {outcome='';tone='';}
    if(outcome) html+='<div class="uf-res" data-tone="'+tone+'"><b>'+esc(outcome)+'</b></div>';
    /* 层数上面进度条已经写过一次，这里只留「待领取」三个字 */
    /* v1.164：按玩家要求「已完成 · 待领取」整栏改成可折叠——卡里默认只留标题行
     * （标题已写「N 种」），要看得点开，卡不会被一长串掉落小卡撑得很高。 */
    html+='<details class="uf-sec uf-sec-fold" data-tone="get" data-fold-id="'+esc(run.id)+'|get">'+
      '<summary class="uf-sec-h"><b>已完成 · 待领取</b>'+
      (getN?'<em>'+getN+' 种</em>':'')+'</summary>'+
      chipsHtml(run.completed,'还没走完任何一层，暂时没有可领的东西')+'</details>'+
      '<section class="uf-sec" data-tone="all"><div class="uf-sec-h"><b>'+
      (recalled?'原计划跑完可得':'跑完本次预计可得')+'</b><em>'+
      ((recalled?'召回后不再获得':'含上面已完成的')+(allN?' · '+allN+' 种':''))+'</em></div>'+
      chipsHtml(run.total,'暂无奖励')+'</section>';
    if(run.finalMilestones.length) html+='<p class="uf-tip">未领里程碑：'+esc(milestoneText(run.finalMilestones))+'（单独结算，不含在上面合计里）</p>';
    /* v1.157：按玩家要求删掉「经验预存」整栏（预览只看掉落 / 化石 / 逐层明细）。 */
    if(run.filtered || run.truncated) html+='<p class="uf-tip" data-tone="warn">记录里有不合规则的数据，已按校验规则过滤；请以游戏结算为准。</p>';
    html+=fossilPanel(run,s);
    var rows=run.rows.filter(keepRow);
    /* v1.26：「查看掉落」筛选合并进逐层奖励——在详情里放一行筛选下拉，
     * 与选择槽位不再并列占用顶部空间。整段随 runSig 重建，选中态由 options.filter 决定。 */
    var filterBar='<div class="uf-drop-filter"><label>看哪一类<select data-uf-filter>'+
      DROP_FILTERS.map(function(f){return '<option value="'+f[0]+'"'+(f[0]===options.filter?' selected':'')+'>'+esc(f[1])+'</option>';}).join('')+
      '</select></label></div>';
    html+='<details class="uf-floors" data-fold-id="'+esc(run.id)+'">'+
      '<summary><span>逐层奖励</span><em>'+rows.length+' 层符合筛选</em></summary>'+filterBar+
      '<div class="uf-floor-scroll" data-scroll-id="'+esc(run.id)+'">'+(rows.length?rows.map(function(row){
        var finished=row.floor<=run.current;
        return '<div class="uf-floor'+(finished?' uf-finished':'')+'"><div class="uf-floor-head"><b>第 '+row.floor+' 层</b><span>'+esc(row.guard?'守卫 '+mon(row.guard):row.foe?mon(row.foe):'')+'</span></div>'+
          '<p>'+row.loot.map(function(e){return esc(lootName(e));}).join('、')+'</p><small>'+
          (finished?'已完成':run.recalled?'召回后不可获得':'≈ '+esc(time(row.at)))+'</small></div>';
      }).join(''):'<p class="uf-none">这一档筛选下没有对应掉落</p>')+'</div></details></li>';
    return html;
  }
  function render(s, ug) {
    last=s;
    if(ug !== undefined) lastUg=ug || null;
    if(!ready) return;
    if(!s || !s.ready) {reset(s && s.why || '未收到预测模块数据：请先在扩展管理页重新加载扩展，再刷新游戏页');return;}
    renderGeodes(s); renderRuns(s, lastUg); renderRecall(s);
  }
  function cleanOptions(o) {
    o=o || {};
    return {tier:[0,1,2,3].indexOf(+o.tier)>=0?+o.tier:0,
      count:[12,24,48].indexOf(+o.count)>=0?+o.count:24,
      filter:['important','all','geode','fossil','plate','item'].indexOf(o.filter)>=0?o.filter:'important',
      bay:(o.bay==='all' || (o.bay!=null && isFinite(+o.bay)))?o.bay:'all'};
  }
  /* v1.40：晶洞档位自定义下拉——每项带游戏原生晶洞图标。保留隐藏的原生 select
   * 供既有读写链路使用；自定义列表选中后写回 select 并派发 change。 */
  function renderTierDD() {
    var btn=q('gf-tier-btn'), menu=q('gf-tier-menu');
    if(!btn || !menu) return;
    btn.innerHTML=geodeImg(options.tier,18)+'<span>'+TIER[options.tier]+'</span><i class="gf-dd-caret"></i>';
    menu.innerHTML=[0,1,2,3].map(function(t){
      return '<span class="gf-dd-item'+(t===options.tier?' sel':'')+'" role="option" data-tier="'+t+'" aria-selected="'+(t===options.tier)+'">'+
        geodeImg(t,20)+'<span>'+TIER[t]+'</span></span>';
    }).join('');
  }
  function initTierDD() {
    var btn=q('gf-tier-btn'), menu=q('gf-tier-menu');
    if(!btn || !menu) return;
    btn.addEventListener('click',function(e){
      e.stopPropagation();
      var open=menu.hidden;
      menu.hidden=!open; btn.setAttribute('aria-expanded',open?'true':'false');
    });
    menu.addEventListener('click',function(e){
      var it=e.target.closest?e.target.closest('.gf-dd-item'):null;
      if(!it) return;
      var t=Number(it.getAttribute('data-tier'));
      menu.hidden=true; btn.setAttribute('aria-expanded','false');
      var sel=q('gf-tier'); if(sel){sel.value=String(t);sel.dispatchEvent(new Event('change',{bubbles:true}));}
    });
    doc.addEventListener('click',function(){if(!menu.hidden){menu.hidden=true;btn.setAttribute('aria-expanded','false');}});
    renderTierDD();
  }
  function applyOptions() {
    q('gf-tier').value=String(options.tier); q('gf-count').value=String(options.count);
    renderTierDD();
    /* v1.26：「查看掉落」筛选已移进逐层奖励内部，由逐层奖励的下拉承载，这里不再有顶层 uf-filter */
    if(q('uf-bay')) q('uf-bay').value=String(options.bay);
    geodeSig=runSig=''; if(last) render(last, lastUg);
  }
  function saveOptions() {
    try {var obj={};obj[KEY]=options;root.chrome.storage.local.set(obj,function(){void root.chrome.runtime.lastError;});}catch(e){/* optional */}
  }
  function init(refresh,send) {
    if(initialized) return;
    initialized=true;
    transport=send;refreshState=refresh;
    /* v1.31：恢复持久化的召回开关状态
     * v1.129：改成异步（主存在 chrome.storage.local）—— 读回来之后补一帧，
     * 否则首帧会先按默认 false 把勾画掉，看着就像「又被关上了」。 */
    loadRecallFlag(function(){ if(last){runSig='';render(last, lastUg);} });
    /* v1.129：配置导入 / 本地备份恢复是直接写 chrome.storage.local 的，
     * 这边跟着同步一下勾选状态，玩家不用重开面板才看到。 */
    try{
      root.chrome.storage.onChanged.addListener(function(ch,area){
        if(area!=='local' || !ch || !ch[RECALL_FLAG]) return;
        var nv=ch[RECALL_FLAG].newValue===true;
        if(nv===recallEnabled) return;
        recallEnabled=nv; writeRecallLs(nv);
        runSig=''; if(last)render(last, lastUg);
      });
    }catch(e){/* ignore */}
    function remember(ev) {
      var el=ev.target, box=el.closest('[data-control-key]');if(!box || !el.dataset.field)return;
      var draft=drafts.get(box.dataset.controlKey);if(!draft)return;
      if(el.dataset.field==='floor')draft.floor=el.value;else draft.only=el.checked;
    }
    q('uf-runs').addEventListener('input',remember);q('uf-runs').addEventListener('change',remember);
    /* v1.26：逐层奖励内的「查看掉落」下拉——事件委托，变更筛选后重画该列表 */
    q('uf-runs').addEventListener('change',function(ev){
      var sel=ev.target.closest('[data-uf-filter]');if(!sel)return;
      options.filter=cleanOptions({filter:sel.value}).filter;
      saveOptions();
      runSig=''; if(last) render(last, lastUg);
    });
    q('uf-runs').addEventListener('click',async function(ev){
      var button=ev.target.closest('button[data-action]'), box=button && button.closest('[data-control-key]');
      if(!box || button.disabled || !last)return;
      var key=box.dataset.controlKey, run=(last.expeditions || []).find(function(r){return runKey(r)===key;}), draft=drafts.get(key);
      if(!run || !draft || busy.has(key))return;
      var action=button.dataset.action;
      if(action==='nearest') {var hit=nextHit(run);if(hit){draft.floor=String(hit.floor);runSig='';render(last, lastUg);}return;}
      if(!transport){notices.set(key,'未连接扩展通信，请重新打开面板');runSig='';render(last, lastUg);return;}
      var floor=Number(draft.floor);
      if(action==='arm' && (!draft.floor || !Number.isInteger(floor) || floor<run.from || floor>run.finalFloor)) {
        notices.set(key,'请输入本次可完成范围内的整数层数');runSig='';render(last, lastUg);return;
      }
      busy.add(key);notices.delete(key);runSig='';render(last, lastUg);
      try {
        var response=await transport({type:'pcg-under-control',cmd:action==='detect'?'status':action,
          args:{id:run.id,start:run.start,bay:run.bay,floor:floor,requireShiny:draft.only}});
        if(!response || !response.ok) throw Error(response && response.text || '没有收到游戏回执');
        if(response.live)last.control=Object.assign({},response.live,{fresh:true});
        var actual=(response.live && response.live.runs || []).find(function(r){return r.id===run.id && r.start===run.start;});
        /* v1.34：找不到时的提示给出可操作信息——若实时桥报告了致命阻断，显示其
         * 原因（如未持有标签锁），否则提示刷新；不再一概说「不在槽位」让用户误以为功能坏了。 */
        var detectFail='这次探险已不在槽位，请刷新游戏页后重新读取';
        if(!actual && response.live && response.live.fatal) detectFail=response.live.fatal;
        notices.set(key,action==='detect'?(actual?'实时检测：已完成 '+actual.floor+' 层'+(actual.done?'，本次已结束':'，探险中'):detectFail):
          action==='cancel'?'已取消本次自动召回':'已启用：完成第 '+floor+' 层后召回，关闭助手面板仍有效');
      } catch(e){notices.set(key,e.message || String(e));}
      finally {busy.delete(key);runSig='';render(last, lastUg);if(refreshState)refreshState();}
    });
    function collectOptions(){
      return cleanOptions({tier:q('gf-tier').value,count:q('gf-count').value,filter:options.filter,
        bay:q('uf-bay')?q('uf-bay').value:'all'});
    }
    /* v1.171：闪光暂停领取勾选框是独立常驻开关。
   * 勾选状态持久化、对所有槽位生效；拦截动作在游戏页 content.js 的 fossilPauseGate()，
   * 这里只负责存开关、显示状态。取消勾选即刻恢复照常领取（无需撤销任何计划）。 */
    var recallCb=q('uf-recall');
    if(recallCb) recallCb.addEventListener('change',function(){
      var on=!!recallCb.checked;
      saveRecallFlag(on);
      recallState.notice=on?'已开启闪光暂停领取：待领取的化石里有会闪光的就暂停自动领取，等你手动处理'
        :'已关闭闪光暂停领取，恢复照常自动领取';
      recallState.tone='ok';
      runSig='';if(last)render(last, lastUg);if(refreshState)refreshState();
    });
    ['gf-tier','gf-count','uf-bay'].forEach(function(id){var el=q(id);if(!el)return;el.addEventListener('change',function(){
      options=collectOptions();
      saveOptions();
      applyOptions();
    });});
    ['gf-refresh','uf-refresh'].forEach(function(id){q(id).addEventListener('click',function(){geodeSig=runSig='';refresh();});});
    initTierDD();
    try {
      root.chrome.storage.local.get(KEY,function(data){
        void root.chrome.runtime.lastError;
        options=cleanOptions(data && data[KEY]);ready=true;applyOptions();
      });
    } catch(e){ready=true;applyOptions();}
  }
  root.PCG_UNDER_UI={init:init,render:render,reset:reset,lootName:lootName,summary:summary};
})(window);
