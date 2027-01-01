/**
 * 声明式构建 B 站关注分组动态界面 DOM 骨架（严格零 innerHTML）。
 * 支持 embedded（嵌入 BewlyCat Tab 栏下方视频区）与 overlay（全屏浮层兜底）两种融合形态。
 */
import { el } from '../utils/safe-dom.js';

/**
 * 构建完整应用界面 DOM，并返回根节点与所有控件引用。
 * @param {{ logoUrl: string, mode?: 'embedded' | 'overlay' | 'page' }} opts
 */
export function buildFeedAppDom({ logoUrl, mode = 'embedded' }) {
  const isEmbedded = mode === 'embedded';
  const isOverlay = mode === 'overlay';

  const btnCloseDrawer = el('button', {
    className: 'icon-btn mobile-only',
    text: '✕',
    attrs: { type: 'button', title: '收起分组菜单', 'aria-label': '收起分组菜单' },
  });

  const userCard = el(
    'div',
    { className: 'user-card' },
    el('div', { className: 'user-avatar-placeholder', text: 'B' }),
    el(
      'div',
      { className: 'user-meta' },
      el('div', { className: 'user-name', text: '正在读取登录状态…' }),
      el('div', { className: 'user-hint', text: '复用当前浏览器 B 站登录态' })
    )
  );

  const groupSearchInput = el('input', {
    className: 'search-input',
    attrs: {
      type: 'search',
      placeholder: isEmbedded ? '筛选分组' : '筛选分组（如：魔兽世界）',
      autocomplete: 'off',
    },
  });

  const groupList = el('nav', {
    className: 'group-list',
    attrs: { 'aria-label': '关注分组列表' },
  });

  const themeSwitcher = el(
    'div',
    { className: 'segmented', attrs: { role: 'group', 'aria-label': '主题切换' } },
    el('button', { className: 'seg-btn', text: '自动', attrs: { type: 'button' }, dataset: { theme: 'auto' } }),
    el('button', { className: 'seg-btn', text: '浅色', attrs: { type: 'button' }, dataset: { theme: 'light' } }),
    el('button', { className: 'seg-btn', text: '深色', attrs: { type: 'button' }, dataset: { theme: 'dark' } })
  );

  const btnOpenOrganizer = el('button', {
    className: 'ghost-btn organizer-trigger-btn',
    text: isEmbedded ? '分组备份' : '分组整理与备份',
    attrs: { type: 'button', title: '关注分组备份、导出与批量整理' },
  });

  const sidebar = el(
    'aside',
    { className: 'sidebar', attrs: { 'aria-label': '关注分组' } },
    el(
      'div',
      { className: 'sidebar-header' },
      el(
        'div',
        { className: 'brand' },
        el('img', {
          className: 'brand-logo',
          attrs: { src: logoUrl, alt: 'B站关注分组动态' },
        }),
        el(
          'div',
          { className: 'brand-text' },
          el('h1', { className: 'brand-title', text: '关注分组动态' }),
          el('span', {
            className: 'brand-sub',
            text: isEmbedded || isOverlay ? '同源融合 · 默认有声播放' : '按时间倒序 · 零冲突独立页',
          })
        )
      ),
      btnCloseDrawer
    ),
    userCard,
    el('div', { className: 'group-search-wrap' }, groupSearchInput),
    groupList,
    el(
      'div',
      { className: 'sidebar-footer' },
      el('div', { className: 'footer-row' }, el('span', { className: 'footer-label', text: '外观主题' }), themeSwitcher),
      btnOpenOrganizer
    )
  );

  const drawerBackdrop = el('div', { className: 'drawer-backdrop', attrs: { hidden: '' } });

  const btnOpenDrawer = el('button', {
    className: 'icon-btn mobile-only',
    text: '☰',
    attrs: { type: 'button', title: '切换关注分组', 'aria-label': '切换关注分组' },
  });
  const activeGroupTitle = el('h2', { className: 'active-group-title', text: '全部关注' });
  const activeGroupMeta = el('span', { className: 'active-group-meta', text: '准备就绪' });

  const videoSearchInput = el('input', {
    className: 'search-input',
    attrs: {
      type: 'search',
      placeholder: '搜索当前分组视频标题或 UP 主',
      autocomplete: 'off',
    },
  });

  const fetchModeGroup = el(
    'div',
    { className: 'segmented', attrs: { role: 'group', 'aria-label': '拉取模式', hidden: '' } },
    el('button', {
      className: 'seg-btn',
      text: '按UP精准',
      attrs: { type: 'button', title: '逐个拉取分组内 UP 主最新投稿，小中分组最完整' },
      dataset: { fetchMode: 'members' },
    }),
    el('button', {
      className: 'seg-btn',
      text: '全局过滤',
      attrs: { type: 'button', title: '从全局视频动态流过滤，大分组更快更省请求' },
      dataset: { fetchMode: 'global' },
    })
  );

  const btnRefresh = el(
    'button',
    { className: 'primary-btn', attrs: { type: 'button', title: '重新拉取最新视频' } },
    el('span', { className: 'btn-icon', text: '↻', attrs: { 'aria-hidden': 'true' } }),
    el('span', { text: '刷新' })
  );

  const btnOpenFull = el(
    'button',
    { className: 'ghost-btn sidepanel-only', attrs: { type: 'button', title: '在宽屏新标签页打开' } },
    el('span', { text: '全屏页' })
  );

  // 全屏浮层模式保留显式「返回 BewlyCat」按钮；嵌入模式顶上就是 BewlyCat 原生 Tab 栏，无需冗余大按钮
  const btnCloseOverlay = isOverlay
    ? el(
        'button',
        {
          className: 'ghost-btn overlay-close-btn',
          attrs: { type: 'button', title: '返回 B 站页面 (Esc)' },
        },
        el('span', { text: '返回 B 站' }),
        el('kbd', { className: 'kbd-hint', text: 'Esc' })
      )
    : null;

  const progressFill = el('div', { className: 'progress-fill' });
  const progressText = el('div', { className: 'progress-text', text: '正在拉取…' });
  const progressWrap = el(
    'div',
    { className: 'progress-wrap', attrs: { hidden: '' } },
    el('div', { className: 'progress-track' }, progressFill),
    progressText
  );

  const memberStrip = el('div', { className: 'member-strip' });
  const memberStripWrap = el(
    'section',
    { className: 'member-strip-wrap', attrs: { hidden: '', 'aria-label': '分组内 UP 主筛选' } },
    memberStrip
  );

  const statePanel = el('section', { className: 'state-panel', attrs: { hidden: '' } });
  const videoGrid = el('section', { className: 'video-grid', attrs: { 'aria-label': '视频更新列表' } });

  const footerStatus = el('div', { className: 'footer-status' });
  const btnLoadMore = el('button', {
    className: 'ghost-btn',
    text: '加载更多视频',
    attrs: { type: 'button', hidden: '' },
  });
  const feedFooter = el('footer', { className: 'feed-footer', attrs: { hidden: '' } }, footerStatus, btnLoadMore);

  const mainArea = el(
    'main',
    { className: 'main-area' },
    el(
      'header',
      { className: 'topbar' },
      el(
        'div',
        { className: 'topbar-left' },
        btnOpenDrawer,
        el('div', { className: 'active-group-heading' }, activeGroupTitle, activeGroupMeta)
      ),
      el(
        'div',
        { className: 'topbar-actions' },
        el('div', { className: 'video-search-wrap' }, videoSearchInput),
        fetchModeGroup,
        btnRefresh,
        btnOpenFull,
        btnCloseOverlay
      )
    ),
    progressWrap,
    memberStripWrap,
    statePanel,
    videoGrid,
    feedFooter
  );

  const shellModifier = isEmbedded ? ' is-embedded' : isOverlay ? ' is-overlay' : '';
  const appShell = el(
    'div',
    { className: `app-shell${shellModifier}` },
    sidebar,
    drawerBackdrop,
    mainArea
  );

  // 分组整理与备份弹窗
  const btnCloseOrganizer = el('button', {
    className: 'icon-btn',
    text: '✕',
    attrs: { type: 'button', 'aria-label': '关闭弹窗' },
  });
  const btnExportSnapshot = el('button', {
    className: 'primary-btn',
    text: '导出全量关注快照（备份）',
    attrs: { type: 'button' },
  });
  const btnExportEnriched = el('button', {
    className: 'ghost-btn',
    text: '补查 UP 主近期视频标题',
    attrs: { type: 'button' },
  });
  const inputPlanFile = el('input', {
    attrs: { type: 'file', accept: '.json,application/json', hidden: '' },
  });
  const fileLabel = el('label', { className: 'ghost-btn file-btn', text: '导入分组方案 JSON' }, inputPlanFile);
  const btnImportClipboard = el('button', {
    className: 'ghost-btn',
    text: '从剪贴板导入方案',
    attrs: { type: 'button' },
  });
  const organizerPlanSummary = el('div', { className: 'plan-summary' });
  const btnApplyPlan = el('button', {
    className: 'primary-btn',
    text: '开始执行批量整理',
    attrs: { type: 'button' },
  });
  const organizerPlanPreview = el(
    'div',
    { className: 'plan-preview', attrs: { hidden: '' } },
    organizerPlanSummary,
    el('div', { className: 'organizer-actions' }, btnApplyPlan)
  );
  const organizerLog = el('div', { className: 'organizer-log', attrs: { 'aria-live': 'polite' } });

  const organizerModal = el(
    'div',
    {
      className: 'modal-overlay',
      attrs: { hidden: '', role: 'dialog', 'aria-modal': 'true' },
    },
    el(
      'div',
      { className: 'modal-card' },
      el('div', { className: 'modal-header' }, el('h3', { className: 'modal-title', text: '关注分组备份与批量整理' }), btnCloseOrganizer),
      el(
        'div',
        { className: 'modal-body' },
        el('p', {
          className: 'modal-hint',
          text: '导出当前全部分组与关注 UP 主清单作为本地备份，或导入结构化 JSON 方案批量新建/改名/清理分组并归位 UP 主（绝不会取关任何 UP 主）。',
        }),
        el(
          'div',
          { className: 'organizer-actions' },
          btnExportSnapshot,
          btnExportEnriched,
          fileLabel,
          btnImportClipboard
        ),
        organizerPlanPreview,
        organizerLog
      )
    )
  );

  const toastContainer = el('div', { className: 'toast-container', attrs: { 'aria-live': 'polite' } });

  return {
    appShell,
    organizerModal,
    toastContainer,
    dom: {
      sidebar,
      drawerBackdrop,
      btnOpenDrawer,
      btnCloseDrawer,
      userCard,
      groupSearchInput,
      groupList,
      themeSwitcher,
      clickModeSwitcher: null,
      activeGroupTitle,
      activeGroupMeta,
      videoSearchInput,
      fetchModeGroup,
      btnRefresh,
      btnOpenFull,
      btnCloseOverlay,
      progressWrap,
      progressFill,
      progressText,
      memberStripWrap,
      memberStrip,
      statePanel,
      videoGrid,
      feedFooter,
      footerStatus,
      btnLoadMore,
      toastContainer,
      btnOpenOrganizer,
      organizerModal,
      btnCloseOrganizer,
      btnExportSnapshot,
      btnExportEnriched,
      btnImportClipboard,
      inputPlanFile,
      organizerPlanPreview,
      organizerPlanSummary,
      btnApplyPlan,
      organizerLog,
    },
  };
}
