/// <reference types="@songloft/plugin-sdk" />

// 观看 MV 后端：无服务端逻辑，全部能力走前端的 window.SongloftPlugin 宿主桥。
// 保留最小入口以满足插件规范。

globalThis.onInit = (() => {}) as any;
globalThis.onDeinit = (() => {}) as any;
globalThis.onHTTPRequest = (() => ({
  status: 200,
  headers: { 'Content-Type': 'application/json' },
  body: '{"ok":true}',
})) as any;
