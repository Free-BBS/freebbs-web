const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const http = require('node:http');
const sharp = require('sharp');
const { listenAllowedLoopback } = require('../scripts/fixtures/allowed-loopback');
const {
  createCourseMapsRouter,
  getOriginDocumentVersion,
  isValidNodeId,
  normalizeMapBackgroundUrl,
  normalizeNodeId,
  normalizeLegacySectionHeading,
  resolveKnowledgeSections,
  splitLegacyKnowledgeDocument,
  toMapNode,
} = require('./course-maps');
const { originMarkdown } = require('../public/features/learning/learning-content');
const { buildModel, nodeLevel } = require('../public/features/course/course-structure');

test('normalizes knowledge node ids to uppercase ASCII', () => {
  assert.equal(normalizeNodeId(' ss-01-01 '), 'SS-01-01');
});

test('node details expose an independent origin fingerprint for the exact published origin', () => {
  const row = {
    node_id: 'SS-01-01',
    title: '卷积',
    document_markdown: '完整正文',
    knowledge_markdown: '完整正文',
    applications_markdown: '## 知识起源\n\n研究响应叠加。\n\n## 应用\n\n滤波器设计。',
  };
  const detail = toMapNode(row, true);
  const expected = crypto
    .createHash('sha256')
    .update(originMarkdown(detail.sections))
    .digest('hex');
  assert.equal(detail.originDocumentVersion, expected);
  assert.equal(
    detail.documentVersion,
    crypto.createHash('sha256').update(row.document_markdown).digest('hex'),
  );
  assert.equal(toMapNode(row).originDocumentVersion, undefined);
  const unrelatedChange = {
    ...row,
    applications_markdown: row.applications_markdown.replace('滤波器设计', '通信系统'),
  };
  assert.equal(getOriginDocumentVersion(unrelatedChange), expected);
  const originChange = {
    ...row,
    applications_markdown: row.applications_markdown.replace('响应叠加', '信号叠加'),
  };
  assert.notEqual(getOriginDocumentVersion(originChange), expected);
  assert.equal(toMapNode(originChange, true).documentVersion, detail.documentVersion);
});

test('origin fingerprints never include private grading blocks and support recovered legacy origins', () => {
  const row = {
    node_id: 'SS-01-01',
    title: '卷积',
    document_markdown:
      '# 卷积\n\n## 知识正文\n\n响应叠加。\n\n## 知识点应用\n\n### 知识起源\n\n为何研究响应叠加。\n\n```freebbs-quiz\nPRIVATE_GRADING_KEY\n```\n\n### 应用\n\n滤波器。',
  };
  const student = toMapNode(row, true);
  const editor = toMapNode(row, true, true);
  assert.doesNotMatch(JSON.stringify(student.sections), /PRIVATE_GRADING_KEY/);
  assert.match(JSON.stringify(editor.sections), /PRIVATE_GRADING_KEY/);
  assert.equal(editor.originDocumentVersion, student.originDocumentVersion);
  const expected = crypto
    .createHash('sha256')
    .update(originMarkdown(student.sections))
    .digest('hex');
  assert.equal(student.originDocumentVersion, expected);
  assert.equal(
    getOriginDocumentVersion({
      ...row,
      document_markdown: row.document_markdown.replace(
        'PRIVATE_GRADING_KEY',
        'CHANGED_PRIVATE_KEY',
      ),
    }),
    expected,
  );
});

test('preview origin snapshots match production hashes and student-safe supplementary content', () => {
  const { studentNode, createLearningFixture } = require('../scripts/preview-learning-workspace');
  const fixture = createLearningFixture();
  for (const node of fixture.nodes) {
    const context = fixture.contextRows.find((item) => item.node_id === node.id);
    const published = studentNode(node);
    assert.equal(published.originDocumentVersion, getOriginDocumentVersion(context));
    assert.equal(
      published.originDocumentVersion,
      crypto.createHash('sha256').update(originMarkdown(published.sections)).digest('hex'),
    );
  }
  const node = structuredClone(fixture.nodes[0]);
  node.sections.applicationsMarkdown =
    '## 知识起源\n\n公开的起源。\n\n```freebbs-quiz\nPRIVATE_PREVIEW_KEY\n```';
  const published = studentNode(node);
  assert.doesNotMatch(JSON.stringify(published.sections), /PRIVATE_PREVIEW_KEY/);
  assert.equal(
    published.originDocumentVersion,
    crypto.createHash('sha256').update(originMarkdown(published.sections)).digest('hex'),
  );
});

test('accepts structured ASCII knowledge node ids', () => {
  assert.equal(isValidNodeId('SS-01-01'), true);
  assert.equal(isValidNodeId('CIRCUIT-A1-02'), true);
});

test('rejects unsafe or unstructured knowledge node ids', () => {
  assert.equal(isValidNodeId('signal-basics'), false);
  assert.equal(isValidNodeId('SS 01 01'), false);
  assert.equal(isValidNodeId('信号-01-01'), false);
  assert.equal(isValidNodeId('../SS-01'), false);
});

test('normalizes safe course map background locations', () => {
  assert.equal(normalizeMapBackgroundUrl(''), '');
  assert.equal(
    normalizeMapBackgroundUrl(' /uploads/course-map-background-signals.webp '),
    '/uploads/course-map-background-signals.webp',
  );
  assert.equal(
    normalizeMapBackgroundUrl('/assets/course-maps/signals.webp'),
    '/assets/course-maps/signals.webp',
  );
  assert.equal(
    normalizeMapBackgroundUrl('https://cdn.example.test/maps/signals.webp'),
    'https://cdn.example.test/maps/signals.webp',
  );
});

test('rejects unsafe course map background locations', () => {
  assert.equal(normalizeMapBackgroundUrl('/uploads/../private.txt'), null);
  assert.equal(normalizeMapBackgroundUrl('/discussion/avatar.png'), null);
  assert.equal(normalizeMapBackgroundUrl('http://cdn.example.test/map.webp'), null);
  assert.equal(normalizeMapBackgroundUrl('https://user:secret@example.test/map.webp'), null);
  assert.equal(normalizeMapBackgroundUrl('data:image/png;base64,AAAA'), null);
});

test('splits legacy knowledge documents into independent content sections', () => {
  const sections = splitLegacyKnowledgeDocument(
    `# 傅里叶变换

## 基本信息

- 难度：3
- 别名：FT

## 核心知识

傅里叶变换把信号从时域转换到频域。

### 定义

$$X(\\omega)=\\int x(t)e^{-j\\omega t}dt$$

## 知识点应用

- 频谱分析
- 滤波器设计`,
    '傅里叶变换',
  );

  assert.equal(sections.basicInfoMarkdown, '- 难度：3\n- 别名：FT');
  assert.match(sections.knowledgeMarkdown, /傅里叶变换把信号从时域转换到频域/);
  assert.match(sections.knowledgeMarkdown, /### 定义/);
  assert.doesNotMatch(sections.knowledgeMarkdown, /基本信息|知识点应用|难度/);
  assert.equal(sections.applicationsMarkdown, '- 频谱分析\n- 滤波器设计');
});

test('keeps ordinary markdown unchanged when a legacy document has no known sections', () => {
  const markdown = '## 定义\n\n正文内容。\n\n## 推导\n\n推导内容。';
  assert.deepEqual(splitLegacyKnowledgeDocument(markdown), {
    knowledgeMarkdown: markdown,
    basicInfoMarkdown: '',
    applicationsMarkdown: '',
  });
});

test('normalizes numbered legacy section headings', () => {
  assert.equal(normalizeLegacySectionHeading('0. 基本信息'), '基本信息');
  assert.equal(normalizeLegacySectionHeading('1. 知识背景与应用'), '知识背景与应用');
  assert.equal(normalizeLegacySectionHeading('2. 知识点正文'), '知识点正文');
  assert.equal(normalizeLegacySectionHeading('二、知识点正文'), '知识点正文');
});

test('extracts only knowledge content from numbered course documents', () => {
  const sections = splitLegacyKnowledgeDocument(
    `# 0. 基本信息

课程名称：高等微积分

## 知识点名称

名称：数域

# 1. 知识背景与应用

## 1.1 知识点概述

本知识点为引出实数域做铺垫。

## 1.2 与其他课程或知识点的联系

相关知识点名称：实数域

# 2. 知识点正文

## 2.1 从数集到数域

这样的数系称为数域。

## 2.2 数域的定义

设 F 是一个非空集合。

# 附录：主要依据与修订

## 主要依据

依据 ID：CAL-PPT-WXF-S1-001

## 修订记录

v0.4`,
    '数域',
  );

  assert.match(sections.knowledgeMarkdown, /## 2\.1 从数集到数域/);
  assert.match(sections.knowledgeMarkdown, /这样的数系称为数域/);
  assert.match(sections.knowledgeMarkdown, /## 2\.2 数域的定义/);
  assert.doesNotMatch(
    sections.knowledgeMarkdown,
    /基本信息|高等微积分|知识背景与应用|实数域做铺垫|附录|依据 ID|修订记录/,
  );
  assert.match(sections.basicInfoMarkdown, /课程名称：高等微积分/);
  assert.match(sections.basicInfoMarkdown, /依据 ID：CAL-PPT-WXF-S1-001/);
  assert.match(sections.applicationsMarkdown, /本知识点为引出实数域做铺垫/);
  assert.match(sections.applicationsMarkdown, /相关知识点名称：实数域/);
});

test('moves unnumbered Signal and Systems metadata before a plain numbered body title', () => {
  const sections = splitLegacyKnowledgeDocument(
    `课程名称: "信号与系统"
课程ID: "SS"
章节/单元: "第十二章 系统的状态变量分析"
小节: "12.4 离散时间系统状态方程的建立"
知识点名称: "离散时间系统的状态方程"
知识点ID: "SS-12-08"
知识点类型: "方法"
知识点层级: "核心"
难度（1-5）: 4
重要程度（1-5）: 5
建议学习时长: "9分钟"
填写人:

"陈禛兴"
关联知识点:
知识点ID: "SS-12-02"
知识点名称: "连续时间系统的状态方程"
关系类型: "对比"
修订记录:
版本: "v0.3"
修改人: "陈禛兴"

2. 深入理解与应用

离散时间系统的状态方程通常由状态转移方程和输出响应方程构成。`,
    '离散时间系统的状态方程',
  );

  assert.match(sections.basicInfoMarkdown, /课程名称: "信号与系统"/);
  assert.match(sections.basicInfoMarkdown, /知识点ID: "SS-12-08"/);
  assert.match(sections.basicInfoMarkdown, /填写人:\n\n"陈禛兴"/);
  assert.match(sections.basicInfoMarkdown, /修改人: "陈禛兴"/);
  assert.equal(
    sections.knowledgeMarkdown,
    '2. 深入理解与应用\n\n离散时间系统的状态方程通常由状态转移方程和输出响应方程构成。',
  );
});

test('moves YAML front matter from Signal and Systems documents into basic information', () => {
  const sections = splitLegacyKnowledgeDocument(
    `---
课程名称: "信号与系统"
课程ID: "SS"
章节/单元: "第一章 绪论"
小节: "1.1 信号与系统"
知识点名称: "信号与系统的基本概念术语"
知识点ID: "SS-01-01"
知识点类型: "概念"
---

1. 基本概念

信号是随时间或空间变化的物理量，系统将输入信号变换为输出信号。

## 知识点应用

用于分析通信、控制和电路系统。`,
    '信号与系统的基本概念术语',
  );

  assert.match(sections.basicInfoMarkdown, /课程名称: "信号与系统"/);
  assert.match(sections.basicInfoMarkdown, /知识点ID: "SS-01-01"/);
  assert.equal(
    sections.knowledgeMarkdown,
    '1. 基本概念\n\n信号是随时间或空间变化的物理量，系统将输入信号变换为输出信号。',
  );
  assert.equal(sections.applicationsMarkdown, '用于分析通信、控制和电路系统。');
});

test('recovers numbered legacy content previously saved into the knowledge section', () => {
  const sections = resolveKnowledgeSections({
    title: '数域',
    document_markdown: '旧兼容字段',
    knowledge_markdown: `# 0. 基本信息

课程名称：高等微积分

# 1. 知识背景与应用

用于引出实数域。

# 2. 知识点正文

## 2.1 从数集到数域

这样的数系称为数域。

# 附录：主要依据与修订

依据 ID：CAL-PPT-WXF-S1-001`,
    basic_info_markdown: '',
    applications_markdown: '',
  });

  assert.equal(sections.knowledgeMarkdown, '## 2.1 从数集到数域\n\n这样的数系称为数域。');
  assert.match(sections.basicInfoMarkdown, /课程名称：高等微积分/);
  assert.match(sections.basicInfoMarkdown, /依据 ID：CAL-PPT-WXF-S1-001/);
  assert.equal(sections.applicationsMarkdown, '用于引出实数域。');
});

function createMockCourseMapPool(nodes = []) {
  let backgroundUrl = '/assets/course-maps/initial.webp';
  const writes = [];
  const course = {
    id: 7,
    slug: 'signals',
    name: '信号系统',
    code: 'Signals and Systems',
    board_slug: 'signal',
    description: '',
    summary: '',
    sort_order: 20,
  };

  return {
    get backgroundUrl() {
      return backgroundUrl;
    },
    writes,
    async execute(statement, parameters = []) {
      const sql = statement.replace(/\s+/g, ' ').trim();
      if (sql === "SELECT id FROM courses WHERE slug = 'signals' LIMIT 1") {
        return [[]];
      }
      if (sql.startsWith('SELECT id, slug, name, code, board_slug')) {
        return [[course]];
      }
      if (sql.includes('FROM course_map_nodes') && sql.includes('ORDER BY position_y')) {
        return [nodes];
      }
      if (sql.includes('FROM course_map_edges') && sql.includes('ORDER BY created_at')) {
        return [[]];
      }
      if (sql.includes('SELECT background_url FROM course_map_settings')) {
        return [backgroundUrl ? [{ background_url: backgroundUrl }] : []];
      }
      if (sql.includes('FROM course_material_managers')) {
        return [Number(parameters[1]) === 22 ? [{ course_id: course.id }] : []];
      }
      if (sql.startsWith('INSERT INTO course_map_settings')) {
        backgroundUrl = parameters[1] || '';
        writes.push(parameters);
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    },
  };
}

test('public map derives actual chapter names from structured and legacy metadata without exposing documents', async (t) => {
  const rows = [
    {
      node_id: 'SS-01-01',
      title: '卷积',
      basic_info_markdown: '章节/单元：时域分析',
      has_document: 1,
    },
    {
      node_id: 'SS-02-01',
      title: '频域',
      document_markdown:
        '# 频域\n\n## 基本信息\n\n章节/单元：频域分析\n\n## 知识点正文\n\n不应通过地图返回的完整正文',
      has_document: 1,
    },
  ];
  const pool = createMockCourseMapPool(rows);
  const app = express();
  app.use(
    '/api/courses',
    createCourseMapsRouter({
      pool,
      getOptionalAuthUser: async () => null,
      requireAuth: async () => null,
    }),
  );
  const server = http.createServer(app);
  await listenAllowedLoopback(server, { diagnostic: (message) => t.diagnostic(message) });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  );
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/courses/signals/map`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(
    payload.nodes.map((node) => node.chapterTitle),
    ['时域分析', '频域分析'],
  );
  assert.equal(payload.nodes[0].sections, undefined);
  assert.equal(payload.nodes[1].markdown, undefined);
  assert.ok(!JSON.stringify(payload).includes('不应通过地图返回'));
});

test('real public map responses carry normalized levels for the structure reader without returning source sections', async (t) => {
  const rows = [
    {
      node_id: 'SS-01',
      title: '历史核心知识点',
      basic_info_markdown: '| 章节/单元 | 时域分析 |\n| 知识点层级 | **核心** |',
      has_document: 1,
    },
    {
      node_id: 'SS-01-01-01',
      title: '深层一般知识点',
      document_markdown:
        '# 深层一般知识点\n\n## 基本信息\n\n章节/单元：时域分析\n\n知识点层级：一般\n\n## 知识点正文\n\nPRIVATE_MAP_BODY',
      has_document: 1,
    },
    { node_id: 'SS-01-02', title: '拓展', basic_info_markdown: '知识点层级：拓展/选学' },
    { node_id: 'SS-01-03', title: '核心英文', basic_info_markdown: '层级："core"' },
    { node_id: 'SS-01-04', title: '一般英文', basic_info_markdown: '层级：general' },
    { node_id: 'SS-01-05', title: '选学英文', basic_info_markdown: '层级：elective' },
    { node_id: 'SS-01-06', title: '未标注' },
    { node_id: 'SS-01-07', title: '未知层级', basic_info_markdown: '知识点层级：待确定' },
  ];
  const app = express();
  app.use(
    '/api/courses',
    createCourseMapsRouter({
      pool: createMockCourseMapPool(rows),
      getOptionalAuthUser: async () => null,
      requireAuth: async () => null,
    }),
  );
  const server = http.createServer(app);
  await listenAllowedLoopback(server, { diagnostic: (message) => t.diagnostic(message) });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  );
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/courses/signals/map`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const expected = ['core', 'general', 'extension', 'core', 'general', 'extension', '', ''];
  assert.deepEqual(
    payload.nodes.map((point) => point.level),
    expected,
  );
  assert.ok(
    payload.nodes.every((point) => point.markdown === undefined && point.sections === undefined),
  );
  assert.ok(!JSON.stringify(payload).includes('PRIVATE_MAP_BODY'));
  const structure = buildModel(payload.nodes, payload.edges);
  assert.equal(structure.nodes.length, rows.length, 'all API-valid legacy and deep nodes survive');
  assert.deepEqual(structure.nodes.map(nodeLevel), expected);
  assert.equal(structure.chapters[0].title, '时域分析');
  assert.deepEqual(
    structure.chapters[0].nodes.map((point) => point.id),
    rows.map((row) => row.node_id),
  );
});

async function readJson(response) {
  return response.json().catch(() => ({}));
}

test('serves persisted backgrounds publicly and restricts background changes to course managers', async (t) => {
  const uploadDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'course-map-background-'));
  const pool = createMockCourseMapPool();
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(
    '/api/courses',
    createCourseMapsRouter({
      pool,
      uploadDir,
      getOptionalAuthUser: async () => null,
      requireAuth: async (request, response) => {
        const authorization = request.get('authorization');
        if (!authorization) {
          response.status(401).json({ message: '请先登录' });
          return null;
        }
        return {
          id: authorization === 'Bearer manager' ? 22 : 23,
          is_admin: false,
        };
      },
    }),
  );
  const server = http.createServer(app);
  await listenAllowedLoopback(server, { diagnostic: (message) => t.diagnostic(message) });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/courses/signals/map`;

  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await fs.promises.rm(uploadDir, { recursive: true, force: true });
  });

  const publicResponse = await fetch(baseUrl);
  assert.equal(publicResponse.status, 200);
  assert.equal((await readJson(publicResponse)).backgroundUrl, pool.backgroundUrl);

  const forbiddenResponse = await fetch(`${baseUrl}/background`, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer outsider',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ backgroundUrl: '/assets/course-maps/forbidden.webp' }),
  });
  assert.equal(forbiddenResponse.status, 403);
  assert.equal(pool.writes.length, 0);

  const unsafeResponse = await fetch(`${baseUrl}/background`, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer manager',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ backgroundUrl: 'data:image/png;base64,AAAA' }),
  });
  assert.equal(unsafeResponse.status, 400);
  assert.equal(pool.writes.length, 0);

  const configuredResponse = await fetch(`${baseUrl}/background`, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer manager',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ backgroundUrl: '/assets/course-maps/configured.webp' }),
  });
  assert.equal(configuredResponse.status, 200);
  assert.equal(
    (await readJson(configuredResponse)).backgroundUrl,
    '/assets/course-maps/configured.webp',
  );
  assert.equal(pool.backgroundUrl, '/assets/course-maps/configured.webp');

  const imageBuffer = await sharp({
    create: {
      width: 4,
      height: 3,
      channels: 3,
      background: '#07152d',
    },
  })
    .png()
    .toBuffer();
  const uploadedResponse = await fetch(`${baseUrl}/background`, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer manager',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      imageDataUrl: `data:image/png;base64,${imageBuffer.toString('base64')}`,
    }),
  });
  assert.equal(uploadedResponse.status, 200);
  const uploadedBody = await readJson(uploadedResponse);
  assert.match(
    uploadedBody.backgroundUrl,
    /^\/uploads\/course-map-background-signals-22-\d+-[a-f0-9]{16}\.webp$/,
  );
  const outputPath = path.join(uploadDir, path.basename(uploadedBody.backgroundUrl));
  const outputBuffer = await fs.promises.readFile(outputPath);
  assert.equal((await sharp(outputBuffer).metadata()).format, 'webp');
  assert.equal(pool.backgroundUrl, uploadedBody.backgroundUrl);

  const clearedResponse = await fetch(`${baseUrl}/background`, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer manager',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ backgroundUrl: '' }),
  });
  assert.equal(clearedResponse.status, 200);
  assert.equal((await readJson(clearedResponse)).backgroundUrl, '');
  assert.equal(pool.backgroundUrl, '');
});
