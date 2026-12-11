#!/usr/bin/env node
/**
 * T06926 裁决识别回归门禁（两条现场用例 + 一条终态反例）。
 *
 * 背景：T06926 的标题用了「【待 Owner 决策】」这种自然写法，而 BADGE_RE 只认
 * 裁决/裁定/定夺/拍板，非派生单因此连「裁决主体」都不是，描述末尾写下的
 * `## 裁决结果 / c` 永远不会被 autoRuling 读取，ruling_state 一直是空。
 *
 * 用例 1（T06926 形态）：非派生单 + 【待 Owner 决策】 + 描述含 `## 裁决结果`，
 *   期望识别主体、解析结论为 c，并由 autoRuling/backfill 落「已裁决」。
 * 用例 2（T06911 形态）：派生单 + 【待 Owner 决策】，期望命中标题徽标 → 待裁决；
 *   strict 口径（服务启动补标走这条）必须同判，否则存量单重启后仍不补。
 * 用例 3（T07195/T07196 形态）：派生单 + 描述标题「## 建议修复（需 Owner 选型）」，
 *   建单时 handle_result 为空——期望按描述显式请求挂待裁决（旧词表只认裁决/裁定，漏「选型」）。
 * 用例 4（T04593/T06131 形态）：标题「【待用户授权】」，期望「授权」也算裁决徽标；
 *   非派生单同样应成为裁决主体（T06131），否则只能等用户手写「## 裁决结果」。
 */
import assert from 'node:assert/strict';
import { detectRuling, isRulingSubject, rulingBadge } from '../src/util/ruling.ts';

// ---------- 用例 1：T06926 现场形态（非派生单，标题「待 Owner 决策」） ----------
{
  const input = {
    title: '【待 Owner 决策】工单正文标识符脱敏：39 张历史单待 Owner 选路',
    description: [
      '⚠ 阻塞：39 张历史单正文含标识，需 Owner 选路（接受留痕 / 批量脱敏 / 重写历史）；依赖：Owner 决策。',
      '',
      '## 建议处置（需 Owner 选路）',
      '',
      '- A：只清活动单（status=todo 的 28 张）',
      '- B：全量清 39 张',
      '- C：不改工单，改为把该库定位为内网个人台账，取消脱敏要求',
      '',
      '## 裁决结果',
      'c',
    ].join('\n'),
    handleResult: '',
    derivedFrom: null,
  };

  assert.equal(rulingBadge(input.title), '待 Owner 决策', '「决策」应纳入标题徽标词表');
  assert.equal(isRulingSubject(input), true, '非派生单也应凭「待 Owner 决策」徽标成为裁决主体');

  const detected = detectRuling(input);
  assert.equal(detected.conclusion, 'c', '描述里的「## 裁决结果」应解析出 c');
  assert.equal(detected.needed, false, '已有裁决结论时不应再挂待裁决');

  const backfilled = detectRuling(input, { strict: true });
  assert.equal(backfilled.conclusion, 'c', '历史补标（strict）也应识别出同一结论');

  // 反例守卫：终态写法不能当成新的裁决请求
  assert.equal(rulingBadge('【已决策】X'), '', '「已决策」是终态，不算请求');
  assert.equal(rulingBadge('【决策已定】X'), '', '「决策已定」是终态，不算请求');
  assert.equal(detectRuling({ ...input, title: '【日常】X', description: '普通正文，无结论小标题' }).needed, false,
    '普通单不应被误挂待裁决');

  console.log('PASS 用例1：T06926 非派生单 + 【待 Owner 决策】 + ## 裁决结果 → 已裁决 c');
}

// ---------- 用例 2：T06911 现场形态（派生单，标题「待 Owner 决策」） ----------
{
  const input = {
    title: '【待 Owner 决策】[派生][T06906] 公开发布面处置：已推送历史含真机标识，需 Owner 定接受/重写/换库',
    description: '⚠ 阻塞：已推送历史含真机标识，需 Owner 三选一（接受留痕 / 重写历史 / 换干净库）；依赖：Owner 决策。',
    handleResult: '',
    derivedFrom: 'T06906',
  };

  assert.equal(isRulingSubject(input), true, '派生单天然是裁决主体');
  const detected = detectRuling(input);
  assert.equal(detected.needed, true, '【待 Owner 决策】标题应判为请求裁决');
  assert.match(detected.reason, /待 Owner 决策/, '判定依据应点名标题徽标');

  const strict = detectRuling(input, { strict: true });
  assert.equal(strict.needed, true, 'strict 历史补标口径必须同判，重启后才能补 T06911');

  console.log('PASS 用例2：T06911 派生单 + 【待 Owner 决策】 → 待裁决（strict 同判）');
}

// ---------- 用例 3：T07195/T07196 现场形态（描述标题「需 Owner 选型」） ----------
{
  const input = {
    title: 'release 单测红：T06923 默认 fieldVault 在 Robolectric 下不可用，信任列表改名落盘断言失败',
    description: [
      '⚠ 阻塞：release 单测 1 例红，需 Owner 选型；依赖：Owner 决策。',
      '',
      '## 建议修复（需 Owner 选型）',
      '',
      '- A. 测试注入：DeviceStore 增加 internal 的 vault 工厂测试钩子。',
      '- B. 构造注入：让 ReceiverActivity 的 store 可由测试替换。',
      '- C. 改断言：把落盘快照改为内存态，不建议。',
      '',
      '## 验收',
      '',
      '修复后 `:app:testReleaseUnitTest` 与 `:app:testDebugUnitTest` 均 0 失败。',
    ].join('\n'),
    handleResult: '',
    derivedFrom: 'T06916',
  };

  assert.equal(isRulingSubject(input), true, '派生单天然是裁决主体');
  const detected = detectRuling(input);
  assert.equal(detected.needed, true, '描述标题「需 Owner 选型」应判为请求裁决');
  assert.match(detected.reason, /选型/, '判定依据应点名「选型」');

  const strict = detectRuling(input, { strict: true });
  assert.equal(strict.needed, true, 'strict 历史补标口径必须同判');

  console.log('PASS 用例3：T07195/T07196 派生单 + 「需 Owner 选型」 → 待裁决（strict 同判）');
}

// ---------- 用例 4：T04593/T06131 现场形态（标题「待用户授权」） ----------
{
  const t04593 = {
    title: '【待用户授权】用正式签名密钥发布首个 GitHub Release',
    description: [
      '⚠ 阻塞：仅剩人工授权——需确认 keystore 就是「正式」发布密钥，以及批准把本地提交推到 origin/main 并发公开 Release；依赖：用户批准。',
      '',
      '来源：T03979',
      '',
      '## 执行（批准後）',
      '',
      '`.\\scripts\\release.ps1 -Tag v0.1.0-m0.20261205-001`',
    ].join('\n'),
    handleResult: '## 根因\n本单只剩「人工授权 + 签名口径确认」：需 Owner 确认 keystore、批准推送到 origin/main。',
    derivedFrom: 'T03979',
  };

  assert.equal(rulingBadge(t04593.title), '待用户授权', '「授权」应纳入标题徽标词表');
  assert.equal(isRulingSubject(t04593), true, '派生单应成为裁决主体');
  assert.equal(detectRuling(t04593).needed, true, '【待用户授权】应判为请求裁决');
  assert.equal(detectRuling(t04593, { strict: true }).needed, true, 'strict 同判');

  // T06131 是非派生单，只靠标题徽标也必须能挂上
  const t06131 = { ...t04593, title: '【待用户授权】[PRD] 归档与版本发布', derivedFrom: null };
  assert.equal(isRulingSubject(t06131), true, '非派生单应凭【待用户授权】徽标成为裁决主体');
  assert.equal(detectRuling(t06131).needed, true, 'T06131 同判');

  // 终态守卫
  assert.equal(rulingBadge('【已授权】X'), '', '「已授权」是终态，不算请求');
  assert.equal(rulingBadge('【批准已通过】X'), '', '「批准已通过」是终态，不算请求');

  console.log('PASS 用例4：T04593/T06131 【待用户授权】 → 待裁决（非派生单同判）');
}

console.log('全部通过：T06926/T07195/T07196/T04593 裁决识别回归 4/4');
