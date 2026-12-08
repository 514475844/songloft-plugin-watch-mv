const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'app.js'), 'utf8');

function setup(opts = {}) {
  const state = {
    caps: opts.caps === undefined ? ['player', 'player.openVideo', 'plugin.openUrl'] : opts.caps,
    song: opts.song === undefined ? { id: 7, title: '测试曲', artist: '测试歌手', is_video: true } : opts.song,
    songs: opts.songs === undefined ? [] : opts.songs,
    opened: [], video: [], popup: [], status: [],
  };
  const els = {};
  function makeEl(id) {
    return {
      id, className: '', textContent: '', value: '', innerHTML: '', style: {},
      getAttribute(k) { return this['attr_' + k]; }, setAttribute(k, v) { this['attr_' + k] = v; },
    };
  }
  ['stDot', 'stText', 'nowCard', 'tTitle', 'tArtist', 'siteBtns', 'siteBoxes',
    'urlNote', 'localList'].forEach((id) => { els[id] = makeEl(id); });

  const localStorageData = Object.assign({}, opts.localStorage);
  const localStorage = {
    getItem: (k) => (k in localStorageData ? localStorageData[k] : null),
    setItem: (k, v) => { localStorageData[k] = String(v); },
  };

  const player = {
    getState: () => Promise.resolve({ current_song: state.song, is_playing: true }),
    onStateChange(cb) { state.onState = cb; },
    openVideo(arg) { state.video.push(arg); return opts.videoFail ? Promise.reject(new Error('native rejected')) : Promise.resolve(); },
  };
  const host = {
    getInfo: () => Promise.resolve({ capabilities: state.caps, version: '2.1.0', platform: 'android' }),
    openExternalUrl: opts.noOpenUrl ? undefined : (url) => {
      state.opened.push(url);
      return opts.openUrlFail ? Promise.reject(new Error('blocked')) : Promise.resolve();
    },
  };
  const plugin = {
    host, player,
    apiGet: (p) => { state.apiGetPath = p; return Promise.resolve({ songs: state.songs }); },
  };

  const document = {
    readyState: 'loading',
    getElementById: (id) => els[id] || null,
    addEventListener() {},
    querySelectorAll: () => [],
  };
  const sandbox = {
    console,
    document,
    localStorage,
    window: null,
    setTimeout, clearTimeout,
    URLSearchParams,
    encodeURIComponent,
    Promise, Error, String, Number, Array, Object, JSON, Date, Boolean,
  };
  // vm 沙箱里 window.open 由测试提供；降级路径要验证它被调用
  sandbox.open = (url, target) => { state.popup.push(url); };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  sandbox.SongloftPlugin = opts.noPlugin ? undefined : plugin;
  vm.runInContext(APP, sandbox);
  return { api: sandbox.__watchMvCore, els, state, plugin, localStorageData, sandbox };
}

// ---- 纯逻辑 ----
test('queryOf 拼歌名+歌手+MV，空值不产生多余空格', () => {
  const { api } = setup();
  assert.equal(api.queryOf('稻香', '周杰伦'), '稻香 周杰伦 MV');
  assert.equal(api.queryOf('  稻香  ', '  '), '稻香 MV');
  assert.equal(api.queryOf('', ''), '');
  assert.equal(api.queryOf(null, '周杰伦'), '周杰伦 MV');
});

test('siteUrl 为五个站点生成正确的搜索地址，未知站点返回 null', () => {
  const { api } = setup();
  assert.match(api.siteUrl('bilibili', '稻香 MV'), /^https:\/\/search\.bilibili\.com\/all\?keyword=/);
  assert.match(api.siteUrl('youku', '稻香 MV'), /^https:\/\/so\.youku\.com\/search_video\/q_/);
  assert.match(api.siteUrl('qq', '稻香 MV'), /^https:\/\/v\.qq\.com\/x\/search\/\?q=/);
  assert.match(api.siteUrl('iqiyi', '稻香 MV'), /^https:\/\/so\.iqiyi\.com\/so\/q_/);
  assert.match(api.siteUrl('mgtv', '稻香 MV'), /^https:\/\/so\.mgtv\.com\/so\/k-/);
  assert.ok(api.siteUrl('bilibili', 'A&B').includes(encodeURIComponent('A&B')));
  assert.equal(api.siteUrl('unknown', 'x'), null);
});

test('isVideoSong/videoSongs/currentVideo 只认 is_video 标记', () => {
  const { api } = setup();
  assert.equal(api.isVideoSong({ id: 1, is_video: true }), true);
  assert.equal(api.isVideoSong({ id: 1, is_video: false }), false);
  assert.equal(api.isVideoSong({ id: 1, isVideo: true }), true);
  assert.equal(api.isVideoSong(null), false);
  const list = api.videoSongs([{ id: 1, is_video: true }, { id: 2 }, { id: 3, is_video: false }]);
  assert.deepEqual(list.map((s) => s.id), [1]);
  assert.equal(api.currentVideo({ current_song: { id: 5, is_video: true } }).id, 5);
  assert.equal(api.currentVideo({ current_song: { id: 5 } }), null);
  assert.equal(api.currentVideo(null), null);
});

test('esc 转义 HTML，避免歌名注入', () => {
  const { api } = setup();
  assert.equal(api.esc('<img src=x onerror=1>'), '&lt;img src=x onerror=1&gt;');
  assert.equal(api.esc('"&\''), '&quot;&amp;&#39;');
});

// ---- 能力协商与外链 ----
test('refreshInfo 读能力，canOpenVideo/canOpenUrl 正确反映', async () => {
  const { api } = setup();
  await api.refreshInfo();
  assert.equal(api.canOpenVideo(), true);
  assert.equal(api.canOpenUrl(), true);
  const nocap = setup({ caps: ['player'] });
  await nocap.api.refreshInfo();
  assert.equal(nocap.api.canOpenVideo(), false);
  assert.equal(nocap.api.canOpenUrl(), false);
});

test('openExternal 优先走宿主正规接口，失败时降级新标签页', async () => {
  const a = setup();
  await a.api.openExternal('https://example.com/x');
  assert.equal(JSON.stringify(a.state.opened), JSON.stringify(['https://example.com/x']));
  assert.equal(a.state.popup.length, 0);

  const b = setup({ openUrlFail: true });
  await b.api.openExternal('https://example.com/y');
  assert.equal(JSON.stringify(b.state.popup), JSON.stringify(['https://example.com/y']));

  const c = setup({ noOpenUrl: true });
  await c.api.openExternal('https://example.com/z');
  assert.equal(JSON.stringify(c.state.popup), JSON.stringify(['https://example.com/z']));
});

test('openLocal 只传 id，缺能力时明确拒绝', async () => {
  const a = setup();
  await a.api.refreshInfo();
  await a.api.openLocal(42);
  assert.equal(JSON.stringify(a.state.video), JSON.stringify([{ id: 42 }]));
  const b = setup({ caps: ['player'] });
  await b.api.refreshInfo();
  await assert.rejects(() => b.api.openLocal(42), /尚未提供视频播放能力/);
});

test('playCurrentVideo 用当前歌曲 id，无本地画面时不调用原生', async () => {
  const a = setup();
  await a.api.refreshInfo();
  a.api.onState({ current_song: { id: 9, title: 'x', is_video: true } });
  await a.api.playCurrentVideo();
  assert.equal(JSON.stringify(a.state.video), JSON.stringify([{ id: 9 }]));

  const b = setup();
  b.api.onState({ current_song: { id: 9, title: 'x', is_video: false } });
  await b.api.playCurrentVideo();
  assert.equal(b.state.video.length, 0);
});

// ---- 曲库扫描与设置 ----
test('scanLibrary 读曲库并过滤出视频，路径正确', async () => {
  const songs = [{ id: 1, title: 'A', is_video: true }, { id: 2, title: 'B' }];
  const { api, state } = setup({ songs });
  const videos = await api.scanLibrary();
  assert.equal(state.apiGetPath, '/api/v1/songs?limit=5000');
  assert.equal(JSON.stringify(videos.map((s) => s.id)), JSON.stringify([1]));
});

test('loadCfg 过滤非法站点，缺省为 B站+腾讯', () => {
  const a = setup();
  assert.equal(JSON.stringify(a.api.loadCfg().sites), JSON.stringify(['bilibili', 'qq']));
  const b = setup({ localStorage: { 'watch-mv-cfg-v2': JSON.stringify({ sites: ['bilibili', 'bogus'] }) } });
  assert.equal(JSON.stringify(b.api.loadCfg().sites), JSON.stringify(['bilibili']));
});

test('saveLast/loadLast 记忆手工填写的歌名歌手', () => {
  const { api } = setup();
  api.saveLast('稻香', '周杰伦');
  assert.equal(JSON.stringify(api.loadLast()), JSON.stringify({ title: '稻香', artist: '周杰伦' }));
});

// ---- 发布前静态检查 ----
test('plugin.json 权限最小化、版本与下载地址一致', () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'));
  assert.deepEqual(m.permissions, ['storage']);
  assert.match(m.version, /^\d{4}\.\d{2}\.\d{2}\.\d+$/);
  assert.ok(m.download_url.includes(m.version));
  assert.equal(m.entryPath, 'watch-mv');
});

test('index.html 引用 app.js 与 style.css，打包脚本可改写', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'static', 'index.html'), 'utf8');
  assert.match(html, /<script src="js\/app\.js"><\/script>/);
  assert.match(html, /href="static\/css\/style\.css"/);
});

test('外链接口拒绝或同步抛错时降级新标签页', async () => {
  const vm = require('node:vm');
  const fs2 = require('node:fs');
  const code = fs2.readFileSync(path.join(__dirname, '..', 'static', 'js', 'app.js'), 'utf8');
  for (const impl of [() => Promise.reject(new Error('blocked')), () => { throw new Error('host bug'); }]) {
    const popup = [];
    const sandbox = {
      console, setTimeout, clearTimeout, Promise, Error, String, Number, Array, Object, JSON, Date, Boolean,
      encodeURIComponent, localStorage: { getItem: () => null, setItem() {} },
      document: { readyState: 'loading', addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
      open: (u) => popup.push(u),
    };
    sandbox.window = sandbox; sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    sandbox.SongloftPlugin = { host: { getInfo: () => Promise.resolve({ capabilities: [] }), openExternalUrl: impl } };
    await sandbox.__watchMvCore.openExternal('https://example.com/v');
    assert.equal(JSON.stringify(popup), JSON.stringify(['https://example.com/v']));
  }
});

test('显式清空站点选择后不再回退默认', () => {
  const vm = require('node:vm');
  const code = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'app.js'), 'utf8');
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Error, String, Number, Array, Object, JSON, Date, Boolean,
    encodeURIComponent, localStorage: { getItem: () => JSON.stringify({ sites: [] }), setItem() {} },
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    open() {},
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  assert.equal(JSON.stringify(sandbox.__watchMvCore.loadCfg().sites), JSON.stringify([]));
});
