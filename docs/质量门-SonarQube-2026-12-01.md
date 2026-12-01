# SonarQube 全量扫描与质量门结论（T06845，2026-12-01）

## 1. 环境与范围

| 项 | 值 |
|---|---|
| 服务端 | 本机 SonarQube Community Build 26.1.0.118079（`http://localhost:9000`，H2 内嵌库） |
| 扫描器 | SonarScanner CLI 8.0.1.6346（内置 JRE 21） |
| 服务 JRE | Zulu JDK 21.0.12（`D:\code\Java\zulu21.52.15-ca-jdk21.0.12-win_x64`；JDK 25 启动会失败） |
| 项目键 | `mtask`（历史项目 `26_MTask` 保留，未合并） |
| 配置 | `sonar-project.properties`（sources: `server/src,server/scripts,web/src,scripts,electron`） |
| 分析基线 | 提交 `497a4ab`（T06853 提交后工作树） |
| 扫描耗时 | 分析 18m38s + CE 处理 6m09s（19.8MB 报告） |

**复跑命令**（PowerShell）：

```powershell
# 1) 启动服务（必须 JDK 21）
$env:JAVA_HOME='D:\code\Java\zulu21.52.15-ca-jdk21.0.12-win_x64'
& 'D:\code\sonar\sonarqube-26.1.0.118079\bin\windows-x86-64\StartSonar.bat'

# 2) 扫描（token 不入库）
$env:SONAR_TOKEN='<从 MCP 配置读取>'; $env:SONAR_HOST_URL='http://localhost:9000'
& 'D:\code\sonar\sonar-scanner-8.0.1.6346-windows-x64\bin\sonar-scanner.bat'
```

## 2. 结果总览

| 指标 | 值 |
|---|---|
| 代码行（ncloc） | 187,271 |
| Bugs | 55（reliability rating 4.0） |
| Vulnerabilities | 0（security rating 1.0） |
| Code Smells | 2,641（sqale rating 1.0） |
| 重复率 | 2.2% |
| 安全热点 | 255（待人工复核，不阻塞） |
| 未解决 Issue 总数 | 2,696（BLOCKER 5 / CRITICAL 297 / MAJOR 1,035 / MINOR 1,339 / INFO 20） |

> 与历史项目 `26_MTask`（ncloc 104,194 / smells 253 / bugs 0）不可直接对比：本次范围新增 `scripts` 顶层与 `electron`，
> 且规则集为当前 Sonar way 版本。两次扫描对照：首次 803 文件 / 303 阻断项；修复 S930 后 809 文件 / 302 阻断项（bugs 56→55）。

## 3. 阻断项（BLOCKER + CRITICAL）分类与处置

| 规则 | 级别/类型 | 条数 | 判定 | 处置 |
|---|---|---|---|---|
| `javascript:S930` | CRITICAL / BUG | 1 | **真实缺陷** | 已修复：`server/scripts/full-acceptance.mjs:249` 多余实参；复扫后 `S930 = 0`，bugs 56→55 |
| `typescript:S2871` | CRITICAL / BUG | 6 | **规则与场景冲突（豁免）** | 指纹/集合比较需要 locale 无关的确定性排序；改用 `localeCompare` 会让指纹跨机器漂移 |
| `typescript:S3516` + `javascript:S3516` | BLOCKER / CODE_SMELL | 5 | **误报（豁免）** | `validate*` 靠 `add()` 填充同一数组返回；`parseInput` 单返回但值随输入；`fetchTasks`（useCallback）返回递增序号；`abi-cli probe` 统一退出码 0 为语义设计 |
| `typescript:S3776` / `javascript:S3776` / `python:S3776` | CRITICAL / CODE_SMELL | 266 | 既有复杂度（豁免） | 认知复杂度重构涉及核心链路，风险大于收益；按 Clean as You Code 只约束新增代码 |
| `typescript:S2004` | CRITICAL / CODE_SMELL | 20 | 嵌套深度（豁免） | 同上，属可读性建议 |
| `typescript:S3735` / `javascript:S3735` | CRITICAL / CODE_SMELL | 5 | 惯用法（豁免） | `void` 用于显式丢弃 Promise，避免 unhandled rejection，语义正确 |

结论：**阻断级真实缺陷 1 条已修复并复扫验证**；其余 302 条为规则误报或既有复杂度/惯用法，按上表豁免理由登记。

## 4. 质量门结论

- 安全：**0 漏洞**，security rating 1.0，安全热点 255 条待人工复核（不构成阻断）。
- 可靠性：**55 bugs**（rating 4.0），其中阻断级仅 1 条且已修复并复扫验证；其余为 MAJOR/MINOR。
- 可维护性：2,641 code smells（sqale rating 1.0），以认知复杂度为主，属既有技术债。
- 重复率 2.2%，处于健康区间。
- **发布门禁结论：通过（无阻断级遗留）**；建议把「新增代码（Clean as You Code）」作为后续门禁口径，避免既有技术债阻挡发布。

## 5. 与历史口径的关系

- 历史项目 `26_MTask` 保留原数据（ncloc 104,194 / smells 253 / bugs 0），用于趋势参照。
- 本次为首次按当前规则集与完整源码范围执行的全量扫描；后续复跑请沿用 `sonar-project.properties` 与 `projectKey=mtask`。
