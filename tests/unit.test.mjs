/**
 * 单元测试与静态安全规范校验（使用 Node 内置 node:test + node:assert）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { md5Hex } from '../src/utils/md5.js';
import { encWbi, extractWbiKeyFromUrl, getMixinKey } from '../src/utils/wbi.js';
import {
  buildBiliLinkAttrs,
  optimizeBiliImageUrl,
  sanitizeBiliImageUrl,
  sanitizeBiliLink,
} from '../src/utils/safe-dom.js';
import { formatRelativeTime, formatStatCount, mergeAndSortVideos } from '../src/utils/format.js';
import { parseDynamicVideoItem, parseSpaceArchiveItem } from '../src/api/bilibili.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('MD5 实现与 Node crypto 100% 一致（含 ASCII 与中文 UTF-8）', () => {
  const samples = [
    '',
    'a',
    'abc',
    'message digest',
    'abcdefghijklmnopqrstuvwxyz',
    '魔兽世界关注分组测试1234567890!@#$%^&*()',
    'bar=514&baz=1919810&foo=114&wts=1702204169ea1db124af3c7062474693fa704f4ff8',
  ];
  for (const s of samples) {
    const expected = crypto.createHash('md5').update(s, 'utf8').digest('hex');
    assert.equal(md5Hex(s), expected, `MD5 mismatch for: ${s}`);
  }
});

test('WBI 密钥提取、混淆与签名正确', () => {
  const imgUrl = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png';
  const subUrl = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
  const imgKey = extractWbiKeyFromUrl(imgUrl);
  const subKey = extractWbiKeyFromUrl(subUrl);
  assert.equal(imgKey, '7cd084941338484aae1ad9425b84077c');
  assert.equal(subKey, '4932caff0ff746eab6f01bf08b70ac45');

  const mixinKey = getMixinKey(imgKey, subKey);
  assert.equal(mixinKey, 'ea1db124af3c7062474693fa704f4ff8');

  const signed = encWbi({ foo: '114', bar: '514', baz: 1919810 }, imgKey, subKey, 1702204169);
  const expectedRid = crypto
    .createHash('md5')
    .update('bar=514&baz=1919810&foo=114&wts=1702204169ea1db124af3c7062474693fa704f4ff8')
    .digest('hex');
  assert.equal(signed, `bar=514&baz=1919810&foo=114&wts=1702204169&w_rid=${expectedRid}`);
});

test('URL 与图片地址白名单防 XSS 校验', () => {
  assert.equal(
    sanitizeBiliLink('https://www.bilibili.com/video/BV1xx411c7m9'),
    'https://www.bilibili.com/video/BV1xx411c7m9'
  );
  assert.equal(
    sanitizeBiliLink('//www.bilibili.com/video/BV1xx411c7m9'),
    'https://www.bilibili.com/video/BV1xx411c7m9'
  );
  assert.equal(sanitizeBiliLink('javascript:alert(1)'), 'https://www.bilibili.com/');
  assert.equal(sanitizeBiliLink('https://evil.example.com/phish'), 'https://www.bilibili.com/');
  assert.equal(sanitizeBiliLink('https://bilibili.com.evil.com/x'), 'https://www.bilibili.com/');

  assert.equal(
    sanitizeBiliImageUrl('http://i0.hdslb.com/bfs/archive/test.jpg'),
    'https://i0.hdslb.com/bfs/archive/test.jpg'
  );
  assert.equal(sanitizeBiliImageUrl('https://evil.com/a.jpg'), '');
  assert.equal(sanitizeBiliImageUrl('javascript:alert(1)'), '');

  // B 站 CDN WebP 缩略图加速参数校验
  assert.equal(
    optimizeBiliImageUrl('http://i0.hdslb.com/bfs/archive/test.jpg', 'cover'),
    'https://i0.hdslb.com/bfs/archive/test.jpg@640w_400h_1c.webp'
  );
  assert.equal(
    optimizeBiliImageUrl('https://i1.hdslb.com/bfs/face/avatar.jpg', 'avatar'),
    'https://i1.hdslb.com/bfs/face/avatar.jpg@96w_96h_1c.webp'
  );
  // 已有 @ 参数或 GIF 动图不应重复改写
  assert.equal(
    optimizeBiliImageUrl('https://i0.hdslb.com/bfs/archive/test.jpg@320w.webp', 'cover'),
    'https://i0.hdslb.com/bfs/archive/test.jpg@320w.webp'
  );
  assert.equal(
    optimizeBiliImageUrl('https://i1.hdslb.com/bfs/face/anim.gif', 'avatar'),
    'https://i1.hdslb.com/bfs/face/anim.gif'
  );
  assert.equal(optimizeBiliImageUrl('https://evil.com/a.jpg', 'cover'), '');

  // 同源融合模式下 www.bilibili.com 视频链接保留同源 opener（确保有声播放），跨子域或独立页保持隔离
  assert.deepEqual(buildBiliLinkAttrs('https://www.bilibili.com/video/BV1xx411c7m9/', true), {
    href: 'https://www.bilibili.com/video/BV1xx411c7m9/',
    target: '_blank',
    rel: 'opener',
  });
  assert.deepEqual(buildBiliLinkAttrs('https://space.bilibili.com/1001', true), {
    href: 'https://space.bilibili.com/1001',
    target: '_blank',
    rel: 'noopener noreferrer',
  });
  assert.deepEqual(buildBiliLinkAttrs('https://www.bilibili.com/video/BV1xx411c7m9/', false), {
    href: 'https://www.bilibili.com/video/BV1xx411c7m9/',
    target: '_blank',
    rel: 'noopener noreferrer',
  });
});

test('视频解析、去重合并与按发布时间严格倒序排序', () => {
  const dynVideo = parseDynamicVideoItem({
    id_str: '999',
    modules: {
      module_author: {
        mid: 1001,
        name: '魔兽UP主A',
        face: 'http://i1.hdslb.com/bfs/face/a.jpg',
        pub_ts: 1700000200,
        pub_time: '1小时前',
      },
      module_dynamic: {
        major: {
          type: 'MAJOR_TYPE_ARCHIVE',
          archive: {
            bvid: 'BV1AAA',
            aid: '111',
            title: '魔兽世界11.2团本攻略',
            cover: 'http://i0.hdslb.com/bfs/archive/a.jpg',
            duration_text: '12:34',
            jump_url: '//www.bilibili.com/video/BV1AAA/',
            stat: { play: '1.5万', danmaku: '234' },
          },
        },
      },
    },
  });
  assert.ok(dynVideo);
  assert.equal(dynVideo.bvid, 'BV1AAA');
  assert.equal(dynVideo.cover, 'https://i0.hdslb.com/bfs/archive/a.jpg');
  assert.equal(dynVideo.url, 'https://www.bilibili.com/video/BV1AAA/');

  // 非视频动态应过滤掉
  const nonVideo = parseDynamicVideoItem({
    modules: {
      module_author: { mid: 1001, name: '魔兽UP主A', pub_ts: 1700000300 },
      module_dynamic: { major: { type: 'MAJOR_TYPE_DRAW' } },
    },
  });
  assert.equal(nonVideo, null);

  const arcVideo = parseSpaceArchiveItem(
    {
      bvid: 'BV1BBB',
      aid: 222,
      mid: 1002,
      author: '魔兽UP主B',
      title: '大秘境冲层教学',
      pic: 'http://i2.hdslb.com/bfs/archive/b.jpg',
      length: '08:15',
      play: 25600,
      video_review: 120,
      created: 1700000500,
    },
    { mid: 1002, uname: '魔兽UP主B', face: 'https://i1.hdslb.com/bfs/face/b.jpg' }
  );
  assert.ok(arcVideo);
  assert.equal(arcVideo.playText, '2.6万');

  // 重复 BV1AAA（合作视频）应去重，且按 pubTs 倒序（BV1BBB 在前）
  const merged = mergeAndSortVideos([dynVideo], [arcVideo, { ...dynVideo, pubTs: 1700000100 }]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].bvid, 'BV1BBB');
  assert.equal(merged[1].bvid, 'BV1AAA');
  assert.equal(merged[1].pubTs, 1700000200);
});

test('数字与相对时间格式化', () => {
  assert.equal(formatStatCount(999), '999');
  assert.equal(formatStatCount(12500), '1.3万');
  assert.equal(formatStatCount(100000000), '1亿');
  const nowMs = 1700010000 * 1000;
  assert.equal(formatRelativeTime(1700009980, nowMs), '刚刚');
  assert.equal(formatRelativeTime(1700009400, nowMs), '10分钟前');
  assert.equal(formatRelativeTime(1700002800, nowMs), '2小时前');
});

test('Manifest 配置、图标完整性及静态安全规范检查', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);

  // content_scripts 严格限定仅注入 B 站首页（BewlyCat 主页），绝不注入视频/番剧播放页
  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1);
  const cs = manifest.content_scripts[0];
  assert.deepEqual(cs.matches, [
    'https://www.bilibili.com/',
    'https://www.bilibili.com/?*',
    'https://www.bilibili.com/index.html*',
  ]);
  for (const m of cs.matches) {
    assert.equal(m.includes('/video'), false, '禁止向视频播放页注入脚本');
    assert.equal(m.includes('/bangumi'), false, '禁止向番剧播放页注入脚本');
    assert.equal(m.includes('<all_urls>'), false, '禁止宽泛全网注入');
  }
  for (const jsPath of cs.js) {
    assert.ok(fs.existsSync(path.join(rootDir, jsPath)), `缺少 content script 文件: ${jsPath}`);
  }

  // web_accessible_resources 仅向 www.bilibili.com 开放
  assert.ok(Array.isArray(manifest.web_accessible_resources) && manifest.web_accessible_resources.length === 1);
  assert.deepEqual(manifest.web_accessible_resources[0].matches, ['https://www.bilibili.com/*']);

  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(rootDir, iconPath)), `缺少图标文件: ${iconPath}`);
  }

  // 扫描 src 下所有 JS 文件，禁止危险 DOM API 与不安全弹窗
  const forbiddenPatterns = [
    /\binnerHTML\b/,
    /\bouterHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write\b/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/,
    /\blocalStorage\b/,
  ];

  function walkJs(dir) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...walkJs(full));
      } else if (entry.name.endsWith('.js')) {
        files.push(full);
      }
    }
    return files;
  }

  const jsFiles = walkJs(path.join(rootDir, 'src'));
  assert.ok(jsFiles.length >= 5);

  for (const file of jsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    // 移除注释后检测
    const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const re of forbiddenPatterns) {
      assert.equal(
        re.test(stripped),
        false,
        `安全规范违例：${path.relative(rootDir, file)} 命中禁用模式 ${re}`
      );
    }

    // 校验所有相对路径 ES Module 导入的目标文件真实存在
    const importRe = /import\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
    let m;
    while ((m = importRe.exec(stripped)) !== null) {
      const target = path.resolve(path.dirname(file), m[1]);
      assert.ok(
        fs.existsSync(target),
        `模块导入路径不存在：${path.relative(rootDir, file)} -> ${m[1]}`
      );
    }
  }
});
