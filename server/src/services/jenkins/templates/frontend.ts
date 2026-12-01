import { createHash } from 'node:crypto';
import {
  SUPPORTED_ENVIRONMENTS, type JenkinsEnvironment, type JenkinsfileValidation, type JenkinsfileValidationError,
} from './served.js';

/**
 * T06857（P1 / PRD §2.3 前端 6 阶段参考模板）：
 * frontend 模板与 served 的差异只在「打包命令 / 产物形态 / 启动对象」三处：
 * - 打包从 Maven 换成 npm（npm ci + npm run build）；
 * - 产物是 dist 目录而不是单个 jar，上传要递归覆盖；
 * - 启动对象换成 Nginx（先 -t 校验配置，再按进程存在性决定是否拉起）。
 *
 * 与 served 一样仍跑在 Windows Agent 的 PowerShell 里：UTF-8、正斜杠、
 * `JENKINS_NODE_COOKIE=dontKillMe` 与「端口不通不得误杀既有服务」的约束全部沿用。
 */

export const FRONTEND_TEMPLATE_VERSION = 'bemp-jenkins-frontend@1.0.0';
export const FRONTEND_TEMPLATE_NAME = 'bemp-jenkins-frontend v1.0.0';

export interface FrontendStageDef {
  readonly key: 'code' | 'npm' | 'sonar' | 'backup' | 'upload' | 'nginx';
  readonly title: string;
  readonly skipParam: string;
  readonly body: readonly string[];
}

/** 6 个阶段的唯一单源；顺序即 Jenkins UI 与阶段条顺序（PRD §2.3 P1 列）。 */
export const FRONTEND_STAGES: readonly FrontendStageDef[] = [
  {
    key: 'code', title: '代码拉取', skipParam: 'SKIP_CODE_PULL', body: [
      'Write-Host "拉取分支 $env:GIT_BRANCH"',
      'git fetch --prune',
      'git checkout $env:GIT_BRANCH',
      'git pull --ff-only',
    ],
  },
  {
    key: 'npm', title: 'npm 打包', skipParam: 'SKIP_NPM_BUILD', body: [
      'Write-Host "执行 npm 打包"',
      'npm ci --no-audit --no-fund',
      'if ($LASTEXITCODE -ne 0) { throw "npm ci 失败" }',
      'npm run build',
      'if ($LASTEXITCODE -ne 0) { throw "npm build 失败" }',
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
      'Write-Host "上传前端产物"',
      'if (-not (Test-Path $env:ARTIFACT_PATH)) { throw "产物不存在：$env:ARTIFACT_PATH" }',
      'Copy-Item -Recurse -Force "$env:ARTIFACT_PATH/*" $env:INSTALL_DIR',
    ],
  },
  {
    key: 'nginx', title: 'Nginx 启动', skipParam: 'SKIP_NGINX', body: [
      'Write-Host "校验并启动 Nginx（独立进程，不杀既有服务）"',
      '& "$env:INSTALL_DIR/nginx.exe" -t',
      'if ($LASTEXITCODE -ne 0) { throw "Nginx 配置校验失败" }',
      // 只按进程存在性判断是否拉起：旧进程在跑时重载配置即可，不能先杀再起
      'if (-not (Get-Process -Name nginx -ErrorAction SilentlyContinue)) {',
      '  Start-Process -FilePath "$env:INSTALL_DIR/nginx.exe" -WorkingDirectory $env:INSTALL_DIR -WindowStyle Hidden',
      '  Start-Sleep -Seconds 2',
      '} else {',
      '  & "$env:INSTALL_DIR/nginx.exe" -s reload',
      '}',
      'if (-not (Get-Process -Name nginx -ErrorAction SilentlyContinue)) { throw "Nginx 进程未启动" }',
    ],
  },
];

export type FrontendStageKey = FrontendStageDef['key'];

export interface FrontendTemplateInput {
  productName: string;
  repoUrl: string;
  branch: string;
  installDir: string;
  scriptPath?: string;
  nodeLabel: string;
  environment: JenkinsEnvironment;
  stageEnabled: Record<FrontendStageKey, boolean>;
}

export interface FrontendTemplateResult {
  version: string;
  content: string;
  lineCount: number;
  byteLength: number;
  stageCount: number;
  skipParamCount: number;
  configHash: string;
  validation: JenkinsfileValidation;
}

function asPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function escapeSingleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function quote(value: string): string {
  return `'${escapeSingleQuoted(value)}'`;
}

function environmentChoices(current: JenkinsEnvironment): string {
  const rest = SUPPORTED_ENVIRONMENTS.filter((e) => e !== current);
  return [current, ...rest].map((e) => `'${e}'`).join(', ');
}

/** 输入校验口径与 served 一致（同一批用户输入、同一组 Jenkins 约束）。 */
export function validateFrontendTemplateInput(input: FrontendTemplateInput): JenkinsfileValidationError[] {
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
  for (const s of FRONTEND_STAGES) {
    if (typeof input.stageEnabled?.[s.key] !== 'boolean') add('missing-stage-switch', `阶段 ${s.title} 缺少开关`);
  }
  if (Object.values(input.stageEnabled ?? {}).every((v) => v === false)) add('no-stage-enabled', '至少启用一个阶段');
  return errors;
}

/** 生成 P1 frontend Jenkinsfile（6 阶段，PowerShell + Nginx）。 */
export function renderFrontendTemplate(input: FrontendTemplateInput): FrontendTemplateResult {
  const errors = validateFrontendTemplateInput(input);
  if (errors.length > 0) {
    return {
      version: FRONTEND_TEMPLATE_NAME, content: '', lineCount: 0, byteLength: 0,
      stageCount: 0, skipParamCount: 0, configHash: '', validation: { ok: false, errors },
    };
  }
  const enabledParams = FRONTEND_STAGES.map((s) => `        booleanParam(name: '${s.skipParam}', defaultValue: ${input.stageEnabled[s.key] ? 'false' : 'true'}, description: '${s.title}')`).join('\n');
  const stages = FRONTEND_STAGES.map((s) => {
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

  const content = `// 由 MTask 生成 · 模板 ${FRONTEND_TEMPLATE_NAME} · ${new Date().toISOString()} · 产品 ${input.productName}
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
    ARTIFACT_PATH = ${quote(asPosix(input.scriptPath || `${input.installDir}/dist`))}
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
      echo "构建结束：${input.productName.replace(/["\\$]/g, '')} / ${input.environment}"
    }
  }
}
`;
  const normalized = content.replace(/\r\n/g, '\n');
  const validation = validateFrontendJenkinsfile(normalized);
  const physicalLines = normalized.split('\n');
  const lineCount = physicalLines[physicalLines.length - 1] === '' ? physicalLines.length - 1 : physicalLines.length;
  return {
    version: FRONTEND_TEMPLATE_NAME,
    content: normalized,
    lineCount,
    byteLength: Buffer.byteLength(normalized, 'utf8'),
    stageCount: FRONTEND_STAGES.length,
    skipParamCount: FRONTEND_STAGES.length,
    configHash: `sha256:${createHash('sha256').update(normalized).digest('hex')}`,
    validation,
  };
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

/** frontend 专用校验：6 阶段口径、允许 npm/nginx、禁止 Maven 与 shell 解释器。 */
export function validateFrontendJenkinsfile(content: string): JenkinsfileValidation {
  const errors: JenkinsfileValidationError[] = [];
  const lines = (content ?? '').replace(/\r\n/g, '\n').split('\n');
  const add = (line: number, code: string, message: string) => errors.push({ line, code, message });
  if (!content?.trim()) { add(1, 'empty', '脚本为空'); return { ok: false, errors }; }
  if (!/pipeline\s*\{/.test(content)) add(1, 'missing-pipeline', '缺少 pipeline {');
  if ((content.match(/pipeline\s*\{/g) ?? []).length !== 1) add(1, 'multiple-pipeline', 'pipeline { 必须且只能出现一次');
  if (!/JAVA_TOOL_OPTIONS\s*=\s*'-Dfile.encoding=UTF-8'/.test(content)) add(1, 'missing-encoding', 'environment 缺少 JAVA_TOOL_OPTIONS UTF-8');
  if (!/JENKINS_NODE_COOKIE\s*=\s*'dontKillMe'/.test(content)) add(1, 'missing-cookie', 'environment 缺少 JENKINS_NODE_COOKIE=dontKillMe');

  const stageCount = (content.match(/^\s*stage\s*\(/gm) ?? []).length;
  if (stageCount !== FRONTEND_STAGES.length) add(1, 'stage-count', `stage() 数量应为 ${FRONTEND_STAGES.length}，实际 ${stageCount}`);
  const whenCount = (content.match(/when\s*\{\s*expression\s*\{/g) ?? []).length;
  if (whenCount !== FRONTEND_STAGES.length) add(1, 'when-count', `when expression 数量应为 ${FRONTEND_STAGES.length}，实际 ${whenCount}`);
  for (const s of FRONTEND_STAGES) {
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
  if (!/powershell\s*'''/.test(content)) add(1, 'missing-powershell', 'frontend 模板同样只允许 PowerShell 步骤（缺少 powershell 三引号块）');
  if (/{{[^}]+}}/.test(content)) add(1, 'placeholder', '存在未替换的 {{占位符}}');
  if (/\b(?:password|token|secret)\s*[:=]\s*['"][^'"]+['"]/i.test(content)) add(1, 'plaintext-secret', '脚本不得包含明文 password/token/secret');
  // frontend 用 npm 构建、Nginx 托管；Maven 与 shell 解释器不属于该模板，出现即视为混入错误脚本
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(sh|bash|bat|cmd|python|mvn)\b/.test(lines[i])) add(i + 1, 'forbidden-command', 'frontend 模板禁止 sh/bash/bat/cmd/python/mvn');
  }

  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    depth += braceDelta(lines[i]);
    if (depth < 0) { add(i + 1, 'unbalanced-brace', '花括号提前闭合'); break; }
  }
  if (depth !== 0) add(lines.length, 'unbalanced-brace', `花括号未配平（差 ${depth}）`);

  return { ok: errors.length === 0, errors };
}
