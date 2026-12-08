// 本地打包脚本：复刻官方 @songloft/plugin-builder 的产物与 hash 算法。
// 产物：main.jsc（或 main.js）+ static/ + plugin.json(带 hash) + zip

import { build } from 'esbuild';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import {
  readFileSync, writeFileSync, mkdirSync, rmSync,
  readdirSync, statSync, renameSync, existsSync, unlinkSync, copyFileSync,
} from 'fs';
import { join, relative, dirname, basename, posix } from 'path';
import JSZip from 'jszip';

const cwd = process.cwd();
const outDir = join(cwd, 'dist');
const buildDir = join(outDir, '_build');
const sha256 = (d) => createHash('sha256').update(d).digest('hex');

function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const item of readdirSync(src)) {
    const s = join(src, item), d = join(dst, item);
    if (statSync(s).isDirectory()) copyDir(s, d);
    else copyFileSync(s, d);
  }
}

rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });

// 1. esbuild 编译后端
await build({
  entryPoints: [join(cwd, 'src', 'main.ts')],
  outfile: join(buildDir, 'main.js'),
  bundle: true, platform: 'neutral', format: 'iife', target: 'es2020', minify: true,
});
console.log('[1/5] esbuild OK');

// 2. jsc 编译（可选）
const jscPath = join(cwd, 'node_modules', '@songloft', 'jsc-win32-x64', 'bin', 'jsc.exe');
let mainFileName = 'main.js';
try {
  execFileSync(jscPath, [join(buildDir, 'main.js'), join(buildDir, 'main.jsc')], { stdio: 'pipe' });
  unlinkSync(join(buildDir, 'main.js'));
  mainFileName = 'main.jsc';
  console.log('[2/5] jsc OK -> main.jsc');
} catch (e) {
  console.log('[2/5] jsc 不可用，保留 main.js');
}

// 3. 复制 static / icon / bin / README
if (existsSync(join(cwd, 'static'))) copyDir(join(cwd, 'static'), join(buildDir, 'static'));
if (existsSync(join(cwd, 'icon.png'))) copyFileSync(join(cwd, 'icon.png'), join(buildDir, 'icon.png'));
if (existsSync(join(cwd, 'README.md'))) copyFileSync(join(cwd, 'README.md'), join(buildDir, 'README.md'));

// 4. bundle static/js/app.js + 静态资源 hash
const appJs = join(buildDir, 'static', 'js', 'app.js');
if (existsSync(appJs)) {
  await build({
    entryPoints: [appJs],
    outfile: join(buildDir, 'static', 'js', 'app.bundle.js'),
    bundle: true, platform: 'browser', format: 'iife', target: 'es2020', minify: true,
  });
  const idxPath = join(buildDir, 'static', 'index.html');
  if (existsSync(idxPath)) {
    let html = readFileSync(idxPath, 'utf-8');
    const bundleHash = sha256(readFileSync(join(buildDir, 'static', 'js', 'app.bundle.js'))).slice(0, 8);
    const before = html;
    html = html.replace(
      /<script\b[^>]*\bsrc="(?:static\/)?js\/app\.js"[^>]*><\/script>/,
      '<script src="static/js/app.bundle.js?v=' + bundleHash + '"></script>'
    );
    if (html === before) throw new Error('index.html 缺少 app.js 的 script 标签');
    writeFileSync(idxPath, html);
  }
  for (const f of readdirSync(join(buildDir, 'static', 'js'))) {
    if (f.endsWith('.js') && f !== 'app.bundle.js') unlinkSync(join(buildDir, 'static', 'js', f));
  }
  console.log('[3/5] static/js bundled');
}

function walk(dir) {
  const out = [];
  for (const item of readdirSync(dir)) {
    const p = join(dir, item);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const staticDir = join(buildDir, 'static');
if (existsSync(staticDir)) {
  const renameMap = new Map();
  const ASSET = /\.(woff2?|ttf|otf|eot|png|jpe?g|gif|svg|webp|ico|mp3|mp4|wav|ogg)$/i;
  const CSS = /\.css$/i;
  for (const f of walk(staticDir)) {
    const rel = posix.normalize(relative(staticDir, f).replace(/\\/g, '/'));
    if (!ASSET.test(f) && !CSS.test(f)) continue;
    const hash = sha256(readFileSync(f)).slice(0, 8);
    const dot = basename(rel).lastIndexOf('.');
    const name = basename(rel);
    const newBase = dot <= 0 ? `${name}.${hash}` : `${name.slice(0, dot)}.${hash}${name.slice(dot)}`;
    const dir = dirname(rel);
    const newRel = dir === '.' ? newBase : posix.join(dir, newBase);
    renameSync(f, join(staticDir, newRel));
    renameMap.set(rel, newRel);
  }
  const idxPath = join(staticDir, 'index.html');
  if (existsSync(idxPath)) {
    let html = readFileSync(idxPath, 'utf-8');
    for (const [oldR, newR] of renameMap.entries()) {
      html = html.split(basename(oldR)).join(basename(newR));
    }
    writeFileSync(idxPath, html);
  }
  console.log('[4/5] static hashed', renameMap.size, 'files');
}

// 5. hash + plugin.json + zip
const entryHash = sha256(readFileSync(join(buildDir, mainFileName)));
function canonicalZipHash(dir) {
  const entries = [];
  function w(d) {
    for (const item of readdirSync(d)) {
      const p = join(d, item);
      if (statSync(p).isDirectory()) w(p);
      else {
        const rel = posix.normalize(relative(dir, p).replace(/\\/g, '/'));
        if (rel === 'plugin.json') continue;
        entries.push({ path: rel, hash: sha256(readFileSync(p)) });
      }
    }
  }
  w(dir);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const h = createHash('sha256');
  for (const e of entries) h.update(e.path + '\n' + e.hash + '\n');
  return h.digest('hex');
}

const manifest = JSON.parse(readFileSync(join(cwd, 'plugin.json'), 'utf-8'));
const finalManifest = { ...manifest, main: mainFileName, entryHash, zipHash: '' };
writeFileSync(join(buildDir, 'plugin.json'), JSON.stringify(finalManifest, null, 2));
const zipHash = canonicalZipHash(buildDir);
finalManifest.zipHash = zipHash;
writeFileSync(join(buildDir, 'plugin.json'), JSON.stringify(finalManifest, null, 2));

const zip = new JSZip();
function addDir(zipObj, dir, prefix) {
  for (const item of readdirSync(dir)) {
    const p = join(dir, item);
    const zp = prefix ? `${prefix}/${item}` : item;
    if (statSync(p).isDirectory()) addDir(zipObj, p, zp);
    else zipObj.file(zp, readFileSync(p));
  }
}
addDir(zip, buildDir, '');
const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, `${manifest.entryPath}.jsplugin.zip`);
writeFileSync(zipPath, buf);

console.log('[5/5] BUILD OK');
console.log('  zip:', zipPath, (buf.length / 1024).toFixed(1), 'KB');
console.log('  entryHash:', entryHash);
console.log('  zipHash:', zipHash);
