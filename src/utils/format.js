/**
 * 时间与数字格式化纯函数（无 DOM 依赖，便于单元测试）。
 */

/**
 * 格式化播放量/弹幕数，如 12345 -> "1.2万"。
 * @param {number | string | undefined | null} raw
 * @returns {string}
 */
export function formatStatCount(raw) {
  if (raw === undefined || raw === null || raw === '') return '0';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '-') return '0';
    if (!/^\d+$/.test(trimmed)) return trimmed;
    raw = Number(trimmed);
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num >= 100000000) {
    return `${(num / 100000000).toFixed(1).replace(/\.0$/, '')}亿`;
  }
  if (num >= 10000) {
    return `${(num / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  }
  return String(Math.floor(num));
}

/**
 * 将秒级发布时间戳格式化为相对时间（如“刚刚”、“18分钟前”、“3小时前”、“2天前”、“11-28”、“2025-11-28”）。
 * @param {number} pubTsSec
 * @param {number} [nowMs]
 * @returns {string}
 */
export function formatRelativeTime(pubTsSec, nowMs = Date.now()) {
  const ts = Number(pubTsSec);
  if (!Number.isFinite(ts) || ts <= 0) return '时间未知';

  const diffSec = Math.floor(nowMs / 1000) - ts;
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}天前`;

  const pubDate = new Date(ts * 1000);
  const nowDate = new Date(nowMs);
  const m = String(pubDate.getMonth() + 1).padStart(2, '0');
  const d = String(pubDate.getDate()).padStart(2, '0');
  if (pubDate.getFullYear() === nowDate.getFullYear()) {
    return `${m}-${d}`;
  }
  return `${pubDate.getFullYear()}-${m}-${d}`;
}

/**
 * 将秒级发布时间戳格式化为精确日期时间（用于 tooltip 悬浮展示）。
 * @param {number} pubTsSec
 * @returns {string}
 */
export function formatExactDateTime(pubTsSec) {
  const ts = Number(pubTsSec);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts * 1000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

/**
 * 合并并去重视频列表，严格按发布时间 pubTs 倒序排列（最新在最前）。
 * @param {Array<object>} existing
 * @param {Array<object>} incoming
 * @returns {Array<object>}
 */
export function mergeAndSortVideos(existing = [], incoming = []) {
  const map = new Map();

  for (const item of existing) {
    if (!item) continue;
    const key = item.bvid || (item.aid ? `av${item.aid}` : '');
    if (!key) continue;
    map.set(key, item);
  }

  for (const item of incoming) {
    if (!item) continue;
    const key = item.bvid || (item.aid ? `av${item.aid}` : '');
    if (!key) continue;
    const prev = map.get(key);
    if (!prev || (item.pubTs || 0) > (prev.pubTs || 0)) {
      map.set(key, item);
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const diff = (Number(b.pubTs) || 0) - (Number(a.pubTs) || 0);
    if (diff !== 0) return diff;
    return String(a.bvid || '').localeCompare(String(b.bvid || ''));
  });
}
