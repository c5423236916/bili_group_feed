/**
 * 扩展后台 Service Worker：
 * 1. 注册严格限定于本扩展自身发起请求的 declarativeNetRequest 规则，
 *    为 api.bilibili.com 请求补全 Referer 与 Origin，绝不影响 B 站网页和 BewlyCat。
 * 2. 管理扩展图标点击行为：
 *    - 默认「B站页内」融合模式：在 BewlyCat 所在的 B 站首页直接展开/收起关注分组面板（同源打开视频默认有声）；
 *    - 也支持独立完整页与 Chrome 侧边栏（Side Panel）备用形态。
 * 3. 为页内融合模式安全提供内存态 bili_jct（绝不接触或暴露 SESSDATA）。
 */

const HEADER_RULE_ID = 1001;
const MENU_OPEN_OVERLAY = 'open-bili-overlay';
const MENU_OPEN_TAB = 'open-full-tab';
const MENU_OPEN_SIDEPANEL = 'open-sidepanel';
const STORAGE_KEY_ACTION_MODE = 'actionClickMode'; // 'overlay' | 'tab' | 'sidepanel'

/**
 * 判断 URL 是否为支持页内融合面板的 B 站首页（BewlyCat 主页面范围）。
 * 绝不匹配 /video/*、/bangumi/* 等播放页。
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isBiliHomeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    if (u.origin !== 'https://www.bilibili.com') return false;
    return u.pathname === '/' || u.pathname === '/index.html';
  } catch {
    return false;
  }
}

async function ensureApiHeaderRule() {
  const extId = chrome.runtime.id;
  const rule = {
    id: HEADER_RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'Referer',
          operation: 'set',
          value: 'https://www.bilibili.com/',
        },
        {
          header: 'Origin',
          operation: 'set',
          value: 'https://www.bilibili.com',
        },
      ],
    },
    condition: {
      initiatorDomains: [extId],
      requestDomains: ['api.bilibili.com'],
      resourceTypes: ['xmlhttprequest', 'other'],
    },
  };

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [HEADER_RULE_ID],
      addRules: [rule],
    });
  } catch (err) {
    console.warn('[BiliGroupFeed] Failed to update DNR rule:', err?.message || 'unknown');
  }
}

async function setupContextMenus() {
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_OPEN_OVERLAY,
      title: '在 B 站（BewlyCat）页内展开/收起关注分组',
      contexts: ['action'],
    });
    chrome.contextMenus.create({
      id: MENU_OPEN_TAB,
      title: '在独立标签页打开（备用）',
      contexts: ['action'],
    });
    chrome.contextMenus.create({
      id: MENU_OPEN_SIDEPANEL,
      title: '在浏览器侧边栏打开',
      contexts: ['action'],
    });
  } catch (err) {
    console.warn('[BiliGroupFeed] Context menu setup skipped:', err?.message || 'unknown');
  }
}

async function syncSidePanelBehavior() {
  try {
    const data = await chrome.storage.local.get({ [STORAGE_KEY_ACTION_MODE]: 'overlay' });
    const openOnClick = data[STORAGE_KEY_ACTION_MODE] === 'sidepanel';
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: openOnClick });
  } catch (err) {
    console.warn('[BiliGroupFeed] SidePanel behavior sync skipped:', err?.message || 'unknown');
  }
}

async function openOrFocusFeedTab() {
  const targetUrl = chrome.runtime.getURL('feed.html');
  const existingTabs = await chrome.tabs.query({ url: `${targetUrl}*` });
  const existing = existingTabs.find((tab) => {
    try {
      const u = new URL(tab.url || '');
      return u.searchParams.get('view') !== 'sidepanel';
    } catch {
      return true;
    }
  });

  if (existing && typeof existing.id === 'number') {
    await chrome.tabs.update(existing.id, { active: true });
    if (typeof existing.windowId === 'number') {
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    return;
  }

  await chrome.tabs.create({ url: targetUrl });
}

async function trySendOverlayMessage(tabId, type) {
  try {
    const resp = await chrome.tabs.sendMessage(tabId, { type });
    return Boolean(resp?.ok);
  } catch {
    return false;
  }
}

/**
 * 优先在当前或已有 B 站首页（BewlyCat 页）内切换关注分组浮层；
 * 若当前没有打开 B 站首页，则新建 B 站首页并自动展开关注分组面板。
 */
async function openOrToggleBiliOverlay(activeTab = null) {
  // 1. 当前标签页本身就是 B 站首页 -> 直接原地切换展开/收起
  if (activeTab && typeof activeTab.id === 'number' && isBiliHomeUrl(activeTab.url)) {
    const sent = await trySendOverlayMessage(activeTab.id, 'TOGGLE_OVERLAY');
    if (sent) return;
    // 刚重载扩展、旧标签页尚未注入时，刷新并带参自动展开，或打开新 B 站页
    await chrome.tabs.update(activeTab.id, { url: 'https://www.bilibili.com/?bgf_open=1' });
    return;
  }

  // 2. 在已打开的标签页中查找 B 站首页
  const homeTabs = await chrome.tabs.query({
    url: ['https://www.bilibili.com/', 'https://www.bilibili.com/?*', 'https://www.bilibili.com/index.html*'],
  });
  const targetHome = homeTabs.find((t) => typeof t.id === 'number' && isBiliHomeUrl(t.url));
  if (targetHome) {
    await chrome.tabs.update(targetHome.id, { active: true });
    if (typeof targetHome.windowId === 'number') {
      await chrome.windows.update(targetHome.windowId, { focused: true });
    }
    const sent = await trySendOverlayMessage(targetHome.id, 'OPEN_OVERLAY');
    if (!sent) {
      await chrome.tabs.update(targetHome.id, { url: 'https://www.bilibili.com/?bgf_open=1' });
    }
    return;
  }

  // 3. 尚未打开 B 站首页 -> 新开 B 站首页并自动展开关注分组浮层
  await chrome.tabs.create({ url: 'https://www.bilibili.com/?bgf_open=1' });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureApiHeaderRule();
  setupContextMenus();
  syncSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  ensureApiHeaderRule();
  syncSidePanelBehavior();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[STORAGE_KEY_ACTION_MODE]) {
    syncSidePanelBehavior();
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  const data = await chrome.storage.local.get({ [STORAGE_KEY_ACTION_MODE]: 'overlay' });
  const mode = data[STORAGE_KEY_ACTION_MODE];
  if (mode === 'sidepanel') {
    return;
  }
  if (mode === 'tab') {
    await openOrFocusFeedTab();
    return;
  }
  await openOrToggleBiliOverlay(tab);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === MENU_OPEN_OVERLAY) {
    await openOrToggleBiliOverlay(tab);
  } else if (info.menuItemId === MENU_OPEN_TAB) {
    await openOrFocusFeedTab();
  } else if (info.menuItemId === MENU_OPEN_SIDEPANEL) {
    if (tab && typeof tab.windowId === 'number') {
      try {
        await chrome.sidePanel.open({ windowId: tab.windowId });
      } catch (err) {
        console.warn('[BiliGroupFeed] Open sidePanel failed:', err?.message || 'unknown');
      }
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (sender?.id && sender.id !== chrome.runtime.id) return false;

  if (msg.type === 'OPEN_FULL_TAB') {
    openOrFocusFeedTab()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'open failed' }));
    return true;
  }

  if (msg.type === 'ENSURE_HEADER_RULE') {
    ensureApiHeaderRule()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'rule failed' }));
    return true;
  }

  if (msg.type === 'GET_BILI_CSRF') {
    chrome.cookies
      .get({ url: 'https://www.bilibili.com', name: 'bili_jct' })
      .then((cookie) => sendResponse({ ok: Boolean(cookie?.value), token: cookie?.value || '' }))
      .catch(() => sendResponse({ ok: false, token: '' }));
    return true;
  }

  return false;
});
