/**
 * B 站关注分组动态主界面控制器。
 * 严格零 innerHTML，所有节点通过 safe-dom.js 构建。
 */
import {
  BiliApiError,
  applyFollowGroupPlan,
  enrichMembersRecentTitles,
  exportFullFollowSnapshot,
  fetchFollowGroups,
  fetchGlobalVideoFeedPage,
  fetchGroupMembers,
  fetchGroupVideosByMembers,
  fetchGroupVideosFromGlobalFeed,
  fetchNavInfo,
  fetchUpRecentVideos,
} from './api/bilibili.js';
import { createStaticSvg, el, sanitizeBiliLink } from './utils/safe-dom.js';
import { formatExactDateTime, formatRelativeTime, mergeAndSortVideos } from './utils/format.js';

const CACHE_TTL_MS = 5 * 60 * 1000;
const MEMBER_MODE_THRESHOLD = 35; // 分组人数 <= 35 默认启用「按 UP 精准聚合」
const STORAGE_KEYS = {
  theme: 'uiTheme',
  lastGroupId: 'lastSelectedGroupId',
  actionClickMode: 'actionClickMode',
};

const SVG_ICONS = {
  all: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  special: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h3"/><path d="M18 14.5c1.1-1.3 3.2-1.1 3.8.5.5 1.3-.3 2.8-1.9 4.1L18 20.6l-1.9-1.5c-1.6-1.3-2.4-2.8-1.9-4.1.6-1.6 2.7-1.8 3.8-.5z"/></svg>',
  whisper: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h6"/><path d="M17 15l4 4m0-4l-4 4"/></svg>',
  group: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/><line x1="17" y1="9" x2="22" y2="9"/><line x1="17" y1="13" x2="22" y2="13"/></svg>',
};

const dom = {
  sidebar: document.getElementById('sidebar'),
  drawerBackdrop: document.getElementById('drawer-backdrop'),
  btnOpenDrawer: document.getElementById('btn-open-drawer'),
  btnCloseDrawer: document.getElementById('btn-close-drawer'),
  userCard: document.getElementById('user-card'),
  groupSearchInput: document.getElementById('group-search-input'),
  groupList: document.getElementById('group-list'),
  themeSwitcher: document.getElementById('theme-switcher'),
  clickModeSwitcher: document.getElementById('click-mode-switcher'),
  activeGroupTitle: document.getElementById('active-group-title'),
  activeGroupMeta: document.getElementById('active-group-meta'),
  videoSearchInput: document.getElementById('video-search-input'),
  fetchModeGroup: document.getElementById('fetch-mode-group'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnOpenFull: document.getElementById('btn-open-full'),
  progressWrap: document.getElementById('progress-bar-wrap'),
  progressFill: document.getElementById('progress-bar-fill'),
  progressText: document.getElementById('progress-text'),
  memberStripWrap: document.getElementById('member-strip-wrap'),
  memberStrip: document.getElementById('member-strip'),
  statePanel: document.getElementById('state-panel'),
  videoGrid: document.getElementById('video-grid'),
  feedFooter: document.getElementById('feed-footer'),
  footerStatus: document.getElementById('footer-status'),
  btnLoadMore: document.getElementById('btn-load-more'),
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

const state = {
  user: null,
  groups: [],
  groupSearch: '',
  videoSearch: '',
  activeGroupId: 'ALL',
  selectedMemberMid: null, // null 表示查看当前分组全部 UP 主
  fetchModeByGroup: new Map(), // groupId -> 'members' | 'global'
  membersCache: new Map(), // groupId -> { fetchedAt, members }
  feedCache: new Map(), // cacheKey -> { fetchedAt, videos, offset, hasMore, failed, mode }
  currentVideos: [],
  currentOffset: '',
  currentHasMore: false,
  currentMode: 'global',
  currentFailedCount: 0,
  isLoading: false,
  isLoadingMore: false,
  abortController: null,
  pendingOrganizerJson: null,
  organizerBusy: false,
};

function showToast(message) {
  const item = el('div', { className: 'toast-item', text: message });
  dom.toastContainer.appendChild(item);
  setTimeout(() => {
    item.remove();
  }, 2400);
}

function setDrawerOpen(open) {
  dom.sidebar.classList.toggle('is-open', open);
  dom.drawerBackdrop.hidden = !open;
}

function setTheme(theme) {
  const valid = ['auto', 'light', 'dark'].includes(theme) ? theme : 'auto';
  document.documentElement.setAttribute('data-theme', valid);
  for (const btn of dom.themeSwitcher.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('is-active', btn.dataset.theme === valid);
  }
}

function setClickModeUI(mode) {
  const valid = mode === 'sidepanel' ? 'sidepanel' : 'tab';
  for (const btn of dom.clickModeSwitcher.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('is-active', btn.dataset.mode === valid);
  }
}

function setLoadingButton(loading) {
  dom.btnRefresh.disabled = loading;
  const icon = dom.btnRefresh.querySelector('.btn-icon');
  if (icon) {
    icon.classList.toggle('is-spinning', loading);
  }
}

function updateProgress(visible, percent = 0, text = '') {
  dom.progressWrap.hidden = !visible;
  if (visible) {
    const clamped = Math.max(4, Math.min(100, Math.round(percent)));
    dom.progressFill.style.width = `${clamped}%`;
    dom.progressText.textContent = text;
  }
}

function getActiveGroup() {
  return state.groups.find((g) => g.id === state.activeGroupId) || state.groups[0] || null;
}

function getPreferredFetchMode(group, memberCount) {
  if (!group || group.kind === 'all') return 'global';
  if (state.fetchModeByGroup.has(group.id)) {
    return state.fetchModeByGroup.get(group.id);
  }
  return memberCount <= MEMBER_MODE_THRESHOLD ? 'members' : 'global';
}

function getCacheKey(groupId, mode, memberMid) {
  if (memberMid) return `up:${memberMid}`;
  return `${groupId}|${mode}`;
}

function renderUserCard(user) {
  dom.userCard.replaceChildren();
  if (!user || !user.isLogin) {
    dom.userCard.appendChild(el('div', { className: 'user-avatar-placeholder', text: '!' }));
    dom.userCard.appendChild(
      el(
        'div',
        { className: 'user-meta' },
        el('div', { className: 'user-name', text: '未登录 B 站' }),
        el('div', { className: 'user-hint', text: '请先在浏览器登录 bilibili.com' })
      )
    );
    return;
  }

  if (user.face) {
    const img = el('img', {
      className: 'user-avatar',
      attrs: {
        src: user.face,
        alt: user.uname,
        referrerpolicy: 'no-referrer',
      },
    });
    dom.userCard.appendChild(img);
  } else {
    dom.userCard.appendChild(
      el('div', { className: 'user-avatar-placeholder', text: user.uname.slice(0, 1) || 'U' })
    );
  }

  dom.userCard.appendChild(
    el(
      'div',
      { className: 'user-meta' },
      el('div', { className: 'user-name', text: user.uname || 'B 站用户' }),
      el('div', { className: 'user-hint', text: `UID ${user.mid}` })
    )
  );
}

function pickGroupSvg(group) {
  if (group.kind === 'all') return createStaticSvg(SVG_ICONS.all);
  if (group.tagid === -10) return createStaticSvg(SVG_ICONS.special);
  if (group.kind === 'whisper') return createStaticSvg(SVG_ICONS.whisper);
  return createStaticSvg(SVG_ICONS.group);
}

function renderGroupList() {
  dom.groupList.replaceChildren();
  const q = state.groupSearch.trim().toLowerCase();

  const filtered = q
    ? state.groups.filter((g) => g.name.toLowerCase().includes(q))
    : state.groups;

  if (filtered.length === 0) {
    dom.groupList.appendChild(
      el('div', {
        className: 'user-hint',
        text: '没有匹配的关注分组',
        attrs: { style: 'padding: 16px 12px; text-align: center;' },
      })
    );
    return;
  }

  for (const group of filtered) {
    const isActive = group.id === state.activeGroupId;
    const btn = el(
      'button',
      {
        className: `group-item${isActive ? ' is-active' : ''}`,
        attrs: { type: 'button', title: `${group.name}（${group.count} 位 UP 主）` },
      },
      el(
        'span',
        { className: 'group-item-left' },
        el('span', { className: 'group-icon' }, pickGroupSvg(group)),
        el('span', { className: 'group-name', text: group.name })
      ),
      el('span', { className: 'group-count', text: String(group.count) })
    );

    btn.addEventListener('click', () => {
      if (state.activeGroupId !== group.id || state.selectedMemberMid !== null) {
        selectGroup(group.id, { forceRefresh: false });
      }
      setDrawerOpen(false);
    });

    dom.groupList.appendChild(btn);
  }
}

function renderMemberStrip(members) {
  dom.memberStrip.replaceChildren();
  if (!members || members.length === 0) {
    dom.memberStripWrap.hidden = true;
    return;
  }

  dom.memberStripWrap.hidden = false;

  const allChip = el('button', {
    className: `member-chip is-all${state.selectedMemberMid === null ? ' is-active' : ''}`,
    text: `全部 UP (${members.length})`,
    attrs: { type: 'button' },
  });
  allChip.addEventListener('click', () => {
    if (state.selectedMemberMid !== null) {
      state.selectedMemberMid = null;
      loadActiveFeed({ forceRefresh: false });
    }
  });
  dom.memberStrip.appendChild(allChip);

  for (const member of members) {
    const isSelected = state.selectedMemberMid === member.mid;
    const avatar = member.face
      ? el('img', {
          className: 'member-chip-avatar',
          attrs: {
            src: member.face,
            alt: member.uname,
            loading: 'lazy',
            referrerpolicy: 'no-referrer',
          },
        })
      : el('span', { className: 'member-chip-avatar' });

    const chip = el(
      'button',
      {
        className: `member-chip${isSelected ? ' is-active' : ''}`,
        attrs: { type: 'button', title: `只看 ${member.uname} 的更新` },
      },
      avatar,
      el('span', { className: 'member-chip-name', text: member.uname })
    );

    chip.addEventListener('click', () => {
      state.selectedMemberMid = isSelected ? null : member.mid;
      loadActiveFeed({ forceRefresh: false });
    });

    dom.memberStrip.appendChild(chip);
  }
}

function renderFetchModeToggle(group) {
  if (!group || group.kind === 'all' || state.selectedMemberMid !== null) {
    dom.fetchModeGroup.hidden = true;
    return;
  }
  dom.fetchModeGroup.hidden = false;
  for (const btn of dom.fetchModeGroup.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('is-active', btn.dataset.fetchMode === state.currentMode);
  }
}

function renderSkeletons(count = 8) {
  dom.statePanel.hidden = true;
  dom.feedFooter.hidden = true;
  dom.videoGrid.hidden = false;
  dom.videoGrid.replaceChildren();

  for (let i = 0; i < count; i += 1) {
    dom.videoGrid.appendChild(
      el(
        'div',
        { className: 'skeleton-card' },
        el('div', { className: 'skeleton-cover' }),
        el(
          'div',
          { className: 'skeleton-lines' },
          el('div', { className: 'skeleton-line' }),
          el('div', { className: 'skeleton-line short' })
        )
      )
    );
  }
}

function renderStatePanel({ title, desc, actions = [] }) {
  dom.videoGrid.hidden = true;
  dom.feedFooter.hidden = true;
  dom.statePanel.hidden = false;
  dom.statePanel.replaceChildren();

  dom.statePanel.appendChild(el('h3', { className: 'state-title', text: title }));
  dom.statePanel.appendChild(el('p', { className: 'state-desc', text: desc }));

  if (actions.length > 0) {
    const actionWrap = el('div', { className: 'state-actions' });
    for (const act of actions) {
      if (act.href) {
        const link = el('a', {
          className: act.primary ? 'primary-btn' : 'ghost-btn',
          text: act.label,
          attrs: {
            href: sanitizeBiliLink(act.href),
            target: '_blank',
            rel: 'noopener noreferrer',
          },
        });
        actionWrap.appendChild(link);
      } else {
        const btn = el('button', {
          className: act.primary ? 'primary-btn' : 'ghost-btn',
          text: act.label,
          attrs: { type: 'button' },
        });
        btn.addEventListener('click', act.onClick);
        actionWrap.appendChild(btn);
      }
    }
    dom.statePanel.appendChild(actionWrap);
  }
}

function createVideoCard(video) {
  const safeUrl = sanitizeBiliLink(video.url);
  const safeSpaceUrl = sanitizeBiliLink(video.authorSpaceUrl);

  const coverWrap = el('a', {
    className: 'video-cover-wrap',
    attrs: {
      href: safeUrl,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: video.title,
    },
  });

  if (video.cover) {
    coverWrap.appendChild(
      el('img', {
        className: 'video-cover',
        attrs: {
          src: video.cover,
          alt: video.title,
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
        },
      })
    );
  }

  coverWrap.appendChild(el('div', { className: 'video-cover-gradient' }));

  if (video.badgeText && video.badgeText !== '投稿视频') {
    coverWrap.appendChild(el('span', { className: 'video-badge', text: video.badgeText }));
  }

  const copyBtn = el('button', {
    className: 'copy-link-btn',
    text: '复制链接',
    attrs: { type: 'button', title: '复制视频链接' },
  });
  copyBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(safeUrl);
      showToast('已复制视频链接');
    } catch {
      showToast('复制失败，请检查剪贴板权限');
    }
  });
  coverWrap.appendChild(copyBtn);

  const statRow = el(
    'div',
    { className: 'video-cover-stats' },
    el(
      'div',
      { className: 'video-stat-left' },
      el('span', { text: `▶ ${video.playText}` }),
      el('span', { text: `💬 ${video.danmakuText}` })
    ),
    video.durationText ? el('span', { className: 'video-duration', text: video.durationText }) : null
  );
  coverWrap.appendChild(statRow);

  const titleLink = el('a', {
    className: 'video-title',
    text: video.title,
    attrs: {
      href: safeUrl,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: video.title,
    },
  });

  const authorAvatar = video.authorFace
    ? el('img', {
        className: 'video-author-avatar',
        attrs: {
          src: video.authorFace,
          alt: video.authorName,
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
        },
      })
    : null;

  const authorLink = el(
    'a',
    {
      className: 'video-author',
      attrs: {
        href: safeSpaceUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `访问 ${video.authorName} 的个人空间`,
      },
    },
    authorAvatar,
    el('span', { className: 'video-author-name', text: video.authorName })
  );

  const relTime = video.pubTs > 0 ? formatRelativeTime(video.pubTs) : video.pubTimeText || '时间未知';
  const exactTime = formatExactDateTime(video.pubTs);
  const timeEl = el('span', {
    className: 'video-pub-time',
    text: relTime,
    attrs: exactTime ? { title: `发布时间：${exactTime}` } : {},
  });

  const body = el(
    'div',
    { className: 'video-body' },
    titleLink,
    el('div', { className: 'video-meta-row' }, authorLink, timeEl)
  );

  return el('article', { className: 'video-card' }, coverWrap, body);
}

function updateHeaderSummary() {
  const group = getActiveGroup();
  if (!group) return;

  const membersEntry = state.membersCache.get(group.id);
  const members = membersEntry?.members || [];
  const selectedMember = state.selectedMemberMid
    ? members.find((m) => m.mid === state.selectedMemberMid)
    : null;

  dom.activeGroupTitle.textContent = selectedMember
    ? `${group.name} · ${selectedMember.uname}`
    : group.name;

  const visibleCount = getFilteredVideos().length;
  const totalCount = state.currentVideos.length;
  const modeLabel =
    group.kind === 'all'
      ? '全局视频动态'
      : selectedMember
        ? '单 UP 主投稿'
        : state.currentMode === 'members'
          ? '按 UP 精准聚合'
          : '全局动态过滤';

  const parts = [`${group.count} 位 UP 主`, `已加载 ${totalCount} 条视频`];
  if (state.videoSearch.trim() && visibleCount !== totalCount) {
    parts.push(`匹配 ${visibleCount} 条`);
  }
  parts.push(modeLabel);
  if (state.currentFailedCount > 0) {
    parts.push(`${state.currentFailedCount} 位 UP 主拉取受限已跳过`);
  }

  dom.activeGroupMeta.textContent = parts.join(' · ');
}

function getFilteredVideos() {
  const q = state.videoSearch.trim().toLowerCase();
  if (!q) return state.currentVideos;
  return state.currentVideos.filter(
    (v) =>
      v.title.toLowerCase().includes(q) ||
      v.authorName.toLowerCase().includes(q) ||
      v.bvid.toLowerCase().includes(q)
  );
}

function renderVideos() {
  updateHeaderSummary();
  const list = getFilteredVideos();

  if (list.length === 0) {
    if (state.isLoading) {
      return;
    }
    if (state.videoSearch.trim()) {
      renderStatePanel({
        title: '没有匹配的视频',
        desc: `当前分组已加载的 ${state.currentVideos.length} 条视频中，未找到包含“${state.videoSearch.trim()}”的内容。`,
        actions: [
          {
            label: '清除关键词',
            primary: true,
            onClick: () => {
              state.videoSearch = '';
              dom.videoSearchInput.value = '';
              renderVideos();
            },
          },
        ],
      });
      return;
    }

    const group = getActiveGroup();
    const canSwitchToMembers =
      group && group.kind !== 'all' && state.selectedMemberMid === null && state.currentMode === 'global';

    const actions = [
      {
        label: '重新拉取',
        primary: !canSwitchToMembers,
        onClick: () => loadActiveFeed({ forceRefresh: true }),
      },
    ];
    if (canSwitchToMembers) {
      actions.unshift({
        label: '切换「按UP精准聚合」深度拉取',
        primary: true,
        onClick: () => {
          state.fetchModeByGroup.set(group.id, 'members');
          loadActiveFeed({ forceRefresh: true });
        },
      });
    }

    renderStatePanel({
      title: '暂时没有拉取到视频更新',
      desc:
        state.currentMode === 'global'
          ? '最近几页全局动态里没有该分组 UP 主的投稿，可点击“加载更多”继续往后翻，或切换到「按UP精准聚合」。'
          : '该分组下目前没有 UP 主或近期暂无视频投稿。',
      actions,
    });

    if (state.currentHasMore && state.currentMode === 'global') {
      dom.feedFooter.hidden = false;
      dom.footerStatus.textContent = '可继续向更早的全局动态翻页查找';
      dom.btnLoadMore.hidden = false;
    }
    return;
  }

  dom.statePanel.hidden = true;
  dom.videoGrid.hidden = false;
  dom.videoGrid.replaceChildren();

  const frag = document.createDocumentFragment();
  for (const video of list) {
    frag.appendChild(createVideoCard(video));
  }
  dom.videoGrid.appendChild(frag);

  dom.feedFooter.hidden = false;
  if (state.currentHasMore) {
    dom.footerStatus.textContent = `当前已按发布时间倒序展示 ${list.length} 条视频`;
    dom.btnLoadMore.hidden = false;
    dom.btnLoadMore.disabled = state.isLoadingMore;
    dom.btnLoadMore.textContent = state.isLoadingMore ? '正在加载更多…' : '加载更多视频';
  } else {
    dom.footerStatus.textContent = `已按发布时间倒序展示全部 ${list.length} 条近期更新`;
    dom.btnLoadMore.hidden = true;
  }
}

async function getOrFetchGroupMembers(group, { forceRefresh = false, signal } = {}) {
  if (!group || group.kind === 'all') return [];
  const cached = state.membersCache.get(group.id);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.members;
  }
  const members = await fetchGroupMembers(group, state.user.mid, { signal });
  state.membersCache.set(group.id, { fetchedAt: Date.now(), members });
  return members;
}

async function selectGroup(groupId, { forceRefresh = false } = {}) {
  state.activeGroupId = groupId;
  state.selectedMemberMid = null;
  state.videoSearch = '';
  dom.videoSearchInput.value = '';
  renderGroupList();
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.lastGroupId]: groupId });
  } catch {
    // 忽略存储异常
  }
  await loadActiveFeed({ forceRefresh });
}

async function loadActiveFeed({ forceRefresh = false } = {}) {
  if (!state.user || !state.user.isLogin) return;
  const group = getActiveGroup();
  if (!group) return;

  if (state.abortController) {
    state.abortController.abort();
  }
  const controller = new AbortController();
  state.abortController = controller;
  const { signal } = controller;

  state.isLoading = true;
  state.isLoadingMore = false;
  state.currentFailedCount = 0;
  setLoadingButton(true);

  try {
    // 1. 若不是全部关注，先拿到该分组 UP 主列表
    let members = [];
    if (group.kind !== 'all') {
      updateProgress(true, 10, `正在读取「${group.name}」的 UP 主列表…`);
      members = await getOrFetchGroupMembers(group, { forceRefresh, signal });
      renderMemberStrip(members);

      if (members.length === 0) {
        state.currentVideos = [];
        state.currentHasMore = false;
        state.currentOffset = '';
        state.currentMode = 'members';
        renderFetchModeToggle(group);
        updateProgress(false);
        state.isLoading = false;
        setLoadingButton(false);
        renderStatePanel({
          title: `「${group.name}」分组暂无 UP 主`,
          desc: '你可以先在 B 站关注管理中将喜欢的 UP 主加入该分组，然后点击刷新。',
          actions: [
            { label: '前往 B 站关注管理', href: `https://space.bilibili.com/${state.user.mid}/fans/follow`, primary: true },
            { label: '刷新', onClick: () => loadActiveFeed({ forceRefresh: true }) },
          ],
        });
        updateHeaderSummary();
        return;
      }
    } else {
      dom.memberStripWrap.hidden = true;
    }

    const mode = getPreferredFetchMode(group, members.length);
    state.currentMode = mode;
    renderFetchModeToggle(group);

    // 2. 命中短期缓存直接秒开
    const cacheKey = getCacheKey(group.id, mode, state.selectedMemberMid);
    const cached = state.feedCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      state.currentVideos = cached.videos;
      state.currentOffset = cached.offset;
      state.currentHasMore = cached.hasMore;
      state.currentFailedCount = cached.failed || 0;
      state.isLoading = false;
      setLoadingButton(false);
      updateProgress(false);
      renderVideos();
      return;
    }

    state.currentVideos = [];
    state.currentOffset = '';
    state.currentHasMore = false;
    renderSkeletons(8);

    // 3A. 选中了某个具体 UP 主
    if (state.selectedMemberMid !== null) {
      const target = members.find((m) => m.mid === state.selectedMemberMid);
      if (!target) {
        state.selectedMemberMid = null;
      } else {
        updateProgress(true, 40, `正在拉取 ${target.uname} 的最新投稿…`);
        const res = await fetchUpRecentVideos(target, { pageSize: 20, signal });
        state.currentVideos = mergeAndSortVideos([], res.videos);
        state.currentOffset = res.offset;
        state.currentHasMore = res.hasMore && Boolean(res.offset);
        state.feedCache.set(cacheKey, {
          fetchedAt: Date.now(),
          videos: state.currentVideos,
          offset: state.currentOffset,
          hasMore: state.currentHasMore,
          failed: 0,
          mode: 'single_up',
        });
      }
    } else if (group.kind === 'all') {
      // 3B. 全部关注：直接拉取全局视频动态流
      updateProgress(true, 45, '正在拉取全部关注最新视频动态…');
      const page = await fetchGlobalVideoFeedPage({ offset: '', signal });
      state.currentVideos = mergeAndSortVideos([], page.videos);
      state.currentOffset = page.offset;
      state.currentHasMore = page.hasMore && Boolean(page.offset);
      state.feedCache.set(cacheKey, {
        fetchedAt: Date.now(),
        videos: state.currentVideos,
        offset: state.currentOffset,
        hasMore: state.currentHasMore,
        failed: 0,
        mode: 'global',
      });
    } else if (mode === 'members') {
      // 3C. 精准分组聚合模式（按 UP 主逐个拉取 + 边拉边渲染）
      updateProgress(true, 12, `正在同步「${group.name}」0 / ${members.length} 位 UP 主…`);
      let lastPaint = 0;
      const res = await fetchGroupVideosByMembers(members, {
        signal,
        concurrency: 3,
        perUpLimit: members.length <= 15 ? 12 : 8,
        onProgress: ({ completed, total, currentName }) => {
          const pct = 12 + (completed / total) * 88;
          updateProgress(true, pct, `正在同步「${group.name}」${completed} / ${total}（${currentName}）`);
        },
        onPartialVideos: (partialList) => {
          state.currentVideos = partialList;
          const now = Date.now();
          if (now - lastPaint > 220) {
            lastPaint = now;
            renderVideos();
          }
        },
      });
      state.currentVideos = res.videos;
      state.currentOffset = '';
      state.currentHasMore = false;
      state.currentFailedCount = res.failed;
      state.feedCache.set(cacheKey, {
        fetchedAt: Date.now(),
        videos: state.currentVideos,
        offset: '',
        hasMore: false,
        failed: res.failed,
        mode: 'members',
      });
    } else {
      // 3D. 全局动态过滤模式（大分组推荐）
      const midSet = new Set(members.map((m) => m.mid));
      updateProgress(true, 18, `正在从全局视频动态筛选「${group.name}」…`);
      const res = await fetchGroupVideosFromGlobalFeed(midSet, {
        startOffset: '',
        minVideos: 24,
        maxPages: 8,
        signal,
        onProgress: ({ pagesFetched, maxPages, matchedCount }) => {
          const pct = 18 + (pagesFetched / maxPages) * 80;
          updateProgress(true, pct, `已扫描 ${pagesFetched}/${maxPages} 页全局动态，命中 ${matchedCount} 条视频…`);
        },
      });
      state.currentVideos = res.videos;
      state.currentOffset = res.offset;
      state.currentHasMore = res.hasMore;
      state.feedCache.set(cacheKey, {
        fetchedAt: Date.now(),
        videos: state.currentVideos,
        offset: state.currentOffset,
        hasMore: state.currentHasMore,
        failed: 0,
        mode: 'global',
      });
    }

    state.isLoading = false;
    setLoadingButton(false);
    updateProgress(false);
    renderVideos();
  } catch (err) {
    if (err?.name === 'AbortError') return;
    state.isLoading = false;
    setLoadingButton(false);
    updateProgress(false);

    if (err instanceof BiliApiError && err.code === -101) {
      state.user = { isLogin: false };
      renderUserCard(state.user);
      renderLoginRequired();
      return;
    }

    renderStatePanel({
      title: '拉取视频失败',
      desc: err?.message || '请求 B 站接口时出现异常，请稍后重试。',
      actions: [
        { label: '重试', primary: true, onClick: () => loadActiveFeed({ forceRefresh: true }) },
      ],
    });
  }
}

async function handleLoadMore() {
  if (state.isLoading || state.isLoadingMore || !state.currentHasMore) return;
  const group = getActiveGroup();
  if (!group) return;

  state.isLoadingMore = true;
  dom.btnLoadMore.disabled = true;
  dom.btnLoadMore.textContent = '正在加载更多…';

  const controller = new AbortController();
  state.abortController = controller;
  const { signal } = controller;

  try {
    const cacheKey = getCacheKey(group.id, state.currentMode, state.selectedMemberMid);
    if (state.selectedMemberMid !== null) {
      const members = state.membersCache.get(group.id)?.members || [];
      const target = members.find((m) => m.mid === state.selectedMemberMid);
      if (target) {
        const res = await fetchUpRecentVideos(target, {
          offset: state.currentOffset,
          pageSize: 20,
          signal,
        });
        state.currentVideos = mergeAndSortVideos(state.currentVideos, res.videos);
        state.currentOffset = res.offset;
        state.currentHasMore = res.hasMore && Boolean(res.offset);
      }
    } else if (group.kind === 'all') {
      const page = await fetchGlobalVideoFeedPage({ offset: state.currentOffset, signal });
      state.currentVideos = mergeAndSortVideos(state.currentVideos, page.videos);
      state.currentOffset = page.offset;
      state.currentHasMore = page.hasMore && Boolean(page.offset);
    } else if (state.currentMode === 'global') {
      const members = state.membersCache.get(group.id)?.members || [];
      const midSet = new Set(members.map((m) => m.mid));
      updateProgress(true, 20, `正在继续翻页筛选「${group.name}」…`);
      const res = await fetchGroupVideosFromGlobalFeed(midSet, {
        startOffset: state.currentOffset,
        minVideos: 16,
        maxPages: 6,
        signal,
        onProgress: ({ pagesFetched, maxPages, matchedCount }) => {
          updateProgress(true, 20 + (pagesFetched / maxPages) * 75, `已继续扫描 ${pagesFetched}/${maxPages} 页，新增 ${matchedCount} 条…`);
        },
      });
      state.currentVideos = mergeAndSortVideos(state.currentVideos, res.videos);
      state.currentOffset = res.offset;
      state.currentHasMore = res.hasMore;
      updateProgress(false);
    }

    state.feedCache.set(cacheKey, {
      fetchedAt: Date.now(),
      videos: state.currentVideos,
      offset: state.currentOffset,
      hasMore: state.currentHasMore,
      failed: state.currentFailedCount,
      mode: state.currentMode,
    });
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showToast(err?.message || '加载更多失败，请稍后重试');
    }
    updateProgress(false);
  } finally {
    state.isLoadingMore = false;
    renderVideos();
  }
}

function renderLoginRequired() {
  dom.memberStripWrap.hidden = true;
  dom.fetchModeGroup.hidden = true;
  renderStatePanel({
    title: '请先登录 B 站账号',
    desc: '本插件直接复用你当前 Chrome 浏览器中的 B 站登录态，不会保存你的密码或 Cookie。登录 bilibili.com 后点击下方按钮即可读取你的关注分组。',
    actions: [
      { label: '前往登录 B 站', href: 'https://www.bilibili.com/', primary: true },
      { label: '我已登录，重新读取', onClick: () => bootstrap() },
    ],
  });
}

function downloadJsonFile(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { attrs: { href: url, download: filename } });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function appendOrganizerLog(line) {
  const time = new Date().toTimeString().slice(0, 8);
  dom.organizerLog.textContent += `[${time}] ${line}\n`;
  dom.organizerLog.scrollTop = dom.organizerLog.scrollHeight;
}

function setOrganizerBusy(busy) {
  state.organizerBusy = busy;
  dom.btnExportSnapshot.disabled = busy;
  dom.btnExportEnriched.disabled = busy;
  dom.btnImportClipboard.disabled = busy;
  dom.btnApplyPlan.disabled = busy;
  dom.inputPlanFile.disabled = busy;
}

function buildRestorePlanFromSnapshot(snapshot) {
  const customTags = (snapshot.tags || []).filter((t) => Number(t.tagid) > 0);
  const tagNameById = new Map(customTags.map((t) => [Number(t.tagid), String(t.name)]));
  const byTagName = new Map();
  for (const t of customTags) {
    byTagName.set(String(t.name), []);
  }
  const defaultMids = [];

  for (const u of snapshot.users || []) {
    const mid = Number(u.mid);
    if (!mid) continue;
    const customTagIds = (u.tags || []).map(Number).filter((id) => id > 0 && tagNameById.has(id));
    if (customTagIds.length === 0) {
      defaultMids.push(mid);
    } else {
      const firstName = tagNameById.get(customTagIds[0]);
      byTagName.get(firstName).push(mid);
    }
  }

  const assign = [];
  for (const [tagName, mids] of byTagName.entries()) {
    if (mids.length > 0) assign.push({ tagName, mids });
  }
  if (defaultMids.length > 0) {
    assign.push({ tagName: '默认分组', tagid: 0, mids: defaultMids });
  }

  return {
    create: customTags.map((t) => String(t.name)),
    assign,
  };
}

async function handleExportSnapshot() {
  if (state.organizerBusy) return;
  setOrganizerBusy(true);
  dom.organizerLog.textContent = '';
  appendOrganizerLog('开始导出全部关注分组与关注 UP 主快照…');
  try {
    const snapshot = await exportFullFollowSnapshot({
      onProgress: (msg) => appendOrganizerLog(msg),
    });
    downloadJsonFile('bili_follow_snapshot.json', snapshot);
    appendOrganizerLog(
      `导出完成！共 ${snapshot.tags.length} 个分组、${snapshot.users.length} 位 UP 主，已保存 bili_follow_snapshot.json`
    );
    showToast(`已导出 ${snapshot.users.length} 位 UP 主备份快照`);
  } catch (err) {
    appendOrganizerLog(`导出失败：${err?.message || '未知错误'}`);
    showToast(err?.message || '导出失败');
  } finally {
    setOrganizerBusy(false);
  }
}

async function handleEnrichDefaultAndUnclear() {
  if (state.organizerBusy) return;
  setOrganizerBusy(true);
  dom.organizerLog.textContent = '';
  appendOrganizerLog('正在获取默认分组及全部 UP 主，准备补查近期投稿标题…');
  try {
    const snapshot = await exportFullFollowSnapshot({
      onProgress: (msg) => appendOrganizerLog(msg),
    });
    const targetMids = snapshot.users
      .filter((u) => {
        const inDefault = u.tags.includes(0) || u.tags.length === 0;
        const sparse = !u.official && (!u.sign || u.sign.trim().length < 8);
        return inDefault || sparse;
      })
      .map((u) => u.mid);

    appendOrganizerLog(`共筛选出 ${targetMids.length} 位需要补查近期视频标题的 UP 主…`);
    const titlesMap = await enrichMembersRecentTitles(targetMids, {
      concurrency: 3,
      onProgress: (done, total) => {
        if (done === total || done % 15 === 0) {
          appendOrganizerLog(`补查进度：${done} / ${total}`);
        }
      },
    });

    const out = {
      exportedAt: new Date().toISOString(),
      myMid: snapshot.myMid,
      totalChecked: targetMids.length,
      recentTitles: titlesMap,
    };
    downloadJsonFile('bili_follow_enriched.json', out);
    appendOrganizerLog(`补查完成！已下载 bili_follow_enriched.json（覆盖 ${targetMids.length} 位 UP 主）`);
    showToast(`已补查 ${targetMids.length} 位 UP 主近期标题`);
  } catch (err) {
    appendOrganizerLog(`补查失败：${err?.message || '未知错误'}`);
    showToast(err?.message || '补查失败');
  } finally {
    setOrganizerBusy(false);
  }
}

function loadPlanJsonText(text) {
  try {
    const parsed = JSON.parse(text);
    state.pendingOrganizerJson = parsed;
    dom.organizerPlanPreview.hidden = false;

    if (Array.isArray(parsed.enrichMids)) {
      dom.organizerPlanSummary.textContent =
        `检测到【近期视频标题补查清单】\n待补查 UP 主数量：${parsed.enrichMids.length} 位`;
      dom.btnApplyPlan.textContent = '开始补查并导出结果';
      return;
    }

    if (parsed.schemaVersion === 1 && Array.isArray(parsed.users) && Array.isArray(parsed.tags)) {
      dom.organizerPlanSummary.textContent =
        `检测到【关注分组原始备份快照】（导出时间：${parsed.exportedAt || '未知'}）\n分组数：${parsed.tags.length}，UP 主数：${parsed.users.length}\n点击下方按钮可将分组恢复至该备份状态。`;
      dom.btnApplyPlan.textContent = '按此备份还原分组';
      return;
    }

    const totalAssign = (parsed.assign || []).reduce((acc, g) => acc + (g.mids?.length || 0), 0);
    const lines = [
      '检测到【关注分组批量整理方案】',
      `重命名分组：${(parsed.rename || []).length} 个`,
      `新建分组：${(parsed.create || []).length} 个`,
      `删除旧分组：${(parsed.deleteBeforeCreate || []).length + (parsed.deleteAfterAssign || []).length} 个`,
      `规划归位 UP 主：${totalAssign} 位（分布于 ${(parsed.assign || []).length} 个分组）`,
    ];
    dom.organizerPlanSummary.textContent = lines.join('\n');
    dom.btnApplyPlan.textContent = '开始执行批量整理';
  } catch {
    state.pendingOrganizerJson = null;
    dom.organizerPlanPreview.hidden = true;
    showToast('JSON 解析失败，请检查内容格式');
  }
}

async function handlePlanFileSelected(file) {
  if (!file) return;
  const text = await file.text();
  loadPlanJsonText(text);
}

async function handleImportFromClipboard() {
  if (state.organizerBusy) return;
  try {
    const text = await navigator.clipboard.readText();
    if (!text || !text.trim()) {
      showToast('剪贴板为空，请先复制方案 JSON');
      return;
    }
    loadPlanJsonText(text);
    showToast('已从剪贴板读取方案');
  } catch {
    showToast('读取剪贴板失败，请改用「导入分组方案 JSON」');
  }
}

async function handleApplyPendingJson() {
  const payload = state.pendingOrganizerJson;
  if (!payload || state.organizerBusy) return;
  setOrganizerBusy(true);
  dom.organizerLog.textContent = '';

  try {
    if (Array.isArray(payload.enrichMids)) {
      appendOrganizerLog(`开始按清单补查 ${payload.enrichMids.length} 位 UP 主近期视频标题…`);
      const recentTitles = await enrichMembersRecentTitles(payload.enrichMids, {
        concurrency: 3,
        onProgress: (done, total) => {
          if (done === total || done % 15 === 0) {
            appendOrganizerLog(`补查进度：${done} / ${total}`);
          }
        },
      });
      downloadJsonFile('bili_follow_enriched.json', {
        exportedAt: new Date().toISOString(),
        totalChecked: payload.enrichMids.length,
        recentTitles,
      });
      appendOrganizerLog('补查完成，已保存 bili_follow_enriched.json');
      showToast('补查完成并已导出');
      return;
    }

    const plan =
      payload.schemaVersion === 1 && Array.isArray(payload.users)
        ? buildRestorePlanFromSnapshot(payload)
        : payload;

    appendOrganizerLog('开始执行 B 站关注分组整理方案…');
    const report = await applyFollowGroupPlan(plan, {
      onLog: (msg) => appendOrganizerLog(msg),
    });

    downloadJsonFile('bili_apply_report.json', report);
    appendOrganizerLog(
      `执行结束！共归位 ${report.assignedUsers} 位 UP 主（${report.assignedBatches} 批），错误 ${report.errors.length} 条。已导出 bili_apply_report.json`
    );
    showToast(
      report.errors.length === 0
        ? `整理完成，已归位 ${report.assignedUsers} 位 UP 主`
        : `整理完成（有 ${report.errors.length} 条告警，请查看日志）`
    );

    // 清空缓存并刷新左侧关注分组
    state.membersCache.clear();
    state.feedCache.clear();
    const groups = await fetchFollowGroups(state.user.mid);
    state.groups = groups;
    if (!groups.some((g) => g.id === state.activeGroupId)) {
      state.activeGroupId = 'ALL';
    }
    renderGroupList();
    await loadActiveFeed({ forceRefresh: true });
  } catch (err) {
    appendOrganizerLog(`执行异常：${err?.message || '未知错误'}`);
    showToast(err?.message || '执行失败');
  } finally {
    setOrganizerBusy(false);
  }
}

function bindEvents() {
  dom.btnOpenOrganizer.addEventListener('click', () => {
    dom.organizerModal.hidden = false;
  });
  dom.btnCloseOrganizer.addEventListener('click', () => {
    if (!state.organizerBusy) dom.organizerModal.hidden = true;
  });
  dom.organizerModal.addEventListener('click', (e) => {
    if (e.target === dom.organizerModal && !state.organizerBusy) {
      dom.organizerModal.hidden = true;
    }
  });
  dom.btnExportSnapshot.addEventListener('click', () => handleExportSnapshot());
  dom.btnExportEnriched.addEventListener('click', () => handleEnrichDefaultAndUnclear());
  dom.btnImportClipboard.addEventListener('click', () => handleImportFromClipboard());
  dom.inputPlanFile.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    handlePlanFileSelected(file);
    e.target.value = '';
  });
  dom.btnApplyPlan.addEventListener('click', () => handleApplyPendingJson());
  dom.btnOpenDrawer.addEventListener('click', () => setDrawerOpen(true));
  dom.btnCloseDrawer.addEventListener('click', () => setDrawerOpen(false));
  dom.drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));

  dom.groupSearchInput.addEventListener('input', (e) => {
    state.groupSearch = e.target.value || '';
    renderGroupList();
  });

  dom.videoSearchInput.addEventListener('input', (e) => {
    state.videoSearch = e.target.value || '';
    renderVideos();
  });

  dom.btnRefresh.addEventListener('click', () => {
    if (!state.user?.isLogin) {
      bootstrap();
      return;
    }
    loadActiveFeed({ forceRefresh: true });
  });

  dom.btnLoadMore.addEventListener('click', () => {
    handleLoadMore();
  });

  dom.fetchModeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const mode = btn.dataset.fetchMode;
    const group = getActiveGroup();
    if (!group || !mode || mode === state.currentMode) return;
    state.fetchModeByGroup.set(group.id, mode);
    loadActiveFeed({ forceRefresh: false });
  });

  dom.themeSwitcher.addEventListener('click', async (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const theme = btn.dataset.theme;
    setTheme(theme);
    try {
      await chrome.storage.local.set({ [STORAGE_KEYS.theme]: theme });
    } catch {
      // 忽略
    }
  });

  dom.clickModeSwitcher.addEventListener('click', async (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const mode = btn.dataset.mode;
    setClickModeUI(mode);
    try {
      await chrome.storage.local.set({ [STORAGE_KEYS.actionClickMode]: mode });
      showToast(mode === 'sidepanel' ? '已设为点击图标打开侧边栏' : '已设为点击图标打开完整页');
    } catch {
      // 忽略
    }
  });

  dom.btnOpenFull.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_FULL_TAB' });
  });

  // 支持鼠标滚轮横向滚动 UP 主头像条
  dom.memberStrip.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        dom.memberStrip.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false }
  );
}

async function bootstrap() {
  // 检测是否为侧边栏视图
  const params = new URLSearchParams(window.location.search);
  if (params.get('view') === 'sidepanel') {
    document.body.classList.add('is-sidepanel');
  }

  // 确保后台 DNR Referer/Origin 规则就绪
  try {
    await chrome.runtime.sendMessage({ type: 'ENSURE_HEADER_RULE' });
  } catch {
    // 非关键错误，忽略
  }

  // 恢复偏好设置
  let lastGroupId = 'ALL';
  try {
    const saved = await chrome.storage.local.get({
      [STORAGE_KEYS.theme]: 'auto',
      [STORAGE_KEYS.lastGroupId]: 'ALL',
      [STORAGE_KEYS.actionClickMode]: 'tab',
    });
    setTheme(saved[STORAGE_KEYS.theme]);
    setClickModeUI(saved[STORAGE_KEYS.actionClickMode]);
    lastGroupId = saved[STORAGE_KEYS.lastGroupId] || 'ALL';
  } catch {
    setTheme('auto');
    setClickModeUI('tab');
  }

  renderSkeletons(8);

  try {
    const user = await fetchNavInfo();
    state.user = user;
    renderUserCard(user);

    if (!user.isLogin) {
      state.groups = [];
      renderGroupList();
      renderLoginRequired();
      return;
    }

    const groups = await fetchFollowGroups(user.mid);
    state.groups = groups;

    const validSaved = groups.some((g) => g.id === lastGroupId);
    state.activeGroupId = validSaved ? lastGroupId : 'ALL';
    renderGroupList();

    await loadActiveFeed({ forceRefresh: false });
  } catch (err) {
    if (err instanceof BiliApiError && err.code === -101) {
      state.user = { isLogin: false };
      renderUserCard(state.user);
      renderLoginRequired();
      return;
    }

    renderStatePanel({
      title: '初始化失败',
      desc: err?.message || '无法连接 B 站接口，请检查网络后重试。',
      actions: [{ label: '重新加载', primary: true, onClick: () => bootstrap() }],
    });
  }
}

bindEvents();
bootstrap();
