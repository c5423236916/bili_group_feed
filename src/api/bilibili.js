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

  if (tagsJson.code !== 0) {
    throw new BiliApiError(tagsJson.code, tagsJson.message || '获取关注分组失败');
  }

  const rawTags = Array.isArray(tagsJson.data) ? tagsJson.data : [];
  const totalFollowing = Number(statJson?.data?.following) || 0;
  const whisperCount = Number(whispersJson?.data?.total) || 0;

  let specialTag = null;
  let defaultTag = null;
  const customTags = [];

  for (const tag of rawTags) {
    const tagid = Number(tag.tagid);
    const normalized = {
      id: `tag:${tagid}`,
      tagid,
      name: String(tag.name || '未命名分组'),
      count: Number(tag.count) || 0,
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
 * 精准分组聚合模式：对分组内每位 UP 主限流并发拉取最新视频，并按发布时间倒序实时合并。
 */
export async function fetchGroupVideosByMembers(
  members,
  { signal, onProgress, onPartialVideos, concurrency = 3, perUpLimit = 10 } = {}
) {
  const total = members.length;
  if (total === 0) {
    return { videos: [], completed: 0, total: 0, failed: 0 };
  }

  let cursor = 0;
  let completed = 0;
  let failed = 0;
  let merged = [];

  async function worker() {
    while (cursor < total) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const idx = cursor;
      cursor += 1;
      const member = members[idx];

      try {
        const res = await fetchUpRecentVideos(member, { pageSize: perUpLimit, signal });
        if (res.videos.length > 0) {
          merged = mergeAndSortVideos(merged, res.videos);
          if (onPartialVideos) {
            onPartialVideos(merged);
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === -101) throw err;
        failed += 1;
      } finally {
        completed += 1;
        if (onProgress) {
          onProgress({ completed, total, failed, currentName: member.uname });
        }
      }

      if (cursor < total) {
        await sleep(90 + Math.floor(Math.random() * 70), signal);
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
 * 全局动态流过滤模式：适合大分组（如 50+ 人），连续翻页全局视频动态并按分组成员 mid 白名单过滤。
 */
export async function fetchGroupVideosFromGlobalFeed(
  memberMidSet,
  { startOffset = '', minVideos = 24, maxPages = 8, signal, onProgress } = {}
) {
  let offset = startOffset;
  let hasMore = true;
  let pagesFetched = 0;
  let collected = [];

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
    }

    if (onProgress) {
      onProgress({ pagesFetched, maxPages, matchedCount: collected.length });
    }

    if (hasMore && pagesFetched < maxPages && collected.length < minVideos) {
      await sleep(100, signal);
    }
  }

  return {
    videos: collected,
    offset,
    hasMore,
    pagesFetched,
  };
}
