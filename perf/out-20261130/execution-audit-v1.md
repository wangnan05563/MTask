# 执行覆盖审计

- 正式轮次：26；原始样本：1,067,402。
- 配置调用条目：643（343 sampler + 300 probe）；唯一名称：630（330 sampler + 300 probe）。
- 343/343 sampler 条目与 300/300 probe 条目均有执行记录；sampler/probe 无重名。
- 路由配置覆盖 614/614；该审计证明“被调用过”，不证明所有业务语义成功。

| 场景 | 配置条目 | 唯一名称 | 已执行唯一名称 | 样本数 | 缺失 |
|---|---:|---:|---:|---:|---:|
| reads | 40 | 40 | 40 | 216111 | 0 |
| writes | 38 | 38 | 38 | 92385 | 0 |
| heavy | 9 | 9 | 9 | 5930 | 0 |
| mixed | 12 | 12 | 12 | 642585 | 0 |
| extended_reads | 179 | 179 | 179 | 69099 | 0 |
| extended_writes | 65 | 65 | 65 | 41292 | 0 |

## 明确排除的无效轮次

- `writes-mid-confirm-v1`：宿主扰动，1 reset，host sidecar 最大 gap 24.9s。
- `reads-stress-high-confirm-v1`：宿主扰动，43 resets，host sidecar 最大 gap 31.95s。
- `extended-reads-gzip-stress-v1`：异常终止、JTL 截断，无 summary。
- `electron-stability-gzip-v1`：SUT/host 同时断档约 3144s，无完整 1200s 负载窗口。
