/**
 * B 站 Web 端 WBI 签名工具。
 * 参考 bilibili-API-collect WBI 签名规范。
 */
import { md5Hex } from './md5.js';

export const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const CHR_FILTER = /[!'()*]/g;

/**
 * 从 nav 接口的 wbi_img URL 提取 key 文件名（不含扩展名）。
 * @param {string} url
 * @returns {string}
 */
export function extractWbiKeyFromUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  const clean = url.split('?')[0];
  const file = clean.slice(clean.lastIndexOf('/') + 1);
  const dotIdx = file.lastIndexOf('.');
  return dotIdx > 0 ? file.slice(0, dotIdx) : file;
}

/**
 * 根据 imgKey + subKey 生成 32 位 mixinKey。
 * @param {string} imgKey
 * @param {string} subKey
 * @returns {string}
 */
export function getMixinKey(imgKey, subKey) {
  const orig = `${imgKey}${subKey}`;
  let out = '';
  for (let i = 0; i < 32; i += 1) {
    const idx = MIXIN_KEY_ENC_TAB[i];
    if (idx < orig.length) {
      out += orig[idx];
    }
  }
  return out;
}

/**
 * 为查询参数对象生成带 wts 与 w_rid 的 WBI 查询字符串。
 * @param {Record<string, string | number | undefined | null>} params
 * @param {string} imgKey
 * @param {string} subKey
 * @param {number} [nowSec]
 * @returns {string}
 */
export function encWbi(params, imgKey, subKey, nowSec = Math.floor(Date.now() / 1000)) {
  const mixinKey = getMixinKey(imgKey, subKey);
  const currParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    currParams[k] = String(v).replace(CHR_FILTER, '');
  }
  currParams.wts = String(nowSec);

  const query = Object.keys(currParams)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(currParams[key])}`)
    .join('&');

  const wRid = md5Hex(query + mixinKey);
  return `${query}&w_rid=${wRid}`;
}
