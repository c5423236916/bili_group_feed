/**
 * 安全 DOM 与 URL 校验工具。
 * 严格遵循零 innerHTML 原则，所有外部链接和图片地址均经过协议与域名白名单校验。
 */

const ALLOWED_LINK_HOSTS = [
  'bilibili.com',
  'www.bilibili.com',
  'space.bilibili.com',
  't.bilibili.com',
  'live.bilibili.com',
  'b23.tv',
];

const ALLOWED_IMAGE_SUFFIXES = [
  '.hdslb.com',
  '.biliimg.com',
  '.bilibili.com',
];

function isHostMatch(hostname, allowedHosts) {
  const lower = hostname.toLowerCase();
  return allowedHosts.some((host) => lower === host || lower.endsWith(`.${host}`));
}

/**
 * 校验并规范化 B 站外部跳转链接，仅允许 https 协议及 B 站白名单域名。
 * @param {string} rawUrl
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeBiliLink(rawUrl, fallback = 'https://www.bilibili.com/') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return fallback;
  const trimmed = rawUrl.trim();
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:') return fallback;
    if (!isHostMatch(parsed.hostname, ALLOWED_LINK_HOSTS)) return fallback;
    return parsed.toString();
  } catch {
    return fallback;
  }
}

/**
 * 校验并规范化 B 站图片 URL（自动升级 http -> https，仅放行 B 站官方图床域名）。
 * @param {string} rawUrl
 * @returns {string}
 */
export function sanitizeBiliImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  let normalized = rawUrl.trim();
  if (normalized.startsWith('//')) {
    normalized = `https:${normalized}`;
  } else if (normalized.startsWith('http://')) {
    normalized = `https://${normalized.slice('http://'.length)}`;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    const ok = ALLOWED_IMAGE_SUFFIXES.some((suffix) => host.endsWith(suffix));
    return ok ? parsed.toString() : '';
  } catch {
    return '';
  }
}

/**
 * 创建 DOM 元素并安全设置文本、属性与子节点。
 * @param {string} tag
 * @param {{ className?: string, text?: string, attrs?: Record<string, string>, dataset?: Record<string, string> }} [opts]
 * @param {...(Node|string|null|undefined)} children
 * @returns {HTMLElement}
 */
export function el(tag, opts = {}, ...children) {
  const node = document.createElement(tag);
  if (opts.className) {
    node.className = opts.className;
  }
  if (opts.text !== undefined && opts.text !== null) {
    node.textContent = String(opts.text);
  }
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
  }
  if (opts.dataset) {
    for (const [k, v] of Object.entries(opts.dataset)) {
      if (v !== undefined && v !== null) {
        node.dataset[k] = String(v);
      }
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string') {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

/**
 * 通过 DOMParser 安全创建静态 SVG 图标节点（避免使用 innerHTML）。
 * @param {string} svgMarkup - 仅传入代码内静态硬编码 SVG 字符串
 * @returns {SVGSVGElement}
 */
export function createStaticSvg(svgMarkup) {
  const doc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  const svg = doc.documentElement;
  return document.importNode(svg, true);
}
