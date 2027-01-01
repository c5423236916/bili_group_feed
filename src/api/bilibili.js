/**
 * B 站 API 数据请求与聚合模块。
 * 所有请求均使用 HTTPS + credentials: 'include' 复用浏览器登录 Cookie，
 * 绝不读取、存储或日志打印任何 Cookie/Token 凭据。
 */
import { encWbi, extractWbiKeyFromUrl } from '../utils/wbi.js';
import { sanitizeBiliImageUrl, sanitizeBiliLink } from '../utils/safe-dom.js';
import { formatStatCount, mergeAndSortVideos } from '../utils/format.js';

const API_BASE = 'https://api.bilibili.com';
const WBI_CACHE_TTL_MS = 30 * 60 * 1000;

let wbiCache = {
  imgKey: '',
  subKey: '',
  fetchedAt: 0,
};

export class BiliApiError extends Error {
  constructor(code, message, httpStatus = 200) {
    super(message);
    this.name = 'BiliApiError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  });
}

async function fetchBiliJson(pathAndQuery, { signal } = {}) {
  const url = pathAndQuery.startsWith('https://')
    ? pathAndQuery
    : `${API_BASE}${pathAndQuery}`;

  let resp;
  try {
    resp = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new BiliApiError('NETWORK_ERROR', '网络连接失败，请检查网络或稍后重试', 0);
  }

  if (resp.status === 412) {
    throw new BiliApiError(-412, '触发 B 站访问频率限制（412），请稍等片刻后重试', 412);
  }
  if (!resp.ok) {
    throw new BiliApiError(`HTTP_${resp.status}`, `B 站接口返回异常状态（HTTP ${resp.status}）`, resp.status);
  }

  let json;
  try {
    json = await resp.json();
  } catch {
    throw new BiliApiError('INVALID_JSON', '接口响应解析失败', resp.status);
  }

  if (json.code === -101) {
    throw new BiliApiError(-101, '尚未登录 B 站账号，请先在浏览器中登录 bilibili.com', resp.status);
  }

  return json;
}

/**
 * 获取当前登录用户信息并刷新 WBI 密钥缓存。
 */
export async function fetchNavInfo({ signal } = {}) {
  const json = await fetchBiliJson('/x/web-interface/nav', { signal });
  const data = json.data || {};
  const isLogin = Boolean(data.isLogin) && json.code === 0;

  const imgKey = extractWbiKeyFromUrl(data.wbi_img?.img_url || '');
  const subKey = extractWbiKeyFromUrl(data.wbi_img?.sub_url || '');
  if (imgKey && subKey) {
    wbiCache = {
      imgKey,
      subKey,
      fetchedAt: Date.now(),
    };
  }

  if (!isLogin) {
    return {
      isLogin: false,
      mid: 0,
      uname: '',
      face: '',
    };
  }

  return {
    isLogin: true,
    mid: Number(data.mid) || 0,
    uname: String(data.uname || ''),
    face: sanitizeBiliImageUrl(data.face || ''),
  };
}

async function ensureWbiKeys({ signal, forceRefresh = false } = {}) {
  const fresh =
    !forceRefresh &&
    wbiCache.imgKey &&
    wbiCache.subKey &&
    Date.now() - wbiCache.fetchedAt < WBI_CACHE_TTL_MS;
  if (fresh) {
    return { imgKey: wbiCache.imgKey, subKey: wbiCache.subKey };
  }
  await fetchNavInfo({ signal });
  return { imgKey: wbiCache.imgKey, subKey: wbiCache.subKey };
}

function normalizeFollowGroups(tagsJson, statJson, whispersJson) {
  if (!tagsJson || tagsJson.code !== 0) {
    throw new BiliApiError(tagsJson?.code ?? 'TAGS_ERROR', tagsJson?.message || '获取关注分组失败');
  }

  const rawTags = Array.isArray(tagsJson.data) ? tagsJson.data : [];
  const whisperCount = Number(whispersJson?.data?.total) || 0;

  let specialTag = null;
  let defaultTag = null;
  const customTags = [];
  let sumTagCount = 0;

  for (const tag of rawTags) {
    const tagid = Number(tag.tagid);
    const count = Number(tag.count) || 0;
    if (tagid >= 0) sumTagCount += count;
    const normalized = {
      id: `tag:${tagid}`,
      tagid,
      name: String(tag.name || '未命名分组'),
      count,
      tip: String(tag.tip || ''),
      kind: 'tag',
    };
    if (tagid === -10) {
      specialTag = normalized;
    } else if (tagid === 0) {
      defaultTag = normalized;
    } else {
      customTags.push(normalized);
    }
  }

  const totalFollowing = Number(statJson?.data?.following) || sumTagCount;

  const groups = [
    {
      id: 'ALL',
      tagid: null,
      name: '全部关注',
      count: totalFollowing,
      tip: '全部关注 UP 主的视频动态',
      kind: 'all',
    },
  ];

  groups.push(
    specialTag || {
      id: 'tag:-10',
      tagid: -10,
      name: '特别关注',
      count: 0,
      tip: '',
      kind: 'tag',
    }
  );

  groups.push({
    id: 'WHISPER',
    tagid: null,
    name: '悄悄关注',
    count: whisperCount,
    tip: '',
    kind: 'whisper',
  });

  groups.push(
    defaultTag || {
      id: 'tag:0',
      tagid: 0,
      name: '默认分组',
      count: 0,
      tip: '',
      kind: 'tag',
    }
  );

  groups.push(...customTags);
  return groups;
}

/**
 * 并行拉取当前登录态与全部关注分组（将原本串行的 nav -> tags 合并为一轮并发，缩短启动时间）。
 */
export async function fetchNavAndGroups({ signal } = {}) {
  const [user, tagsRes, whispersRes] = await Promise.all([
    fetchNavInfo({ signal }),
    fetchBiliJson('/x/relation/tags', { signal }).catch((err) => {
      if (err?.name === 'AbortError') throw err;
      return { __err: err };
    }),
    fetchBiliJson('/x/relation/whispers?pn=1&ps=1', { signal }).catch(() => null),
  ]);

  if (!user.isLogin) {
    return { user, groups: [] };
  }

  if (tagsRes?.__err) {
    throw tagsRes.__err;
  }

  const statJson = await fetchBiliJson(
    `/x/relation/stat?vmid=${encodeURIComponent(String(user.mid))}`,
    { signal }
  ).catch(() => null);

  return {
    user,
    groups: normalizeFollowGroups(tagsRes, statJson, whispersRes),
  };
}

/**
 * 获取用户的全部关注分组（包含全部关注、特别关注、悄悄关注、默认分组及所有自定义分组）。
 * @param {number} mid
 */
export async function fetchFollowGroups(mid, { signal } = {}) {
  const [tagsJson, statJson, whispersJson] = await Promise.all([
    fetchBiliJson('/x/relation/tags', { signal }),
    fetchBiliJson(`/x/relation/stat?vmid=${encodeURIComponent(String(mid))}`, { signal }).catch(() => null),
    fetchBiliJson('/x/relation/whispers?pn=1&ps=1', { signal }).catch(() => null),
  ]);

  return normalizeFollowGroups(tagsJson, statJson, whispersJson);
}

/**
 * 获取指定关注分组下的所有 UP 主列表。
 * @param {{ id: string, tagid: number | null, kind: string }} group
 * @param {number} myMid
 */
export async function fetchGroupMembers(group, myMid, { signal } = {}) {
  if (!group || group.kind === 'all') {
    return [];
  }

  const pageSize = 50;
  const maxPages = 20;
  const memberMap = new Map();

  for (let pn = 1; pn <= maxPages; pn += 1) {
    let list = [];
    if (group.kind === 'whisper') {
      const json = await fetchBiliJson(`/x/relation/whispers?pn=${pn}&ps=${pageSize}`, { signal });
      if (json.code !== 0) {
        throw new BiliApiError(json.code, json.message || '获取悄悄关注列表失败');
      }
      list = Array.isArray(json.data?.list) ? json.data.list : [];
    } else {
      const params = new URLSearchParams({
        mid: String(myMid),
        tagid: String(group.tagid),
        pn: String(pn),
        ps: String(pageSize),
        order_type: '',
      });
      const json = await fetchBiliJson(`/x/relation/tag?${params.toString()}`, { signal });
      if (json.code !== 0) {
        throw new BiliApiError(json.code, json.message || '获取分组成员失败');
      }
      list = Array.isArray(json.data) ? json.data : [];
    }

    for (const u of list) {
      const mid = Number(u.mid);
      if (!mid || memberMap.has(mid)) continue;
      memberMap.set(mid, {
        mid,
        uname: String(u.uname || `UP_${mid}`),
        face: sanitizeBiliImageUrl(u.face || ''),
        sign: String(u.sign || ''),
      });
    }

    if (list.length < pageSize) {
      break;
    }
    await sleep(60, signal);
  }

  return Array.from(memberMap.values());
}

/**
 * 将 B 站动态流接口的单个 item 解析为统一 VideoItem（非视频动态返回 null）。
 * @param {object} item
 * @param {{ mid?: number, uname?: string, face?: string } | null} [fallbackMember]
 */
export function parseDynamicVideoItem(item, fallbackMember = null) {
  if (!item || typeof item !== 'object') return null;

  const modules = item.modules || {};
  const author = modules.module_author || {};
  const dynamic = modules.module_dynamic || {};
  const major = dynamic.major || {};

  // 仅提取视频投稿动态（MAJOR_TYPE_ARCHIVE），过滤纯图文、转发、专栏等非投稿内容
  const archive = major.archive;
  if (!archive || (!archive.bvid && !archive.aid)) {
    return null;
  }

  const bvid = String(archive.bvid || '');
  const aid = String(archive.aid || '');
  const pubTs = Number(author.pub_ts) || 0;
  const authorMid = Number(author.mid) || Number(fallbackMember?.mid) || 0;
  const authorName = String(author.name || fallbackMember?.uname || '');
  const authorFace = sanitizeBiliImageUrl(author.face || fallbackMember?.face || '');
  const fallbackUrl = bvid
    ? `https://www.bilibili.com/video/${encodeURIComponent(bvid)}`
    : `https://www.bilibili.com/video/av${encodeURIComponent(aid)}`;

  return {
    bvid,
    aid,
    title: String(archive.title || '无标题视频'),
    desc: String(archive.desc || dynamic.desc?.text || ''),
    cover: sanitizeBiliImageUrl(archive.cover || ''),
    durationText: String(archive.duration_text || ''),
    playText: formatStatCount(archive.stat?.play),
    danmakuText: formatStatCount(archive.stat?.danmaku),
    pubTs,
    pubTimeText: String(author.pub_time || ''),
    authorMid,
    authorName,
    authorFace,
    authorSpaceUrl: sanitizeBiliLink(
      authorMid ? `https://space.bilibili.com/${authorMid}` : 'https://www.bilibili.com/'
    ),
    url: sanitizeBiliLink(archive.jump_url || fallbackUrl, fallbackUrl),
    badgeText: String(archive.badge?.text || ''),
    dynamicId: String(item.id_str || ''),
  };
}

/**
 * 将空间投稿接口 /x/space/wbi/arc/search 的 vlist 单项解析为统一 VideoItem。
 */
export function parseSpaceArchiveItem(v, fallbackMember = null) {
  if (!v || typeof v !== 'object') return null;
  const bvid = String(v.bvid || '');
  const aid = String(v.aid || '');
  if (!bvid && !aid) return null;

  const authorMid = Number(v.mid) || Number(fallbackMember?.mid) || 0;
  const fallbackUrl = bvid
    ? `https://www.bilibili.com/video/${encodeURIComponent(bvid)}`
    : `https://www.bilibili.com/video/av${encodeURIComponent(aid)}`;

  return {
    bvid,
    aid,
    title: String(v.title || '无标题视频'),
    desc: String(v.description || ''),
    cover: sanitizeBiliImageUrl(v.pic || ''),
    durationText: String(v.length || ''),
    playText: formatStatCount(v.play),
    danmakuText: formatStatCount(v.video_review),
    pubTs: Number(v.created) || 0,
    pubTimeText: '',
    authorMid,
    authorName: String(v.author || fallbackMember?.uname || ''),
    authorFace: sanitizeBiliImageUrl(fallbackMember?.face || ''),
    authorSpaceUrl: sanitizeBiliLink(
      authorMid ? `https://space.bilibili.com/${authorMid}` : 'https://www.bilibili.com/'
    ),
    url: sanitizeBiliLink(fallbackUrl),
    badgeText: v.is_union_video ? '合作视频' : '',
    dynamicId: '',
  };
}

/**
 * 拉取全局视频动态流单页。
 */
export async function fetchGlobalVideoFeedPage({ offset = '', signal } = {}) {
  const params = new URLSearchParams({
    timezone_offset: '-480',
    type: 'video',
    features: 'itemOpusStyle',
  });
  if (offset) {
    params.set('offset', String(offset));
  }

  const json = await fetchBiliJson(`/x/polymer/web-dynamic/v1/feed/all?${params.toString()}`, { signal });
  if (json.code !== 0) {
    throw new BiliApiError(json.code, json.message || '获取动态视频流失败');
  }

  const items = Array.isArray(json.data?.items) ? json.data.items : [];
  const videos = [];
  for (const item of items) {
    const parsed = parseDynamicVideoItem(item);
    if (parsed) videos.push(parsed);
  }

  return {
    videos,
    offset: String(json.data?.offset || ''),
    hasMore: Boolean(json.data?.has_more),
  };
}

/**
 * 拉取单个 UP 主的最新投稿视频：
 * 优先走 web-dynamic/v1/feed/all?type=video&host_mid=xxx（稳定、字段一致）；
 * 若遇错误码（如 -352）自动降级到 WBI 签名的 space/wbi/arc/search。
 */
export async function fetchUpRecentVideos(member, { offset = '', pageSize = 12, signal } = {}) {
  const mid = Number(member.mid);
  const params = new URLSearchParams({
    timezone_offset: '-480',
    type: 'video',
    host_mid: String(mid),
    features: 'itemOpusStyle',
  });
  if (offset) {
    params.set('offset', String(offset));
  }

  try {
    const json = await fetchBiliJson(`/x/polymer/web-dynamic/v1/feed/all?${params.toString()}`, { signal });
    if (json.code === 0) {
      const items = Array.isArray(json.data?.items) ? json.data.items : [];
      const videos = [];
      for (const item of items) {
        const parsed = parseDynamicVideoItem(item, member);
        if (parsed) videos.push(parsed);
      }
      return {
        videos: videos.slice(0, pageSize),
        offset: String(json.data?.offset || ''),
        hasMore: Boolean(json.data?.has_more),
        source: 'dynamic',
      };
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.code === -101) throw err;
  }

  // 降级方案：WBI 签名的空间投稿搜索接口
  const { imgKey, subKey } = await ensureWbiKeys({ signal });
  if (!imgKey || !subKey) {
    throw new BiliApiError('WBI_UNAVAILABLE', '无法获取 WBI 签名密钥');
  }

  const signedQuery = encWbi(
    {
      mid,
      ps: Math.min(30, pageSize),
      pn: 1,
      order: 'pubdate',
      tid: 0,
      keyword: '',
    },
    imgKey,
    subKey
  );

  const fallbackJson = await fetchBiliJson(`/x/space/wbi/arc/search?${signedQuery}`, { signal });
  if (fallbackJson.code !== 0) {
    throw new BiliApiError(fallbackJson.code, fallbackJson.message || '获取 UP 主投稿失败');
  }

  const vlist = Array.isArray(fallbackJson.data?.list?.vlist) ? fallbackJson.data.list.vlist : [];
  const videos = [];
  for (const v of vlist) {
    const parsed = parseSpaceArchiveItem(v, member);
    if (parsed) videos.push(parsed);
  }

  return {
    videos,
    offset: '',
    hasMore: false,
    source: 'space_arc',
  };
}

/**
 * 精准分组聚合模式：对分组内每位 UP 主高并发限流拉取最新视频，并按发布时间倒序实时合并。
 * 遇到 412 / -352 频控时自动动态退避降速并重试，兼顾极速与稳定。
 */
export async function fetchGroupVideosByMembers(
  members,
  {
    signal,
    onProgress,
    onPartialVideos,
    concurrency = 6,
    perUpLimit = 8,
    seedVideos = [],
  } = {}
) {
  const total = members.length;
  if (total === 0) {
    return { videos: mergeAndSortVideos([], seedVideos), completed: 0, total: 0, failed: 0 };
  }

  let cursor = 0;
  let completed = 0;
  let failed = 0;
  let merged = mergeAndSortVideos([], seedVideos);
  let adaptiveDelayMs = 20;

  async function worker() {
    while (cursor < total) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const idx = cursor;
      cursor += 1;
      const member = members[idx];

      let fetched = null;
      try {
        fetched = await fetchUpRecentVideos(member, { pageSize: perUpLimit, signal });
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === -101) throw err;
        // 若触发频控（412 / -352），自动退避后重试一次
        if (err?.httpStatus === 412 || err?.code === -412 || err?.code === -352) {
          adaptiveDelayMs = Math.min(450, Math.max(220, adaptiveDelayMs * 2));
          try {
            await sleep(adaptiveDelayMs + Math.floor(Math.random() * 120), signal);
            fetched = await fetchUpRecentVideos(member, { pageSize: perUpLimit, signal });
          } catch (retryErr) {
            if (retryErr?.name === 'AbortError' || retryErr?.code === -101) throw retryErr;
            failed += 1;
          }
        } else {
          failed += 1;
        }
      }

      if (fetched && fetched.videos.length > 0) {
        merged = mergeAndSortVideos(merged, fetched.videos);
        if (onPartialVideos) {
          onPartialVideos(merged);
        }
      }

      completed += 1;
      if (onProgress) {
        onProgress({ completed, total, failed, currentName: member.uname });
      }

      if (cursor < total && adaptiveDelayMs > 0) {
        await sleep(adaptiveDelayMs + Math.floor(Math.random() * 25), signal);
      }
    }
  }

  const workerCount = Math.min(concurrency, total);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    videos: merged,
    completed,
    total,
    failed,
  };
}

/**
 * 快速预热前几页全局视频动态，供切换任意分组时 0ms 先出首屏最新更新。
 */
export async function prefetchGlobalFeedPages({ maxPages = 3, signal } = {}) {
  const pages = [];
  let offset = '';
  let hasMore = true;

  for (let i = 0; i < maxPages && hasMore; i += 1) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const page = await fetchGlobalVideoFeedPage({ offset, signal });
    pages.push(page);
    offset = page.offset;
    hasMore = page.hasMore && Boolean(offset);
    if (i + 1 < maxPages && hasMore) {
      await sleep(35, signal);
    }
  }

  return {
    fetchedAt: Date.now(),
    pages,
  };
}

/**
 * 全局动态流过滤模式：适合大分组（如 36+ 人），优先复用预热页秒出首屏，
 * 随后连续翻页全局视频动态并边扫边渲染。
 */
export async function fetchGroupVideosFromGlobalFeed(
  memberMidSet,
  {
    startOffset = '',
    minVideos = 24,
    maxPages = 8,
    signal,
    onProgress,
    onPartialVideos,
    prefetchedPages = [],
  } = {}
) {
  let offset = startOffset;
  let hasMore = true;
  let pagesFetched = 0;
  let collected = [];

  // 1. 若从首页开始且存在预热页，先 0ms 消费预热数据立刻上屏
  if (!startOffset && Array.isArray(prefetchedPages) && prefetchedPages.length > 0) {
    for (const page of prefetchedPages) {
      if (pagesFetched >= maxPages) break;
      pagesFetched += 1;
      offset = page.offset;
      hasMore = page.hasMore && Boolean(offset);
      const matched = (page.videos || []).filter((v) => memberMidSet.has(v.authorMid));
      if (matched.length > 0) {
        collected = mergeAndSortVideos(collected, matched);
      }
    }
    if (collected.length > 0 && onPartialVideos) {
      onPartialVideos(collected);
    }
    if (onProgress) {
      onProgress({ pagesFetched, maxPages, matchedCount: collected.length });
    }
  }

  // 2. 若数量尚不足，继续向后实时翻页并每页流式回调上屏
  while (hasMore && pagesFetched < maxPages && collected.length < minVideos) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const page = await fetchGlobalVideoFeedPage({ offset, signal });
    pagesFetched += 1;
    offset = page.offset;
    hasMore = page.hasMore && Boolean(offset);

    const matched = page.videos.filter((v) => memberMidSet.has(v.authorMid));
    if (matched.length > 0) {
      collected = mergeAndSortVideos(collected, matched);
      if (onPartialVideos) {
        onPartialVideos(collected);
      }
    }

    if (onProgress) {
      onProgress({ pagesFetched, maxPages, matchedCount: collected.length });
    }

    if (hasMore && pagesFetched < maxPages && collected.length < minVideos) {
      await sleep(40, signal);
    }
  }

  return {
    videos: collected,
    offset,
    hasMore,
    pagesFetched,
  };
}

/**
 * 仅在内存中读取 B 站 CSRF 校验参数 bili_jct（不读取 SESSDATA，不持久化、不打印）。
 * 在独立扩展页直接调用 chrome.cookies；在 www.bilibili.com 页内融合模式通过后台消息读取。
 */
async function getBiliCsrfToken() {
  if (chrome?.cookies?.get) {
    const cookie = await chrome.cookies.get({
      url: 'https://www.bilibili.com',
      name: 'bili_jct',
    });
    const token = cookie?.value || '';
    if (token) return token;
  }

  if (chrome?.runtime?.sendMessage) {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_BILI_CSRF' });
      if (resp?.ok && resp.token) {
        return String(resp.token);
      }
    } catch {
      // 忽略通道异常，统一落入下方登录态提示
    }
  }

  throw new BiliApiError(-101, '未检测到 B 站登录 CSRF 凭证，请先在浏览器登录 bilibili.com');
}

async function postBiliForm(path, fields, { signal } = {}) {
  const csrf = await getBiliCsrfToken();
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      body.set(k, String(v));
    }
  }
  body.set('csrf', csrf);

  let resp;
  try {
    resp = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      },
      body: body.toString(),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new BiliApiError('NETWORK_ERROR', '网络连接失败，请稍后重试', 0);
  }

  if (resp.status === 412) {
    throw new BiliApiError(-412, '触发 B 站访问频率限制（412），请稍等片刻后重试', 412);
  }
  if (!resp.ok) {
    throw new BiliApiError(`HTTP_${resp.status}`, `B 站写入接口异常（HTTP ${resp.status}）`, resp.status);
  }

  const json = await resp.json();
  if (json.code === -101) {
    throw new BiliApiError(-101, '登录状态已失效，请重新登录 bilibili.com');
  }
  return json;
}

/**
 * 导出全部关注分组与全部关注 UP 主公开资料快照（不含任何凭据，可用于备份与分类整理）。
 */
export async function exportFullFollowSnapshot({ signal, onProgress } = {}) {
  const nav = await fetchNavInfo({ signal });
  if (!nav.isLogin || !nav.mid) {
    throw new BiliApiError(-101, '尚未登录 B 站账号');
  }

  const tagsJson = await fetchBiliJson('/x/relation/tags', { signal });
  if (tagsJson.code !== 0) {
    throw new BiliApiError(tagsJson.code, tagsJson.message || '获取关注分组失败');
  }
  const tags = Array.isArray(tagsJson.data) ? tagsJson.data : [];
  const upMap = new Map();

  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (onProgress) {
      onProgress(`正在读取分组「${tag.name}」(${i + 1}/${tags.length})…`);
    }
    for (let pn = 1; pn <= 20; pn += 1) {
      const params = new URLSearchParams({
        mid: String(nav.mid),
        tagid: String(tag.tagid),
        pn: String(pn),
        ps: '50',
        order_type: '',
      });
      const res = await fetchBiliJson(`/x/relation/tag?${params.toString()}`, { signal });
      const list = Array.isArray(res.data) ? res.data : [];
      for (const u of list) {
        const mid = Number(u.mid);
        if (!mid) continue;
        const prev = upMap.get(mid) || {
          mid,
          uname: String(u.uname || ''),
          sign: String(u.sign || ''),
          official: String(u.official_verify?.desc || ''),
          officialType: Number.isInteger(u.official_verify?.type) ? u.official_verify.type : -1,
          mtime: Number(u.mtime) || 0,
          tags: new Set(),
        };
        prev.tags.add(Number(tag.tagid));
        if (Array.isArray(u.tag)) {
          for (const t of u.tag) prev.tags.add(Number(t));
        }
        upMap.set(mid, prev);
      }
      if (list.length < 50) break;
      await sleep(90, signal);
    }
  }

  // 用 followings 复核补漏（避免极端情况下有未归入任何 tag 的账号）
  if (onProgress) {
    onProgress('正在核对全量关注名单，确保无遗漏…');
  }
  for (let pn = 1; pn <= 20; pn += 1) {
    const res = await fetchBiliJson(
      `/x/relation/followings?vmid=${encodeURIComponent(String(nav.mid))}&pn=${pn}&ps=50&order=desc`,
      { signal }
    ).catch(() => null);
    const list = Array.isArray(res?.data?.list) ? res.data.list : [];
    if (list.length === 0) break;
    for (const u of list) {
      const mid = Number(u.mid);
      if (!mid) continue;
      const prev = upMap.get(mid) || {
        mid,
        uname: String(u.uname || ''),
        sign: String(u.sign || ''),
        official: String(u.official_verify?.desc || ''),
        officialType: Number.isInteger(u.official_verify?.type) ? u.official_verify.type : -1,
        mtime: Number(u.mtime) || 0,
        tags: new Set(),
      };
      if (Array.isArray(u.tag) && u.tag.length > 0) {
        for (const t of u.tag) prev.tags.add(Number(t));
      } else if (prev.tags.size === 0) {
        prev.tags.add(0);
      }
      upMap.set(mid, prev);
    }
    if (list.length < 50) break;
    await sleep(90, signal);
  }

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    myMid: nav.mid,
    tags: tags.map((t) => ({
      tagid: Number(t.tagid),
      name: String(t.name || ''),
      count: Number(t.count) || 0,
    })),
    users: Array.from(upMap.values()).map((u) => ({
      mid: u.mid,
      uname: u.uname,
      sign: u.sign,
      official: u.official,
      officialType: u.officialType,
      mtime: u.mtime,
      tags: Array.from(u.tags),
    })),
  };
}

/**
 * 为指定一批 UP 主补充近期视频标题（用于精准识别没有签名或简介模糊的 UP 主）。
 */
export async function enrichMembersRecentTitles(mids, { signal, onProgress, concurrency = 3 } = {}) {
  const uniqueMids = Array.from(new Set(mids.map((m) => Number(m)).filter(Boolean)));
  const results = {};
  let cursor = 0;
  let done = 0;

  async function worker() {
    while (cursor < uniqueMids.length) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const idx = cursor;
      cursor += 1;
      const mid = uniqueMids[idx];
      try {
        const res = await fetchUpRecentVideos({ mid, uname: '', face: '' }, { pageSize: 4, signal });
        results[String(mid)] = res.videos.map((v) => v.title).slice(0, 4);
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === -101) throw err;
        results[String(mid)] = [];
      } finally {
        done += 1;
        if (onProgress) {
          onProgress(done, uniqueMids.length);
        }
      }
      if (cursor < uniqueMids.length) {
        await sleep(110, signal);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueMids.length) }, () => worker()));
  return results;
}

export async function createFollowTag(name, { signal } = {}) {
  const json = await postBiliForm('/x/relation/tag/create', { tag: name }, { signal });
  if (json.code !== 0) {
    throw new BiliApiError(json.code, json.message || `创建分组「${name}」失败`);
  }
  return Number(json.data?.tagid);
}

export async function renameFollowTag(tagid, name, { signal } = {}) {
  const json = await postBiliForm('/x/relation/tag/update', { tagid, name }, { signal });
  if (json.code !== 0) {
    throw new BiliApiError(json.code, json.message || `重命名分组 ${tagid} 失败`);
  }
  return true;
}

export async function deleteFollowTag(tagid, { signal } = {}) {
  const json = await postBiliForm('/x/relation/tag/del', { tagid }, { signal });
  if (json.code !== 0) {
    throw new BiliApiError(json.code, json.message || `删除分组 ${tagid} 失败`);
  }
  return true;
}

export async function assignUsersToTag(fids, tagids, { signal } = {}) {
  const fidStr = fids.map((id) => String(id)).join(',');
  const tagStr = Array.isArray(tagids) ? tagids.map((t) => String(t)).join(',') : String(tagids);
  const json = await postBiliForm(
    '/x/relation/tags/addUsers',
    { fids: fidStr, tagids: tagStr },
    { signal }
  );
  if (json.code !== 0) {
    throw new BiliApiError(json.code, json.message || '批量移动 UP 主分组失败');
  }
  return true;
}

/**
 * 按结构化方案批量整理 B 站关注分组：
 * plan 格式：
 * {
 *   rename?: [{ tagid: number, newName: string }],
 *   deleteBeforeCreate?: number[],
 *   create?: string[],
 *   assign?: [{ tagName: string, tagid?: number, mids: number[] }],
 *   deleteAfterAssign?: number[]
 * }
 */
export async function applyFollowGroupPlan(plan, { signal, onLog } = {}) {
  const log = (msg) => {
    if (onLog) onLog(msg);
  };

  const report = {
    startedAt: new Date().toISOString(),
    renamed: [],
    created: [],
    deleted: [],
    assignedBatches: 0,
    assignedUsers: 0,
    errors: [],
  };

  const refreshTagNameMap = async () => {
    const tagsJson = await fetchBiliJson('/x/relation/tags', { signal });
    const list = Array.isArray(tagsJson.data) ? tagsJson.data : [];
    const byName = new Map();
    const byId = new Map();
    for (const t of list) {
      byName.set(String(t.name), Number(t.tagid));
      byId.set(Number(t.tagid), String(t.name));
    }
    return { byName, byId };
  };

  // 1. 重命名既有分组
  for (const item of plan.rename || []) {
    try {
      await renameFollowTag(item.tagid, item.newName, { signal });
      report.renamed.push(item);
      log(`已重命名分组 #${item.tagid} -> 「${item.newName}」`);
    } catch (err) {
      report.errors.push(`重命名 #${item.tagid} -> ${item.newName}: ${err.message}`);
      log(`重命名失败 #${item.tagid}: ${err.message}`);
    }
    await sleep(350, signal);
  }

  // 2. 如有必要先删除待腾出名额的旧分组（不会取关，成员会暂落回默认分组，紧接着第 4 步会归位）
  for (const tagid of plan.deleteBeforeCreate || []) {
    try {
      await deleteFollowTag(tagid, { signal });
      report.deleted.push(tagid);
      log(`已删除旧分组 #${tagid}`);
    } catch (err) {
      report.errors.push(`删除分组 #${tagid}: ${err.message}`);
      log(`删除失败 #${tagid}: ${err.message}`);
    }
    await sleep(350, signal);
  }

  let { byName } = await refreshTagNameMap();

  // 3. 创建新分组（已存在同名则跳过）
  for (const name of plan.create || []) {
    if (byName.has(name)) {
      log(`分组「${name}」已存在 (#${byName.get(name)})，直接使用`);
      continue;
    }
    try {
      const newId = await createFollowTag(name, { signal });
      byName.set(name, newId);
      report.created.push({ name, tagid: newId });
      log(`已新建分组「${name}」(#${newId})`);
    } catch (err) {
      report.errors.push(`创建分组「${name}」: ${err.message}`);
      log(`创建分组「${name}」失败: ${err.message}`);
    }
    await sleep(400, signal);
  }

  ({ byName } = await refreshTagNameMap());

  // 4. 分批归位 UP 主（每批最多 20 人，带限流间隔防风控）
  const batchSize = 20;
  for (const entry of plan.assign || []) {
    const tagid =
      entry.tagid !== undefined && entry.tagid !== null
        ? Number(entry.tagid)
        : entry.tagName === '默认分组'
          ? 0
          : byName.get(entry.tagName);

    if (tagid === undefined || Number.isNaN(tagid)) {
      const msg = `未找到目标分组「${entry.tagName}」的 tagid，跳过 ${entry.mids?.length || 0} 位 UP 主`;
      report.errors.push(msg);
      log(msg);
      continue;
    }

    const mids = Array.from(new Set((entry.mids || []).map((m) => Number(m)).filter(Boolean)));
    for (let i = 0; i < mids.length; i += batchSize) {
      const chunk = mids.slice(i, i + batchSize);
      try {
        await assignUsersToTag(chunk, [tagid], { signal });
        report.assignedBatches += 1;
        report.assignedUsers += chunk.length;
        log(`已归位「${entry.tagName}」第 ${i + 1}-${i + chunk.length} / ${mids.length} 位 UP 主`);
      } catch (err) {
        report.errors.push(`归位「${entry.tagName}」(${chunk.length}人): ${err.message}`);
        log(`归位失败「${entry.tagName}」: ${err.message}`);
      }
      await sleep(420, signal);
    }
  }

  // 5. 清理废弃旧分组
  for (const tagid of plan.deleteAfterAssign || []) {
    try {
      await deleteFollowTag(tagid, { signal });
      report.deleted.push(tagid);
      log(`已清理废弃分组 #${tagid}`);
    } catch (err) {
      report.errors.push(`清理分组 #${tagid}: ${err.message}`);
      log(`清理失败 #${tagid}: ${err.message}`);
    }
    await sleep(350, signal);
  }

  report.finishedAt = new Date().toISOString();
  return report;
}
