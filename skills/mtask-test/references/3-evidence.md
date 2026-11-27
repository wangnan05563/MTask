# 3. 证据（截图/录屏/日志）

## 命名

`<runId>/step-<seq>-<kind>-<yyyyMMddHHmmss>.<ext>`；同一步多张用 `-01`、`-02` 后缀。

## 大小与类型

- 单文件 ≤ **50MB**；超限 422 `TEST_422_EVIDENCE_SIZE`。
- 允许 image/video/log/text/html/json；MIME 以实际文件为准，扩展名只作提示。
- 截图必须可复现：保留视口尺寸、URL、时间戳；录屏附首帧截图。

## 路径

- `path` 只允许工作空间或 `MTask_DATA_DIR` 内相对路径；`url` 只允许 http/https。
- 绝对路径、`..` 越界、`file://` 一律 422。
- 读取走 `GET /test/evidence/:id/file`，按 token scope 鉴权。

## 脱敏

- 截图中出现账号、手机号、地址、Token 时先打码再上传。
- 日志删除 `Authorization`、`Cookie`、`X-Access-Token`、密码字段。
- 证据描述不得粘贴明文密钥；需要引用时写 `[REDACTED]`。
