/**
 * BewlyCat / B 站首页同源无缝融合模块。
 *
 * 1. 优先模式（BewlyCat 原生 Tab 栏无缝嵌入）：
 *    - 自动定位 BewlyCat Shadow DOM (#bewly) 中的首页标签栏（个性推荐 / 正在关注 / ... / 直播）；
 *    - 复刻原生 Tab 样式，在末尾紧邻插入「关注分组」标签；
 *    - 点击后保持 BewlyCat 顶栏、Tab 栏与右侧 Dock 整体框架不动，仅在下方视频区以独立 Shadow DOM
 *      呈现分组侧栏 + 视频网格，切回任意原生 Tab 零刷新瞬间还原。
 * 2. 兜底模式（原版 B 站首页或未开启 BewlyCat）：
 *    - 自动显示左下角可拖拽悬浮胶囊按钮，点击以全屏同源浮层展开。
 * 两种模式均运行在 https://www.bilibili.com/ 同源下，点击视频卡片默认有声播放。
 */
import { createFeedController } from './feed-controller.js';
import { buildFeedAppDom } from './ui/feed-dom.js';
import { createStaticSvg, el } from './utils/safe-dom.js';

const FALLBACK_HOST_ID = 'bili-group-feed-host';
const EMBED_HOST_ID = 'bgf-embedded-host';
const BGF_TAB_ATTR = 'data-bgf-tab';
const BGF_TABLIST_ACTIVE_ATTR = 'data-bgf-tablist-active';
const BGF_INDICATOR_ATTR = 'data-bgf-indicator';
const BGF_TAB_STYLE_ID = 'bgf-bewly-tab-sync-style';
const STORAGE_KEY_FAB_POS = 'overlayFabPosition';

const FAB_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/><line x1="17" y1="9" x2="22" y2="9"/><line x1="17" y1="13" x2="22" y2="13"/></svg>';

const BEWLY_HOME_TAB_LABELS = new Set([
  '个性推荐',
  '正在关注',
  '订阅剧集',
  '热门视频',
  '每周必看',
  '排行',
  '直播',
  'For You',
  'Following',
  'Subscribed Series',
  'Trending',
  'Weekly',
  'Ranking',
  'Live',
]);

function isSupportedHomePath() {
  return window.location.pathname === '/' || window.location.pathname === '/index.html';
}

function detectHostDarkMode() {
  const htmlEl = document.documentElement;
  if (htmlEl.classList.contains('dark')) return true;
  if (htmlEl.classList.contains('bewly-design') || document.getElementById('bewly')) {
    return false;
  }
  return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function clampFabPosition(left, top, width, height) {
  const margin = 10;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  return {
    left: Math.min(maxLeft, Math.max(margin, Math.round(left))),
    top: Math.min(maxTop, Math.max(margin, Math.round(top))),
  };
}

function findBewlyShadowRoot() {
  const bewlyEl = document.getElementById('bewly');
  if (bewlyEl?.shadowRoot) {
    return bewlyEl.shadowRoot;
  }
  for (const child of document.documentElement.children) {
    if (child.id === FALLBACK_HOST_ID) continue;
    if (child.shadowRoot && child.shadowRoot.querySelector('button, a')) {
      return child.shadowRoot;
    }
  }
  return null;
}

function isElementVisible(node) {
  if (!node || typeof node.getBoundingClientRect !== 'function') return false;
  const rect = node.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * 向上查找两个节点的最近公共祖先（限定在同一个 ShadowRoot / Document 内），
 * 并分别返回它们在公共祖先下的直接子分支节点。
 */
function findLowestCommonAncestorBranches(nodeA, nodeB) {
  if (!nodeA || !nodeB || nodeA === nodeB) return null;
  const ancestorsA = [];
  let cur = nodeA;
  while (cur && !(cur instanceof ShadowRoot)) {
    ancestorsA.push(cur);
    cur = cur.parentElement;
  }
  const setA = new Set(ancestorsA);

  let prevB = null;
  cur = nodeB;
  while (cur && !(cur instanceof ShadowRoot)) {
    if (setA.has(cur)) {
      const idxA = ancestorsA.indexOf(cur);
      const branchA = idxA > 0 ? ancestorsA[idxA - 1] : null;
      const branchB = prevB;
      if (branchA && branchB && branchA !== branchB) {
        return { lca: cur, branchA, branchB };
      }
      return null;
    }
    prevB = cur;
    cur = cur.parentElement;
  }
  return null;
}

/**
 * 在 BewlyCat Shadow DOM 中定位当前首页真正的「下方视频列表区」锚点，
 * 用于与 Tab 栏求最近公共祖先（LCA），确保 100% 精准分离菜单栏与原视频区。
 */
function findBewlyVideoFeedAnchor(bewlyRoot, tabListEl) {
  const tabRect = tabListEl.getBoundingClientRect();

  // 1. 优先找包含视频卡片链接且不包含 tabListEl 的最近内容容器
  const videoLinks = bewlyRoot.querySelectorAll('a[href*="/video/"], a[href*="/bangumi/play/"]');
  const validLinks = [];
  for (const a of videoLinks) {
    if (tabListEl.contains(a) || a.contains(tabListEl)) continue;
    if (a.closest('.top-bar, .top-bar-container, [class*="dock"], [class*="Dock"]')) continue;
    const r = a.getBoundingClientRect();
    if (r.width >= 100 && r.height >= 60 && r.top >= tabRect.bottom - 24) {
      validLinks.push(a);
      if (validLinks.length >= 6) break;
    }
  }
  if (validLinks.length > 0) {
    // 若有多个视频卡片，取前两个的 LCA（一般就是视频网格容器），否则取第一个卡片向上 2 层
    if (validLinks.length >= 2) {
      const pair = findLowestCommonAncestorBranches(validLinks[0], validLinks[1]);
      if (pair?.lca && !pair.lca.contains(tabListEl)) {
        return pair.lca;
      }
    }
    return validLinks[0];
  }

  // 2. 兜底：查找不包含 tabListEl 的 <main> 区域
  const mains = bewlyRoot.querySelectorAll('main');
  for (const m of mains) {
    if (!m.contains(tabListEl) && !tabListEl.contains(m) && isElementVisible(m)) {
      return m;
    }
  }

  return null;
}

/**
 * 在 BewlyCat 的 Shadow DOM 中定位首页 Tab 栏（个性推荐 / 正在关注 / ... / 直播）
 * 及 Tab 栏所在的行级头部块（headerBlock）与其下方真正的视频内容区。
 */
function findBewlyHomeTabContext(bewlyRoot) {
  if (!bewlyRoot) return null;

  const candidates = bewlyRoot.querySelectorAll('button, a, [role="tab"]');
  const groupsByList = new Map();

  for (const btn of candidates) {
    if (btn.hasAttribute(BGF_TAB_ATTR) || btn.closest(`[${BGF_TAB_ATTR}="1"]`)) continue;
    const text = (btn.textContent || '').trim();
    if (!text || text.length > 24 || !BEWLY_HOME_TAB_LABELS.has(text)) continue;

    // 排除顶栏（top-bar）和侧边 Dock 内的同名按钮
    if (btn.closest('.top-bar, .top-bar-container, [class*="dock"], [class*="Dock"]')) continue;
    if (!isElementVisible(btn)) continue;

    const rect = btn.getBoundingClientRect();
    if (rect.height > 58) continue;

    const parent = btn.parentElement;
    if (!parent) continue;

    let itemEl = btn;
    let listEl = parent;
    if (parent.tagName === 'LI' && parent.parentElement) {
      itemEl = parent;
      listEl = parent.parentElement;
    }

    const entry = groupsByList.get(listEl) || [];
    entry.push({ itemEl, btnEl: btn, text });
    groupsByList.set(listEl, entry);
  }

  let bestListEl = null;
  let bestTabs = [];
  for (const [listEl, items] of groupsByList.entries()) {
    if (items.length >= 2 && items.length > bestTabs.length) {
      bestListEl = listEl;
      bestTabs = items;
    }
  }

  if (!bestListEl || bestTabs.length < 2) {
    return null;
  }

  // 方式 A（最精准）：通过 Tab 栏与真实视频区域的 LCA 精确分离菜单栏整行（headerBlock）和视频区（feedBranch）
  let headerBlock = null;
  let homeContainer = null;
  let primaryFeedBranch = null;

  const videoAnchor = findBewlyVideoFeedAnchor(bewlyRoot, bestListEl);
  if (videoAnchor) {
    const split = findLowestCommonAncestorBranches(bestListEl, videoAnchor);
    if (split && split.branchA.getBoundingClientRect().height <= 160) {
      homeContainer = split.lca;
      headerBlock = split.branchA;
      primaryFeedBranch = split.branchB;
    }
  }

  // 方式 B（视频尚未渲染完成时的兜底）：向上查找垂直堆叠的父容器（跳过横排 flex 与多列 grid）
  if (!homeContainer) {
    let cur = bestListEl;
    for (let depth = 0; depth < 8; depth += 1) {
      const parent = cur.parentElement;
      if (!parent || parent instanceof ShadowRoot) break;

      const parentStyle = window.getComputedStyle(parent);
      const isHorizontalLayout =
        (parentStyle.display.includes('flex') && !parentStyle.flexDirection.startsWith('column')) ||
        (parentStyle.display.includes('grid') &&
          parentStyle.gridTemplateColumns.trim().split(/\s+/).length > 1);

      if (!isHorizontalLayout) {
        const afterSiblings = collectFeedSiblings(parent, cur);
        const hasSubstantialFeed = afterSiblings.some((s) => s.getBoundingClientRect().height >= 160);
        if (hasSubstantialFeed && cur.getBoundingClientRect().height <= 160) {
          headerBlock = cur;
          homeContainer = parent;
          primaryFeedBranch = afterSiblings[0] || null;
          break;
        }
      }

      if (parent.querySelector('.top-bar, .top-bar-container')) {
        break;
      }
      cur = parent;
    }
  }

  if (!homeContainer || !headerBlock) {
    return null;
  }

  return {
    bewlyRoot,
    tabListEl: bestListEl,
    nativeTabs: bestTabs,
    headerBlock,
    homeContainer,
    primaryFeedBranch,
  };
}

function collectFeedSiblings(homeContainer, headerBlock) {
  const siblings = [];
  let passedHeader = false;
  for (const child of homeContainer.children) {
    if (child === headerBlock) {
      passedHeader = true;
      continue;
    }
    if (!passedHeader) continue;
    if (child.id === EMBED_HOST_ID) continue;
    const tag = child.tagName;
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'LINK' || tag === 'TEMPLATE') continue;
    siblings.push(child);
  }
  return siblings;
}

/**
 * 对比原生 Tab 按钮的 class 集合，动态提取 BewlyCat 的「选中态类名」与「未选中态类名」，
 * 避免硬编码脆弱类名，完美适配浅色/深色及任意主题色。
 */
function analyzeTabClasses(nativeTabs) {
  const buttons = nativeTabs.map((t) => t.btnEl);
  const total = buttons.length;
  const classFreq = new Map();

  for (const btn of buttons) {
    for (const cls of btn.classList) {
      classFreq.set(cls, (classFreq.get(cls) || 0) + 1);
    }
  }

  // 找出拥有「唯一出现 class」或视觉背景与众不同的当前选中原生按钮
  let activeBtn = null;
  let maxUniqueCount = 0;
  for (const btn of buttons) {
    let uniqueCount = 0;
    for (const cls of btn.classList) {
      if (classFreq.get(cls) === 1) uniqueCount += 1;
    }
    if (uniqueCount > maxUniqueCount) {
      maxUniqueCount = uniqueCount;
      activeBtn = btn;
    }
  }

  // 若类名全部一致（如通过内联样式/属性区分），通过背景色或 aria-selected 检测选中态
  if (!activeBtn) {
    activeBtn =
      buttons.find((b) => b.getAttribute('aria-selected') === 'true') ||
      buttons.find((b) => {
        const bg = window.getComputedStyle(b).backgroundColor;
        return bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
      }) ||
      buttons[0];
  }

  const inactiveBtn = buttons.find((b) => b !== activeBtn) || buttons[buttons.length - 1];
  const activeOnlyClasses = [];
  const inactiveOnlyClasses = [];
  const baseClasses = [];

  for (const cls of activeBtn.classList) {
    const count = classFreq.get(cls) || 0;
    if (count === 1) {
      activeOnlyClasses.push(cls);
    } else if (count >= total - 1) {
      baseClasses.push(cls);
    }
  }
  for (const cls of inactiveBtn.classList) {
    const count = classFreq.get(cls) || 0;
    if (count === total - 1 && !activeBtn.classList.contains(cls)) {
      inactiveOnlyClasses.push(cls);
    } else if (count >= total - 1 && !baseClasses.includes(cls)) {
      baseClasses.push(cls);
    }
  }

  const activeComputed = window.getComputedStyle(activeBtn);
  const inactiveTextEl =
    inactiveBtn.firstElementChild && inactiveBtn.children.length === 1
      ? inactiveBtn.firstElementChild
      : inactiveBtn;
  const inactiveComputed = window.getComputedStyle(inactiveTextEl);
  const activeTextEl =
    activeBtn.firstElementChild && activeBtn.children.length === 1
      ? activeBtn.firstElementChild
      : activeBtn;
  const activeTextComputed = window.getComputedStyle(activeTextEl);

  // 逐层探测当前高亮原生 Tab 真实的浅蓝底色（可能画在 btn、子 span 或父 li 上）
  let detectedActiveBg = activeComputed.backgroundColor;
  if (!detectedActiveBg || detectedActiveBg === 'rgba(0, 0, 0, 0)' || detectedActiveBg === 'transparent') {
    const parentBg = activeBtn.parentElement
      ? window.getComputedStyle(activeBtn.parentElement).backgroundColor
      : '';
    if (parentBg && parentBg !== 'rgba(0, 0, 0, 0)' && parentBg !== 'transparent') {
      detectedActiveBg = parentBg;
    } else {
      const childBg = activeTextComputed.backgroundColor;
      if (childBg && childBg !== 'rgba(0, 0, 0, 0)' && childBg !== 'transparent') {
        detectedActiveBg = childBg;
      }
    }
  }

  return {
    activeBtn,
    inactiveBtn,
    baseClasses,
    activeOnlyClasses,
    inactiveOnlyClasses,
    fallbackActiveStyle: {
      backgroundColor: detectedActiveBg,
      color: activeTextComputed.color || activeComputed.color,
      fontWeight: activeTextComputed.fontWeight || activeComputed.fontWeight,
    },
    fallbackInactiveStyle: {
      backgroundColor: inactiveComputed.backgroundColor,
      color: inactiveComputed.color,
      fontWeight: inactiveComputed.fontWeight,
    },
  };
}

/**
 * 向 BewlyCat Shadow DOM 注入严格限定于 [data-bgf-tablist-active="1"] 的样式规则：
 * 仅在「关注分组」激活期间压制原生 Tab（含 li / button / span / 伪元素 / 滑块）的选中高亮，
 * 退出「关注分组」移除属性后 0ms 无损还原 BewlyCat 原生视觉，绝不修改 Vue 节点状态。
 */
function ensureBewlyTabSyncStyle(bewlyRoot) {
  if (!bewlyRoot || bewlyRoot.getElementById(BGF_TAB_STYLE_ID)) return;
  const styleEl = document.createElement('style');
  styleEl.id = BGF_TAB_STYLE_ID;
  styleEl.textContent = `
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"]),
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"]) * {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      color: var(--bgf-bewly-inactive-color, inherit) !important;
      font-weight: var(--bgf-bewly-inactive-weight, 400) !important;
    }
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"])::before,
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"])::after,
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"]) *::before,
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"]) *::after {
      opacity: 0 !important;
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
    }
    [${BGF_INDICATOR_ATTR}="1"] {
      opacity: 0 !important;
      visibility: hidden !important;
    }
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"]):hover,
    [${BGF_TABLIST_ACTIVE_ATTR}="1"] > :not([${BGF_TAB_ATTR}="1"]) button:hover {
      background-color: var(--bgf-bewly-hover-bg, rgba(128, 128, 128, 0.1)) !important;
    }
  `;
  bewlyRoot.appendChild(styleEl);
}

/**
 * 复刻原生 Tab DOM 结构创建「关注分组」标签按钮（严格零 innerHTML）。
 */
function createNativeStyleTab(tabListEl, nativeTabs, styleSig) {
  const templateEntry =
    nativeTabs.find((t) => t.btnEl === styleSig.inactiveBtn) || nativeTabs[nativeTabs.length - 1];
  const isWrappedInLi = templateEntry.itemEl !== templateEntry.btnEl;

  const btnAttrs = {};
  if (templateEntry.btnEl.tagName === 'BUTTON') {
    btnAttrs.type = 'button';
  }
  btnAttrs[BGF_TAB_ATTR] = '1';
  btnAttrs.title = '按关注分组聚合查看最新视频（Alt+G）';

  const inactiveClasses = [...styleSig.baseClasses, ...styleSig.inactiveOnlyClasses];
  const btnEl = el(templateEntry.btnEl.tagName.toLowerCase(), {
    className: inactiveClasses.join(' '),
    attrs: btnAttrs,
  });

  // 若原生按钮内部以 <span> 包裹文本，同步复刻 span 结构以保持行高/字重 100% 一致
  const firstChildEl = templateEntry.btnEl.firstElementChild;
  if (firstChildEl && firstChildEl.tagName === 'SPAN' && templateEntry.btnEl.children.length === 1) {
    btnEl.appendChild(
      el('span', {
        className: firstChildEl.className || '',
        text: '关注分组',
      })
    );
  } else {
    btnEl.textContent = '关注分组';
  }

  let itemEl = btnEl;
  if (isWrappedInLi) {
    itemEl = el(
      templateEntry.itemEl.tagName.toLowerCase(),
      {
        className: templateEntry.itemEl.className || '',
        attrs: { [BGF_TAB_ATTR]: '1' },
      },
      btnEl
    );
  }

  tabListEl.appendChild(itemEl);
  return { itemEl, btnEl };
}

function mountOverlaySystem() {
  if (!isSupportedHomePath()) return;
  if (document.getElementById(FALLBACK_HOST_ID)) return;

  // ===== 1. 兜底系统（原版 B 站首页或 BewlyCat 未挂载时的左下角悬浮按钮 + 全屏浮层） =====
  const fallbackHost = document.createElement('div');
  fallbackHost.id = FALLBACK_HOST_ID;
  fallbackHost.style.cssText =
    'position:fixed;inset:0;width:0;height:0;overflow:visible;z-index:2147483640;pointer-events:none;';

  const fallbackShadow = fallbackHost.attachShadow({ mode: 'open' });
  const fallbackStyleLink = el('link', {
    attrs: {
      rel: 'stylesheet',
      href: chrome.runtime.getURL('src/styles/feed.css'),
    },
  });
  fallbackShadow.appendChild(fallbackStyleLink);

  const fallbackRoot = el('div', {
    className: 'bgf-root',
    attrs: { style: 'visibility: hidden;' },
    dataset: { theme: 'auto', resolvedTheme: detectHostDarkMode() ? 'dark' : 'light' },
  });

  const revealFallback = () => {
    fallbackRoot.style.visibility = '';
  };
  fallbackStyleLink.addEventListener('load', revealFallback, { once: true });
  fallbackStyleLink.addEventListener('error', revealFallback, { once: true });
  setTimeout(revealFallback, 350);

  const fabBtn = el(
    'button',
    {
      className: 'bgf-fab',
      attrs: {
        type: 'button',
        title: '打开 B 站关注分组动态（快捷键 Alt+G，可拖动调整位置）',
        'aria-label': '打开关注分组动态',
      },
    },
    el('span', { className: 'bgf-fab-icon' }, createStaticSvg(FAB_ICON_SVG)),
    el('span', { className: 'bgf-fab-label', text: '关注分组' })
  );

  // 若页面已存在 BewlyCat，先暂隐左下角按钮，避免加载瞬间闪一下；探测不到 Tab 栏时再展示
  if (document.getElementById('bewly') || document.documentElement.classList.contains('bewly-design')) {
    fabBtn.hidden = true;
  }

  let fallbackOpen = false;
  let savedHtmlOverflow = '';
  let savedBodyOverflow = '';
  let fallbackController = null;
  let fallbackPanel = null;

  function resolveThemeAttr(prefTheme) {
    if (prefTheme === 'dark') return 'dark';
    if (prefTheme === 'light') return 'light';
    return detectHostDarkMode() ? 'dark' : 'light';
  }

  function ensureFallbackController() {
    if (fallbackController) return fallbackController;
    const built = buildFeedAppDom({
      logoUrl: chrome.runtime.getURL('icons/icon48.png'),
      mode: 'overlay',
    });
    fallbackPanel = el(
      'div',
      {
        className: 'bgf-overlay',
        attrs: { hidden: '', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'B站关注分组动态' },
      },
      built.appShell,
      built.organizerModal,
      built.toastContainer
    );
    fallbackRoot.appendChild(fallbackPanel);

    fallbackPanel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (fallbackController.isOrganizerOpen()) {
          fallbackController.closeOrganizer();
        } else {
          closeFallbackOverlay();
        }
        return;
      }
      if (!(e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyG')) {
        e.stopPropagation();
      }
    });

    fallbackController = createFeedController({
      dom: built.dom,
      themeTarget: fallbackRoot,
      mode: 'overlay',
      sameOrigin: true,
      onClose: closeFallbackOverlay,
      onThemeApplied: (theme) => {
        fallbackRoot.setAttribute('data-resolved-theme', resolveThemeAttr(theme));
      },
    });
    return fallbackController;
  }

  function openFallbackOverlay() {
    const ctrl = ensureFallbackController();
    if (fallbackOpen) return;
    fallbackOpen = true;
    savedHtmlOverflow = document.documentElement.style.overflow;
    savedBodyOverflow = document.body ? document.body.style.overflow : '';
    document.documentElement.style.overflow = 'hidden';
    if (document.body) {
      document.body.style.overflow = 'hidden';
    }
    fabBtn.hidden = true;
    fallbackPanel.hidden = false;
    ctrl.ensureInitialized();
  }

  function closeFallbackOverlay() {
    if (!fallbackOpen) return;
    fallbackOpen = false;
    if (fallbackPanel) fallbackPanel.hidden = true;
    if (!embeddedState.mounted) {
      fabBtn.hidden = false;
    }
    document.documentElement.style.overflow = savedHtmlOverflow;
    if (document.body) {
      document.body.style.overflow = savedBodyOverflow;
    }
  }

  fallbackRoot.appendChild(fabBtn);
  fallbackShadow.appendChild(fallbackRoot);
  document.documentElement.appendChild(fallbackHost);

  // 兜底悬浮按钮拖拽与位置记忆
  let customPos = null;
  let dragging = false;
  let dragMoved = false;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let fabStartLeft = 0;
  let fabStartTop = 0;

  function applyFabPosition(pos) {
    if (!pos) return;
    const rect = fabBtn.getBoundingClientRect();
    const width = rect.width || 118;
    const height = rect.height || 42;
    const clamped = clampFabPosition(pos.left, pos.top, width, height);
    customPos = clamped;
    fabBtn.style.left = `${clamped.left}px`;
    fabBtn.style.top = `${clamped.top}px`;
    fabBtn.style.right = 'auto';
    fabBtn.style.bottom = 'auto';
  }

  chrome.storage.local
    .get({ [STORAGE_KEY_FAB_POS]: null })
    .then((saved) => {
      const pos = saved[STORAGE_KEY_FAB_POS];
      if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
        applyFabPosition(pos);
      }
    })
    .catch(() => {});

  fabBtn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    dragMoved = false;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
    const rect = fabBtn.getBoundingClientRect();
    fabStartLeft = rect.left;
    fabStartTop = rect.top;
    fabBtn.setPointerCapture(e.pointerId);
  });

  fabBtn.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - pointerStartX;
    const dy = e.clientY - pointerStartY;
    if (!dragMoved && Math.hypot(dx, dy) > 5) {
      dragMoved = true;
      fabBtn.classList.add('is-dragging');
    }
    if (dragMoved) {
      applyFabPosition({ left: fabStartLeft + dx, top: fabStartTop + dy });
    }
  });

  fabBtn.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    fabBtn.classList.remove('is-dragging');
    if (fabBtn.hasPointerCapture(e.pointerId)) {
      fabBtn.releasePointerCapture(e.pointerId);
    }
    if (dragMoved && customPos) {
      chrome.storage.local.set({ [STORAGE_KEY_FAB_POS]: customPos }).catch(() => {});
    }
  });

  fabBtn.addEventListener('click', () => {
    if (dragMoved) {
      dragMoved = false;
      return;
    }
    if (fallbackOpen) closeFallbackOverlay();
    else openFallbackOverlay();
  });

  // ===== 2. 主模式：BewlyCat 首页 Tab 栏无缝嵌入 + 仅替换下方视频区 =====
  const embeddedState = {
    mounted: false,
    active: false,
    bewlyRoot: null,
    tabListEl: null,
    headerBlock: null,
    homeContainer: null,
    primaryFeedBranch: null,
    styleSig: null,
    tabItemEl: null,
    tabBtnEl: null,
    embedHostEl: null,
    embedRootEl: null,
    controller: null,
    hiddenSiblings: [], // [{ el, prevDisplay, prevPriority }]
    hiddenIndicators: [], // 隐藏的 BewlyCat Tab 滑动指示条节点
    mutedNativeBtn: null,
    tabListClickHandler: null,
    pendingAutoOpen: false,
  };

  function getBewlyTopBarBottom() {
    if (!embeddedState.bewlyRoot) return 68;
    const topBar = embeddedState.bewlyRoot.querySelector('.top-bar, .top-bar-container');
    if (topBar && isElementVisible(topBar)) {
      return Math.ceil(topBar.getBoundingClientRect().bottom);
    }
    return 68;
  }

  function ensureHeaderVisibleBelowTopBar() {
    if (!embeddedState.headerBlock) return;
    const topBarBottom = getBewlyTopBarBottom();
    const headerRect = embeddedState.headerBlock.getBoundingClientRect();
    if (headerRect.top < topBarBottom - 2) {
      // 重置 BewlyCat 内部可能发生偏移的滚动容器与窗口滚动，确保 Tab 菜单栏完整露在顶栏下方
      window.scrollTo(0, 0);
      let scroller = embeddedState.homeContainer;
      while (scroller && !(scroller instanceof ShadowRoot)) {
        if (scroller.scrollTop > 0) {
          scroller.scrollTop = 0;
        }
        scroller = scroller.parentElement;
      }
    }
  }

  function detectRightDockOverlap(embedRect) {
    if (!embeddedState.bewlyRoot) return 0;
    const dockCandidates = embeddedState.bewlyRoot.querySelectorAll(
      '[class*="dock"], [class*="Dock"], aside'
    );
    let extraRight = 0;
    for (const node of dockCandidates) {
      if (node.id === EMBED_HOST_ID || node.contains(embeddedState.embedHostEl)) continue;
      const r = node.getBoundingClientRect();
      if (r.width >= 32 && r.width <= 96 && r.height >= 180 && r.right >= window.innerWidth - 28) {
        if (embedRect.right > r.left - 8) {
          extraRight = Math.max(extraRight, Math.ceil(embedRect.right - r.left + 12));
        }
      }
    }
    return Math.min(96, extraRight);
  }

  function updateEmbedLayout() {
    if (!embeddedState.active || !embeddedState.embedHostEl || !embeddedState.embedRootEl) return;
    ensureHeaderVisibleBelowTopBar();

    // 防止 BewlyCat 菜单栏（headerBlock）采用 fixed/absolute 脱离文档流导致面板上移遮挡菜单栏
    const headerBottom = embeddedState.headerBlock
      ? Math.ceil(embeddedState.headerBlock.getBoundingClientRect().bottom)
      : getBewlyTopBarBottom() + 44;
    const minTop = Math.max(headerBottom + 6, getBewlyTopBarBottom() + 10);

    embeddedState.embedHostEl.style.marginTop = '8px';
    let rect = embeddedState.embedHostEl.getBoundingClientRect();
    if (rect.top < minTop) {
      const extraMargin = Math.ceil(minTop - rect.top);
      embeddedState.embedHostEl.style.marginTop = `${8 + extraMargin}px`;
      rect = embeddedState.embedHostEl.getBoundingClientRect();
    }

    const effectiveTop = Math.max(minTop, Math.round(rect.top));
    const availHeight = Math.max(460, window.innerHeight - effectiveTop - 12);
    embeddedState.embedRootEl.style.setProperty('--bgf-embed-height', `${availHeight}px`);

    // 若右侧存在 BewlyCat 浮动 Dock 栏且与面板右边缘重叠，自动预留安全右边距
    embeddedState.embedHostEl.style.paddingRight = '0px';
    const freshRect = embeddedState.embedHostEl.getBoundingClientRect();
    const dockOverlap = detectRightDockOverlap(freshRect);
    if (dockOverlap > 0) {
      embeddedState.embedHostEl.style.paddingRight = `${dockOverlap}px`;
    }
  }

  function applyBgfTabVisual(btn, styleSig, isActive) {
    if (!btn || !styleSig) return;
    if (styleSig.activeOnlyClasses.length > 0 || styleSig.inactiveOnlyClasses.length > 0) {
      if (isActive) {
        btn.classList.remove(...styleSig.inactiveOnlyClasses);
        btn.classList.add(...styleSig.activeOnlyClasses);
      } else {
        btn.classList.remove(...styleSig.activeOnlyClasses);
        btn.classList.add(...styleSig.inactiveOnlyClasses);
      }
    }

    const activeBg =
      styleSig.fallbackActiveStyle.backgroundColor &&
      styleSig.fallbackActiveStyle.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      styleSig.fallbackActiveStyle.backgroundColor !== 'transparent'
        ? styleSig.fallbackActiveStyle.backgroundColor
        : 'rgba(0, 174, 236, 0.16)';
    const activeColor = styleSig.fallbackActiveStyle.color || '#00aeec';

    if (isActive) {
      btn.style.setProperty('background-color', activeBg, 'important');
      btn.style.setProperty('color', activeColor, 'important');
      btn.style.setProperty('font-weight', styleSig.fallbackActiveStyle.fontWeight || '600', 'important');
    } else {
      btn.style.removeProperty('background-color');
      btn.style.removeProperty('color');
      btn.style.removeProperty('font-weight');
    }
  }

  function getTabTextElement(btn) {
    return btn.firstElementChild && btn.children.length === 1 ? btn.firstElementChild : btn;
  }

  function syncInactiveTabCssVars() {
    if (!embeddedState.tabListEl) return;
    const nativeBtns = Array.from(embeddedState.tabListEl.querySelectorAll('button, a, [role="tab"]')).filter(
      (b) => !b.hasAttribute(BGF_TAB_ATTR) && !b.closest(`[${BGF_TAB_ATTR}="1"]`)
    );

    const isDark = detectHostDarkMode();
    let color = isDark ? 'rgba(236, 239, 244, 0.88)' : 'rgb(24, 25, 28)';
    let weight = embeddedState.styleSig?.fallbackInactiveStyle?.fontWeight || '400';

    // 未激活覆盖前，对全部原生 Tab 采样文字颜色取众数（N-1 个未选中 Tab 必然占绝对多数，绝不会误采那唯一的蓝字选中项）
    if (!embeddedState.active && nativeBtns.length > 0) {
      const colorCount = new Map();
      const weightByColor = new Map();
      for (const btn of nativeBtns) {
        const computed = window.getComputedStyle(getTabTextElement(btn));
        const c = computed.color;
        if (!c) continue;
        colorCount.set(c, (colorCount.get(c) || 0) + 1);
        if (!weightByColor.has(c)) {
          weightByColor.set(c, computed.fontWeight);
        }
      }
      let bestColor = '';
      let maxCount = 0;
      for (const [c, cnt] of colorCount.entries()) {
        if (cnt > maxCount) {
          maxCount = cnt;
          bestColor = c;
        }
      }
      if (bestColor) {
        color = bestColor;
        weight = weightByColor.get(bestColor) || weight;
      }
    }

    embeddedState.tabListEl.style.setProperty('--bgf-bewly-inactive-color', color);
    embeddedState.tabListEl.style.setProperty('--bgf-bewly-inactive-weight', weight);
    embeddedState.tabListEl.style.setProperty(
      '--bgf-bewly-hover-bg',
      isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(24, 25, 28, 0.05)'
    );
  }

  function markOverlappingTabIndicators(activeNativeBtn) {
    embeddedState.hiddenIndicators = [];
    if (!embeddedState.tabListEl || !activeNativeBtn) return;

    const activeRect = activeNativeBtn.getBoundingClientRect();
    const containers = [embeddedState.tabListEl, embeddedState.tabListEl.parentElement].filter(Boolean);

    for (const container of containers) {
      for (const child of container.children) {
        if (child === embeddedState.tabListEl) continue;
        if (child.hasAttribute(BGF_TAB_ATTR) || child.contains(embeddedState.tabBtnEl)) continue;
        if (child.contains(activeNativeBtn) || activeNativeBtn.contains(child)) continue;
        // 若该节点不含按钮且无文字，但边界框与原激活 Tab 重叠，说明它是独立的滑动高亮背景条
        if ((child.textContent || '').trim().length > 0) continue;
        if (child.querySelector('button, a, svg, img, input')) continue;
        const r = child.getBoundingClientRect();
        const overlapsX = r.left < activeRect.right + 6 && r.right > activeRect.left - 6;
        const overlapsY = r.top < activeRect.bottom + 6 && r.bottom > activeRect.top - 6;
        if (r.width >= 20 && r.height >= 16 && overlapsX && overlapsY) {
          child.setAttribute(BGF_INDICATOR_ATTR, '1');
          embeddedState.hiddenIndicators.push(child);
        }
      }
    }
  }

  function clearMarkedTabIndicators() {
    for (const node of embeddedState.hiddenIndicators) {
      if (node && node.isConnected) {
        node.removeAttribute(BGF_INDICATOR_ATTR);
      }
    }
    embeddedState.hiddenIndicators = [];
  }

  function ensureEmbeddedPanel() {
    if (embeddedState.embedHostEl && embeddedState.controller) {
      return embeddedState.embedHostEl;
    }

    const embedHost = document.createElement('div');
    embedHost.id = EMBED_HOST_ID;
    embedHost.hidden = true;
    embedHost.style.cssText =
      'display:none;position:relative;z-index:1;width:100%;margin-top:8px;box-sizing:border-box;';

    const shadow = embedHost.attachShadow({ mode: 'open' });
    const styleLink = el('link', {
      attrs: {
        rel: 'stylesheet',
        href: chrome.runtime.getURL('src/styles/feed.css'),
      },
    });
    shadow.appendChild(styleLink);

    const embedRoot = el('div', {
      className: 'bgf-root bgf-embedded-wrap',
      attrs: { style: 'visibility: hidden;' },
      dataset: { theme: 'auto', resolvedTheme: detectHostDarkMode() ? 'dark' : 'light' },
    });

    const revealEmbed = () => {
      embedRoot.style.visibility = '';
    };
    styleLink.addEventListener('load', revealEmbed, { once: true });
    styleLink.addEventListener('error', revealEmbed, { once: true });
    setTimeout(revealEmbed, 350);

    const built = buildFeedAppDom({
      logoUrl: chrome.runtime.getURL('icons/icon48.png'),
      mode: 'embedded',
    });

    embedRoot.appendChild(built.appShell);
    embedRoot.appendChild(built.organizerModal);
    embedRoot.appendChild(built.toastContainer);
    shadow.appendChild(embedRoot);

    embedRoot.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (embeddedState.controller?.isOrganizerOpen()) {
          embeddedState.controller.closeOrganizer();
        } else {
          deactivateEmbeddedMode();
        }
        return;
      }
      if (!(e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyG')) {
        e.stopPropagation();
      }
    });

    const controller = createFeedController({
      dom: built.dom,
      themeTarget: embedRoot,
      mode: 'embedded',
      sameOrigin: true,
      onClose: deactivateEmbeddedMode,
      onThemeApplied: (theme) => {
        embedRoot.setAttribute('data-resolved-theme', resolveThemeAttr(theme));
      },
    });

    embeddedState.embedHostEl = embedHost;
    embeddedState.embedRootEl = embedRoot;
    embeddedState.controller = controller;
    return embedHost;
  }

  function findCurrentActiveNativeBtn() {
    if (!embeddedState.tabListEl) return null;
    const btns = Array.from(embeddedState.tabListEl.querySelectorAll('button, a, [role="tab"]')).filter(
      (b) => !b.hasAttribute(BGF_TAB_ATTR) && !b.closest(`[${BGF_TAB_ATTR}="1"]`)
    );
    if (btns.length === 0) return null;

    // 1. 优先找拥有非透明背景色的唯一按钮（或父 li）
    const withBg = btns.find((b) => {
      const bg = window.getComputedStyle(b).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return true;
      const pBg = b.parentElement ? window.getComputedStyle(b.parentElement).backgroundColor : '';
      return Boolean(pBg && pBg !== 'rgba(0, 0, 0, 0)' && pBg !== 'transparent');
    });
    if (withBg) return withBg;

    // 2. 其次找文字颜色与多数未选中按钮不同的唯一按钮
    const colorCount = new Map();
    const btnColors = btns.map((b) => window.getComputedStyle(getTabTextElement(b)).color);
    for (const c of btnColors) {
      colorCount.set(c, (colorCount.get(c) || 0) + 1);
    }
    const uniqueColorIdx = btnColors.findIndex((c) => colorCount.get(c) === 1);
    if (uniqueColorIdx >= 0) return btns[uniqueColorIdx];

    // 3. 再兜底检查 class 与 aria-selected
    const sig = embeddedState.styleSig;
    if (sig?.activeOnlyClasses?.length) {
      const hit = btns.find((b) => sig.activeOnlyClasses.every((c) => b.classList.contains(c)));
      if (hit) return hit;
    }
    return btns.find((b) => b.getAttribute('aria-selected') === 'true') || btns[0];
  }

  function activateEmbeddedMode() {
    if (!embeddedState.mounted || !embeddedState.homeContainer || !embeddedState.headerBlock) return;
    if (embeddedState.active) return;

    // 1. 记录当前原生高亮 Tab，并通过作用域 CSS 完整压制原生 Tab（含子元素/伪元素/滑块）的高亮态
    ensureBewlyTabSyncStyle(embeddedState.bewlyRoot);
    const activeNative = findCurrentActiveNativeBtn();
    embeddedState.mutedNativeBtn = activeNative;
    syncInactiveTabCssVars();
    markOverlappingTabIndicators(activeNative);
    embeddedState.tabListEl.setAttribute(BGF_TABLIST_ACTIVE_ATTR, '1');

    // 2. 仅高亮「关注分组」Tab
    applyBgfTabVisual(embeddedState.tabBtnEl, embeddedState.styleSig, true);
    embeddedState.tabBtnEl.setAttribute('aria-selected', 'true');

    // 3. 彻底隐藏 Tab 栏下方的 BewlyCat 原视频区（使用 !important 防止被框架工具类覆盖，绝不删 Vue 节点）
    const siblings = collectFeedSiblings(embeddedState.homeContainer, embeddedState.headerBlock);
    const toHide = new Set(siblings);
    if (
      embeddedState.primaryFeedBranch &&
      embeddedState.primaryFeedBranch.isConnected &&
      embeddedState.primaryFeedBranch !== embeddedState.headerBlock
    ) {
      toHide.add(embeddedState.primaryFeedBranch);
    }
    // 双重保险：确保所有位于 Tab 栏下方的原生 <main> / 视频网格容器都被隐藏，彻底杜绝底部露出一截旧视频
    if (embeddedState.bewlyRoot) {
      const liveVideoAnchor = findBewlyVideoFeedAnchor(embeddedState.bewlyRoot, embeddedState.tabListEl);
      if (liveVideoAnchor) {
        const split = findLowestCommonAncestorBranches(embeddedState.tabListEl, liveVideoAnchor);
        if (split && split.branchB !== embeddedState.headerBlock && split.branchB.id !== EMBED_HOST_ID) {
          toHide.add(split.branchB);
        }
      }
    }

    embeddedState.hiddenSiblings = [];
    for (const node of toHide) {
      if (!node || node === embeddedState.headerBlock || node.id === EMBED_HOST_ID) continue;
      if (node.contains(embeddedState.tabListEl)) continue;
      embeddedState.hiddenSiblings.push({
        el: node,
        prevDisplay: node.style.getPropertyValue('display'),
        prevPriority: node.style.getPropertyPriority('display'),
      });
      node.style.setProperty('display', 'none', 'important');
    }

    // 4. 在 Tab 栏整行（headerBlock）正下方挂载并展示独立 Shadow DOM 关注分组面板
    const embedHost = ensureEmbeddedPanel();
    if (embedHost.parentElement !== embeddedState.homeContainer) {
      embeddedState.homeContainer.insertBefore(embedHost, embeddedState.headerBlock.nextSibling);
    }
    embedHost.hidden = false;
    embedHost.style.setProperty('display', 'block', 'important');
    embeddedState.active = true;

    updateEmbedLayout();
    requestAnimationFrame(updateEmbedLayout);
    embeddedState.controller.ensureInitialized();
  }

  function deactivateEmbeddedMode({ restoreNativeVisual = true } = {}) {
    if (!embeddedState.active) return;
    embeddedState.active = false;

    if (embeddedState.embedHostEl) {
      embeddedState.embedHostEl.hidden = true;
      embeddedState.embedHostEl.style.setProperty('display', 'none', 'important');
    }

    for (const item of embeddedState.hiddenSiblings) {
      if (item.el && item.el.isConnected) {
        if (item.prevDisplay) {
          item.el.style.setProperty('display', item.prevDisplay, item.prevPriority || '');
        } else {
          item.el.style.removeProperty('display');
        }
      }
    }
    embeddedState.hiddenSiblings = [];

    if (embeddedState.tabListEl) {
      embeddedState.tabListEl.removeAttribute(BGF_TABLIST_ACTIVE_ATTR);
    }
    clearMarkedTabIndicators();

    if (embeddedState.tabBtnEl && embeddedState.styleSig) {
      applyBgfTabVisual(embeddedState.tabBtnEl, embeddedState.styleSig, false);
      embeddedState.tabBtnEl.setAttribute('aria-selected', 'false');
    }

    embeddedState.mutedNativeBtn = null;
  }

  function detachEmbeddedMount() {
    if (embeddedState.active) {
      deactivateEmbeddedMode({ restoreNativeVisual: true });
    }
    if (embeddedState.tabListEl && embeddedState.tabListClickHandler) {
      embeddedState.tabListEl.removeEventListener('click', embeddedState.tabListClickHandler, true);
    }
    if (embeddedState.tabItemEl?.isConnected) {
      embeddedState.tabItemEl.remove();
    }
    embeddedState.mounted = false;
    embeddedState.tabListEl = null;
    embeddedState.headerBlock = null;
    embeddedState.homeContainer = null;
    embeddedState.primaryFeedBranch = null;
    embeddedState.tabItemEl = null;
    embeddedState.tabBtnEl = null;
    embeddedState.tabListClickHandler = null;
  }

  function tryAttachToBewlyCat() {
    // 若当前挂载依然连接在文档中且可见，维持现状并隐藏左下角备用按钮
    if (
      embeddedState.mounted &&
      embeddedState.tabListEl?.isConnected &&
      embeddedState.tabItemEl?.isConnected &&
      embeddedState.homeContainer?.isConnected &&
      isElementVisible(embeddedState.tabListEl)
    ) {
      fabBtn.hidden = true;
      if (embeddedState.active) {
        updateEmbedLayout();
      }
      return true;
    }

    if (embeddedState.mounted) {
      detachEmbeddedMount();
    }

    const bewlyRoot = findBewlyShadowRoot();
    const ctx = findBewlyHomeTabContext(bewlyRoot);
    if (!ctx) {
      // 若在 BewlyCat 的非首页子页（如收藏/历史/动态），保持页面清爽不冒出兜底悬浮按钮；
      // 若处于原版 B 站首页或 BewlyCat 首页未匹配到 Tab 栏，则显示左下角兜底按钮。
      const pageParam = new URLSearchParams(window.location.search).get('page');
      const inBewlySubPage = Boolean(bewlyRoot && pageParam && pageParam.toLowerCase() !== 'home');
      if (!fallbackOpen) {
        fabBtn.hidden = inBewlySubPage;
      }
      return false;
    }

    // 清理可能残留的旧 Tab 节点
    for (const stale of ctx.tabListEl.querySelectorAll(`[${BGF_TAB_ATTR}="1"]`)) {
      stale.remove();
    }

    const styleSig = analyzeTabClasses(ctx.nativeTabs);
    const { itemEl, btnEl } = createNativeStyleTab(ctx.tabListEl, ctx.nativeTabs, styleSig);

    btnEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (embeddedState.active) {
        deactivateEmbeddedMode({ restoreNativeVisual: true });
      } else {
        activateEmbeddedMode();
      }
    });

    // 监听用户点击任意 BewlyCat 原生 Tab：瞬间无缝切回原视频区
    const tabListClickHandler = (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest(`[${BGF_TAB_ATTR}="1"]`)) return;
      if (!embeddedState.active) return;

      const clickedNativeBtn = target.closest('button, a, [role="tab"]');
      const isReturningToSameTab =
        clickedNativeBtn && embeddedState.mutedNativeBtn && clickedNativeBtn === embeddedState.mutedNativeBtn;

      if (isReturningToSameTab) {
        // 点回刚才原本选中的 Tab 时拦截重复刷新，0ms 原样恢复之前刷到的视频流
        e.preventDefault();
        e.stopImmediatePropagation();
        deactivateEmbeddedMode({ restoreNativeVisual: true });
      } else {
        // 点到其他原生 Tab（如正在关注、直播等）：先恢复节点显示，再放行给 BewlyCat Vue 正常切换
        deactivateEmbeddedMode({ restoreNativeVisual: true });
      }
    };
    ctx.tabListEl.addEventListener('click', tabListClickHandler, true);

    embeddedState.mounted = true;
    embeddedState.bewlyRoot = bewlyRoot;
    embeddedState.tabListEl = ctx.tabListEl;
    embeddedState.headerBlock = ctx.headerBlock;
    embeddedState.homeContainer = ctx.homeContainer;
    embeddedState.primaryFeedBranch = ctx.primaryFeedBranch || null;
    embeddedState.styleSig = styleSig;
    embeddedState.tabItemEl = itemEl;
    embeddedState.tabBtnEl = btnEl;
    embeddedState.tabListClickHandler = tabListClickHandler;

    // 已原生融合进 Tab 栏，隐藏左下角备用悬浮按钮
    fabBtn.hidden = true;

    if (embeddedState.pendingAutoOpen) {
      embeddedState.pendingAutoOpen = false;
      activateEmbeddedMode();
    }
    return true;
  }

  // ===== 3. 统一主题同步、Observer 自动重挂、快捷键与扩展消息 =====
  function syncAllThemes() {
    const pref =
      embeddedState.controller?.getTheme() || fallbackController?.getTheme() || 'auto';
    const resolved = resolveThemeAttr(pref);
    fallbackRoot.setAttribute('data-resolved-theme', resolved);
    if (embeddedState.embedRootEl) {
      embeddedState.embedRootEl.setAttribute('data-resolved-theme', resolved);
    }
    if (embeddedState.active) {
      syncInactiveTabCssVars();
    }
  }

  chrome.storage.local
    .get({ uiTheme: 'auto' })
    .then((saved) => {
      const resolved = resolveThemeAttr(saved.uiTheme || 'auto');
      fallbackRoot.setAttribute('data-resolved-theme', resolved);
      if (embeddedState.embedRootEl) {
        embeddedState.embedRootEl.setAttribute('data-resolved-theme', resolved);
      }
    })
    .catch(() => {});

  let recheckTimer = null;
  function scheduleRecheck(delay = 180) {
    if (recheckTimer) clearTimeout(recheckTimer);
    recheckTimer = setTimeout(() => {
      recheckTimer = null;
      tryAttachToBewlyCat();
    }, delay);
  }

  // 监听 BewlyCat 根容器与 Shadow DOM 变化（应对异步加载、路由切换与暗黑模式切换）
  let observedBewlyShadow = null;
  const shadowObserver = new MutationObserver(() => {
    scheduleRecheck(160);
  });

  function ensureBewlyShadowObserved() {
    const root = findBewlyShadowRoot();
    if (root && root !== observedBewlyShadow) {
      shadowObserver.disconnect();
      observedBewlyShadow = root;
      shadowObserver.observe(root, { childList: true, subtree: true });
    }
  }

  const docObserver = new MutationObserver(() => {
    syncAllThemes();
    ensureBewlyShadowObserved();
    scheduleRecheck(180);
  });
  docObserver.observe(document.documentElement, {
    childList: true,
    attributes: true,
    attributeFilter: ['class'],
  });

  const mediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mediaQuery?.addEventListener) {
    mediaQuery.addEventListener('change', syncAllThemes);
  }

  window.addEventListener('resize', () => {
    if (customPos) applyFabPosition(customPos);
    if (embeddedState.active) updateEmbedLayout();
  });

  window.addEventListener('popstate', () => scheduleRecheck(200));

  function togglePrimaryView() {
    if (embeddedState.mounted) {
      if (embeddedState.active) deactivateEmbeddedMode({ restoreNativeVisual: true });
      else activateEmbeddedMode();
      return embeddedState.active;
    }
    if (fallbackOpen) {
      closeFallbackOverlay();
      return false;
    }
    openFallbackOverlay();
    return true;
  }

  function openPrimaryView() {
    if (embeddedState.mounted) {
      activateEmbeddedMode();
      return true;
    }
    openFallbackOverlay();
    return true;
  }

  function closePrimaryView() {
    if (embeddedState.active) deactivateEmbeddedMode({ restoreNativeVisual: true });
    if (fallbackOpen) closeFallbackOverlay();
    return false;
  }

  // 全局快捷键：Alt + G 展开/收起，Esc 退出
  window.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyG') {
      e.preventDefault();
      togglePrimaryView();
      return;
    }
    if (e.key === 'Escape') {
      if (embeddedState.active) {
        e.preventDefault();
        if (embeddedState.controller?.isOrganizerOpen()) {
          embeddedState.controller.closeOrganizer();
        } else {
          deactivateEmbeddedMode({ restoreNativeVisual: true });
        }
      } else if (fallbackOpen) {
        e.preventDefault();
        if (fallbackController?.isOrganizerOpen()) {
          fallbackController.closeOrganizer();
        } else {
          closeFallbackOverlay();
        }
      }
    }
  });

  // 接收浏览器右上角扩展图标与右键菜单消息
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'TOGGLE_OVERLAY') {
      const isOpen = togglePrimaryView();
      sendResponse({ ok: true, isOpen });
      return true;
    }
    if (msg.type === 'OPEN_OVERLAY') {
      const isOpen = openPrimaryView();
      sendResponse({ ok: true, isOpen });
      return true;
    }
    if (msg.type === 'CLOSE_OVERLAY') {
      const isOpen = closePrimaryView();
      sendResponse({ ok: true, isOpen });
      return true;
    }
    return false;
  });

  // 首次初始化探测（BewlyCat 往往在 document_idle 后几百毫秒内完成挂载）
  const url = new URL(window.location.href);
  const autoOpenRequested = url.searchParams.get('bgf_open') === '1';
  if (autoOpenRequested) {
    url.searchParams.delete('bgf_open');
    try {
      window.history.replaceState(window.history.state, '', url.toString());
    } catch {
      // 忽略 history 异常
    }
    embeddedState.pendingAutoOpen = true;
  }

  ensureBewlyShadowObserved();
  const attachedImmediately = tryAttachToBewlyCat();
  if (!attachedImmediately) {
    // 渐进式轮询等待 BewlyCat 异步挂载（最长 3 秒），未检测到 BewlyCat 时自动回退兜底按钮
    let retries = 0;
    const bootPoll = setInterval(() => {
      retries += 1;
      ensureBewlyShadowObserved();
      if (tryAttachToBewlyCat() || retries >= 15) {
        clearInterval(bootPoll);
        if (!embeddedState.mounted) {
          if (!fallbackOpen) fabBtn.hidden = false;
          if (embeddedState.pendingAutoOpen) {
            embeddedState.pendingAutoOpen = false;
            openFallbackOverlay();
          }
        }
      }
    }, 200);
  }
}

mountOverlaySystem();
