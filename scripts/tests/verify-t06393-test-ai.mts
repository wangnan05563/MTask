// T06471 门脚本：AI 语义补全（严格 JSON 校验/降级）与证据校验（PRD FR-MAP-02 / AC-02 / AC-03）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-ai.mts
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06471-gate-'));
process.env.MTask_DATA_DIR = join(DIR, 'data');
mkdirSync(process.env.MTask_DATA_DIR, { recursive: true });
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { closeDb } = await import('../../server/src/db/connection');
const {
  parseAiPatches,
  applyAiPatches,
  enrichNodesWithAi,
  validateEvidenceAgainstWorkspace,
} = await import('../../server/src/services/TestMapAnalyzeService');
import type { ParsedNode } from '../../server/src/services/TestMapAnalyzeService';

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name} :: ${detail}`);
  }
};

initSchema();

const node = (over: Partial<ParsedNode>): ParsedNode => ({
  code: 'page:x',
  level: 'page',
  title: '页面',
  parentCode: null,
  route: 'x',
  entry: '入口',
  description: '',
  sourceRefs: ['web/src/pages/X.tsx#XPage'],
  fingerprint: 'f',
  confidence: 0.9,
  sortOrder: 0,
  ...over,
});

// ---- AI 输出结构校验 ----
const allowed = new Set(['page:x', 'fn:x:button:save']);
try {
  parseAiPatches('```json\n[{"code":"page:x","title":"页面X"}]\n```', allowed);
  check('代码块剥离', true);
} catch (e) {
  check('代码块剥离', false, String(e));
}
try {
  parseAiPatches('[{"code":"page:fake","title":"凭空页面"}]', allowed);
  check('拒绝未授权节点', false, '不应通过');
} catch (e) {
  check('拒绝未授权节点', true, String(e));
}
try {
  parseAiPatches('{"code":"page:x"}', allowed);
  check('拒绝非数组', false, '不应通过');
} catch {
  check('拒绝非数组', true);
}

// ---- 补丁应用：只改名，不触碰证据 ----
const nodes: ParsedNode[] = [
  node({ code: 'page:x', title: 'X', sourceRefs: ['web/src/pages/X.tsx#XPage'] }),
  node({ code: 'fn:x:button:save', level: 'function', parentCode: 'page:x', title: '保存', confidence: 0.4 }),
];
const before = JSON.stringify({ route: nodes[0].route, refs: nodes[0].sourceRefs });
const patched = applyAiPatches(nodes, [
  { code: 'page:x', title: '任务页面', description: '任务列表与筛选', confidence: 0.8 },
  { code: 'fn:x:button:save', title: '保存草稿', confidence: 0.55 },
]);
check('补丁逐条应用', patched === 2, String(patched));
check('标题被润色', nodes[0].title === '任务页面', nodes[0].title);
check('证据字段未被改动', JSON.stringify({ route: nodes[0].route, refs: nodes[0].sourceRefs }) === before, '');
check('低置信标 needs_review', nodes[1].needsReview === true, String(nodes[1].needsReview));

// ---- 无 AI 工具时降级 ----
const low = [node({ code: 'page:low', confidence: 0.5, title: '低置信' })];
const ai = await enrichNodesWithAi(low, 'MTask');
check('未配置工具不阻断', ai.aiUsed === false, ai.reason);
check('降级标 needs_review', low[0].needsReview === true, '');
const high = [node({ code: 'page:high', confidence: 0.9, title: '高置信' })];
await enrichNodesWithAi(high, 'MTask');
check('高置信不误标', high[0].needsReview !== true, '');

// ---- 证据校验：文件必须真实存在 ----
const ws = join(DIR, 'ws');
mkdirSync(join(ws, 'web', 'src', 'pages'), { recursive: true });
writeFileSync(join(ws, 'web', 'src', 'pages', 'X.tsx'), 'export function XPage(){ return null }\n');
const evidenceNodes: ParsedNode[] = [
  node({ code: 'page:real', sourceRefs: ['web/src/pages/X.tsx#XPage'] }),
  node({ code: 'page:fake', route: '', sourceRefs: ['web/src/pages/Missing.tsx#Missing'], confidence: 0.9 }),
  node({ code: 'fn:real:save', level: 'function', parentCode: 'page:real', sourceRefs: ['web/src/pages/X.tsx#notInFile'], title: '保存' }),
  node({ code: 'fn:fake:save', level: 'function', parentCode: 'page:fake', sourceRefs: ['web/src/pages/Missing.tsx#save'], title: '保存' }),
  node({ code: 'page:route-only', route: 'route-only', sourceRefs: [], title: '仅路由' }),
];
const result = validateEvidenceAgainstWorkspace(evidenceNodes, ws);
check('无证据 function 被丢弃', result.dropped === 2, `dropped=${result.dropped}`);
check('仅 route 的 page 保留', evidenceNodes.some((n) => n.code === 'page:route-only'), '');
check('仅 route 页面标弱证据', evidenceNodes.find((n) => n.code === 'page:route-only')?.needsReview === true, '');
check('真实证据保留', evidenceNodes.some((n) => n.code === 'page:real'), '');
check('符号不存在记弱证据', result.weak >= 1, `weak=${result.weak}`);
check('弱证据节点置信<0.6', (evidenceNodes.find((n) => n.code === 'fn:real:save')?.confidence ?? 1) < 0.6, '');

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
