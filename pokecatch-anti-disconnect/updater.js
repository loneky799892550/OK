/* 伊布助手 · 一键覆盖安装（v1.148）
 *
 * 目标：点一下就把新版本写进「现在正在加载的那个插件文件夹」，然后重载扩展 + 刷新游戏页。
 *
 * 为什么必须做成一个独立页面（而不是弹窗里点一下就好）：
 *   - 弹窗一旦弹出「选择文件夹」的系统对话框就会失去焦点被销毁，选完回来的 JS 已经没了；
 *   - 独立标签页是稳定的扩展源（chrome-extension://），IndexedDB 里的文件夹句柄能长期留着，
 *     选过一次以后每次升级都是一键。
 *
 * 浏览器允许的边界（这条一定要记住，别指望再往前一步）：
 *   - 插件**不能**自己改自己的安装目录，所以「选一次文件夹」这一步躲不掉，
 *     靠的是 File System Access API（用户手动授权某个目录的读写）。
 *   - **手机浏览器（Kiwi / 狐猴）直接加载压缩包**，本来就没有「插件文件夹」这回事，
 *     所以 v1.150 起手机上整块不给「一键覆盖安装」，只留「下载新版 zip → 再导入一次」
 *     （判断依据：没有 File System Access API + 手机 UA 双重确认）。
 *
 * 写文件的顺序刻意安排过：
 *   - manifest.json 放最后写。中途失败时磁盘上的版本号还是旧的，玩家一眼能看出没升级成功，
 *     再点一次即可；每个文件都是「先写临时文件、close 时整体替换」，不会写出半截文件。
 */
'use strict';

var ZIP_PREFIX_HINT = 'pokecatch-anti-disconnect/';
var DB_NAME = 'pcgUpdater';
var DB_STORE = 'kv';
var HANDLE_KEY = 'pluginDir';

var dirHandle = null;      // FileSystemDirectoryHandle
var target = { ver: '', zipUrl: '', sha256: '', notes: '' };
var busy = false;

function $(id) { return document.getElementById(id); }

function logLine(txt, tone) {
  var box = $('log');
  if (!box) return;
  var li = document.createElement('li');
  li.textContent = txt;
  if (tone) li.className = tone;
  box.appendChild(li);
  box.scrollTop = box.scrollHeight;
}
function setMsg(txt, tone) {
  var p = $('msg');
  if (!p) return;
  p.textContent = txt || '';
  p.className = 'msg' + (tone ? ' ' + tone : '');
}
function setBar(done, total, label) {
  var pct = total > 0 ? Math.max(0, Math.min(100, Math.round(done * 100 / total))) : 0;
  var bar = $('bar'), t = $('bar-t');
  if (bar) bar.style.width = pct + '%';
  if (t) t.textContent = label || (total > 0 ? done + ' / ' + total + '（' + pct + '%）' : '待开始');
}
function bg(msg) {
  return new Promise(function (res) {
    try {
      chrome.runtime.sendMessage(msg, function (r) {
        void chrome.runtime.lastError;
        res(r || {});
      });
    } catch (e) { res({}); }
  });
}

/* ---------------- 版本比较 ---------------- */
function cmpVer(a, b) {
  var pa = String(a || '').split('.'), pb = String(b || '').split('.');
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/* ---------------- IndexedDB：记住文件夹句柄 ---------------- */
function idb() {
  return new Promise(function (res, rej) {
    var req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { rej(e); return; }
    req.onupgradeneeded = function () {
      try { req.result.createObjectStore(DB_STORE); } catch (e) { /* 已存在 */ }
    };
    req.onsuccess = function () { res(req.result); };
    req.onerror = function () { rej(req.error || new Error('indexedDB 打不开')); };
  });
}
function idbGet(key) {
  return idb().then(function (db) {
    return new Promise(function (res) {
      try {
        var tx = db.transaction(DB_STORE, 'readonly');
        var rq = tx.objectStore(DB_STORE).get(key);
        rq.onsuccess = function () { res(rq.result || null); };
        rq.onerror = function () { res(null); };
      } catch (e) { res(null); }
    });
  }).catch(function () { return null; });
}
function idbSet(key, val) {
  return idb().then(function (db) {
    return new Promise(function (res) {
      try {
        var tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(val, key);
        tx.oncomplete = function () { res(true); };
        tx.onerror = function () { res(false); };
      } catch (e) { res(false); }
    });
  }).catch(function () { return false; });
}

/* ---------------- 文件夹读写 ---------------- */
function hasFsa() {
  return typeof window.showDirectoryPicker === 'function';
}

/* v1.151：**只看能力，不看设备**。
 * 以前这里还叠了一层手机 UA 判断，结果「在手机上就算浏览器支持也不给一键」，
 * 玩家看到的就是功能被砍了。现在只要浏览器给了 File System Access API 就走写文件夹，
 * 没给就走「下载 zip + 打开扩展管理」——两条路都常显，不藏任何一张卡。 */
function canOneClick() {
  return hasFsa();
}

async function permOf(handle) {
  try {
    if (typeof handle.queryPermission !== 'function') return 'granted';
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch (e) { return 'prompt'; }
}
async function askPerm(handle) {
  try {
    if (typeof handle.requestPermission !== 'function') return 'granted';
    return await handle.requestPermission({ mode: 'readwrite' });
  } catch (e) { return 'denied'; }
}

/* 读文件夹里的 manifest.json，顺便把版本号抖出来（顺便验证选的是插件本体而不是上一层） */
async function readManifest(handle) {
  var fh = await handle.getFileHandle('manifest.json');
  var f = await fh.getFile();
  var txt = await f.text();
  var m = JSON.parse(txt);
  return { ver: String(m.version || ''), name: String(m.name || '') };
}

function showDirName(text, bad) {
  var el = $('dir-name');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'picked' + (bad ? ' bad' : '');
}

/* ---------------- zip 解析（不依赖任何库） ---------------- */
function zipRead(buf) {
  var u8 = new Uint8Array(buf);
  var dv = new DataView(buf);
  var eocd = -1;
  var low = Math.max(0, u8.length - 22 - 65535);
  for (var i = u8.length - 22; i >= low; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('下到的文件不是有效的 zip（可能拿到的是错误页）');
  var count = dv.getUint16(eocd + 10, true);
  var p = dv.getUint32(eocd + 16, true);
  var dec = new TextDecoder('utf-8');
  var list = [];
  for (var n = 0; n < count; n++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) {
      throw new Error('zip 目录损坏（第 ' + (n + 1) + ' 条）');
    }
    var e = {
      method: dv.getUint16(p + 10, true),
      csize: dv.getUint32(p + 20, true),
      nlen: dv.getUint16(p + 28, true),
      elen: dv.getUint16(p + 30, true),
      clen: dv.getUint16(p + 32, true),
      lho: dv.getUint32(p + 42, true)
    };
    e.name = dec.decode(u8.subarray(p + 46, p + 46 + e.nlen));
    p += 46 + e.nlen + e.elen + e.clen;
    list.push(e);
  }
  return { u8: u8, dv: dv, list: list };
}

function zipRaw(z, e) {
  if (z.dv.getUint32(e.lho, true) !== 0x04034b50) throw new Error('zip 条目损坏：' + e.name);
  var lnlen = z.dv.getUint16(e.lho + 26, true);
  var lelen = z.dv.getUint16(e.lho + 28, true);
  var off = e.lho + 30 + lnlen + lelen;
  return z.u8.subarray(off, off + e.csize);
}

async function zipBytes(z, e) {
  var raw = zipRaw(z, e);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error('不支持的压缩方式（method=' + e.method + '）：' + e.name);
  if (typeof DecompressionStream !== 'function') {
    throw new Error('这个浏览器不支持解压（没有 DecompressionStream），请用手动方式');
  }
  var stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  var ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/* 找出压缩包里插件本体那个前缀：含 manifest.json 的目录（取层级最浅的一个） */
function zipPrefix(z) {
  var best = null;
  for (var i = 0; i < z.list.length; i++) {
    var n = z.list[i].name;
    if (!/manifest\.json$/.test(n)) continue;
    var cut = n.length - 'manifest.json'.length;
    var pre = n.slice(0, cut);
    if (best === null || pre.length < best.length) best = pre;
  }
  if (best === null) throw new Error('压缩包里没找到 manifest.json');
  return best;
}

async function writeFile(root, relPath, bytes) {
  var parts = relPath.split('/').filter(function (s) { return s && s !== '.'; });
  var dir = root;
  for (var i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  var fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  var w = await fh.createWritable();
  try {
    await w.write(bytes);
    await w.close();
  } catch (e) {
    try { await w.abort(); } catch (e2) { /* ignore */ }
    throw e;
  }
}

/* ---------------- SHA-256 ---------------- */
async function sha256Hex(buf) {
  if (!(window.crypto && crypto.subtle)) return '';
  var d = await crypto.subtle.digest('SHA-256', buf);
  var u8 = new Uint8Array(d);
  var s = '';
  for (var i = 0; i < u8.length; i++) s += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
  return s;
}

/* ---------------- 页面状态 ---------------- */
function paintTarget() {
  var cur = '';
  try { cur = chrome.runtime.getManifest().version; } catch (e) { cur = ''; }
  var a = $('cur-ver');
  if (a) a.textContent = cur || '?';
  var b = $('new-ver');
  if (b) b.textContent = target.ver ? '新版本 v' + target.ver : '暂无新版本';
  if (target.ver && cur && cmpVer(target.ver, cur) <= 0) {
    if (b) b.textContent = '已是最新 v' + cur;
  }
  var n = $('notes');
  if (n) n.textContent = target.notes || '';
  var link = $('zip-link');
  if (link) {
    if (target.zipUrl) {
      link.href = target.zipUrl;
      link.textContent = target.zipUrl;
    } else {
      link.href = '#';
      link.textContent = '（更新源里还没填 download_url）';
    }
  }
  var linkM = $('zip-link-m');
  if (linkM) {
    if (target.zipUrl) {
      linkM.href = target.zipUrl;
      linkM.textContent = target.zipUrl;
    } else {
      linkM.href = '#';
      linkM.textContent = '（更新源里还没填 download_url）';
    }
  }
  var zm = $('btn-zip-mobile');
  if (zm) zm.disabled = !target.zipUrl;
}

function canApply() {
  var cur = '';
  try { cur = chrome.runtime.getManifest().version; } catch (e) { cur = ''; }
  return !!dirHandle && !!target.ver && cmpVer(target.ver, cur) > 0 && !!target.zipUrl && !busy && canOneClick();
}

function refreshButtons() {
  var go = $('btn-apply');
  if (go) go.disabled = !canApply();
  var pick = $('btn-pick');
  if (pick) pick.disabled = busy || !canOneClick();
}

/* v1.151：不按设备切卡片，只按能力给提示。
 * 两张卡一直都在；能写文件夹时上面的步骤可点，不能时上面两颗键置灰并在
 * #unsupported 里写清原因 + 指向下面那张「下载 → 打开扩展管理」。 */
function applyMode() {
  var ok = canOneClick();
  var un = $('unsupported');
  var pick = $('btn-pick');
  var go = $('btn-apply');
  if (ok) {
    if (un) { un.style.display = 'none'; un.textContent = ''; }
    return;
  }
  if (un) {
    un.style.display = '';
    un.className = 'msg warn';
    un.textContent = '这个浏览器没有「网页写文件夹」能力（File System Access API），所以上面两步点不了 —— 不是功能被砍，是这台浏览器不给权限。请用下面那张卡：下载 zip → 打开扩展管理重新导入。';
  }
  if (pick) pick.disabled = true;
  if (go) go.disabled = true;
}

/* 打开扩展管理页：能从扩展里开就直接开，开不了就把地址写出来让玩家自己点 */
function openExtPage() {
  var url = 'chrome://extensions/';
  try {
    chrome.tabs.create({ url: url }, function () {
      void chrome.runtime.lastError;
    });
    setMsg('已尝试打开扩展管理；如果没弹出来，手动在地址栏输入 chrome://extensions 也行。', 'ok');
  } catch (e) {
    setMsg('这个浏览器不让扩展代开管理页，请手动进 chrome://extensions 或浏览器的「扩展程序」菜单。', 'warn');
  }
}

async function loadState(force) {
  var r = force ? await bg({ type: 'pcg-check-update' }) : await bg({ type: 'pcg-update-state' });
  var st = (r && r.state) || {};
  target.ver = String(st.latest || '');
  target.zipUrl = String(st.zipUrl || '');
  target.sha256 = String(st.sha256 || '');
  target.notes = String(st.notes || '');
  paintTarget();
  refreshButtons();
  return st;
}

/* ---------------- 选文件夹 ---------------- */
async function pickDir() {
  if (!canOneClick()) {
    setMsg('这个浏览器没有「网页写文件夹」能力（File System Access API），写不进插件文件夹。请用下面那张卡：下载 zip → 打开扩展管理重新导入。', 'warn');
    return;
  }
  setMsg('');
  var h = null;
  try {
    h = await window.showDirectoryPicker({ id: 'pcgPluginDir', mode: 'readwrite' });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    setMsg('选择文件夹失败：' + (e && e.message || e), 'err');
    return;
  }
  var perm = await permOf(h);
  if (perm !== 'granted') perm = await askPerm(h);
  if (perm !== 'granted') {
    showDirName('（没给读写权限）', true);
    setMsg('没有拿到这个文件夹的读写权限，请重新选一次，弹权限框时选「编辑文件 / 允许」。', 'err');
    return;
  }
  try {
    var mf = await readManifest(h);
    dirHandle = h;
    await idbSet(HANDLE_KEY, h);
    showDirName('已选：' + h.name + (mf.ver ? '（现在这版 v' + mf.ver + '）' : ''), false);
    logLine('插件文件夹已选好：' + h.name + (mf.ver ? '，当前 v' + mf.ver : ''), 'ok');
  } catch (e) {
    dirHandle = null;
    showDirName('（这个文件夹里没有 manifest.json）', true);
    setMsg('这个文件夹里没有 manifest.json —— 请选 chrome://extensions 里加载的那个 pokecatch-anti-disconnect 文件夹本身，不是它的上一层。', 'err');
  }
  refreshButtons();
}

/* ---------------- 覆盖安装 ---------------- */
async function applyUpdate() {
  if (busy || !dirHandle || !canOneClick()) return;
  busy = true;
  refreshButtons();
  setMsg('');
  try {
    /* 权限可能在上次会话后用掉了，重新要一次（这里还在点击的手势里） */
    var perm = await permOf(dirHandle);
    if (perm !== 'granted') perm = await askPerm(dirHandle);
    if (perm !== 'granted') throw new Error('没有拿到文件夹的读写权限（弹框时请选「编辑文件 / 允许」）');

    logLine('① 正在下载 v' + target.ver + ' 压缩包…');
    setBar(0, 1, '正在下载压缩包…');
    var resp = await fetch(target.zipUrl, { cache: 'no-store' });
    if (!resp.ok) throw new Error('下载压缩包失败：HTTP ' + resp.status);
    var buf = await resp.arrayBuffer();
    if (!buf || buf.byteLength < 1024) throw new Error('下到的压缩包太小（' + (buf ? buf.byteLength : 0) + ' 字节），请检查 download_url');
    logLine('   下载完成，' + (buf.byteLength / 1024).toFixed(0) + ' KB', 'ok');

    logLine('② 正在校验 SHA-256…');
    setBar(0, 1, '正在校验压缩包…');
    var got = await sha256Hex(buf);
    if (target.sha256) {
      if (!got) logLine('   浏览器不支持 crypto.subtle，跳过校验', 'warn');
      else if (got.toLowerCase() !== target.sha256.toLowerCase()) {
        throw new Error('压缩包校验不通过（sha256 对不上），已停止安装。可能是下载被中断或被中间页替换了，请重试。');
      } else logLine('   校验通过 ✓', 'ok');
    } else logLine('   更新源没给 sha256，跳过校验', 'warn');

    logLine('③ 正在解析压缩包…');
    var z = zipRead(buf);
    var prefix = zipPrefix(z);
    var files = [];
    for (var i = 0; i < z.list.length; i++) {
      var e = z.list[i];
      if (/\/$/.test(e.name)) continue;
      if (prefix && e.name.indexOf(prefix) !== 0) continue;
      var rel = prefix ? e.name.slice(prefix.length) : e.name;
      if (!rel || rel.indexOf('/') < 0 && /^(README\.md|安装使用说明\.txt|最小化为何会丢失收益\.md)$/.test(rel)) continue;
      if (/(^|\/)(Thumbs\.db|\.DS_Store|desktop\.ini)$/.test(rel)) continue;
      files.push({ rel: rel, e: e });
    }
    if (!files.length) throw new Error('压缩包里没找到插件文件（' + (prefix || '根目录') + '）');
    /* manifest.json 最后写：中途失败时磁盘上的版本号还是旧的，一眼能看出没升成功 */
    files.sort(function (a, b) {
      var am = a.rel === 'manifest.json' ? 1 : 0;
      var bm = b.rel === 'manifest.json' ? 1 : 0;
      return am - bm;
    });
    logLine('   压缩包里有 ' + files.length + ' 个文件，开始写入…');

    logLine('④ 正在写入插件文件夹…');
    var done = 0;
    for (var k = 0; k < files.length; k++) {
      var it = files[k];
      var bytes = await zipBytes(z, it.e);
      await writeFile(dirHandle, it.rel, bytes);
      done++;
      setBar(done, files.length, '正在写入 ' + done + ' / ' + files.length + '：' + it.rel);
      if (done === files.length || done % 8 === 0) logLine('   ' + done + ' / ' + files.length + ' …');
    }
    setBar(files.length, files.length, '文件已全部写入');

    logLine('⑤ 正在核对写入结果…');
    var after = await readManifest(dirHandle);
    if (cmpVer(after.ver, target.ver) !== 0) {
      throw new Error('写完了但 manifest.json 里还是 v' + (after.ver || '?') + '，没有升到 v' + target.ver +
        '。请把 zip 里的 pokecatch-anti-disconnect 再手动解压覆盖一次。');
    }
    logLine('   文件夹里现在是 v' + after.ver + ' ✓', 'ok');

    setMsg('已覆盖到 v' + target.ver + ' ✓ 正在重载插件并刷新游戏页…', 'ok');
    logLine('⑥ 重载扩展 + 刷新游戏页…', 'ok');
    setBar(1, 1, '完成');
    /* 后台会先记下「等会要刷哪些游戏页」，再 chrome.runtime.reload()；
     * 重载后这个页面会被关掉，属于正常现象。 */
    await bg({ type: 'pcg-update-reload' });
  } catch (e) {
    var m = String(e && e.message || e);
    setMsg(m, 'err');
    logLine('失败：' + m, 'err');
    setBar(0, 1, '失败，可重试');
  } finally {
    busy = false;
    refreshButtons();
  }
}

/* ---------------- 启动 ---------------- */
async function boot() {
  var cur = '';
  try { cur = chrome.runtime.getManifest().version; } catch (e) { cur = ''; }
  var a = $('cur-ver');
  if (a) a.textContent = cur || '?';

  /* v1.150：先定「这台设备走哪条路」，再挂按钮、再拉清单 */
  applyMode();

  /* 先把按钮挂上再去拉清单：拉清单要发网络请求，别让开头一两秒点按钮没反应 */
  var pick = $('btn-pick');
  if (pick) pick.addEventListener('click', pickDir);
  var go = $('btn-apply');
  if (go) go.addEventListener('click', applyUpdate);

  /* 下载卡的主按钮：直接开新版 zip 的直链，剩下的交给浏览器 / 下载器 */
  var zm = $('btn-zip-mobile');
  if (zm) zm.addEventListener('click', function () {
    if (!target.zipUrl) {
      setMsg('更新源里还没填 download_url，暂时没有直链可下。', 'warn');
      return;
    }
    try { window.open(target.zipUrl, '_blank', 'noreferrer'); }
    catch (e) { try { location.href = target.zipUrl; } catch (e2) { /* ignore */ } }
  });
  /* v1.151：下载卡里的「打开扩展管理」——把「下载 → 导入」压成两步点 */
  var oe = $('btn-open-ext');
  if (oe) oe.addEventListener('click', openExtPage);

  /* 先把已有状态画出来，再去后台拉一次最新清单（拉不到也不影响手动方式） */
  await loadState(false);
  var st = await loadState(true);
  if (st && st.status === 'error') logLine('检查更新失败：' + (st.error || '网络问题') + '（仍可用上面的下载按钮 / 手动方式）', 'warn');

  /* 上次选过的文件夹：能直接复用就复用，需要重新授权就等玩家点「开始」时再要 */
  if (canOneClick()) {
    var h = await idbGet(HANDLE_KEY);
    if (h) {
      var perm = await permOf(h);
      if (perm === 'granted' || perm === 'prompt') {
        dirHandle = h;
        try {
          var mf = await readManifest(h);
          showDirName('已选：' + h.name + (mf.ver ? '（现在这版 v' + mf.ver + '）' : '') + (perm === 'granted' ? '' : ' · 开始时点一次「允许」'), false);
        } catch (e) {
          dirHandle = null;
          showDirName('（上次那个文件夹里没有 manifest.json，请重选）', true);
        }
      }
    }
  }
  refreshButtons();
}

boot();
