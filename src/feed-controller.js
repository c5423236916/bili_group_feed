/**
 * B 站关注分组动态共享界面控制器。
 * 同时驱动「BewlyCat Tab 栏页内嵌入模式」「独立全屏浮层模式」与「独立扩展页 / 侧边栏」。
 * 严格零 innerHTML，内置 SWR 持久化缓存 + 全局动态预热池 + 流式增量渲染 + WebP 缩略加速。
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
  fetchNavAndGroups,
  fetchUpRecentVideos,
  prefetchGlobalFeedPages,
} from './api/bilibili.js';
import {
  buildBiliLinkAttrs,
  createStaticSvg,
  el,
  optimizeBiliImageUrl,
  sanitizeBiliLink,
} from './utils/safe-dom.js';
import { formatExactDateTime, formatRelativeTime, mergeAndSortVideos } from './utils/format.js';

const CACHE_TTL_MS = 5 * 60 * 1000; // 内存热缓存：5 分钟内切换 0ms 秒开不重复拉取
const PERSIST_META_TTL_MS = 30 * 60 * 1000; // 持久化分组与 UP 名单有效期：30 分钟
const PERSIST_FEED_SWR_MS = 6 * 60 * 60 * 1000; // 持久化视频快照最长 SWR 秒开展示期：6 小时
const GLOBAL_POOL_TTL_MS = 3 * 60 * 1000; // 全局动态预热池有效期：3 分钟
const MAX_PERSISTED_FEEDS = 14;
const MAX_PERSISTED_VIDEOS_PER_FEED = 48;
const MEMBER_MODE_THRESHOLD = 35; // 分组人数 <= 35 默认启用「按 UP 精准聚合」

const STORAGE_KEYS = {
  theme: 'uiTheme',
  lastGroupId: 'lastSelectedGroupId',
  persistedCache: 'bgfPersistedCacheV1',
};

const SVG_ICONS = {
  all: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  special: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h3"/><path d="M18 14.5c1.1-1.3 3.2-1.1 3.8.5.5 1.3-.3 2.8-1.9 4.1L18 20.6l-1.9-1.5c-1.6-1.3-2.4-2.8-1.9-4.1.6-1.6 2.7-1.8 3.8-.5z"/></svg>',
  whisper: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h6"/><path d="M17 15l4 4m0-4l-4 4"/></svg>',
  group: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/><line x1="17" y1="9" x2="22" y2="9"/><line x1="17" y1="13" x2="22" y2="13"/></svg>',
};

/**
 * 创建关注分组动态界面控制器。
 * @param {{
 *   dom: Record<string, HTMLElement | null>,
 *   themeTarget: HTMLElement,
 *   mode?: 'page' | 'overlay' | 'embedded',
 *   sameOrigin?: boolean,
 *   onClose?: (() => void) | null,
 *   onThemeApplied?: ((theme: string) => void) | null,
 * }} options
 */
export function createFeedController({
  dom,
  themeTarget,
  mode = 'page',
  sameOrigin = false,
  onClose = null,
  onThemeApplied = null,
}) {
  const state = {
    initialized: false,
    initializing: false,
    user: null,
    groups: [],
    groupSearch: '',
    videoSearch: '',
    activeGroupId: 'ALL',
    selectedMemberMid: null,
    fetchModeByGroup: new Map(),
    membersCache: new Map(), // groupId -> { fetchedAt, members }
    feedCache: new Map(), // cacheKey -> { fetchedAt, videos, offset, hasMore, failed, mode }
    globalPool: null, // { fetchedAt, pages }
    globalPoolPromise: null,
    currentVideos: [],
    currentOffset: '',
    currentHasMore: false,
    currentMode: 'global',
    currentFailedCount: 0,
    isLoading: false,
    isLoadingMore: false,
    loadMoreCooldownUntil: 0,
    renderedVideoKeys: [],
    abortController: null,
    pendingOrganizerJson: null,
    organizerBusy: false,
    theme: 'auto',
    persistTimer: null,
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
    state.theme = valid;
    if (themeTarget) {
      themeTarget.setAttribute('data-theme', valid);
    }
    if (dom.themeSwitcher) {
      for (const btn of dom.themeSwitcher.querySelectorAll('.seg-btn')) {
        btn.classList.toggle('is-active', btn.dataset.theme === valid);
      }
    }
    if (onThemeApplied) {
      onThemeApplied(valid);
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

  function getCacheKey(groupId, fetchMode, memberMid) {
    if (memberMid) return `up:${memberMid}`;
    return `${groupId}|${fetchMode}`;
  }

  // ===== SWR 持久化缓存（仅存公开分组与视频摘要，不含任何 Cookie/凭据） =====
  async function hydrateFromPersistedCache() {
    if (!chrome?.storage?.local) return null;
    try {
      const res = await chrome.storage.local.get({ [STORAGE_KEYS.persistedCache]: null });
      const cache = res[STORAGE_KEYS.persistedCache];
      if (!cache || !cache.mid || !Array.isArray(cache.groups?.list)) return null;

      const now = Date.now();
      if (cache.members && typeof cache.members === 'object') {
        for (const [gid, entry] of Object.entries(cache.members)) {
          if (entry && Array.isArray(entry.members) && now - (entry.fetchedAt || 0) < PERSIST_META_TTL_MS * 4) {
            state.membersCache.set(gid, { fetchedAt: entry.fetchedAt || 0, members: entry.members });
          }
        }
      }
      if (cache.feeds && typeof cache.feeds === 'object') {
        for (const [key, entry] of Object.entries(cache.feeds)) {
          if (entry && Array.isArray(entry.videos) && now - (entry.fetchedAt || 0) < PERSIST_FEED_SWR_MS) {
            state.feedCache.set(key, {
              fetchedAt: entry.fetchedAt || 0,
              videos: entry.videos,
              offset: String(entry.offset || ''),
              hasMore: Boolean(entry.hasMore),
              failed: Number(entry.failed) || 0,
              mode: String(entry.mode || 'global'),
            });
          }
        }
      }
      return cache;
    } catch {
      return null;
    }
  }

  function schedulePersistCache() {
    if (!chrome?.storage?.local || !state.user?.isLogin || !state.user.mid) return;
    if (state.persistTimer) clearTimeout(state.persistTimer);
    state.persistTimer = setTimeout(() => {
      state.persistTimer = null;
      const membersObj = {};
      for (const [gid, entry] of state.membersCache.entries()) {
        membersObj[gid] = {
          fetchedAt: entry.fetchedAt,
          members: entry.members.map((m) => ({
            mid: m.mid,
            uname: m.uname,
            face: m.face,
          })),
        };
      }

      // 按最近更新时间保留最多 MAX_PERSISTED_FEEDS 个分组快照
      const sortedFeeds = Array.from(state.feedCache.entries())
        .sort((a, b) => (b[1].fetchedAt || 0) - (a[1].fetchedAt || 0))
        .slice(0, MAX_PERSISTED_FEEDS);

      const feedsObj = {};
      for (const [key, entry] of sortedFeeds) {
        feedsObj[key] = {
          fetchedAt: entry.fetchedAt,
          videos: entry.videos.slice(0, MAX_PERSISTED_VIDEOS_PER_FEED),
          offset: entry.offset || '',
          hasMore: Boolean(entry.hasMore),
          failed: entry.failed || 0,
          mode: entry.mode || 'global',
        };
      }

      const payload = {
        mid: state.user.mid,
        user: {
          isLogin: true,
          mid: state.user.mid,
          uname: state.user.uname,
          face: state.user.face,
        },
        groups: {
          fetchedAt: Date.now(),
          list: state.groups,
        },
        members: membersObj,
        feeds: feedsObj,
      };

      chrome.storage.local.set({ [STORAGE_KEYS.persistedCache]: payload }).catch(() => {});
    }, 350);
  }

  // ===== 全局动态预热池：后台拉取前 3 页全关注视频，任意分组 0ms 秒出最新更新 =====
  function ensureGlobalFeedPool({ force = false } = {}) {
    const fresh =
      !force &&
      state.globalPool &&
      Array.isArray(state.globalPool.pages) &&
      Date.now() - state.globalPool.fetchedAt < GLOBAL_POOL_TTL_MS;
    if (fresh) {
      return Promise.resolve(state.globalPool);
    }
    if (!force && state.globalPoolPromise) {
      return state.globalPoolPromise;
    }

    const p = prefetchGlobalFeedPages({ maxPages: 3 })
      .then((pool) => {
        state.globalPool = pool;
        return pool;
      })
      .catch(() => null)
      .finally(() => {
        if (state.globalPoolPromise === p) {
          state.globalPoolPromise = null;
        }
      });

    state.globalPoolPromise = p;
    return p;
  }

  function getFreshGlobalPoolPages() {
    if (
      state.globalPool &&
      Array.isArray(state.globalPool.pages) &&
      Date.now() - state.globalPool.fetchedAt < GLOBAL_POOL_TTL_MS
    ) {
      return state.globalPool.pages;
    }
    return [];
  }

  function getSeedVideosFromGlobalPool(members) {
    const pages = getFreshGlobalPoolPages();
    if (pages.length === 0 || !members || members.length === 0) return [];
    const midSet = new Set(members.map((m) => m.mid));
    const matched = [];
    for (const page of pages) {
      for (const v of page.videos || []) {
        if (midSet.has(v.authorMid)) matched.push(v);
      }
    }
    return mergeAndSortVideos([], matched);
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
          src: optimizeBiliImageUrl(user.face, 'avatar'),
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

    if (mode === 'embedded') {
      const activeEl = dom.groupList.querySelector('.group-item.is-active');
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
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
              src: optimizeBiliImageUrl(member.face, 'avatar'),
              alt: member.uname,
              loading: 'lazy',
              decoding: 'async',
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
    state.renderedVideoKeys = [];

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
          const safeHref = sanitizeBiliLink(act.href);
          const link = el('a', {
            className: act.primary ? 'primary-btn' : 'ghost-btn',
            text: act.label,
            attrs: buildBiliLinkAttrs(safeHref, sameOrigin),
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
    const videoLinkAttrs = buildBiliLinkAttrs(safeUrl, sameOrigin);
    const spaceLinkAttrs = buildBiliLinkAttrs(safeSpaceUrl, sameOrigin);

    const coverWrap = el('a', {
      className: 'video-cover-wrap',
      attrs: {
        ...videoLinkAttrs,
        title: video.title,
      },
    });

    if (video.cover) {
      coverWrap.appendChild(
        el('img', {
          className: 'video-cover',
          attrs: {
            src: optimizeBiliImageUrl(video.cover, 'cover'),
            alt: video.title,
            loading: 'lazy',
            decoding: 'async',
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
        ...videoLinkAttrs,
        title: video.title,
      },
    });

    const authorAvatar = video.authorFace
      ? el('img', {
          className: 'video-author-avatar',
          attrs: {
            src: optimizeBiliImageUrl(video.authorFace, 'avatar'),
            alt: video.authorName,
            loading: 'lazy',
            decoding: 'async',
            referrerpolicy: 'no-referrer',
          },
        })
      : null;

    const authorLink = el(
      'a',
      {
        className: 'video-author',
        attrs: {
          ...spaceLinkAttrs,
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

  function getVideoKey(video) {
    return video.bvid || (video.aid ? `av${video.aid}` : video.dynamicId || video.url);
  }

  function renderFooterStatus(visibleCount, loadingText = '正在自动加载更多视频…') {
    dom.feedFooter.hidden = false;
    dom.footerStatus.replaceChildren();

    if (state.isLoadingMore) {
      dom.footerStatus.appendChild(el('span', { className: 'footer-spinner', attrs: { 'aria-hidden': 'true' } }));
      dom.footerStatus.appendChild(el('span', { text: loadingText }));
      return;
    }

    if (state.currentHasMore) {
      const hint = state.videoSearch.trim()
        ? `当前匹配 ${visibleCount} 条视频`
        : `已按发布时间倒序展示 ${visibleCount} 条视频 · 继续向下滚动自动加载更多`;
      dom.footerStatus.appendChild(el('span', { text: hint }));
    } else {
      dom.footerStatus.appendChild(
        el('span', { text: `已按发布时间倒序展示全部 ${visibleCount} 条近期更新` })
      );
    }
  }

  function renderVideos() {
    updateHeaderSummary();
    const list = getFilteredVideos();

    if (list.length === 0) {
      if (state.isLoading) {
        return;
      }
      state.renderedVideoKeys = [];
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
      if (state.currentHasMore && state.currentMode === 'global') {
        actions.unshift({
          label: '继续向更早动态翻页',
          primary: !canSwitchToMembers,
          onClick: () => handleLoadMore(),
        });
      }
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
            ? '最近几页全局动态里没有该分组 UP 主的投稿，可继续向下滚动或点击“继续向更早动态翻页”，也可切换到「按UP精准聚合」。'
            : '该分组下目前没有 UP 主或近期暂无视频投稿。',
        actions,
      });

      if (state.currentHasMore && state.currentMode === 'global') {
        renderFooterStatus(0);
      }
      return;
    }

    dom.statePanel.hidden = true;
    dom.videoGrid.hidden = false;

    const nextKeys = list.map((v) => getVideoKey(v));
    const prevKeys = state.renderedVideoKeys;
    const canAppendOnly =
      prevKeys.length > 0 &&
      nextKeys.length >= prevKeys.length &&
      dom.videoGrid.childElementCount === prevKeys.length &&
      prevKeys.every((k, idx) => nextKeys[idx] === k);

    if (canAppendOnly) {
      if (nextKeys.length > prevKeys.length) {
        const frag = document.createDocumentFragment();
        for (let i = prevKeys.length; i < list.length; i += 1) {
          frag.appendChild(createVideoCard(list[i]));
        }
        dom.videoGrid.appendChild(frag);
        state.renderedVideoKeys = nextKeys;
      }
    } else {
      dom.videoGrid.replaceChildren();
      const frag = document.createDocumentFragment();
      for (const video of list) {
        frag.appendChild(createVideoCard(video));
      }
      dom.videoGrid.appendChild(frag);
      state.renderedVideoKeys = nextKeys;
    }

    renderFooterStatus(list.length);
  }

  async function getOrFetchGroupMembers(group, { forceRefresh = false, signal } = {}) {
    if (!group || group.kind === 'all') return [];
    const cached = state.membersCache.get(group.id);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < PERSIST_META_TTL_MS) {
      return cached.members;
    }
    const members = await fetchGroupMembers(group, state.user.mid, { signal });
    state.membersCache.set(group.id, { fetchedAt: Date.now(), members });
    schedulePersistCache();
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
      // 1. 先检查持久化成员列表与视频快照，能秒出先秒出（零闪白 SWR）
      let members = [];
      if (group.kind !== 'all') {
        const existingMembersEntry = state.membersCache.get(group.id);
        if (existingMembersEntry?.members?.length) {
          renderMemberStrip(existingMembersEntry.members);
        }
        if (!forceRefresh && existingMembersEntry && Date.now() - existingMembersEntry.fetchedAt < PERSIST_META_TTL_MS) {
          members = existingMembersEntry.members;
        } else {
          updateProgress(true, 10, `正在读取「${group.name}」的 UP 主列表…`);
          members = await getOrFetchGroupMembers(group, { forceRefresh, signal });
          renderMemberStrip(members);
        }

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

      const fetchMode = getPreferredFetchMode(group, members.length);
      state.currentMode = fetchMode;
      renderFetchModeToggle(group);

      const cacheKey = getCacheKey(group.id, fetchMode, state.selectedMemberMid);
      const cached = state.feedCache.get(cacheKey);
      const now = Date.now();

      // 2A. 命中 5 分钟内热缓存：直接 0ms 秒开，不发请求
      if (!forceRefresh && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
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

      // 2B. SWR 或全局预热池秒出首屏，避免切分组时干等白屏骨架
      let seedVideos = [];
      let hasInstantPreview = false;

      if (cached && Array.isArray(cached.videos) && cached.videos.length > 0) {
        state.currentVideos = cached.videos;
        state.currentOffset = cached.offset || '';
        state.currentHasMore = Boolean(cached.hasMore);
        hasInstantPreview = true;
        renderVideos();
      } else if (group.kind !== 'all' && state.selectedMemberMid === null) {
        seedVideos = getSeedVideosFromGlobalPool(members);
        if (seedVideos.length > 0) {
          state.currentVideos = seedVideos;
          hasInstantPreview = true;
          renderVideos();
        }
      }

      if (!hasInstantPreview) {
        state.currentVideos = [];
        state.currentOffset = '';
        state.currentHasMore = false;
        renderSkeletons(8);
      }

      // 3. 实际拉取最新视频（高并发 + 流式边拉边画）
      if (state.selectedMemberMid !== null) {
        const target = members.find((m) => m.mid === state.selectedMemberMid);
        if (!target) {
          state.selectedMemberMid = null;
        } else {
          updateProgress(true, 40, `正在同步 ${target.uname} 的最新投稿…`);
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
        updateProgress(true, 45, '正在同步全部关注最新视频动态…');
        const freshPoolPages = !forceRefresh ? getFreshGlobalPoolPages() : [];
        let page;
        if (freshPoolPages.length > 0) {
          page = freshPoolPages[0];
        } else {
          page = await fetchGlobalVideoFeedPage({ offset: '', signal });
        }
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
      } else if (fetchMode === 'members') {
        updateProgress(true, 12, `正在同步「${group.name}」0 / ${members.length} 位 UP 主…`);
        let lastPaint = 0;
        let firstPainted = hasInstantPreview;
        const res = await fetchGroupVideosByMembers(members, {
          signal,
          concurrency: 6,
          perUpLimit: members.length <= 12 ? 10 : 8,
          seedVideos,
          onProgress: ({ completed, total, currentName }) => {
            const pct = 12 + (completed / total) * 88;
            updateProgress(true, pct, `正在同步「${group.name}」${completed} / ${total}（${currentName}）`);
          },
          onPartialVideos: (partialList) => {
            state.currentVideos = partialList;
            const t = Date.now();
            // 首帧零等待立刻上屏，后续 90ms 节流平滑刷新
            if (!firstPainted || t - lastPaint > 90) {
              firstPainted = true;
              lastPaint = t;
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
        const midSet = new Set(members.map((m) => m.mid));
        updateProgress(true, 18, `正在从全局视频动态筛选「${group.name}」…`);
        const prefetchedPages = forceRefresh ? [] : getFreshGlobalPoolPages();
        const res = await fetchGroupVideosFromGlobalFeed(midSet, {
          startOffset: '',
          minVideos: 24,
          maxPages: 8,
          signal,
          prefetchedPages,
          onProgress: ({ pagesFetched, maxPages, matchedCount }) => {
            const pct = 18 + (pagesFetched / maxPages) * 80;
            updateProgress(true, pct, `已扫描 ${pagesFetched}/${maxPages} 页全局动态，命中 ${matchedCount} 条视频…`);
          },
          onPartialVideos: (partialList) => {
            state.currentVideos = partialList;
            renderVideos();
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
      schedulePersistCache();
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

      // 若已有本地缓存画面，仅轻量提示失败而不破坏已展示的视频
      if (state.currentVideos.length > 0) {
        showToast(err?.message || '刷新失败，当前展示本地缓存内容');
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
    if (Date.now() < state.loadMoreCooldownUntil) return;
    const group = getActiveGroup();
    if (!group) return;

    state.isLoadingMore = true;
    renderFooterStatus(getFilteredVideos().length);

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
        const res = await fetchGroupVideosFromGlobalFeed(midSet, {
          startOffset: state.currentOffset,
          minVideos: 18,
          maxPages: 6,
          signal,
          onProgress: ({ pagesFetched, maxPages, matchedCount }) => {
            renderFooterStatus(
              getFilteredVideos().length,
              `正在自动加载更多（已扫描 ${pagesFetched}/${maxPages} 页，新增 ${matchedCount} 条）…`
            );
          },
          onPartialVideos: (partialList) => {
            state.currentVideos = mergeAndSortVideos(state.currentVideos, partialList);
            renderVideos();
          },
        });
        state.currentVideos = mergeAndSortVideos(state.currentVideos, res.videos);
        state.currentOffset = res.offset;
        state.currentHasMore = res.hasMore;
      }

      state.feedCache.set(cacheKey, {
        fetchedAt: Date.now(),
        videos: state.currentVideos,
        offset: state.currentOffset,
        hasMore: state.currentHasMore,
        failed: state.currentFailedCount,
        mode: state.currentMode,
      });
      schedulePersistCache();
    } catch (err) {
      if (err?.name !== 'AbortError') {
        state.loadMoreCooldownUntil = Date.now() + 2500;
        showToast(err?.message || '自动加载更多失败，请稍后继续向下滚动重试');
      }
      updateProgress(false);
    } finally {
      state.isLoadingMore = false;
      renderVideos();
    }
  }

  function isScrollNearBottom(thresholdPx = 280) {
    if (mode === 'page') {
      const docEl = document.documentElement;
      const scrollTop = window.scrollY || docEl.scrollTop || 0;
      const remaining = docEl.scrollHeight - scrollTop - window.innerHeight;
      return remaining <= thresholdPx;
    }
    const scroller = dom.mainArea;
    if (!scroller) return false;
    const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    return remaining <= thresholdPx;
  }

  function maybeAutoLoadMore(thresholdPx = 280) {
    if (state.isLoading || state.isLoadingMore || !state.currentHasMore) return;
    if (state.videoSearch.trim()) return;
    if (Date.now() < state.loadMoreCooldownUntil) return;
    if (isScrollNearBottom(thresholdPx)) {
      handleLoadMore();
    }
  }

  function scrollFeedToTop() {
    if (mode === 'page') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (dom.mainArea) {
      dom.mainArea.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function refreshCurrent() {
    scrollFeedToTop();
    if (!state.user?.isLogin) {
      return bootstrap();
    }
    if (state.isLoading) return Promise.resolve();
    showToast('正在刷新最新视频…');
    ensureGlobalFeedPool({ force: true });
    return loadActiveFeed({ forceRefresh: true });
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
    const mountParent = document.body || document.documentElement;
    mountParent.appendChild(a);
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

      state.membersCache.clear();
      state.feedCache.clear();
      const groups = await fetchFollowGroups(state.user.mid);
      state.groups = groups;
      if (!groups.some((g) => g.id === state.activeGroupId)) {
        state.activeGroupId = 'ALL';
      }
      renderGroupList();
      schedulePersistCache();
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

    if (dom.btnCloseOverlay && onClose) {
      dom.btnCloseOverlay.addEventListener('click', () => onClose());
    }

    dom.groupSearchInput.addEventListener('input', (e) => {
      state.groupSearch = e.target.value || '';
      renderGroupList();
    });

    dom.videoSearchInput.addEventListener('input', (e) => {
      state.videoSearch = e.target.value || '';
      renderVideos();
    });

    dom.btnRefresh.addEventListener('click', () => {
      refreshCurrent();
    });

    // 无限瀑布流：滚动接近底部或到底后继续向下滚轮，自动拉取更多视频追加到下方
    const scrollTarget = mode === 'page' ? window : dom.mainArea;
    if (scrollTarget) {
      let scrollTicking = false;
      scrollTarget.addEventListener(
        'scroll',
        () => {
          if (scrollTicking) return;
          scrollTicking = true;
          requestAnimationFrame(() => {
            scrollTicking = false;
            maybeAutoLoadMore(300);
          });
        },
        { passive: true }
      );

      scrollTarget.addEventListener(
        'wheel',
        (e) => {
          if (e.deltaY > 0) {
            maybeAutoLoadMore(120);
          }
        },
        { passive: true }
      );
    }

    dom.fetchModeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      const fetchMode = btn.dataset.fetchMode;
      const group = getActiveGroup();
      if (!group || !fetchMode || fetchMode === state.currentMode) return;
      state.fetchModeByGroup.set(group.id, fetchMode);
      loadActiveFeed({ forceRefresh: false });
    });

    if (dom.themeSwitcher) {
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
    }

    if (dom.btnOpenFull) {
      dom.btnOpenFull.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_FULL_TAB' });
      });
    }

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

    if (mode === 'embedded') {
      dom.groupList.addEventListener(
        'wheel',
        (e) => {
          if (dom.groupList.scrollWidth > dom.groupList.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            dom.groupList.scrollLeft += e.deltaY;
            e.preventDefault();
          }
        },
        { passive: false }
      );
    }

    if (chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (changes[STORAGE_KEYS.theme]) {
          setTheme(changes[STORAGE_KEYS.theme].newValue);
        }
      });
    }
  }

  async function restorePreferences() {
    let lastGroupId = 'ALL';
    try {
      const saved = await chrome.storage.local.get({
        [STORAGE_KEYS.theme]: 'auto',
        [STORAGE_KEYS.lastGroupId]: 'ALL',
      });
      setTheme(saved[STORAGE_KEYS.theme]);
      lastGroupId = saved[STORAGE_KEYS.lastGroupId] || 'ALL';
    } catch {
      setTheme('auto');
    }
    return lastGroupId;
  }

  async function bootstrap() {
    if (state.initializing) return;
    state.initializing = true;

    try {
      if (mode === 'page') {
        try {
          await chrome.runtime.sendMessage({ type: 'ENSURE_HEADER_RULE' });
        } catch {
          // 非关键错误，忽略
        }
      }

      const [lastGroupId, persisted] = await Promise.all([
        restorePreferences(),
        hydrateFromPersistedCache(),
      ]);

      // 若命中本地持久化分组快照，先 0ms 秒渲染左侧栏与用户信息，告别白屏
      let hydratedFromCache = false;
      if (persisted && persisted.user?.isLogin && persisted.groups.list.length > 0) {
        state.user = persisted.user;
        state.groups = persisted.groups.list;
        const validSaved = state.groups.some((g) => g.id === lastGroupId);
        state.activeGroupId = validSaved ? lastGroupId : 'ALL';
        renderUserCard(state.user);
        renderGroupList();
        hydratedFromCache = true;

        // 后台异步预热全局动态池 + 立即展示上次选中的分组（SWR 秒开）
        ensureGlobalFeedPool();
        state.initialized = true;
        loadActiveFeed({ forceRefresh: false });
      } else {
        renderSkeletons(8);
      }

      // 并行拉取最新登录态与关注分组（相比原先串行节省一整轮 RTT）
      const { user, groups } = await fetchNavAndGroups();

      if (!user.isLogin) {
        state.user = { isLogin: false };
        state.groups = [];
        renderUserCard(state.user);
        renderGroupList();
        renderLoginRequired();
        state.initialized = true;
        return;
      }

      // 若浏览器切换了 B 站账号，清空旧账号缓存
      if (persisted && persisted.mid !== user.mid) {
        state.membersCache.clear();
        state.feedCache.clear();
        hydratedFromCache = false;
      }

      state.user = user;
      state.groups = groups;
      renderUserCard(user);

      const validSaved = groups.some((g) => g.id === (hydratedFromCache ? state.activeGroupId : lastGroupId));
      state.activeGroupId = validSaved ? (hydratedFromCache ? state.activeGroupId : lastGroupId) : 'ALL';
      renderGroupList();
      schedulePersistCache();

      // 首次初始化时启动全局动态预热池
      ensureGlobalFeedPool();
      state.initialized = true;

      if (!hydratedFromCache) {
        await loadActiveFeed({ forceRefresh: false });
      } else {
        updateHeaderSummary();
      }
    } catch (err) {
      if (err instanceof BiliApiError && err.code === -101) {
        state.user = { isLogin: false };
        renderUserCard(state.user);
        renderLoginRequired();
        state.initialized = true;
        return;
      }

      if (state.groups.length === 0) {
        renderStatePanel({
          title: '初始化失败',
          desc: err?.message || '无法连接 B 站接口，请检查网络后重试。',
          actions: [{ label: '重新加载', primary: true, onClick: () => bootstrap() }],
        });
      }
    } finally {
      state.initializing = false;
    }
  }

  bindEvents();

  return {
    restorePreferences,
    bootstrap,
    refreshCurrent,
    ensureInitialized() {
      if (!state.initialized && !state.initializing) {
        return bootstrap();
      }
      return Promise.resolve();
    },
    getTheme() {
      return state.theme;
    },
    isOrganizerOpen() {
      return !dom.organizerModal.hidden;
    },
    closeOrganizer() {
      if (!state.organizerBusy) {
        dom.organizerModal.hidden = true;
        return true;
      }
      return false;
    },
  };
}
