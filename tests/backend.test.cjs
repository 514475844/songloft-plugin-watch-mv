const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
const COMPILED = esbuild.transformSync(SRC, { loader: 'ts', format: 'iife', target: 'es2020' }).code;

function setup(pages) {
  const calls = [];
  let page = 0;
  const sandbox = {
    JSON, Array, String, Object, Promise, Error, Math,
    console,
    songloft: {
      songs: {
        list: async (opts) => {
          calls.push(opts);
          const rows = pages[page++] || [];
          return rows;
        },
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(COMPILED, sandbox);
  return { api: sandbox, calls };
}

test('onHTTPRequest /api/songs 分页读全库，返回 songs 数组', async () => {
  const full = Array.from({ length: 501 }, (_, i) => ({ id: i + 1, is_video: i % 2 === 0 }));
  const { api, calls } = setup([full.slice(0, 500), full.slice(500)]);
  const res = await api.onHTTPRequest({ method: 'GET', path: '/api/songs' });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.songs.length, 501);
  assert.equal(JSON.stringify(calls), JSON.stringify([{ limit: 500, offset: 0 }, { limit: 500, offset: 500 }]));
});

test('onHTTPRequest 空曲库返回空数组，不报错', async () => {
  const { api } = setup([[]]);
  const res = await api.onHTTPRequest({ path: '/api/songs' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { songs: [] });
});

test('onHTTPRequest 其他路径返回 404', async () => {
  const { api, calls } = setup([[]]);
  const res = await api.onHTTPRequest({ path: '/api/v1/songs' });
  assert.equal(res.statusCode, 404);
  assert.equal(calls.length, 0);
});

test('onHTTPRequest 底层读库失败返回 500', async () => {
  const sandbox = {
    JSON, Array, String, Object, Promise, Error, Math, console,
    songloft: { songs: { list: async () => { throw new Error('db down'); } } },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(COMPILED, sandbox);
  const res = await sandbox.onHTTPRequest({ path: '/api/songs' });
  assert.equal(res.statusCode, 500);
  assert.match(JSON.parse(res.body).error, /db down/);
});
