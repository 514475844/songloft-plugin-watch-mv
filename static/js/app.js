'use strict';
/* 观看 MV —— 前端逻辑
 * 能力全部走宿主官方桥 window.SongloftPlugin，不直接碰曲库文件。
 * 曲库视频（is_video）用 player.openVideo 全屏播放；外网站点只做搜索兜底。
 */
(function () {
  var SITES = {
    bilibili: function (q) { return 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(q); },
    youku: function (q) { return 'https://so.youku.com/search_video/q_' + encodeURIComponent(q); },
    qq: function (q) { return 'https://v.qq.com/x/search/?q=' + encodeURIComponent(q); },
    iqiyi: function (q) { return 'https://so.iqiyi.com/so/q_' + encodeURIComponent(q); },
    mgtv: function (q) { return 'https://so.mgtv.com/so/k-' + encodeURIComponent(q); }
  };
  var NAMES = { bilibili: '哔哩哔哩', youku: '优酷', qq: '腾讯视频', iqiyi: '爱奇艺', mgtv: '芒果TV' };
  var DEFAULT_SITES = ['bilibili', 'qq'];
  var CFG_KEY = 'watch-mv-cfg-v2';
  var LAST_KEY = 'watch-mv-last-v2';

  // ---- 纯逻辑（测试直接验证） ----
  function queryOf(title, artist) {
    var t = String(title == null ? '' : title).trim();
    var a = String(artist == null ? '' : artist).trim();
    var q = (t + (t && a ? ' ' : '') + a).trim();
    return q ? q + ' MV' : '';
  }
  function siteUrl(key, query) {
    var f = SITES[key];
    return f ? f(query) : null;
  }
  function isVideoSong(song) {
    return !!(song && (song.is_video === true || song.isVideo === true));
  }
  function videoSongs(songs) {
    return (Array.isArray(songs) ? songs : []).filter(isVideoSong);
  }
  function currentVideo(state) {
    var s = state && (state.current_song || (state.player && state.player.current_song));
    return isVideoSong(s) ? s : null;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function errMsg(e) {
    return (e && e.message) ? e.message : String(e || '未知错误');
  }

  // ---- 宿主桥 ----
  function bridge() { return (typeof window !== 'undefined' && window.SongloftPlugin) || null; }
  var caps = {};

  function refreshInfo() {
    var p = bridge();
    if (!p || !p.host || typeof p.host.getInfo !== 'function') {
      caps = {};
      setState('尚未连接宿主', 'warn');
      return Promise.resolve(caps);
    }
    return p.host.getInfo().then(function (info) {
      caps = {};
      var list = (info && info.capabilities) || [];
      for (var i = 0; i < list.length; i++) caps[list[i]] = true;
      var ver = (info && info.version) ? ' · v' + info.version : '';
      setState('已连接宿主' + ver, 'ok');
      renderCurrent();
      renderSites();
      return caps;
    }).catch(function (e) {
      caps = {};
      setState('宿主信息读取失败：' + errMsg(e), 'warn');
      return caps;
    });
  }

  function canOpenVideo() { return !!caps['player.openVideo']; }
  function canOpenUrl() { return !!caps['plugin.openUrl']; }

  function openExternal(url) {
    var p = bridge();
    if (p && p.host && typeof p.host.openExternalUrl === 'function') {
      function fallback() {
        if (typeof window !== 'undefined') window.open(url, '_blank');
      }
      try {
        return Promise.resolve(p.host.openExternalUrl(url)).catch(fallback);
      } catch (e) {
        fallback();
        return Promise.resolve();
      }
    }
    if (typeof window !== 'undefined') window.open(url, '_blank');
    return Promise.resolve();
  }

  function openLocal(id) {
    var p = bridge();
    if (!canOpenVideo() || !p || !p.player || typeof p.player.openVideo !== 'function') {
      return Promise.reject(new Error('当前客户端尚未提供视频播放能力'));
    }
    setState('正在打开视频…', 'info');
    return p.player.openVideo({ id: id }).then(function () {
      setState('已全屏播放，关闭视频后回到本页', 'ok');
    }, function (e) {
      setState('打开失败：' + errMsg(e), 'warn');
    });
  }

  function getState() {
    var p = bridge();
    if (!p || !p.player || typeof p.player.getState !== 'function') return Promise.resolve(null);
    return p.player.getState().catch(function () { return null; });
  }

  function bindState() {
    var p = bridge();
    if (!p || !p.player) return;
    if (typeof p.player.onStateChange === 'function') {
      try { p.player.onStateChange(onState); } catch (e) { /* 老宿主忽略 */ }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('songloft-player-state-change', function (e) { onState(e && e.detail); });
    }
    getState().then(function (s) { if (s) onState(s); });
  }

  var lastSong = null;
  function onState(state) {
    if (!state) return;
    var s = state.current_song || null;
    lastSong = s;
    renderCurrent();
  }
  function currentTitle() { return (lastSong && lastSong.title) || ''; }
  function currentArtist() { return (lastSong && lastSong.artist) || ''; }

  // ---- 设置 ----
  function loadCfg() {
    try {
      var raw = localStorage.getItem(CFG_KEY);
      var c = raw ? JSON.parse(raw) : {};
      return {
        // 显式保存的空数组代表用户取消全部站点，不能再回退默认
        sites: Array.isArray(c.sites) ? c.sites.filter(function (k) { return !!SITES[k]; }) : DEFAULT_SITES.slice(),
        remember: c.remember !== false
      };
    } catch (e) {
      return { sites: DEFAULT_SITES.slice(), remember: true };
    }
  }
  function saveCfg(c) {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (e) { /* 无痕模式忽略 */ }
  }
  function saveLast(title, artist) {
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ title: title, artist: artist })); } catch (e) {}
  }
  function loadLast() {
    try { return JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch (e) { return null; }
  }

  // ---- 渲染 ----
  function byId(id) {
    return (typeof document !== 'undefined' && document.getElementById) ? document.getElementById(id) : null;
  }
  function setState(text, kind) {
    var dot = byId('stDot'), label = byId('stText');
    if (dot) dot.className = 'dot ' + (kind || 'info');
    if (label) label.textContent = text;
  }
  function renderCurrent() {
    var box = byId('nowCard');
    if (!box) return;
    var title = currentTitle(), artist = currentArtist();
    var video = isVideoSong(lastSong);
    var html = '';
    if (title) {
      html += '<div class="song-title">' + esc(title) + '</div>' +
        '<div class="song-artist">' + (artist ? esc(artist) : '未标注歌手') + '</div>';
      if (video) {
        html += '<span class="badge video">曲库视频</span>';
        if (canOpenVideo()) {
          html += '<button class="primary" onclick="playCurrentVideo()">▶ 全屏播放本曲 MV</button>';
        } else {
          html += '<span class="hint">当前客户端不支持视频播放，可用下方外网搜索</span>';
        }
      } else {
        html += '<span class="badge">无本地画面</span>' +
          '<span class="hint">该曲目在曲库中没有视频文件，可用下方外网搜索</span>';
      }
    } else {
      html += '<div class="song-title muted">尚未播放歌曲</div>' +
        '<div class="song-artist">可在下方手工填写歌名与歌手，或从曲库选择</div>';
    }
    box.innerHTML = html;

    var t = byId('tTitle'), a = byId('tArtist');
    if (t && !t.value) t.value = title;
    if (a && !a.value) a.value = artist;
  }
  function renderSites() {
    var box = byId('siteBtns');
    if (!box) return;
    var c = loadCfg();
    box.innerHTML = c.sites.map(function (k) {
      return '<button class="site" onclick="searchSite(\'' + k + '\')">' + esc(NAMES[k]) + '</button>';
    }).join('') || '<span class="hint">请至少选择一个站点</span>';
    var boxes = document.querySelectorAll ? document.querySelectorAll('#siteBoxes input') : [];
    for (var i = 0; i < boxes.length; i++) {
      boxes[i].checked = c.sites.indexOf(boxes[i].getAttribute('data-site')) >= 0;
    }
    var note = byId('urlNote');
    if (note) {
      note.style.display = canOpenUrl() ? 'none' : 'block';
    }
  }
  function renderLocalVideos(songs) {
    var box = byId('localList');
    if (!box) return;
    var list = videoSongs(songs);
    if (!list.length) {
      box.innerHTML = '<div class="empty">曲库中暂未发现带画面的曲目</div>';
      return;
    }
    box.innerHTML = list.slice(0, 300).map(function (s) {
      var id = Number(s.id);
      var label = esc(s.title) + (s.artist ? ' — ' + esc(s.artist) : '');
      if (!canOpenVideo() || !Number.isFinite(id)) {
        return '<div class="item disabled">' + label + '</div>';
      }
      return '<button class="item" onclick="playVideo(' + id + ')">' + label + '</button>';
    }).join('');
  }

  // ---- 交互（供 HTML onclick 调用） ----
  function playCurrentVideo() {
    var v = currentVideo({ current_song: lastSong });
    if (!v) { setState('当前曲目没有本地画面', 'warn'); return; }
    return openLocal(v.id);
  }
  function playVideo(id) { return openLocal(Number(id)); }
  function searchSite(key) {
    var t = byId('tTitle'), a = byId('tArtist');
    var title = t ? t.value.trim() : '', artist = a ? a.value.trim() : '';
    if (!title && !artist) { setState('请先填写歌名或歌手，或开始播放一首歌曲', 'warn'); return; }
    var q = queryOf(title, artist);
    var url = siteUrl(key, q);
    if (!url) { setState('未找到该站点', 'warn'); return; }
    saveLast(title, artist);
    setState('正在打开 ' + NAMES[key], 'info');
    return openExternal(url);
  }
  function saveCfgFromUI() {
    var nodes = document.querySelectorAll ? document.querySelectorAll('#siteBoxes input:checked') : [];
    var sites = [];
    for (var i = 0; i < nodes.length; i++) sites.push(nodes[i].getAttribute('data-site'));
    var c = { sites: sites, remember: true };
    saveCfg(c);
    renderSites();
    setState('设置已保存', 'ok');
  }
  function scanLibrary() {
    var p = bridge();
    var box = byId('localList');
    if (box) box.innerHTML = '<div class="empty">正在扫描曲库…</div>';
    if (!p || typeof p.apiGet !== 'function') {
      renderLocalVideos([]);
      return Promise.resolve([]);
    }
    return p.apiGet('/api/v1/songs?limit=5000').then(function (d) {
      var songs = (d && (d.songs || d.data)) || [];
      renderLocalVideos(songs);
      return videoSongs(songs);
    }).catch(function (e) {
      if (box) box.innerHTML = '<div class="empty">曲库读取失败：' + esc(errMsg(e)) + '</div>';
      return [];
    });
  }

  // ---- 启动 ----
  function init() {
    var c = loadCfg();
    if (c.remember) {
      var last = loadLast();
      var t = byId('tTitle'), a = byId('tArtist');
      if (last && t && !t.value) t.value = last.title || '';
      if (last && a && !a.value) a.value = last.artist || '';
    }
    renderSites();
    renderCurrent();
    bindState();
    refreshInfo().then(scanLibrary);
  }

  var api = {
    queryOf: queryOf, siteUrl: siteUrl, isVideoSong: isVideoSong, videoSongs: videoSongs,
    currentVideo: currentVideo, esc: esc, errMsg: errMsg, openExternal: openExternal,
    openLocal: openLocal, getState: getState, onState: onState, loadCfg: loadCfg,
    saveCfg: saveCfg, saveLast: saveLast, loadLast: loadLast, canOpenVideo: canOpenVideo,
    canOpenUrl: canOpenUrl, refreshInfo: refreshInfo, renderLocalVideos: renderLocalVideos,
    playCurrentVideo: playCurrentVideo, playVideo: playVideo, searchSite: searchSite,
    saveCfgFromUI: saveCfgFromUI, scanLibrary: scanLibrary, init: init
  };
  // 供 HTML onclick 与测试使用
  for (var k in api) {
    if (Object.prototype.hasOwnProperty.call(api, k)) {
      globalThis[k] = api[k];
      window[k] = api[k];
    }
  }
  globalThis.__watchMvCore = api;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})();
