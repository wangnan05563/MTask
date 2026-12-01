# T06846 代码签名记录（2026-12-02，自签名技术闭环）

## 1. 结论

本轮以**自签名代码签名证书**完成「签名 → 校验 → 哈希留存」技术闭环：
安装包与主程序 exe 均通过 `signtool verify /pa`（Successfully verified）。

> 限制（必须保留）：该证书不是 CA 签发证书，未做 SmartScreen 信誉积累；他人机器默认仍会拦截。
> 正式分发前需替换为采购的代码签名证书（PFX + 口令），签名方式不变。

## 2. 产物与哈希

| 项 | 值 |
|---|---|
| 版本 | `0.1.1201.295` |
| 安装包 | `F:\tmp\t06846-dist\MTask Setup 0.1.1201.295.exe`（116,325,136 B） |
| 安装包 SHA256 | `1EDF3D5C72D09BD879EBCC38A7A2D9B5D1C6583B59B35055D0142165310E84C6` |
| app.asar | `F:\tmp\t06846-dist\win-unpacked\resources\app.asar` |
| app.asar SHA256 | `C250964E6BF401E5165693A71492D898E1BEDB219FB828D34DCBC898929CDD4B` |
| 签名证书 | `CN=MTask Self-Signed Dev, O=MTask, C=CN` |
| 证书指纹 | `2336B9CF6498464F230C821BEE568778142B9D4D` |
| 证书有效期 | 2026-12-02 ~ 2028-12-02（RSA 2048 / SHA256） |
| 时间戳 | DigiCert SHA256 RSA4096 Timestamp Responder（签名时已打时间戳） |

## 3. 验证证据

- `Get-AuthenticodeSignature`：
  - 安装包 → `Status=Valid`，`Message=签名已通过验证`
  - `win-unpacked\MTask.exe` → `Status=Valid`
- `signtool verify /pa /v`：
  - 安装包 → `Successfully verified`
  - `MTask.exe` → `Successfully verified`
  - 完整输出见 `docs/evidence/t06846-sign-verify.txt`
- 签名覆盖对象（electron-builder 日志）：`MTask.exe`、`resources\elevate.exe`、`__uninstaller-nsis-mtask.exe`、安装包本体。
- 打包前置：HEAD 自洽性预检 9/9 PASS（HEAD `8bbb843`）；ABI 切换 dev→electron 并在打包后按 sha256 还原。

## 4. 复现方式

```powershell
# 1) 生成自签名证书（仅测试；正式证书替换此处）
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=MTask Self-Signed Dev, O=MTask, C=CN' `
  -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(2)
$pwd = ConvertTo-SecureString -String '<口令>' -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath <pfx路径> -Password $pwd

# 2) 打包并签名（electron-builder 25 + 缓存内 signtool）
$env:CSC_LINK = '<pfx路径>'; $env:CSC_KEY_PASSWORD = '<口令>'
npm run dist -- --config.directories.output=F:/tmp/t06846-dist

# 3) 校验
signtool verify /pa /v '<安装包>'
Get-AuthenticodeSignature '<安装包>'
```

## 5. 未做与原因

- **未执行安装/卸载实机闭环**：本机 `F:\Program Files\MTask` 已有生产安装，测试包安装会覆盖生产数据与注册表。
  建议在干净虚拟机或测试机执行；安装器与主程序签名已通过校验。
- 未将签名配置写入 `package.json`：使用 `CSC_LINK`/`CSC_KEY_PASSWORD` 环境变量，避免私钥路径入库；
  正式证书接入时同样以环境变量或 CI Secret 注入。
- 已删除 `%TEMP%\t06846-sign\mtask-selfsigned.pfx` 与口令文件，避免私钥长期留存；证书本身仍在
  `Cert:\CurrentUser\My`，可按上述命令重新导出。
