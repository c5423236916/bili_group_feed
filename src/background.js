/**
 * 扩展后台 Service Worker：
 * 1. 注册严格限定于本扩展自身发起请求的 declarativeNetRequest 规则，
 *    为 api.bilibili.com 请求补全 Referer 与 Origin，绝不影响 B 站网页和 BewlyCat。
 * 2. 管理扩展图标点击行为（默认打开/复用独立聚合页，也支持右键或设置切换为 Chrome 侧边栏）。
 */

const HEADER_RULE_ID = 1001;
const MENU_OPEN_TAB = 'open-full-tab';
const MENU_OPEN_SIDEPANEL = 'open-sidepanel';
const STORAGE_KEY_ACTION_MODE = 'actionClickMode'; // 'tab' | 'sidepanel'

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
      id: MENU_OPEN_TAB,
      title: '在新标签页打开 B 站关注分组动态',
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
    const data = await chrome.storage.local.get({ [STORAGE_KEY_ACTION_MODE]: 'tab' });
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

chrome.action.onClicked.addListener(async () => {
  const data = await chrome.storage.local.get({ [STORAGE_KEY_ACTION_MODE]: 'tab' });
  if (data[STORAGE_KEY_ACTION_MODE] === 'sidepanel') {
    return;
  }
  await openOrFocusFeedTab();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === MENU_OPEN_TAB) {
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

  return false;
});
