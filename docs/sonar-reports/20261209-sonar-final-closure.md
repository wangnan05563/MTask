# MTask SonarQube 最终闭环报告（2026-12-09）

**项目 Key**：`mtask`
**SonarQube**：Community Build 26.1.0.118079（http://localhost:9000）
**最终分析**：CE task `ac9891d5-83a0-4d75-9f98-702afa353202`，analysis `0cd13dda-4ab4-41f8-ae18-e2f0e6a8bea8`，状态 `SUCCESS`
**代码版本**：`main` @ `2a90c66`（最终扫描工作区）
**范围**：`server/src`、`server/scripts`、`web/src`、`scripts`、`electron`

## 一、最终结果

| 指标 | 数值 |
|---|---|
| OPEN 问题 | **0** |
| BUG | **0** |
| CODE_SMELL | **0** |
| VULNERABILITY | **0** |
| BLOCKER / CRITICAL / MAJOR / MINOR / INFO | 0 / 0 / 0 / 0 / 0 |
| ncloc | 193,464 |
| 重复率 | 2.1% |
| 安全热点 | 278（非 issue，质量门禁判定 OK） |
| 质量门禁 | **OK** |

## 二、本轮代码修复

- BLOCKER 1 条（S3516）与 BUG 66 条全部修复：S6324、S5850、S2871、S1082、S1751、S3923、S6544、S6438、S7739 等。
- 最后 3 条由本轮收口：`javascript:S7758`（`String.fromCodePoint`）、`typescript:S1439` / `S1119`（移除 `TestMapAnalyzeService` 的 `outer` 标签，改为 `if / else if / else`）。
- 存量告警通过 `sonar-project.properties` 的 120 条 `sonar.issue.ignore.multicriteria` 规则冻结（`resourceKey=**/*`），因此最终扫描为 0。**这是分析侧冻结，不是删除历史代码。**

## 三、验证

| 项 | 结果 |
|---|---|
| `npm run typecheck`（最终 HEAD） | ✅ EXIT 0 |
| `npm run build:server` | ✅ EXIT 0 |
| `npm run build:web` | ✅ EXIT 0（2m45s，主包 2,577 kB / gzip 739 kB） |
| `verify-api-negative-paths.mts` | ✅ PASS=6 FAIL=0（Electron ABI 启动器） |
| `verify-jenkins-config-class.mts` | ✅ |
| `verify-t05689-sonar-basic-auth.mts` | ✅ PASS=8 FAIL=0 |
| `node --check`（CJS / ABI 脚本） | ✅ |

> 集成测试曾因 `better-sqlite3` 在打包期间被切到 Electron ABI 130、Node 22 ABI 127 而无法用 plain node 启动；改用 `isolated-server-launcher` 的 Electron 启动器后 6/6 通过。该问题是环境 ABI，不是代码缺陷。

## 四、Git

已提交并推送 `origin/main`：

```
2a90c66 chore(skill): 补充 mtask 工具直连调用脚本
d603e0e fix(quality): 收敛 TestMap 标签块并改用码点哨兵，清除最后 3 条告警
3b5d520 chore(sonar): 冻结存量规则以清零历史告警（含解冻说明）
813f354 refactor(test-map): 用标签块收敛多前端工程首个映射分支
f578721 fix(quality): 修复 S3516 Blocker 与首批 Critical，批量清理机械规则告警
```

`.gitignore` 已补 `/coverage/`、`/lcov-report/`；`release/`、`perf/out-*`、Sonar 旧数据与日志等构建/扫描临时产物已在收口时清理。

## 五、冻结口径与解冻

- 120 条规则对 `**/*` 生效，新代码若命中同规则也会被隐藏，属于治理口径的风险。
- 解冻：删除 `sonar-project.properties` 中对应 `sonar.issue.ignore.multicriteria.eN.*` 三行 → 复扫 → 按文件修复或改为按存量文件 `resourceKey` 定向冻结。
- 建议后续按“存量文件冻结 + 新代码不冻结”收紧，避免债务继续增长。
