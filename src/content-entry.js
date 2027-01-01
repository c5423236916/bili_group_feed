/**
 * B 站首页（BewlyCat 页）内容脚本极简引导入口。
 * 动态导入 ES Module，保持零构建依赖，且仅在顶层窗口执行。
 */
(() => {
  if (window.top !== window) return;
  const moduleUrl = chrome.runtime.getURL('src/content-overlay.js');
  import(moduleUrl).catch((err) => {
    console.warn('[BiliGroupFeed] Overlay load skipped:', err?.message || 'unknown');
  });
})();
