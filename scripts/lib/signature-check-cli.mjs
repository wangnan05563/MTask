/**
 * T06846：构建入口的签名校验 CLI。
 *
 * 用法：
 *   node scripts/lib/signature-check-cli.mjs --out-dir <release目录> --version <版本>
 *
 * 退出码：
 *   - 0：校验通过，或未开启强制签名（只告警）；
 *   - 1：开启 MTASK_REQUIRE_SIGNED_BUILD=1 且任一目标不是 Valid，或找不到安装包。
 */
import process from 'node:process';
import { verifyBuildSignatures } from './signature-check.mjs';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const outDir = arg('--out-dir');
const version = arg('--version');
if (!outDir || !version) {
  console.error('[sign][ERROR] 用法：node scripts/lib/signature-check-cli.mjs --out-dir <dir> --version <version>');
  process.exit(2);
}

const result = verifyBuildSignatures({ outDir, version });
if (!result.ok && result.required) process.exit(1);
