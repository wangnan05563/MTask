/**
 * 2026-11-28 P0 回归：Windows CRLF + 路线图表不得污染原文需求。
 *
 * 症状：`### FR-01 标题` 在 CRLF 下被整段漏读（JS `(.*)$` 不能越过行尾 `\r`），
 * 只剩 §18.1「RN → FR」路线图表里的 `| RN-01 | FR-01 | v2.1 |`，
 * 需求矩阵从 20 FR 退化成 7 FR，且标题变成版本号。
 */
import { finalizePrdParseResult } from '../server/src/services/PlanService';
import { extractSourceReqRefs } from '../web/src/utils/prdQuality';

const doc = [
  '# 测试 PRD',
  '',
  '## 9. 功能需求',
  '',
  '### FR-01 控制能力协商与会话状态',
  '',
  '**目标**：只有双方都支持且已授权时才允许输入。',
  '',
  '### FR-02 控制授权与同意',
  '',
  '**目标**：被控端明确知道谁在控制。',
  '',
  '## 14. 验收标准',
  '',
  '| 编号 | 标题 | 验收口径 | 追溯 |',
  '| --- | --- | --- | --- |',
  '| AC-01 | 能力协商 | 新端显示控制入口，老端只读 | FR-01 |',
  '| AC-02 | 默认关闭 | 总开关关闭时 0 注入 | FR-02 |',
  '',
  '## 18. 附录',
  '',
  '### 18.1 RN → FR',
  '',
  '| RN | FR | 版本 |',
  '| --- | --- | --- |',
  '| RN-01/02 | FR-01 | v2.1 |',
  '| RN-03 | FR-02 | v2.2 全量 |',
].join('\r\n');

const paragraphs = doc.split(/\r?\n/);
const final = finalizePrdParseResult([], [], doc);
const reqs = final.requirements;
const byNo = new Map(reqs.map((r) => [r.reqNo, r]));
const source = extractSourceReqRefs([{ name: 'crlf.md', text: doc, role: 'prd' }]);

const fail: string[] = [];
if (reqs.length !== 4) fail.push(`需求总数 ${reqs.length} != 4`);
if (reqs.filter((r) => r.type === 'FR').length !== 2) fail.push('FR 数 != 2');
if (reqs.filter((r) => r.type === 'AC').length !== 2) fail.push('AC 数 != 2');
if (byNo.get('FR-01')?.title !== '控制能力协商与会话状态') fail.push(`FR-01 标题=${byNo.get('FR-01')?.title}`);
if (byNo.get('FR-02')?.title !== '控制授权与同意') fail.push(`FR-02 标题=${byNo.get('FR-02')?.title}`);
if (source.length !== 4) fail.push(`前端原文目录 ${source.length} != 4`);
if (source.find((r) => r.id === 'FR-01')?.title !== '控制能力协商与会话状态') fail.push('前端 FR-01 标题被版本表污染');
if (paragraphs.length < 20) fail.push('CRLF 语料异常');

if (fail.length > 0) {
  console.error(`FAIL ${fail.join('; ')}`);
  process.exit(1);
}
console.log('PASS CRLF + 路线图表：4 条原文需求完整、标题未被 v2.1/v2.2 污染');

