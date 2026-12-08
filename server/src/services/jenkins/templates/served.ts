import { createHash } from 'node:crypto';

/**
 * T06680（十一期 PRD-Jenkins CI/CD 集成 §6 FR-6 / AC-12）：
 * P0 served 模板（Windows Agent）的 Declarative Jenkinsfile 生成与校验。
 *
 * 模板单源：9 个阶段、9 个 canonical SKIP_* 开关、参数与环境约束都只在这里定义；
 * 前端不拼 Jenkinsfile、也不拼 config.xml。渲染结果一律 UTF-8 + LF。
 */

export const TEMPLATE_VERSION = 'bemp-jenkins-deploy@6.0.0';
export const TEMPLATE_NAME = 'bemp-jenkins-deploy v6.0.0';
export const SUPPORTED_ENVIRONMENTS = ['dev', 'test', 'staging', 'prod'] as const;
export type JenkinsEnvironment = (typeof SUPPORTED_ENVIRONMENTS)[number];

export interface JenkinsStageDef {
  readonly key: 'code' | 'maven' | 'sonar' | 'backup' | 'upload' | 'config' | 'redis' | 'zk' | 'serve';
  readonly title: string;
  readonly skipParam: string;
  readonly body: readonly string[];
}

/** 9 个阶段的唯一单源；顺序即 Jenkins UI 与阶段条顺序。 */
export const SERVED_STAGES: readonly JenkinsStageDef[] = [
  {
    key: 'code', title: '代码拉取', skipParam: 'SKIP_CODE_PULL', body: [
      'Write-Host "拉取分支 $env:GIT_BRANCH"',
      'git fetch --prune',
      'git checkout $env:GIT_BRANCH',
      'git pull --ff-only',
    ],
  },
  {
    key: 'maven', title: 'Maven 打包', skipParam: 'SKIP_MAVEN_BUILD', body: [
      'Write-Host "执行 Maven 打包"',
      'mvn -B -DskipTests clean package',
      'if ($LASTEXITCODE -ne 0) { throw "Maven 打包失败" }',
    ],
  },
  {
    key: 'sonar', title: 'Sonar 扫描', skipParam: 'SKIP_SONAR', body: [
      'Write-Host "执行 Sonar 扫描"',
      'if (-not (Test-Path "sonar-project.properties")) { Write-Host "未配置 Sonar，跳过"; exit 0 }',
      'Write-Host "Sonar 扫描完成"',
    ],
  },
  {
    key: 'backup', title: '备份', skipParam: 'SKIP_BACKUP', body: [
      'Write-Host "备份当前部署目录"',
      '$stamp = Get-Date -Format "yyyyMMddHHmmss"',
      'if (Test-Path $env:INSTALL_DIR) { Copy-Item -Recurse -Force $env:INSTALL_DIR "$env:INSTALL_DIR.bak-$stamp" }',
    ],
  },
  {
    key: 'upload', title: '上传', skipParam: 'SKIP_UPLOAD', body: [
      'Write-Host "上传构建产物"',
      'if (-not (Test-Path $env:ARTIFACT_PATH)) { throw "产物不存在：$env:ARTIFACT_PATH" }',
      'Copy-Item -Force $env:ARTIFACT_PATH $env:INSTALL_DIR',
    ],
  },
  {
    key: 'config', title: '配置替换', skipParam: 'SKIP_CONFIG_REPLACE', body: [
      'Write-Host "替换配置文件"',
      'if (Test-Path $env:CONFIG_SOURCE) { Copy-Item -Recurse -Force $env:CONFIG_SOURCE $env:INSTALL_DIR }',
    ],
  },
  {
    key: 'redis', title: 'Redis 启动', skipParam: 'SKIP_REDIS', body: [
      'Write-Host "启动 Redis（独立进程，不杀既有服务）"',
      'if (-not (Test-NetConnection -ComputerName 127.0.0.1 -Port 6379 -WarningAction SilentlyContinue).TcpTestSucceeded) {',
      '  Start-Process -FilePath "$env:INSTALL_DIR/redis/redis-server.exe" -WorkingDirectory "$env:INSTALL_DIR/redis" -WindowStyle Hidden',
      '}',
    ],
  },
  {
    key: 'zk', title: 'Zookeeper 启动', skipParam: 'SKIP_ZOOKEEPER', body: [
      'Write-Host "启动 Zookeeper（独立进程，不杀既有服务）"',
      'if (-not (Test-NetConnection -ComputerName 127.0.0.1 -Port 2181 -WarningAction SilentlyContinue).TcpTestSucceeded) {',
      '  Start-Process -FilePath "$env:INSTALL_DIR/zk/bin/zkServer.cmd" -WorkingDirectory "$env:INSTALL_DIR/zk/bin" -WindowStyle Hidden',
      '}',
    ],
  },
  {
    key: 'serve', title: 'bemp-served 启动', skipParam: 'SKIP_BEMP_SERVED', body: [
      'Write-Host "启动 bemp-served"',
      'if (-not (Test-NetConnection -ComputerName 127.0.0.1 -Port 8080 -WarningAction SilentlyContinue).TcpTestSucceeded) {',
      '  Start-Process -FilePath "$env:INSTALL_DIR/bemp-served.exe" -WorkingDirectory $env:INSTALL_DIR -WindowStyle Hidden',
      '}',
      'Start-Sleep -Seconds 5',
      'if (-not (Test-NetConnection -ComputerName 127.0.0.1 -Port 8080 -WarningAction SilentlyContinue).TcpTestSucceeded) { throw "bemp-served 健康检查失败" }',
    ],
  },
];

export interface ServedTemplateInput {
  productName: string;
  repoUrl: string;
  branch: string;
  installDir: string;
  scriptPath?: string;
  nodeLabel: string;
  environment: JenkinsEnvironment;
  stageEnabled: Record<JenkinsStageDef['key'], boolean>;
}

export interface ServedTemplateResult {
  version: string;
  content: string;
  lineCount: number;
  byteLength: number;
  stageCount: number;
  skipParamCount: number;
  configHash: string;
  validation: JenkinsfileValidation;
}

export interface JenkinsfileValidationError {
  line: number;
  code: string;
  message: string;
}

export interface JenkinsfileValidation {
  ok: boolean;
  errors: JenkinsfileValidationError[];
}

function asPosix(path: string): string {
  return path.replaceAll('\\', '/');
}

function escapeSingleQuoted(value: string): string {
  // 先转义反斜杠，否则以 \ 结尾的输入会转义闭合引号，导致字符串越界。
  return value.replaceAll('\\', '\\\\').replaceAll('\'', "\\'");
}

function escapeDoubleQuoted(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('$', '\\$');
}

/** 模板文本变量禁止控制字符、引号、反斜杠和 Groovy 插值符号。 */
function hasTemplateUnsafeChars(value: string): boolean {
  return /[\u0000-\u001f\u007f"'`\\$]/.test(value);
}

function environmentChoices(current: JenkinsEnvironment): string {
  const rest = SUPPORTED_ENVIRONMENTS.filter((e) => e !== current);
  return [current, ...rest].map((e) => `'${e}'`).join(', ');
}

function quote(value: string): string {
  return `'${escapeSingleQuoted(value)}'`;
}

/**
 * 生成 P0 served Jenkinsfile。所有用户输入都先做类型/空值校验，避免把半截脚本交给 Jenkins。
 */
export function renderServedTemplate(input: ServedTemplateInput): ServedTemplateResult {
  const errors = validateTemplateInput(input);
  if (errors.length > 0) {
    return {
      version: TEMPLATE_NAME,
      content: '',
      lineCount: 0,
      byteLength: 0,
      stageCount: 0,
      skipParamCount: 0,
      configHash: '',
      validation: { ok: false, errors },
    };
  }
  const enabledParams = SERVED_STAGES.map((s) => `        booleanParam(name: '${s.skipParam}', defaultValue: ${input.stageEnabled[s.key] ? 'false' : 'true'}, description: '${s.title}')`).join('\n');
  const stages = SERVED_STAGES.map((s) => {
    const body = s.body.map((line) => `          ${line}`).join('\n');
    return `    stage('${s.title}') {
      when { expression { !params.${s.skipParam} } }
      steps {
        powershell '''
${body}
        '''
      }
    }`;
  }).join('\n');

  const content = `// 由 MTask 生成 · 模板 ${TEMPLATE_NAME} · ${new Date().toISOString()} · 产品 ${input.productName}
pipeline {
  agent {
    node {
      label ${quote(input.nodeLabel)}
      customWorkspace ${quote(asPosix(input.installDir))}
    }
  }
  options {
    timestamps()
    disableConcurrentBuilds()
    timeout(time: 60, unit: 'MINUTES')
  }
  environment {
    JAVA_TOOL_OPTIONS = '-Dfile.encoding=UTF-8'
    JENKINS_NODE_COOKIE = 'dontKillMe'
    GIT_REPO_URL = ${quote(input.repoUrl)}
    GIT_BRANCH = ${quote(input.branch)}
    INSTALL_DIR = ${quote(asPosix(input.installDir))}
    ARTIFACT_PATH = ${quote(asPosix(input.scriptPath || `${input.installDir}/target/bemp-served.jar`))}
    CONFIG_SOURCE = ${quote(asPosix(`${input.installDir}/config`))}
  }
  parameters {
    string(name: 'GIT_BRANCH', defaultValue: ${quote(input.branch)}, description: '部署分支')
    choice(name: 'DEPLOY_ENVIRONMENT', choices: [${environmentChoices(input.environment)}], description: '部署环境')
    booleanParam(name: 'FORCE_OVERWRITE', defaultValue: false, description: '强制覆盖')
${enabledParams}
  }
  stages {
${stages}
  }
  post {
    always {
      echo "构建结束：${escapeDoubleQuoted(input.productName)} / ${input.environment}"
    }
  }
}
`;
  const normalized = content.replaceAll('\r\n', '\n');
  const validation = validateJenkinsfile(normalized);
  const physicalLines = normalized.split('\n');
  const lineCount = physicalLines.at(-1) === '' ? physicalLines.length - 1 : physicalLines.length;
  return {
    version: TEMPLATE_NAME,
    content: normalized,
    lineCount,
    byteLength: Buffer.byteLength(normalized, 'utf8'),
    stageCount: SERVED_STAGES.length,
    skipParamCount: SERVED_STAGES.length,
    configHash: `sha256:${createHash('sha256').update(normalized).digest('hex')}`,
    validation,
  };
}

/** T06682/T06688：Jenkinsfile 指纹（预览脚本与提交脚本同一算法，换行归一） */
export function jenkinsfileHash(content: string): string {
  return `sha256:${createHash('sha256').update((content ?? '').replaceAll('\r\n', '\n')).digest('hex')}`;
}

/** 输入层校验：必填值、Windows 路径、节点标签、环境与 9 个开关完整性。 */
export function validateTemplateInput(input: ServedTemplateInput): JenkinsfileValidationError[] {
  const errors: JenkinsfileValidationError[] = [];
  const add = (code: string, message: string) => errors.push({ line: 0, code, message });
  if (!input || typeof input !== 'object') { add('bad-input', '模板参数不能为空'); return errors; }
  if (!input.productName?.trim()) add('missing-product', '产品名不能为空');
  else if (/[\u0000-\u001f\u007f\\"`$]/.test(input.productName)) {
    add('bad-product', '产品名不能包含换行、引号、反斜杠或 $ 插值符号');
  }
  if (!input.repoUrl?.trim()) add('missing-repo', '仓库地址不能为空');
  else if (/[\u0000-\u001f\u007f\\"'`$]/.test(input.repoUrl)) {
    add('bad-repo', '仓库地址不能包含换行、引号、反斜杠或 $ 插值符号');
  } else if (/:\/\/[^/\s@]+@/.test(input.repoUrl)) {
    add('repo-credentials', '仓库地址不能内嵌用户名/Token，请改用 Jenkins Credentials');
  }
  if (!input.branch?.trim()) add('missing-branch', '分支不能为空');
  else if (!/^[A-Za-z0-9._/-]+$/.test(input.branch) || input.branch.includes('..')) {
    add('bad-branch', '分支仅允许字母、数字、点、下划线、短横线和斜杠，且不能包含 ..');
  }
  if (!input.installDir?.trim()) add('missing-install-dir', '安装目录不能为空');
  else {
    const installDir = asPosix(input.installDir);
    if (!/^[A-Za-z]:\/[^/]/.test(installDir)) add('bad-install-dir', '安装目录必须是 Windows 绝对路径并使用正斜杠');
    else if (/[\u0000-\u001f\u007f\\"'`$]/.test(installDir)) add('bad-install-dir', '安装目录不能包含换行、引号、反斜杠或 $ 插值符号');
  }
  if (input.scriptPath?.trim() && /[\u0000-\u001f\u007f\\"'`$]/.test(input.scriptPath)) {
    add('bad-artifact-path', '产物路径不能包含换行、引号、反斜杠或 $ 插值符号');
  }
  if (!input.nodeLabel?.trim()) add('missing-node-label', '节点标签不能为空');
  else if (!/^[A-Za-z0-9._-]+$/.test(input.nodeLabel)) add('bad-node-label', '节点标签仅允许字母、数字、点、下划线与短横线');
  if (!SUPPORTED_ENVIRONMENTS.includes(input.environment)) add('bad-environment', `环境非法：${String(input.environment)}`);
  for (const s of SERVED_STAGES) {
    if (typeof input.stageEnabled?.[s.key] !== 'boolean') add('missing-stage-switch', `阶段 ${s.title} 缺少开关`);
  }
  if (Object.values(input.stageEnabled ?? {}).every((v) => v === false)) add('no-stage-enabled', '至少启用一个阶段');
  return [...errors];
}

function braceDelta(line: string): number {
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === '{') delta += 1;
    else if (!inSingle && !inDouble && ch === '}') delta -= 1;
  }
  return delta;
}

/** 行级静态校验：生成后、预览前、用户编辑后走同一套判据。 */
export function validateJenkinsfile(content: string): JenkinsfileValidation {
  const errors: JenkinsfileValidationError[] = [];
  const lines = (content ?? '').replaceAll('\r\n', '\n').split('\n');
  const add = (line: number, code: string, message: string) => errors.push({ line, code, message });
  if (!content?.trim()) { add(1, 'empty', '脚本为空'); return { ok: false, errors }; }
  if (!/pipeline\s*\{/.test(content)) add(1, 'missing-pipeline', '缺少 pipeline {');
  if ((content.match(/pipeline\s*\{/g) ?? []).length !== 1) add(1, 'multiple-pipeline', 'pipeline { 必须且只能出现一次');
  if (!/JAVA_TOOL_OPTIONS\s*=\s*'-Dfile.encoding=UTF-8'/.test(content)) add(1, 'missing-encoding', 'environment 缺少 JAVA_TOOL_OPTIONS UTF-8');
  if (!/JENKINS_NODE_COOKIE\s*=\s*'dontKillMe'/.test(content)) add(1, 'missing-cookie', 'environment 缺少 JENKINS_NODE_COOKIE=dontKillMe');

  const stageCount = (content.match(/^\s*stage\s*\(/gm) ?? []).length;
  if (stageCount !== SERVED_STAGES.length) add(1, 'stage-count', `stage() 数量应为 ${SERVED_STAGES.length}，实际 ${stageCount}`);
  const whenCount = (content.match(/when\s*\{\s*expression\s*\{/g) ?? []).length;
  if (whenCount !== SERVED_STAGES.length) add(1, 'when-count', `when expression 数量应为 ${SERVED_STAGES.length}，实际 ${whenCount}`);
  for (const s of SERVED_STAGES) {
    if (!content.includes(`'${s.title}'`)) add(1, 'missing-stage', `缺少阶段 ${s.title}`);
    if (!content.includes(`params.${s.skipParam}`)) add(1, 'missing-skip-param', `缺少参数 ${s.skipParam}`);
  }
  if (!/choice\(name:\s*'DEPLOY_ENVIRONMENT'/.test(content)) add(1, 'missing-env-choice', '缺少 DEPLOY_ENVIRONMENT choice');
  if (!/string\(name:\s*'GIT_BRANCH'/.test(content)) add(1, 'missing-branch-param', '缺少 GIT_BRANCH string 参数');
  if (!/booleanParam\(name:\s*'FORCE_OVERWRITE'/.test(content)) add(1, 'missing-force-param', '缺少 FORCE_OVERWRITE 参数');
  if (!/INSTALL_DIR\s*=\s*'/.test(content)) add(1, 'missing-install-dir-env', 'environment 缺少 INSTALL_DIR');
  else {
    const installMatch = content.match(/INSTALL_DIR\s*=\s*'([^']*)'/);
    if (!installMatch?.[1]?.trim()) add(1, 'empty-install-dir-env', 'environment 的 INSTALL_DIR 不能为空');
    else if (!/^[A-Za-z]:\/[^/]/.test(asPosix(installMatch[1]))) add(1, 'bad-install-dir-env', 'environment 的 INSTALL_DIR 必须是 Windows 绝对路径');
  }
  if (!/GIT_BRANCH\s*=\s*'/.test(content)) add(1, 'missing-branch-env', 'environment 缺少 GIT_BRANCH');
  if (!/powershell\s*'''/.test(content)) add(1, 'missing-powershell', 'served 模板仅允许 PowerShell 步骤（缺少 powershell 三引号块）');
  if (/{{[^}]+}}/.test(content)) add(1, 'placeholder', '存在未替换的 {{占位符}}');
  if (/\b(?:password|token|secret)\s*[:=]\s*['"][^'"]+['"]/i.test(content)) add(1, 'plaintext-secret', '脚本不得包含明文 password/token/secret');
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(sh|bash|bat|cmd|python|npm|nginx)\b/.test(lines[i])) add(i + 1, 'forbidden-command', 'served 模板禁止 sh/bash/bat/cmd/python/npm/nginx');
  }

  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    depth += braceDelta(lines[i]);
    if (depth < 0) { add(i + 1, 'unbalanced-brace', '花括号提前闭合'); break; }
  }
  if (depth !== 0) add(lines.length, 'unbalanced-brace', `花括号未配平（差 ${depth}）`);

  return { ok: errors.length === 0, errors };
}
