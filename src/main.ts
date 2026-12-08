/// <reference types="@songloft/plugin-sdk" />

// 观看 MV 后端：曲库列表通过官方 songloft.songs.list 分页读取。
// 前端 apiGet 只能访问插件自己的 /api 路径，因此这里提供 /api/songs 供前端取数。
const PAGE_SIZE = 500;
const MAX_PAGES = 40; // 上限 20000 首，防止异常宿主死循环

async function readAllSongs(): Promise<any[]> {
  const all: any[] = [];
  const api = (globalThis as any).songloft;
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await api.songs.list({ limit: PAGE_SIZE, offset: page * PAGE_SIZE });
    const rows = Array.isArray(batch) ? batch : [];
    for (const song of rows) all.push(song);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

globalThis.onInit = (() => {}) as any;
globalThis.onDeinit = (() => {}) as any;
globalThis.onHTTPRequest = (async (req: any) => {
  const path = req && typeof req.path === 'string' ? req.path : '';
  if (path === '/api/songs') {
    try {
      const songs = await readAllSongs();
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ songs }),
      };
    } catch (e) {
      return {
        statusCode: 500,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: String(e) }),
      };
    }
  }
  return {
    statusCode: 404,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'not found' }),
  };
}) as any;
