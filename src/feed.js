/**
 * 独立扩展页 / Chrome 侧边栏入口脚本。
 * 复用共享控制器 feed-controller.js。
 */
import { createFeedController } from './feed-controller.js';

const params = new URLSearchParams(window.location.search);
if (params.get('view') === 'sidepanel') {
  document.body.classList.add('is-sidepanel');
}

const dom = {
  sidebar: document.getElementById('sidebar'),
  drawerBackdrop: document.getElementById('drawer-backdrop'),
  btnOpenDrawer: document.getElementById('btn-open-drawer'),
  btnCloseDrawer: document.getElementById('btn-close-drawer'),
  userCard: document.getElementById('user-card'),
  groupSearchInput: document.getElementById('group-search-input'),
  groupList: document.getElementById('group-list'),
  themeSwitcher: document.getElementById('theme-switcher'),
  clickModeSwitcher: null,
  activeGroupTitle: document.getElementById('active-group-title'),
  activeGroupMeta: document.getElementById('active-group-meta'),
  videoSearchInput: document.getElementById('video-search-input'),
  fetchModeGroup: document.getElementById('fetch-mode-group'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnOpenFull: document.getElementById('btn-open-full'),
  btnCloseOverlay: null,
  progressWrap: document.getElementById('progress-bar-wrap'),
  progressFill: document.getElementById('progress-bar-fill'),
  progressText: document.getElementById('progress-text'),
  memberStripWrap: document.getElementById('member-strip-wrap'),
  memberStrip: document.getElementById('member-strip'),
  mainArea: document.querySelector('.main-area'),
  statePanel: document.getElementById('state-panel'),
  videoGrid: document.getElementById('video-grid'),
  feedFooter: document.getElementById('feed-footer'),
  footerStatus: document.getElementById('footer-status'),
  btnLoadMore: null,
  toastContainer: document.getElementById('toast-container'),
  btnOpenOrganizer: document.getElementById('btn-open-organizer'),
  organizerModal: document.getElementById('organizer-modal'),
  btnCloseOrganizer: document.getElementById('btn-close-organizer'),
  btnExportSnapshot: document.getElementById('btn-export-snapshot'),
  btnExportEnriched: document.getElementById('btn-export-enriched'),
  btnImportClipboard: document.getElementById('btn-import-clipboard'),
  inputPlanFile: document.getElementById('input-plan-file'),
  organizerPlanPreview: document.getElementById('organizer-plan-preview'),
  organizerPlanSummary: document.getElementById('organizer-plan-summary'),
  btnApplyPlan: document.getElementById('btn-apply-plan'),
  organizerLog: document.getElementById('organizer-log'),
};

const controller = createFeedController({
  dom,
  themeTarget: document.documentElement,
  mode: 'page',
  sameOrigin: false,
});

controller.ensureInitialized();
