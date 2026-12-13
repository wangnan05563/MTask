/**
 * T06846：Windows 构建产物签名校验。
 *
 * 背景：electron-builder 在未注入 CSC_LINK/CSC_KEY_PASSWORD 时会静默跳过签名，
 * 之前的打包日志只能看到“没报错”，无法区分“已签名”和“根本没签”。
 * 本模块在打包成功后用 Windows 自带的 Get-AuthenticodeSignature 核实：
 * - 默认只告警，避免没有证书的本地开发包被硬拦；
 * - 设置 MTASK_REQUIRE_SIGNED_BUILD=1 后，任一目标不是 Valid 即视为构建失败；
 * - 正式证书接入后，发布流水线只需打开这个开关，不再依赖人工目检。
 *
 * 只做校验，不接触私钥、不导出证书、不修改安装包。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** 在输出目录中找本次版本对应的安装包；找不到返回 null（不回退旧版本，避免门禁误放行）。 */
export function findInstaller(outDir, version) {
  const exact = path.join(outDir, `MTask Setup ${version}.exe`);
  return fs.existsSync(exact) ? exact : null;
}

function readSignature(file) {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:MTASK_SIG_TARGET',
    '$cert = $s.SignerCertificate',
    '$subject = ""',
    '$thumbprint = ""',
    'if ($cert) { $subject = [string]$cert.Subject; $thumbprint = [string]$cert.Thumbprint }',
    '[pscustomobject]@{ Status = [string]$s.Status; StatusMessage = [string]$s.StatusMessage; Subject = $subject; Thumbprint = $thumbprint } | ConvertTo-Json -Compress',
  ].join('; ');
  const env = { ...process.env, MTASK_SIG_TARGET: file };
  // 从 pwsh 启动 powershell.exe 时 PSModulePath 指向 PowerShell 7 模块，5.1 会因
  // 类型数据冲突无法加载 Microsoft.PowerShell.Security；清掉后让 5.1 使用自身默认路径。
  delete env.PSModulePath;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env,
    encoding: 'utf8',
    windowsHide: true,
    // 证书链/吊销列表查询偶尔会卡住；超时后按校验失败处理，不能让构建永久挂起
    timeout: 60_000,
  });
  if (r.error) {
    return { ok: false, status: 'CheckFailed', statusMessage: String(r.error.message ?? r.error), subject: '', thumbprint: '' };
  }
  if (r.status !== 0) {
    return { ok: false, status: 'CheckFailed', statusMessage: (r.stderr || r.stdout || '').trim(), subject: '', thumbprint: '' };
  }
  try {
    const parsed = JSON.parse(r.stdout.trim());
    return {
      ok: String(parsed.Status) === 'Valid',
      status: String(parsed.Status ?? 'Unknown'),
      statusMessage: String(parsed.StatusMessage ?? ''),
      subject: String(parsed.Subject ?? ''),
      thumbprint: String(parsed.Thumbprint ?? ''),
    };
  } catch (e) {
    return { ok: false, status: 'ParseFailed', statusMessage: e instanceof Error ? e.message : String(e), subject: '', thumbprint: '' };
  }
}

/** 常见布尔环境变量写法统一识别；除 1 外也接受 true/yes/on（大小写不敏感）。 */
function requiredFlag(value = process.env.MTASK_REQUIRE_SIGNED_BUILD) {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

/**
 * 校验一个文件；required=true 时返回 ok=false 由调用方终止构建。
 * @param {string} file
 * @param {{ required?: boolean, log?: (msg: string) => void }} [options]
 */
export function verifyWindowsSignature(file, options = {}) {
  const required = options.required ?? requiredFlag();
  const log = options.log ?? console.log;
  if (!fs.existsSync(file)) {
    const result = { ok: false, required, file, status: 'Missing', statusMessage: '文件不存在', subject: '', thumbprint: '' };
    if (required) console.error(`[sign][ERROR] 缺少待校验产物：${file}`);
    else console.warn(`[sign][WARN] 待校验产物不存在：${file}`);
    return result;
  }
  const sig = readSignature(file);
  const result = { ...sig, required, file };
  if (sig.ok) {
    log(`[sign] OK ${path.basename(file)}  status=${sig.status}  signer=${sig.subject || '(未知)'}  thumbprint=${sig.thumbprint || '(无)'}`);
  } else if (required) {
    console.error(`[sign][ERROR] ${path.basename(file)} 未通过签名校验：status=${sig.status} message=${sig.statusMessage || '(无)'}`);
  } else {
    console.warn(`[sign][WARN] ${path.basename(file)} 未签名或校验不通过：status=${sig.status} message=${sig.statusMessage || '(无)'}`);
    console.warn('[sign][WARN] 本地开发可继续；正式发布请设置 MTASK_REQUIRE_SIGNED_BUILD=1 并提供 CSC_LINK/CSC_KEY_PASSWORD。');
  }
  return result;
}

/**
 * 校验安装包与 win-unpacked/MTask.exe（存在时）。
 * @param {{ outDir: string, version: string, required?: boolean, log?: (msg: string) => void }} input
 */
export function verifyBuildSignatures(input) {
  const required = input.required ?? requiredFlag();
  const log = input.log ?? console.log;
  const installer = findInstaller(input.outDir, input.version);
  const targets = [];
  if (installer) targets.push(installer);
  else if (required) console.error(`[sign][ERROR] 未在 ${input.outDir} 找到 MTask Setup ${input.version}.exe`);
  else console.warn(`[sign][WARN] 未在 ${input.outDir} 找到 MTask Setup ${input.version}.exe`);
  const appExe = path.join(input.outDir, 'win-unpacked', 'MTask.exe');
  const hasAppExe = fs.existsSync(appExe);
  if (hasAppExe) targets.push(appExe);
  else if (required) console.error(`[sign][ERROR] 未找到 ${appExe}，签名门禁要求安装包与主程序同时存在`);
  else console.warn(`[sign][WARN] 未找到 ${appExe}，只校验安装包`);
  const results = targets.map((file) => verifyWindowsSignature(file, { required, log }));
  // 门禁模式必须同时拿到本次安装包和主程序，否则缺一个也可能误放行。
  const ok = Boolean(installer) && hasAppExe && results.length > 0 && results.every((r) => r.ok);
  return { ok, required, installer, results };
}
