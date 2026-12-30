import { getDb } from './connection';
import { ensureAgentRunSchema } from './agentRunSchema';
import { ensureAgentRunRiskSchema } from './agentRunRiskSchema'; // T06299（REQ-007 / PRD §B7）：风险策略、审批与不可篡改审计
import { ensureInboxSchema } from './inboxSchema';
import { ensureSavedViewSchema } from './savedViewSchema'; // T06303（REQ-009 / PRD §B1）：保存视图配置表
import { ensureImportKeySchema } from './importKeySchema'; // T06304（REQ-010 / PRD §B2）：导入来源+外部 ID 去重键
import { ensureTemplateSchema } from './templateSchema'; // T06305（REQ-010 / PRD §B2）：任务/项目模板与实例化记录
import { ensureModelRoutingSchema } from './modelRoutingSchema'; // T06311（REQ-038 / PRD §B9）：模型路由画像、预算与决策审计
import { ensureMergeSchema } from './mergeSchema'; // T01115：任务/需求/提示词 AI 合并标记与审计表
import { ensureTestSchema } from './testSchema'; // T06470（十一期 M1.1）：测试菜单模块增量表（地图/草稿/运行/报告）
import { ensurePerfSchema } from './perfSchema'; // T06629（十一期 JMeter 性能卡）：perf_runs / perf_run_stages / perf_endpoints 三表
import { ensureJenkinsSchema } from './jenkinsSchema'; // T06676（十一期 Jenkins CI/CD）：配置/Job/构建/产物/审计增量表

/** 首次启动建表。DDL 与 docs/技术设计.md 第 3 节保持一致。 */
export function initSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT DEFAULT '',
      sort_weight INTEGER DEFAULT 0,
      -- T03209（PM-101）：项目级 WIP 软上限，仅统计未完成 todo 卡片；1~50，超限只做橙色提示
      wip_limit   INTEGER NOT NULL DEFAULT 10,
      project_type TEXT NOT NULL DEFAULT 'standard',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id          TEXT PRIMARY KEY,
      task_no     TEXT UNIQUE,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      description TEXT DEFAULT '',
      priority    TEXT NOT NULL DEFAULT 'normal',
      status      TEXT NOT NULL DEFAULT 'todo',
      verified    INTEGER NOT NULL DEFAULT 0,
      archived    INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      ai_summary  TEXT,
      pinned      INTEGER NOT NULL DEFAULT 0,
      category_id TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      -- T06302（REQ-009）：日历视图的到期日（YYYY-MM-DD 纯日期）；NULL=未排期，存量任务零迁移成本
      due_date    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_archived ON tasks(archived);
    -- 复合索引：贴合列表查询的实际 WHERE/ORDER 组合（按项目列归档 / 全库按归档+时间排序），
    -- 覆盖原单列索引，减少大数据量下的回表与文件排序
    CREATE INDEX IF NOT EXISTS idx_tasks_project_archived ON tasks(project_id, archived);
    CREATE INDEX IF NOT EXISTS idx_tasks_archived_created ON tasks(archived, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_archived_pinned_created ON tasks(archived, pinned, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_project_archived_pinned_created ON tasks(project_id, archived, pinned, created_at);
    -- 分类维度：按分类筛选任务列表、删除分类时把所属任务 category_id 置空（UPDATE ... WHERE category_id=?）
    -- 原先无索引 → 全表扫描；实测「删除任务分类」单发 331ms，加索引后应降至 <10ms
    CREATE INDEX IF NOT EXISTS idx_tasks_category ON tasks(category_id);

    -- 任务分类：供任务归类使用；删除分类时由服务层把所属任务 category_id 置空（任务保留、回到未分类）
    CREATE TABLE IF NOT EXISTS task_categories (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      sort_weight INTEGER DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    -- 任务截图/图片附件（粘贴截图以 BLOB 落库，保持 SQLite 单文件可移植）
    CREATE TABLE IF NOT EXISTS task_images (
      id         TEXT PRIMARY KEY,
      task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      mime_type  TEXT NOT NULL DEFAULT 'image/png',
      data       BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_images_task ON task_images(task_id);

    CREATE TABLE IF NOT EXISTS ai_tools (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      type        TEXT NOT NULL,
      purpose     TEXT NOT NULL DEFAULT 'develop',
      endpoint    TEXT NOT NULL,
      api_key_enc TEXT,
      model       TEXT,
      model_notes TEXT DEFAULT '',
      temperature REAL DEFAULT 0.2,
      max_tokens  INTEGER DEFAULT 4096,
      timeout_ms  INTEGER DEFAULT 60000,
      enabled     INTEGER NOT NULL DEFAULT 1,
      is_default_organize INTEGER NOT NULL DEFAULT 0,
      is_default_develop  INTEGER NOT NULL DEFAULT 0,
      remark      TEXT DEFAULT '',
      console_url TEXT DEFAULT '',
      provider_type TEXT DEFAULT '',
      cli_json    TEXT NOT NULL DEFAULT '',
      pinned      INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS queues (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      date       TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS queue_jobs (
      id               TEXT PRIMARY KEY,
      queue_id         TEXT NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
      task_id          TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      tool_id          TEXT NOT NULL REFERENCES ai_tools(id) ON DELETE CASCADE,
      order_index      INTEGER NOT NULL DEFAULT 0,
      status           TEXT NOT NULL DEFAULT 'queued',
      request_payload  TEXT,
      response_payload TEXT,
      error            TEXT,
      sent_at          TEXT,
      finished_at      TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_queue ON queue_jobs(queue_id);
    -- 复合索引：重试/查询按 队列+状态 过滤，覆盖单列 idx_jobs_queue
    CREATE INDEX IF NOT EXISTS idx_jobs_queue_status ON queue_jobs(queue_id, status);

    -- 提示词仓库：分类 + 提示词条目（提示词管理功能）
    CREATE TABLE IF NOT EXISTS prompt_categories (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT DEFAULT '',
      sort_weight INTEGER DEFAULT 0,
      builtin     INTEGER NOT NULL DEFAULT 0,
      -- T09299：分组置顶（0/1）——置顶分组在「当前分组」下拉中排到最前
      pinned      INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prompts (
      id          TEXT PRIMARY KEY,
      category_id TEXT NOT NULL REFERENCES prompt_categories(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      content     TEXT NOT NULL DEFAULT '',
      pinned      INTEGER NOT NULL DEFAULT 0,
      -- T03165（PRD AI-104 / D-06）：模板使用次数，成功发起幂累加；计数逻辑与排序属 AI-104 主体（T03248）
      usage_count INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prompts_category ON prompts(category_id);
    -- 复合索引：分类内按 置顶+更新时间 排序（GET /prompts 的常见查询路径）
    CREATE INDEX IF NOT EXISTS idx_prompts_category_order ON prompts(category_id, pinned, updated_at);

    -- 通用需求仓库：分类 + 条目（沉淀"通用优秀实现/解决方案"，三级组织：分类 → 条目）
    CREATE TABLE IF NOT EXISTS req_categories (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      sort_weight INTEGER DEFAULT 0,
      -- T09299：分组置顶（0/1）——与 prompt_categories.pinned 同口径
      pinned      INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS req_entries (
      id          TEXT PRIMARY KEY,
      category_id TEXT NOT NULL REFERENCES req_categories(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      content     TEXT NOT NULL DEFAULT '',
      pinned      INTEGER NOT NULL DEFAULT 0,
      sort_weight INTEGER DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_req_entries_category ON req_entries(category_id);
    -- 复合索引：分类内按 置顶+更新时间 排序（GET /req-entries 的常见查询路径）
    CREATE INDEX IF NOT EXISTS idx_req_entries_category_order ON req_entries(category_id, pinned, updated_at);

    -- T08751：提示词 / 通用需求记录图片附件。
    -- 两类记录共用一张表，owner_type 区分归属；图片二进制仍落 SQLite，保持单文件可移植。
    CREATE TABLE IF NOT EXISTS record_images (
      id         TEXT PRIMARY KEY,
      owner_type TEXT NOT NULL CHECK (owner_type IN ('prompt', 'req')),
      owner_id   TEXT NOT NULL,
      mime_type  TEXT NOT NULL DEFAULT 'image/png',
      data       BLOB NOT NULL,
      -- T08751：列表缩略图（浏览器 canvas 生成）；旧数据为空时 GET ?thumb=1 回退原图
      thumb      BLOB,
      thumb_mime TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_record_images_owner ON record_images(owner_type, owner_id);
    -- 记录删除时同步清理附件；分类删除触发的级联删除同样会命中 AFTER DELETE 触发器。
    CREATE TRIGGER IF NOT EXISTS trg_prompts_record_images
      AFTER DELETE ON prompts
      BEGIN
        DELETE FROM record_images WHERE owner_type = 'prompt' AND owner_id = OLD.id;
      END;
    CREATE TRIGGER IF NOT EXISTS trg_req_entries_record_images
      AFTER DELETE ON req_entries
      BEGIN
        DELETE FROM record_images WHERE owner_type = 'req' AND owner_id = OLD.id;
      END;

    -- 应用级键值设置：当前仅承载移动端「默认记事项目」指针（defaultNoteProjectId）。
    -- KV 结构便于未来扩展其它轻量偏好，且随数据迁移整体导出/导入。
    CREATE TABLE IF NOT EXISTS app_settings (
      key   TEXT PRIMARY KEY,
      value TEXT
    );

    -- AI 控制台持久化并行任务（T00417）：分析任务落库后由后端异步运行，
    -- 即使前端页面切换/刷新也不中断；运行中任务切回页面仍可恢复与查看结果。
    CREATE TABLE IF NOT EXISTS console_jobs (
      id         TEXT PRIMARY KEY,
      title      TEXT NOT NULL,
      prompt     TEXT NOT NULL,
      category   TEXT NOT NULL DEFAULT 'custom',
      period     TEXT,
      status     TEXT NOT NULL DEFAULT 'busy',
      answer     TEXT,
      error      TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    -- 列表按创建时间排序（GET /console-jobs 返回顺序即 tab 展示顺序）
    CREATE INDEX IF NOT EXISTS idx_console_jobs_created ON console_jobs(created_at);

    -- T03240（PRD AI-101 ④）：AI 成功产物的持久副本登记。
    -- 下载仍走临时令牌（下载即删），本表只为「刷新/重进后从任务记录找回产物」留档；
    -- 每卡按 created_at 保留最近 N 份（aiArtifactService.ARTIFACT_KEEP_PER_CARD）。
    CREATE TABLE IF NOT EXISTS ai_artifacts (
      id         TEXT PRIMARY KEY,
      card_key   TEXT NOT NULL,
      filename   TEXT NOT NULL,
      path       TEXT NOT NULL,
      created_at TEXT NOT NULL,
      provenance TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ai_artifacts_card ON ai_artifacts(card_key, created_at);

    -- T03262（PRD AI-101①）：AI 卡最近一次生成的数据来源/截断/模型口径。
    -- 为什么要落库：溯源行来自生成时的上下文计数，事后按库里现有数据重算必然对不上
    -- （PRD 被裁过、分块失败过这些只存在于那一轮），前端重进页面只能靠这一行还原。
    CREATE TABLE IF NOT EXISTS ai_card_provenance (
      id           TEXT PRIMARY KEY,
      card_key     TEXT NOT NULL,
      project_id   TEXT,
      payload_json TEXT NOT NULL,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_card_provenance_card ON ai_card_provenance(card_key, created_at);

    -- T03245（PRD AI-103）：长文分段生成任务台账——讲稿/总结等长文按段落库，
    -- 单段失败只标记该段、已生成段保留；刷新/重进后按 job 回读进度并只补缺失段。
    -- 与 console_jobs（T00417）同族：任务态与正文都在库里，进程重启不丢。
    CREATE TABLE IF NOT EXISTS ai_gen_jobs (
      id            TEXT PRIMARY KEY,
      card_key      TEXT NOT NULL,
      tool_id       TEXT NOT NULL DEFAULT '',
      title         TEXT NOT NULL DEFAULT '',
      -- running | done | partial | aborted | error
      status        TEXT NOT NULL DEFAULT 'running',
      -- 生成入参（projects/区间/排除/风格/大纲…）原样留档，重试时据此重建请求，
      -- 用户刷新后无需重新选范围；旧任务按卡保留最近 N 份（AiGenJournal.JOB_KEEP_PER_CARD）
      request_json  TEXT NOT NULL DEFAULT '{}',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL,
      finished_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ai_gen_jobs_card ON ai_gen_jobs(card_key, created_at);
    CREATE TABLE IF NOT EXISTS ai_gen_segments (
      job_id          TEXT NOT NULL,
      section_key     TEXT NOT NULL,
      -- 段内稳定标识：projectId|module（跨请求一致，重试据此复用）
      segment_key     TEXT NOT NULL,
      label           TEXT NOT NULL DEFAULT '',
      project_id      TEXT NOT NULL DEFAULT '',
      project_name    TEXT NOT NULL DEFAULT '',
      module          TEXT NOT NULL DEFAULT '',
      heading         TEXT NOT NULL DEFAULT '',
      order_index     INTEGER NOT NULL DEFAULT 0,
      -- pending | running | done | failed | stale
      status          TEXT NOT NULL DEFAULT 'pending',
      text            TEXT NOT NULL DEFAULT '',
      error           TEXT,
      attempts        INTEGER NOT NULL DEFAULT 0,
      anchors_json    TEXT NOT NULL DEFAULT '[]',
      anchor_issues_json TEXT NOT NULL DEFAULT '[]',
      updated_at      TEXT NOT NULL,
      PRIMARY KEY (job_id, section_key, segment_key)
    );
    CREATE INDEX IF NOT EXISTS idx_ai_gen_segments_status ON ai_gen_segments(job_id, status);

    -- 项目计划任务（T00431）：按项目隔离的计划条目，串行瀑布时间线（见 docs/PRD-项目计划.md）。
    -- end_date 冗余存储重排结果（= start_date 起 duration_days 个工作日的含尾日），由服务层保证一致。
    CREATE TABLE IF NOT EXISTS plan_tasks (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title          TEXT NOT NULL,
      description    TEXT DEFAULT '',
      start_date     TEXT NOT NULL,
      end_date       TEXT NOT NULL,
      duration_days  INTEGER NOT NULL DEFAULT 1,
      progress       INTEGER NOT NULL DEFAULT 0,
      status         TEXT NOT NULL DEFAULT 'todo',
      assignee       TEXT DEFAULT '',
      sort_order     INTEGER NOT NULL DEFAULT 0,
      linked_task_id TEXT,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_plan_tasks_project ON plan_tasks(project_id, sort_order);

    -- T03186（PRD PM-201 / 整合版 D-02）：迭代=项目下带起止日期、目标与完成定义的**计划行集合**。
    -- 走「新表 + plan_tasks.iteration_id」而非零新表路径，理由见 IterationService 头注（PM-201⑦ 的技术裁决）。
    CREATE TABLE IF NOT EXISTS project_iterations (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      goal        TEXT DEFAULT '',
      dod         TEXT DEFAULT '',
      start_date  TEXT NOT NULL,
      end_date    TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'todo',
      archived    INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_iterations_project ON project_iterations(project_id, start_date);

    -- T03186（PM-201⑤）：成员变更事件流——加入/移出逐条留痕，燃尽重建按事件回溯，不重写历史快照。
    -- 不建外键：迭代删除（仅解绑）后事件仍要可回溯，且沿用 task_events 的「文本 id + 项目维度索引」形态。
    CREATE TABLE IF NOT EXISTS iteration_events (
      id           TEXT PRIMARY KEY,
      iteration_id TEXT NOT NULL,
      project_id   TEXT NOT NULL,
      plan_task_id TEXT NOT NULL,
      kind         TEXT NOT NULL,
      detail       TEXT DEFAULT '',
      created_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_iteration_events_iter ON iteration_events(iteration_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_iteration_events_task ON iteration_events(plan_task_id, created_at);
    -- T03227（PM-201⑥）：周报卡也写在本表（kind='weekly_card'，plan_task_id 置空串），
    -- 「补生成且仅一份」不靠应用层自觉，由这条偏唯一索引在库层封顶——只约束卡片这一 kind，
    -- 成员变更事件（attach/detach）按迭代+时间排序的多条留痕不受影响。
    -- 回滚=DROP INDEX（索引不含数据，删掉即恢复原形态），故满足 NFR-10 的恢复策略要求。
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_iteration_weekly_card ON iteration_events(iteration_id) WHERE kind = 'weekly_card';

    -- T00662：PRD 需求跟踪矩阵——需求项（矩阵行），与计划/待办经 req_ids 多对多关联
    CREATE TABLE IF NOT EXISTS prd_requirements (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      req_no      TEXT DEFAULT '',
      title       TEXT NOT NULL,
      content     TEXT DEFAULT '',
      source_ref  TEXT DEFAULT '',
      priority    TEXT NOT NULL DEFAULT 'normal',
      status      TEXT NOT NULL DEFAULT 'todo',
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prd_req_project ON prd_requirements(project_id, sort_order);

    -- T01064-FR1.4/1.5：任务事件流——状态/验证/AI 状态/回传结果变更埋点（通知中心 + 任务时间线数据源）
    CREATE TABLE IF NOT EXISTS task_events (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL,
      task_no     TEXT,
      project_id  TEXT NOT NULL,
      kind        TEXT NOT NULL,
      detail      TEXT DEFAULT '',
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_events_proj ON task_events(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, created_at DESC);
    -- 收件箱/通知轮询会按 task_id + kind + detail 取最新事件（done_at / AI 处理完成），
    -- 复合索引避免每行都回表扫全部事件。
    CREATE INDEX IF NOT EXISTS idx_task_events_task_kind_detail_created
      ON task_events(task_id, kind, detail, created_at DESC);

    -- T01072-FR1.9：处理结果历史——handle_result 每次被覆盖前留档（diff 视图与一键回滚数据源）
    CREATE TABLE IF NOT EXISTS task_result_history (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL,
      prev_result TEXT DEFAULT '',
      replaced_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_result_hist_task ON task_result_history(task_id, replaced_at DESC);

    -- T01073-FR5.5（REQ-037）：循环任务规则——到期自动生成任务副本（pull 模式下由 server 定时 tick）
    CREATE TABLE IF NOT EXISTS recurring_rules (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      description TEXT DEFAULT '',
      priority    TEXT NOT NULL DEFAULT 'normal',
      category_id TEXT,
      freq        TEXT NOT NULL DEFAULT 'weekly',
      -- T01073 后续：cron 表达式（5 段式，本地时区解释）；非空时优先于 freq 决定下次触发时刻
      cron_expr   TEXT DEFAULT '',
      next_run_at TEXT NOT NULL,
      last_task_no TEXT,
      enabled     INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recurring_due ON recurring_rules(enabled, next_run_at);

    -- T01073-FR5.6（REQ-038）：API Token——外部脚本经 X-Access-Token 调用 REST 的具名凭据（可启停/撤销/记录最近使用）
    CREATE TABLE IF NOT EXISTS api_tokens (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      token        TEXT NOT NULL UNIQUE,
      -- T01073 后续：权限范围 read=只读（仅放行 GET）/ write=读写（默认）
      scope        TEXT NOT NULL DEFAULT 'write',
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL,
      last_used_at TEXT
    );

    -- T00763：PRD 原文文档——导入时完整保留 Markdown 原文（不截断不丢内容），
    -- 需求行经 prd_requirements.prd_id 关联到文档；矩阵面板可弹窗查看，AI 上下文可反查注入
    CREATE TABLE IF NOT EXISTS prd_docs (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      filename    TEXT DEFAULT '',
      content_md  TEXT NOT NULL,
      -- T04897：文档类型——'prd'=需求正文 | 'design'=设计文档 | 'test'=测试用例；默认 'prd'
      doc_kind    TEXT NOT NULL DEFAULT 'prd',
      -- T05208（裁决方案 B）：设计/测试文档显式指向其主 PRD（''=未关联）。设计文档不产生需求行，
      -- 只有这条边才能让「任务/计划/需求 → 主 PRD → SDD」反查闭环，替代此前的文件名同源推导。
      related_prd_id TEXT NOT NULL DEFAULT '',
      -- T06417：关联 HTML Demo 元信息（文件本体落 DATA_DIR/prd-demos/...，库内只存相对路径）
      demo_filename TEXT NOT NULL DEFAULT '',
      demo_path     TEXT NOT NULL DEFAULT '',
      demo_size     INTEGER NOT NULL DEFAULT 0,
      demo_mime     TEXT NOT NULL DEFAULT '',
      demo_updated_at TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prd_docs_project ON prd_docs(project_id);

    -- T04010：PRD 分片解析的失败片索引——只存「哪一片失败 + 在原文中的字符区间」，
    -- 正文不复制（原文以 prd_docs.content_md 为准，读取时按区间现切）；doc_hash 用于确认
    -- 文档内容未变，避免区间错位切出别的段落。同项目同一内容重新解析时整组替换。
    CREATE TABLE IF NOT EXISTS prd_parse_failures (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      doc_hash    TEXT NOT NULL,
      filename    TEXT NOT NULL DEFAULT '',
      chunk_index INTEGER NOT NULL,
      chunk_total INTEGER NOT NULL,
      chunk_start INTEGER NOT NULL,
      chunk_end   INTEGER NOT NULL,
      reason      TEXT NOT NULL DEFAULT '',
      message     TEXT NOT NULL DEFAULT '',
      chars       INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prd_parse_failures_project ON prd_parse_failures(project_id, doc_hash);

    -- T00770：PRD 待确认问题——挂在某份 PRD 文档下（prd_id 可空=项目级泛问题），
    -- 确认（status=resolved 且填了 answer）后可回写到对应 PRD 文档的「待确认问题结论」节
    CREATE TABLE IF NOT EXISTS prd_issues (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      prd_id      TEXT REFERENCES prd_docs(id) ON DELETE CASCADE,
      question    TEXT NOT NULL,
      answer      TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'open',
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prd_issues_project ON prd_issues(project_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_prd_issues_prd ON prd_issues(prd_id);

    -- T00777：轻量符号索引——正则提取源码文件的函数/类/导出声明，mtime 增量刷新，
    -- 供 AI 卡片先看「项目有哪些符号」再点名读文件（P1：读得懂；向量语义检索留 P2）
    CREATE TABLE IF NOT EXISTS workspace_symbols (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path        TEXT NOT NULL,
      symbol      TEXT NOT NULL,
      line        INTEGER NOT NULL DEFAULT 0,
      kind        TEXT NOT NULL DEFAULT 'function',
      file_mtime  INTEGER NOT NULL DEFAULT 0,
      workspace   TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_ws_sym ON workspace_symbols(project_id, symbol);
    CREATE INDEX IF NOT EXISTS idx_ws_sym_path ON workspace_symbols(project_id, path);

    -- T03252（PRD 5.3）：工作空间问答埋点——提问/引用点击/有用无用反馈三类事件同表，
    -- 成功率与引用点击率都由这张表聚合，不另设计数器（避免计数器与明细双写不一致）。
    CREATE TABLE IF NOT EXISTS workspace_qa_events (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL,
      kind          TEXT NOT NULL,
      event_id      TEXT,
      ok            INTEGER NOT NULL DEFAULT 0,
      cited         INTEGER NOT NULL DEFAULT 0,
      useful        INTEGER,
      truncated     INTEGER NOT NULL DEFAULT 0,
      context_chars INTEGER NOT NULL DEFAULT 0,
      question_len  INTEGER NOT NULL DEFAULT 0,
      path          TEXT,
      line          INTEGER,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ws_qa_events_project ON workspace_qa_events(project_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_ws_qa_events_kind ON workspace_qa_events(project_id, kind);
    -- 任务列表批量反查「计划联动」来源（plan_tasks.linked_task_id IN (...)：无索引时全表扫描）
    CREATE INDEX IF NOT EXISTS idx_plan_tasks_linked ON plan_tasks(linked_task_id);

    -- 节假日表（T00431）：工作日判定排除项（周末固定排除，此处存法定节假日/调休上班以外的休息日）
    CREATE TABLE IF NOT EXISTS holidays (
      date TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT ''
    );

    -- AI 用量记录（T00448 / PRD AI-1）：每次模型调用一行，供「模型」页用量面板聚合
    CREATE TABLE IF NOT EXISTS ai_usage (
      id            TEXT PRIMARY KEY,
      tool_id       TEXT,
      tool_name     TEXT NOT NULL,
      model         TEXT DEFAULT '',
      kind          TEXT NOT NULL,
      ok            INTEGER NOT NULL DEFAULT 1,
      duration_ms   INTEGER NOT NULL DEFAULT 0,
      content_chars INTEGER NOT NULL DEFAULT 0,
      error         TEXT,
      -- T03164（PRD AI-301 / D-05）：卡片维度标识，供 G-2 精确统计；历史未知值标 unknown，不回填伪造数据
      card_key      TEXT NOT NULL DEFAULT 'unknown',
      -- T04086：服务商回传的 token 用量（OpenAI 兼容通道）。三列同时为 NULL 表示该通道未提供，
      -- 不与 content_chars 混用：字符数只是兜底近似，不能反推 token
      prompt_tokens     INTEGER,
      completion_tokens INTEGER,
      total_tokens      INTEGER,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at);

    -- T03256（AI-203②）：建议生命周期台账——每条建议一个 suggestion_id，状态只允许 shown→accepted/dismissed/timeout 单向一次
    CREATE TABLE IF NOT EXISTS ai_suggestions (
      suggestion_id TEXT PRIMARY KEY,
      card_key      TEXT NOT NULL,
      project_id    TEXT,
      task_id       TEXT,
      category_id   TEXT,
      priority      TEXT,
      reason        TEXT,
      status        TEXT NOT NULL DEFAULT 'shown',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_suggestions_card_status ON ai_suggestions(card_key, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_tool ON ai_usage(tool_id, created_at);

    -- T01268（PRD §5.1）：外部平台执行会话——AI 编排大脑的观测底座。
    -- 每次外部平台（WorkBuddy/Trae/中继）执行会话一行，记录平台/会话标识/关联任务/
    -- 状态/进度/阶段/最近心跳；Supervisor 据此判定存活与停滞（FR-1.1 / FR-1.3）。
    -- 纯新增表，CREATE TABLE IF NOT EXISTS 保证老库向后兼容（NFR-4）。
    CREATE TABLE IF NOT EXISTS exec_sessions (
      id             TEXT PRIMARY KEY,
      platform       TEXT NOT NULL,
      session_id     TEXT,
      task_ids       TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'active',
      progress       REAL DEFAULT 0,
      -- T06056：progress 是否为平台显式上报。0=仅建立了会话、尚无真实进度，
      -- 用于面板区分「真实 0%」与「未上报」，避免执行中被误读为进度 0%。
      progress_reported INTEGER NOT NULL DEFAULT 0,
      phase          TEXT DEFAULT '',
      last_heartbeat TEXT NOT NULL,
      started_at     TEXT NOT NULL,
      finished_at    TEXT
    );
    -- 按 平台+状态 查活跃/停滞会话（Supervisor 每轮 tick 的探测路径）
    CREATE INDEX IF NOT EXISTS idx_exec_platform_status ON exec_sessions(platform, status);
    -- 按 最近心跳 判定停滞（last_heartbeat < now - supervisor.sessionStaleMs）
    CREATE INDEX IF NOT EXISTS idx_exec_heartbeat ON exec_sessions(last_heartbeat);

    -- T01268（PRD §5.2）：监督审计——每次监督 tick 的决策与动作留痕（FR-4.6）。
    -- snapshot=快照摘要、actions=LLM 原始动作、applied=护栏后实际落地、blocked_by=拦截原因。
    -- 前端「监督审计」视图据此逐条回溯「AI 为什么这么做」（FR-5.3）。
    CREATE TABLE IF NOT EXISTS monitor_runs (
      id          TEXT PRIMARY KEY,
      ran_at      TEXT NOT NULL,
      snapshot    TEXT,
      actions     TEXT NOT NULL,
      applied     TEXT NOT NULL,
      blocked_by  TEXT DEFAULT '',
      model       TEXT DEFAULT ''
    );
    -- 审计列表按时间倒序分页（GET /monitor-runs 的查询路径）
    CREATE INDEX IF NOT EXISTS idx_monitor_runs_ran ON monitor_runs(ran_at DESC);

    -- T01482（PRD-测试用例管理 §5.1）：测试用例——每条用例多对一关联需求跟踪矩阵条目（prd_requirements）。
    -- req_id 可空=「孤儿用例」（PRD P4：要能筛出未挂需求的用例）；source_key/source_hash 承载 AI 生成幂等去重（P6）。
    -- CASCADE 生效前提：connection.ts 已 db.pragma('foreign_keys = ON')，删除需求会连带删除其下用例（§5.3）。
    CREATE TABLE IF NOT EXISTS test_cases (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      req_id       TEXT REFERENCES prd_requirements(id) ON DELETE CASCADE,
      case_no      TEXT NOT NULL DEFAULT '',
      module       TEXT NOT NULL DEFAULT '',
      title        TEXT NOT NULL,
      preconditions TEXT NOT NULL DEFAULT '',
      expected     TEXT NOT NULL DEFAULT '',
      test_data    TEXT NOT NULL DEFAULT '',
      postconditions TEXT NOT NULL DEFAULT '',
      priority     TEXT NOT NULL DEFAULT 'P1',
      type         TEXT NOT NULL DEFAULT 'functional',
      method       TEXT NOT NULL DEFAULT 'manual',
      status       TEXT NOT NULL DEFAULT 'draft',
      last_result  TEXT NOT NULL DEFAULT 'untested',
      tags         TEXT NOT NULL DEFAULT '',
      source_key   TEXT NOT NULL DEFAULT '',
      source_hash  TEXT NOT NULL DEFAULT '',
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
    -- 列表按项目 + 排序取页（覆盖 idx_test_cases_req 之外的主查询路径）
    CREATE INDEX IF NOT EXISTS idx_test_cases_project ON test_cases(project_id, sort_order);
    -- 矩阵下钻按需求筛用例、覆盖率一次 GROUP BY req_id 均走该索引（禁止 N+1）
    CREATE INDEX IF NOT EXISTS idx_test_cases_req ON test_cases(req_id);
    -- 用例编号项目内唯一（AI 生成幂等导入与手工新增重号都靠它拦截）
    CREATE UNIQUE INDEX IF NOT EXISTS idx_test_cases_no ON test_cases(project_id, case_no);

    -- T01482（PRD-测试用例管理 §5.2）：用例步骤子表——一步一行，含该步预期结果（TestRail Steps 模板，准则 P2）
    CREATE TABLE IF NOT EXISTS case_steps (
      id            TEXT PRIMARY KEY,
      case_id       TEXT NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
      step_no       INTEGER NOT NULL,
      action        TEXT NOT NULL DEFAULT '',
      expected      TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    -- 步骤随用例整批取（WHERE case_id IN (...)）并按 step_no 排序，避免逐条用例查步骤
    CREATE INDEX IF NOT EXISTS idx_case_steps_case ON case_steps(case_id, step_no);

    -- E1（PRD-估算视图 §3.1）：估算条目——每条计划一行，可空即「未估算」。
    -- plan_id **不建物理外键**（v1.4 依实测校正 PRD 表格里的「FK→plan_tasks」记法）：
    --   PlanService.purge()（services/PlanService.ts:960）会对**已归档**计划做物理 DELETE，
    --   带 FK 时该语句直接抛 SQLITE_CONSTRAINT——归档菜单整条链断掉；而 PRD §7 明确要求估算行
    --   此时**原样保留**（历史报价依据）并在面板计为「脱离计划」，靠视图层 INNER JOIN 过滤。
    --   归属校验因此落在服务层（EstimateService.requirePlan：计划存在 + 同项目）。
    -- project_id 随项目级联删是本仓既有口径（tasks / prd_requirements 同写法，routes/index.ts:327
    -- 的「删项目」依赖它），与「删计划不删估算」不冲突——项目没了才跟着没。
    CREATE TABLE IF NOT EXISTS estimate_items (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      plan_id      TEXT NOT NULL,
      phase        TEXT NOT NULL DEFAULT 'dev',
      unit         TEXT NOT NULL DEFAULT 'man_day',
      optimistic   REAL NOT NULL DEFAULT 0,
      likely       REAL NOT NULL DEFAULT 0,
      pessimistic  REAL NOT NULL DEFAULT 0,
      source       TEXT NOT NULL DEFAULT 'manual',
      note         TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
    -- 一条计划最多一条估算（重复 upsert 靠它拦，面板左联也按它取）
    CREATE UNIQUE INDEX IF NOT EXISTS idx_estimate_items_plan ON estimate_items(project_id, plan_id);
    -- 面板/汇总整项目取
    CREATE INDEX IF NOT EXISTS idx_estimate_items_project ON estimate_items(project_id);

    -- E1（PRD-估算视图 §3.2）：导出版本留档——payload 存汇总结果 JSON，不存原始三点（原始以 estimate_items 为准）
    CREATE TABLE IF NOT EXISTS estimate_snapshots (
      id         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      format     TEXT NOT NULL DEFAULT 'xlsx',
      filename   TEXT NOT NULL DEFAULT '',
      payload    TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_estimate_snapshots_project ON estimate_snapshots(project_id, created_at);

    -- T02120（PRD §12-R1 后半）：估算参数改值留痕。PUT /api/estimates/params 每次成功写入
    -- 按「实际发生变化的键」逐键落一条：谁（estimate.reviewer，单机无账号故可空）/何时/
    -- 哪个键/旧值->新值/生效值快照（Σ系数、人月标准）。旧值取自同一份 KV 读、新值取自
    -- 同一份 resolveEstimateConfig 生效结果——不为留痕开第二套估算数。越界被拒的 PUT
    -- 零写入，连留痕一起不产生（§12-R1 与 R-40b 的零写入语义连审计一起守住）。
    CREATE TABLE IF NOT EXISTS estimate_param_logs (
      id         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      actor      TEXT NOT NULL DEFAULT '',
      key        TEXT NOT NULL,
      old_value  TEXT NOT NULL DEFAULT '',
      new_value  TEXT NOT NULL DEFAULT '',
      effective  TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_estimate_param_logs_project ON estimate_param_logs(project_id, created_at);

    -- T04128（PRD MEM-102 / §5）：产品维度长期记忆主表。
    -- 无外键（PRD §5 选型：老库补列与导入导出都不受 FK 顺序约束）；
    -- type / source_kind 用 CHECK 兜住非法枚举，tags 以 JSON 数组文本存储（MEM-502 / F13）。
    CREATE TABLE IF NOT EXISTS memories (
      id               TEXT PRIMARY KEY,
      product_key      TEXT NOT NULL,
      project_id       TEXT,
      type             TEXT NOT NULL CHECK(type IN ('user','feedback','project','reference')),
      title            TEXT NOT NULL,
      content          TEXT NOT NULL,
      tags             TEXT,
      source_task_id   TEXT,
      source_kind      TEXT NOT NULL DEFAULT 'auto'
                         CHECK(source_kind IN ('auto','manual','user_said','tool_output','inferred')),
      -- T06071（T06068 §9 Phase 0）：分层 + 作用域 + 权威 + 双时间轴。
      -- 旧库由 ensureMemoryLayeringColumns() 幂等补列/回填；应用层继续用 memoryLayers.ts 兜住枚举。
      memory_kind      TEXT NOT NULL DEFAULT 'semantic'
                         CHECK(memory_kind IN ('semantic','episodic','procedural')),
      scope            TEXT NOT NULL DEFAULT 'product'
                         CHECK(scope IN ('product','project','task')),
      authority        TEXT NOT NULL DEFAULT 'system'
                         CHECK(authority IN ('user','system','tool','inferred','external')),
      valid_at         TEXT,
      invalid_at       TEXT,
      expired_at       TEXT,
      revision         INTEGER NOT NULL DEFAULT 1,
      invalidated_reason TEXT,
      confidence       REAL,
      access_count     INTEGER NOT NULL DEFAULT 0,
      last_accessed_at TEXT,
      invalidated_at   TEXT,
      superseded_by    TEXT,
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL
    );
    -- T04129（PRD MEM-103）：四索引承载强制作用域查询。
    -- v1.2·F12 的 idx_memories_product_project 专为 MEM-301「产品级共享 OR 本期特有」合并查询而建。
    CREATE INDEX IF NOT EXISTS idx_memories_product ON memories(product_key);
    CREATE INDEX IF NOT EXISTS idx_memories_product_type ON memories(product_key, type);
    CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project_id);
    CREATE INDEX IF NOT EXISTS idx_memories_product_project ON memories(product_key, project_id);

    -- T06069（T06068 P0）：抽取幂等台账。旧实现按 source_task_id 判幂等，
    -- 一旦首轮只产生 UPDATE/NOOP 就没有新行，同任务再次回传会重抽；
    -- 一旦产生任意一行，任务结论后续变更又永远不再抽取。改为「任务 + 结果哈希」：
    -- 同任务同结果只跑一次，同任务不同结果允许重跑；source_task_id 只保留溯源语义。
    CREATE TABLE IF NOT EXISTS memory_extract_runs (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL,
      result_hash TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','done','failed')),
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      UNIQUE(task_id, result_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_memory_extract_runs_task ON memory_extract_runs(task_id, updated_at);

    -- T04137（PRD MEM-109 / §5）：PII 待确认队列。疑似敏感候选**不入库 memories、不静默丢弃**，
    -- 先写本表待人工确认；确认后转 memories 并删本行，驳回直接删本行。同样无外键。
    CREATE TABLE IF NOT EXISTS memory_review_queue (
      id             TEXT PRIMARY KEY,
      product_key    TEXT NOT NULL,
      project_id     TEXT,
      title          TEXT NOT NULL,
      content        TEXT NOT NULL,
      type           TEXT NOT NULL CHECK(type IN ('user','feedback','project','reference')),
      pii_kind       TEXT,
      source_task_id TEXT,
      source_kind    TEXT NOT NULL DEFAULT 'auto'
                       CHECK(source_kind IN ('auto','manual','user_said','tool_output','inferred')),
      confidence     REAL,
      created_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_review_queue_product ON memory_review_queue(product_key);

    -- T04158（PRD MEM-604 / F8）：抽样评审记录。每批随机 20 条人工评审（规范 §10.2），
    -- T04891（裁决 A）：verdict 三分类与 PRD §5 权威 DDL 对齐——worth=值得记 /
    -- not_worth=不值得记（须带 hit_rule）/ poor_writing=写得不好；无外键（样本可能已被软失效/清理）。
    CREATE TABLE IF NOT EXISTS memory_review_log (
      id          TEXT PRIMARY KEY,
      batch_id    TEXT NOT NULL,
      memory_id   TEXT NOT NULL,
      verdict     TEXT NOT NULL CHECK(verdict IN ('worth','not_worth','poor_writing')),
      hit_rule    TEXT,
      reviewer    TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_review_log_batch ON memory_review_log(batch_id, created_at);
  `);

  // 迁移兜底：老库缺列时补列（CREATE TABLE IF NOT EXISTS 对已存在表不生效）
  ensureColumn('ai_tools', 'is_default_organize', 'is_default_organize INTEGER NOT NULL DEFAULT 0');
  ensureColumn('ai_tools', 'is_default_develop', 'is_default_develop INTEGER NOT NULL DEFAULT 0');
  ensureColumn('ai_tools', 'model_notes', "model_notes TEXT DEFAULT ''");
  ensureColumn('ai_tools', 'remark', "remark TEXT DEFAULT ''");
  ensureColumn('ai_tools', 'console_url', "console_url TEXT DEFAULT ''");
  // T05784：厂商业务属性（国内直连/国际直连/聚合路由/本地部署），与 type（适配器协议）分离
  ensureColumn('ai_tools', 'provider_type', "provider_type TEXT DEFAULT ''");
  // T05796：CLI Process Adapter 的 command/args/promptMode/env 等配置，JSON 存储；
  // 空串=未配置，不能把命令塞进 endpoint 或 remark。
  ensureColumn('ai_tools', 'cli_json', "cli_json TEXT NOT NULL DEFAULT ''");
  // T03164（PRD AI-301 / D-05）：老库幂等补 ai_usage.card_key，历史行随默认值标 unknown
  ensureColumn('ai_usage', 'card_key', "card_key TEXT NOT NULL DEFAULT 'unknown'");
  // T04003：一次 job 往往有多次模型调用（需求拆分段 + 逐块用例段），只按 kind/card_key 聚合看不出
  // 「哪一段慢/哪一段在失败」——补 stage（= 台账 segmentKey，人读标签仍由 ai_gen_journal 单源给）
  // 与 job_id（= openJob 返回的台账标识），历史行随默认值落空串，不冒充有段归属。
  ensureColumn('ai_usage', 'stage', "stage TEXT NOT NULL DEFAULT ''");
  ensureColumn('ai_usage', 'job_id', "job_id TEXT NOT NULL DEFAULT ''");
  // T04086：token 用量三列。可空＝该通道未回传（历史行与 Claude/Ollama/WorkBuddy 均留 NULL），
  // 不做 0 填充，避免把「没有计量」混成「用量为零」。
  ensureColumn('ai_usage', 'prompt_tokens', 'prompt_tokens INTEGER');
  ensureColumn('ai_usage', 'completion_tokens', 'completion_tokens INTEGER');
  ensureColumn('ai_usage', 'total_tokens', 'total_tokens INTEGER');
  // T03268（PRD 4.2 时区功能）：项目级时区，空串＝跟随系统时区（D-12）
  ensureColumn('projects', 'timezone', "timezone TEXT NOT NULL DEFAULT ''");
  // T09225（质保运维 FR-01）：项目类型 standard|maintenance，创建后只读；存量行默认 standard
  ensureColumn('projects', 'project_type', "project_type TEXT NOT NULL DEFAULT 'standard'");
  // T04127（PRD MEM-101①）：产品维度长期记忆的两个项目级字段。
  // product_key = 归一化文本标签（trim + 小写），''＝未绑定产品；memory_auto_extract = 自动抽取开关。
  // 均不带 REFERENCES（PRD 选型：全表无外键），老库启动由 ensureColumn 幂等补列，存量项目读出 '' / 1。
  ensureColumn('projects', 'product_key', "product_key TEXT DEFAULT ''");
  ensureColumn('projects', 'memory_auto_extract', 'memory_auto_extract INTEGER NOT NULL DEFAULT 1');
  // 该索引依赖上面补的列：必须放在 ensureColumn 之后。放进上方 DDL 块会在老库上先于补列执行，
  // 整个 db.exec 抛 "no such column: card_key"，后端启动即崩（安装版 0.1.102-5.210 实测）。
  db.exec("CREATE INDEX IF NOT EXISTS idx_ai_usage_card ON ai_usage(card_key, created_at)");
  // T04003：按 job 取回本任务全部模型调用（排障看分段耗时/失败分布）——同样必须在补列之后
  db.exec("CREATE INDEX IF NOT EXISTS idx_ai_usage_job ON ai_usage(job_id, created_at)");
  // T04165（PRD Phase 2「语义判重」）：memories 的 FTS5 外部内容索引 + 三支同步触发器。
  // 用 try/catch 包住：极端构建（未编译 FTS5）下创建虚拟表会抛错，不能让它拖垮整个 initSchema；
  // 失败时 similarMemories 自动回退 LIKE 检索（功能降级但可用）。
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        title, content, tags, content='memories', content_rowid='rowid', tokenize='unicode61'
      );
      CREATE TRIGGER IF NOT EXISTS memories_fts_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid,title,content,tags) VALUES (new.rowid,new.title,new.content,new.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memories_fts_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts,rowid,title,content,tags) VALUES('delete',old.rowid,old.title,old.content,old.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memories_fts_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts,rowid,title,content,tags) VALUES('delete',old.rowid,old.title,old.content,old.tags);
        INSERT INTO memories_fts(rowid,title,content,tags) VALUES (new.rowid,new.title,new.content,new.tags);
      END;
    `);
    // 老库已有记忆行：启动时重建一次索引（外部内容表不会自动回填历史数据；数据量小、幂等）
    db.exec("INSERT INTO memories_fts(memories_fts) VALUES('rebuild')");
  } catch (e) {
    console.warn('[schema] FTS5 不可用，记忆语义判重将降级为 LIKE 检索：', (e as Error).message);
  }
  // T03189（PRD G-1）：汇报材料准备时长样本——「打开卡片 → 成品下载」一次一条。
  // 不挂 FK：卡片/项目删了，历史样本仍要参与 P50/P90 基线（同 iteration_events 的口径）。
  db.exec(`
    CREATE TABLE IF NOT EXISTS material_timing_samples (
      id          TEXT PRIMARY KEY,
      card_key    TEXT NOT NULL,
      project_id  TEXT,
      started_at  TEXT NOT NULL,
      finished_at TEXT,
      duration_ms INTEGER,
      ok          INTEGER,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_material_timing_card ON material_timing_samples(card_key, created_at);
  `);
  // T03192（PRD G-3）：AI 生成 job 级终态样本——成功率基线积累。
  // 与 ai_usage（单次模型调用）不同，这里一行＝一个 job 的终态：done/aborted/error + 节次齐全度；
  // 口径（取消不进分母、partial 不计成功）由 lectureMetrics.summarizeJobSuccess 单源复算。
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_job_runs (
      id             TEXT PRIMARY KEY,
      card_key       TEXT NOT NULL,
      mode           TEXT NOT NULL DEFAULT 'unknown',
      status         TEXT NOT NULL,
      sections_total INTEGER NOT NULL DEFAULT 0,
      sections_ok    INTEGER NOT NULL DEFAULT 0,
      started_at     TEXT NOT NULL,
      finished_at    TEXT NOT NULL,
      created_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_job_runs_finished ON ai_job_runs(finished_at);
    CREATE INDEX IF NOT EXISTS idx_ai_job_runs_card ON ai_job_runs(card_key, finished_at);
  `);
  // T03237（PRD PM-205）：项目洞察的**日快照**——长历史的唯一来源，独立于仅保留 90 天的 task_events。
  // 一行＝某项目某业务日（D-12 系统时区）的冻结读数：累计待办/完成（CFD）、当日新增/完成（吞吐）、
  // 当日 G-4 逾期读数（分子/分母同口径）。缺失日期不补造，由读取方标注「数据积累中」。
  db.exec(`
    CREATE TABLE IF NOT EXISTS metric_day_snapshots (
      id              TEXT PRIMARY KEY,
      project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      stat_date       TEXT NOT NULL,
      tz              TEXT NOT NULL,
      todo_count      INTEGER NOT NULL DEFAULT 0,
      done_count      INTEGER NOT NULL DEFAULT 0,
      created_count   INTEGER NOT NULL DEFAULT 0,
      completed_count INTEGER NOT NULL DEFAULT 0,
      due_total       INTEGER NOT NULL DEFAULT 0,
      overdue_count   INTEGER NOT NULL DEFAULT 0,
      captured_at     TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      UNIQUE(project_id, stat_date)
    );
    CREATE INDEX IF NOT EXISTS idx_metric_day_snapshots_project ON metric_day_snapshots(project_id, stat_date);
    -- 周期时间原始样本：按「完成日」落盘，区间 P50/P90 用池化样本计算；
    -- 单独成表是因为百分位不可跨日合并，只存日级 P50/P90 会让任意时间范围无法重算。
    CREATE TABLE IF NOT EXISTS metric_day_cycle_samples (
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      stat_date   TEXT NOT NULL,
      task_id     TEXT NOT NULL,
      cycle_hours REAL NOT NULL,
      PRIMARY KEY (project_id, stat_date, task_id)
    );
    CREATE INDEX IF NOT EXISTS idx_metric_cycle_samples_project ON metric_day_cycle_samples(project_id, stat_date);
  `);
  // T03196（PRD PM-401）：项目级 outbound Webhook——配置与投递日志。
  // 密钥只存密文（util/crypto AES-GCM），列表接口仅回掩码；投递记录持久化是为了应用重启后仍能续跑重试。
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhooks (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      url            TEXT NOT NULL,
      secret_enc     TEXT NOT NULL,
      events         TEXT NOT NULL,
      enabled        INTEGER NOT NULL DEFAULT 1,
      allow_intranet INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_webhooks_project ON webhooks(project_id);
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id              TEXT PRIMARY KEY,
      webhook_id      TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
      project_id      TEXT NOT NULL,
      event_id        TEXT NOT NULL,
      event_type      TEXT NOT NULL,
      payload         TEXT NOT NULL,
      status          TEXT NOT NULL,
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT,
      last_attempt_at TEXT,
      response_status INTEGER,
      error           TEXT,
      created_at      TEXT NOT NULL,
      UNIQUE(webhook_id, event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);
  `);
  // T03229（PRD PM-202①）：任务级阻塞关系——多对多 blocked-by。
  // 与 plan_tasks.deps（计划侧 JSON）分开建模：待办状态恒为待办/已完成二元（T02070 裁决），
  // 阻塞只能是一条条可增删、可留痕的关系，不能塞进 tasks 的某个 JSON 列（那样既无法索引也无法写事件）。
  // released_at 空=在途：解除/自动解除只封口不删行（PM-202④ 要求历史仍可查），
  // 因此「同一对任务最多一条在途关系」用部分唯一索引而非表级 UNIQUE 表达（同 iteration_events 的周报卡做法）。
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_blockers (
      id              TEXT PRIMARY KEY,
      project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      blocked_id      TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      blocker_id      TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      created_at      TEXT NOT NULL,
      released_at     TEXT,
      released_reason TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_task_blockers_open ON task_blockers(blocked_id, blocker_id) WHERE released_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_task_blockers_blocked ON task_blockers(blocked_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_task_blockers_blocker ON task_blockers(blocker_id, released_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_task_blockers_project ON task_blockers(project_id, released_at);
  `);
  // T03231（PRD PM-203）：项目级自定义字段。字段定义挂项目，值挂任务（对齐「值挂在条目上」的口径），
  // 因此同一字段定义对所有任务可见、删项目级联清值。四类型固定 text/number/date/select（Q-1 裁决：不改任务状态机）。
  // options 用 JSON 列而不是子表：选项只在字段编辑时整体读写，没有按选项反查的路径；
  // 但「已被引用的选项不能硬删」需要反查，故单选项的值直存 option id，校验时比对 options 里的 id。
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_fields (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      type        TEXT NOT NULL,
      options     TEXT NOT NULL DEFAULT '[]',
      sort_weight INTEGER NOT NULL DEFAULT 0,
      archived    INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_project_fields_project ON project_fields(project_id, archived, sort_weight);
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_project_fields_name ON project_fields(project_id, name) WHERE archived = 0;

    CREATE TABLE IF NOT EXISTS task_field_values (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      field_id    TEXT NOT NULL REFERENCES project_fields(id) ON DELETE CASCADE,
      value       TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_task_field_values ON task_field_values(task_id, field_id);
    CREATE INDEX IF NOT EXISTS idx_task_field_values_field ON task_field_values(field_id);
  `);
  // 八期 §4.3（T03401/T03402）：任务↔提交关联 + Sonar 问题指纹。
  // 纯新增表 + CREATE TABLE IF NOT EXISTS，老库向后兼容（NFR-4）；不做提交信息解析，关联只由显式写入产生。
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_git_links (
      id             TEXT PRIMARY KEY,
      task_id        TEXT NOT NULL,
      sha            TEXT NOT NULL,
      /* T04576：工作空间目录内的哪一个仓库（相对 POSIX 路径，空串 = 项目根仓库）。 */
      repo_sub       TEXT NOT NULL DEFAULT '',
      workspace_path TEXT NOT NULL,
      source         TEXT NOT NULL DEFAULT 'agent',
      created_at     TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_task_git_links ON task_git_links(task_id, sha, repo_sub);
    CREATE INDEX IF NOT EXISTS ix_task_git_links_sha ON task_git_links(sha);

    CREATE TABLE IF NOT EXISTS sonar_issue_fps (
      fp         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task_id    TEXT NOT NULL,
      severity   TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_sonar_fps_created ON sonar_issue_fps(created_at);

    /* T03373（八期 §3.4.1）：Sonar Token「查看原文」审计。
       PRD 明确这是新增审计点——现有 API Key 查看通道不写审计，不能拿它当复用。
       只记「何时看了哪台服务器的 Token」，绝不记 Token 本身；失败的尝试也记，
       否则「反复试探直到解出」在审计里看起来一片空白。 */
    CREATE TABLE IF NOT EXISTS sonar_reveal_audit (
      id           TEXT PRIMARY KEY,
      revealed_at  TEXT NOT NULL,
      actor        TEXT NOT NULL DEFAULT 'local',
      target       TEXT NOT NULL,
      server_url   TEXT NOT NULL,
      ok           INTEGER NOT NULL DEFAULT 1,
      note         TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS ix_sonar_reveal_at ON sonar_reveal_audit(revealed_at);
  `);
  ensureColumn('tasks', 'verified', 'verified INTEGER NOT NULL DEFAULT 0');
  // T04576：提交关联补仓库维度——同一工作空间目录里的子仓库 SHA 不能在根仓库口径下被判 missing。
  // 老库行默认 ''，语义与改造前逐字一致（'' = 项目根仓库）。
  ensureColumn('task_git_links', 'repo_sub', "repo_sub TEXT NOT NULL DEFAULT ''");
  ensureTaskGitLinkRepoSubIndex();
  ensureColumn('queues', 'paused', 'paused INTEGER NOT NULL DEFAULT 0'); // T01434：队列级暂停/继续
  // T00490：记录字体颜色（Excel 风格颜色按钮）——空串=默认色
  ensureColumn('tasks', 'color', "color TEXT DEFAULT ''");
  ensureColumn('prompts', 'color', "color TEXT DEFAULT ''");
  ensureColumn('prompts', 'archived', 'archived INTEGER NOT NULL DEFAULT 0'); // T00525：删除改归档
  // T00872：归档时间——归档页据此展示「归档于」时间（还原时置空），与任务/计划归档一致
  ensureColumn('prompts', 'archived_at', 'archived_at TEXT');
  // T03165（PRD AI-104 / D-06）：老库幂等补 prompts.usage_count，历史行默认 0（可归零口径一致）
  ensureColumn('prompts', 'usage_count', 'usage_count INTEGER NOT NULL DEFAULT 0');
  ensureColumn('req_entries', 'color', "color TEXT DEFAULT ''");
  ensureColumn('plan_tasks', 'color', "color TEXT DEFAULT ''");
  ensureColumn('plan_tasks', 'deps', "deps TEXT DEFAULT ''"); // T00499：前置依赖 JSON [{id,type:'serial'|'parallel'}]
  ensureColumn('plan_tasks', 'kind', "kind TEXT DEFAULT 'normal'"); // T00506：任务类型 normal=普通、milestone=阶段里程碑、daily=日常任务
  // T09173：审计/覆盖核对类计划与待办标记（1=只做需求追溯核对，不承接实现交付，不驱动需求状态 done）
  ensureColumn('plan_tasks', 'audit_only', 'audit_only INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tasks', 'audit_only', 'audit_only INTEGER NOT NULL DEFAULT 0');
  // 存量回填：按系统生成标题标记历史审计卡及派生待办（幂等；新卡写入显式带 audit_only=1）
  db.exec("UPDATE plan_tasks SET audit_only = 1 WHERE COALESCE(audit_only, 0) = 0 AND title LIKE '%需求追溯与覆盖核对%'");
  db.exec("UPDATE tasks SET audit_only = 1 WHERE COALESCE(audit_only, 0) = 0 AND (title LIKE '%[PRD]%需求追溯与覆盖核对%' OR id IN (SELECT linked_task_id FROM plan_tasks WHERE audit_only = 1 AND linked_task_id IS NOT NULL))");
  ensureColumn('tasks', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tasks', 'category_id', 'category_id TEXT');
  // 任务编号：供 AI Agent 通过 MCP 按编号定位任务；老库先补列再用现有存量回填编号
  ensureColumn('tasks', 'task_no', 'task_no TEXT');
  // 处理结果：AI 可把根因分析/解决方案等结论同步到任务（MCP mtask_update_task_result 写入），前端查看/编辑
  ensureColumn('tasks', 'handle_result', 'handle_result TEXT');
  // T02164：AI 摘要的生成时刻（ISO）——摘要视图强制标注「更新时间」，据此判断摘要相对任务变更是否老旧
  ensureColumn('tasks', 'ai_summary_at', 'ai_summary_at TEXT');
  // T00566：AI 处理状态动画（'' 已读/无 | running 运行中 | failed 运行失败 | unread 未读）
  ensureColumn('tasks', 'ai_state', "ai_state TEXT DEFAULT ''");
  // T01057-FR1.2：失败重试计数——手动重试时 +1，任务行显示「重试×N」，历史保留在 handle_result 追加段
  ensureColumn('tasks', 'retry_count', 'retry_count INTEGER NOT NULL DEFAULT 0');
  // T01058-FR2.1：计划行 AI 复杂度评级（1~5，≥4 标红提示建议拆分）；PRD 导入时 AI 输出
  ensureColumn('plan_tasks', 'complexity', 'complexity INTEGER');
  // T01073 后续：①循环任务 cron 表达式（精确到时刻；空=按 freq 粗粒度调度，列在 CREATE 段已含 cron_expr 的库无需重复）
  ensureColumn('recurring_rules', 'cron_expr', "cron_expr TEXT DEFAULT ''");
  // T05817/T05820：创建时是否立即生成首份（1=立即，0=按 cron 首次计划时刻）；老规则默认保持立即生成
  ensureColumn('recurring_rules', 'first_run_immediate', 'first_run_immediate INTEGER NOT NULL DEFAULT 1');
  // T05823：引导式「每 N 天 / 每 N 周」间隔值；freq=interval_days / interval_weeks 时生效
  ensureColumn('recurring_rules', 'interval_n', 'interval_n INTEGER NOT NULL DEFAULT 1');
  // T01073 后续：②API Token 权限范围——read=只读凭据（仅放行 GET，含 MCP 写操作）、write=读写（默认，兼容既有凭据）
  ensureColumn('api_tokens', 'scope', "scope TEXT NOT NULL DEFAULT 'write'");
  // T00620：AI 状态变更时间（ISO 字符串）——两个用途：
  // 1) running 超时（Agent 中断/崩溃无兜底）→ 读取时惰性置 failed；
  // 2) 标记"是否被 AI 处理过"——'' 状态（用户已读清空）时保留该时间戳不丢，
  //    据此让 MCP 只在"从未处理过"的任务上自动置 running（避免抹掉 unread/failed 终态）。
  ensureColumn('tasks', 'ai_state_at', "ai_state_at TEXT DEFAULT ''");
  // T00620：ai_state 索引——支撑 running 超时的轻量探测（读取路径每次都要判断是否有过期项）
  db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_ai_state ON tasks(ai_state)");
  // T00577：派生待办溯源——记录原任务编号（如 T00422），AI 处理完成后自动把派生单结论整合回原任务
  ensureColumn('tasks', 'derived_from', 'derived_from TEXT');
  // T02949：派生单裁决——ruling_state('' 无 | '待裁决' | '已裁决') / ruling_result(裁决内容：选项值或自定义文本)
  // / ruling_at(ISO 时刻)。走独立列而非塞 status：status 只有待办/已完成两态，被列表筛选/计数/看板依赖，塞了破坏既有业务逻辑
  ensureColumn('tasks', 'ruling_state', "ruling_state TEXT DEFAULT ''");
  ensureColumn('tasks', 'ruling_result', "ruling_result TEXT DEFAULT ''");
  ensureColumn('tasks', 'ruling_at', 'ruling_at TEXT');
  // T00776：父子任务进度汇总（TaskService.syncPlanOnStatusChange 按子任务完成比例回写父任务 progress）——
  // T00450 引入父子层级时漏加该列，首个「有父任务的任务标 done」即触发 no such column: progress 500
  ensureColumn('tasks', 'progress', 'progress INTEGER NOT NULL DEFAULT 0');
  // T00719：搁置任务——shelved=1 的任务从待办/已完成列表与 MCP 查询中隔离（不计入待办上下文），仅出现在搁置列表
  ensureColumn('tasks', 'shelved', 'shelved INTEGER DEFAULT 0');
  // T00764：节假日类型（'holiday'=放假日 | 'overtime'=加班日，周末/节假日调来上班按工作日排期）
  ensureColumn('holidays', 'kind', "kind TEXT DEFAULT 'holiday'");
  // T00587：模型配置归档（删除按钮改归档）——软删保留记录，列表默认隐藏
  ensureColumn('ai_tools', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  // T00589：历史资产（组织过程资产沉淀，与归档=软删除语义区分）——history_at 非空即已入历史资产
  ensureColumn('tasks', 'history_at', 'history_at TEXT');
  ensureColumn('plan_tasks', 'history_at', 'history_at TEXT');
  // T00662：需求跟踪矩阵关联——计划/待办以 JSON 数组保存关联的需求 id（多对多）
  ensureColumn('plan_tasks', 'req_ids', 'req_ids TEXT');
  ensureColumn('tasks', 'req_ids', 'req_ids TEXT');
  // T05208（裁决方案 B）：主 PRD ↔ 设计/测试文档的显式关联边（老库幂等补列，存量行默认 ''）。
  // 索引必须在补列之后建：放进 DDL 块会在老库上先于补列执行，触发 no such column。
  ensureColumn('prd_docs', 'related_prd_id', "related_prd_id TEXT NOT NULL DEFAULT ''");
  db.exec("CREATE INDEX IF NOT EXISTS idx_prd_docs_related ON prd_docs(related_prd_id)");
  // T01268（PRD §5.3）：AI 编排大脑——tasks 增量列（ensureColumn 幂等补列，兼容既有库，NFR-4）。
  // monitor_ready=待外部平台拉取的就绪标记（FR-3.1）；monitor_preferred_platform=REDISPATCH 偏好平台（FR-3.4）；
  // monitor_retry=监督器重试计数（FR-4.2）；exec_session_id=关联 exec_sessions.id（FR-1.2）
  ensureColumn('tasks', 'monitor_ready', 'monitor_ready INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tasks', 'monitor_preferred_platform', 'monitor_preferred_platform TEXT');
  ensureColumn('tasks', 'monitor_retry', 'monitor_retry INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tasks', 'exec_session_id', 'exec_session_id TEXT');
  // T06056：老库幂等补列——progress 是否由平台显式上报（0=未上报，面板显示「待上报」而非 0%）
  ensureColumn('exec_sessions', 'progress_reported', 'progress_reported INTEGER NOT NULL DEFAULT 0');
  // 就绪任务拉取按 monitor_ready 过滤（mtask_list_ready_tasks），加索引避免全表扫描
  db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_monitor_ready ON tasks(monitor_ready)");
  /* T06244（十期 · 派发入口与自动触发）：任务级派发闸门与最近一次审计回显。
     dispatch_auto=NULL 表示跟随全局，老任务保持 NULL 即零回归；0 是硬闸，即使全局开启也不自动派发。 */
  ensureColumn('tasks', 'dispatch_auto', 'dispatch_auto INTEGER');
  ensureColumn('tasks', 'dispatch_last_at', 'dispatch_last_at TEXT');
  ensureColumn('tasks', 'dispatch_last_state', "dispatch_last_state TEXT NOT NULL DEFAULT ''");
  /* T06302（REQ-009）：日历视图到期日。ensureColumn 幂等补列，存量行默认 NULL（未排期）——
     只服务日历排布/拖拽改期，不介入列表、看板、表格与 MCP 就绪判定，既有生产口径不变。 */
  ensureColumn('tasks', 'due_date', 'due_date TEXT');
  /* T06244 / T06249：queues.kind 区分人工队列与内部派发队列。
     存量行先补 manual（保持队列页现状），再按旧命名一次性回填 relay；运行时不再依赖名称识别。 */
  ensureColumn('queues', 'kind', "kind TEXT NOT NULL DEFAULT 'manual'");
  db.exec("CREATE INDEX IF NOT EXISTS idx_queues_kind_date ON queues(kind, date DESC, created_at DESC)");
  db.exec("UPDATE queues SET kind='relay' WHERE kind='manual' AND name LIKE '监督派发（%'");
  /* T06246 / T06248：跨通道派发审计（CodeBuddy 网关 / MCP 就绪池 / 人工确认；机器值 B0/A/D），不替代 queue_jobs 的执行状态权威。
     只存展示与审计字段，不存任务正文、不存任何 token；按任务+时间与全局时间建索引。 */
  db.exec(`
    CREATE TABLE IF NOT EXISTS dispatch_attempts (
      id              TEXT PRIMARY KEY,
      task_id         TEXT NOT NULL,
      task_no         TEXT,
      channel         TEXT NOT NULL,
      state           TEXT NOT NULL,
      queue_id        TEXT,
      job_id          TEXT,
      ticket          TEXT,
      fallback_reason TEXT DEFAULT '',
      detail          TEXT DEFAULT '',
      actor           TEXT NOT NULL,
      idempotency_key TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dispatch_attempts_task_time
      ON dispatch_attempts(task_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dispatch_attempts_time
      ON dispatch_attempts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dispatch_attempts_idem
      ON dispatch_attempts(idempotency_key);
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_dispatch_due ON tasks(status, monitor_ready, dispatch_last_at)");
  // T00763：需求行关联的 PRD 文档 id（导入时若携带 PRD 原文则回填，供矩阵查看与 AI 上下文反查）
  ensureColumn('prd_requirements', 'prd_id', 'prd_id TEXT');
  // T00770：PRD 文档状态流转——'prd'=草稿/评审中 | 'confirmed'=确认版（进入需求跟踪矩阵的正式基线）
  ensureColumn('prd_docs', 'status', "status TEXT NOT NULL DEFAULT 'prd'");
  // T04897：文档类型——'prd'=需求正文 | 'design'=设计文档 | 'test'=测试用例；存量行回填默认 'prd'
  ensureColumn('prd_docs', 'doc_kind', "doc_kind TEXT NOT NULL DEFAULT 'prd'");
  // T06417：PRD 关联 HTML Demo——元信息随文档行持久化，文件本体落 DATA_DIR/prd-demos/<project>/<prd>/；
  // demo_path 存相对 DATA_DIR 的路径，避免把绝对路径写死（数据目录迁移后仍可解析）
  ensureColumn('prd_docs', 'demo_filename', "demo_filename TEXT NOT NULL DEFAULT ''");
  ensureColumn('prd_docs', 'demo_path', "demo_path TEXT NOT NULL DEFAULT ''");
  ensureColumn('prd_docs', 'demo_size', 'demo_size INTEGER NOT NULL DEFAULT 0');
  ensureColumn('prd_docs', 'demo_mime', "demo_mime TEXT NOT NULL DEFAULT ''");
  ensureColumn('prd_docs', 'demo_updated_at', "demo_updated_at TEXT NOT NULL DEFAULT ''");
  // T00821：同源生成批次标识——同一份 AI 生成多次「确认录入」据此覆盖同一条而非重复新建；空=未参与覆盖（不改动其它业务）
  ensureColumn('prd_docs', 'origin_hash', "origin_hash TEXT DEFAULT ''");
  // T00769：问题级别——blocker=🔴阻塞 | suggested=🟡建议 | info=🟢提示 | custom=用户自定义（空=未分级）
  ensureColumn('prd_issues', 'level', "level TEXT DEFAULT ''");
  // T00817：AI 建议——针对该问题的建议选项（"选项A：… / 选项B：…"），辅助决策；空=暂无建议
  ensureColumn('prd_issues', 'suggestion', "suggestion TEXT DEFAULT ''");
  // T02218：软删除——删除改为逻辑删除（deleted_at 非空=已删），列表/回写等消费方过滤；
  // 数据保留，可由管理员在「设置 → 数据维护」把 deleted_at 置空恢复
  ensureColumn('prd_issues', 'deleted_at', "deleted_at TEXT DEFAULT ''");
  // T05080：PRD 文档 / 需求跟踪矩阵 / 测试用例 归档——补软删列（与 tasks/plan_tasks 同口径：标记留在原表，由归档菜单恢复或彻底删除）
  ensureColumn('prd_docs', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn('prd_docs', 'archived_at', "archived_at TEXT DEFAULT ''");
  ensureColumn('prd_requirements', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn('prd_requirements', 'archived_at', "archived_at TEXT DEFAULT ''");
  ensureColumn('test_cases', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn('test_cases', 'archived_at', "archived_at TEXT DEFAULT ''");
  // T00780：符号索引生命周期——记录建索引时的工作空间根路径，换绑/解绑时据此判定旧索引失效需清理
  ensureColumn('workspace_symbols', 'workspace', "workspace TEXT NOT NULL DEFAULT ''");
  // T00771：项目工作空间根路径——项目上下文锚点（多项目可指向同一目录，仅存路径引用）；
  // 为空表示未绑定。任务菜单工作空间下拉条 / AI 上下文注入 / MCP 项目列表均消费该字段
  ensureColumn('projects', 'workspace_path', "workspace_path TEXT DEFAULT ''");
  // T00589 二轮：**项目级快照**——projects.history_at 非空即整个项目已沉淀为历史资产快照
  // （该项目在任务/计划菜单的项目列表中不再出现，内容随项目快照整体恢复或归档）
  ensureColumn('projects', 'history_at', 'history_at TEXT');
  // 历史资产列表按 history_at 倒序、且只取已沉淀行：部分索引让「列表/统计」不再全表扫 projects。
  // 判据统一写成 `history_at IS NOT NULL AND history_at <> ''`（COALESCE 形态不走索引）
  db.exec("CREATE INDEX IF NOT EXISTS idx_projects_history_at ON projects(history_at) WHERE history_at IS NOT NULL AND history_at <> ''");
  ensureColumn('projects', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  // T03209（PM-101）：看板 WIP 软上限——项目级配置，默认 10、可配 1~50；仅用于橙色提示，不阻断拖拽
  ensureColumn('projects', 'wip_limit', 'wip_limit INTEGER NOT NULL DEFAULT 10');
  backfillTaskNo();
  ensureColumn('ai_tools', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  // T00446：模型拖拽排序权重（小值在前）
  ensureColumn('ai_tools', 'sort_weight', 'sort_weight INTEGER NOT NULL DEFAULT 0');
  ensureColumn('prompts', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  // 异步队列回执：ticket=平台受理标识，submitted_at=提交时间（配合 polling 判超时用）
  ensureColumn('queue_jobs', 'ticket', 'ticket TEXT');
  ensureColumn('queue_jobs', 'submitted_at', 'submitted_at TEXT');
  // 通用需求内容指纹（T00435）：标题+正文规范化后哈希，转存时查重防重复提炼转存
  ensureColumn('req_entries', 'fingerprint', "fingerprint TEXT DEFAULT ''");
  // 项目计划归档（删除改归档）：archived=1 的计划从时间线移除但在归档菜单可恢复/彻底删除
  ensureColumn('plan_tasks', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn('plan_tasks', 'archived_at', 'archived_at TEXT');
  // T03186（PRD PM-201③）：计划行的迭代归属——单列而非关联表，天然保证「同一时间只属于一个迭代」；
  // NULL=未规划。归属历史不靠这列（改绑会覆盖），由 iteration_events 回溯。
  ensureColumn('plan_tasks', 'iteration_id', 'iteration_id TEXT');
  // T03186（PM-201④ 燃尽实际线）：计划行的完成时刻——updated_at 会被任意编辑刷新，
  // 拿它当完成时间会让燃尽线随无关改动跳变，故独立成列、仅随状态迁入/迁出 done 写清。
  ensureColumn('plan_tasks', 'completed_at', 'completed_at TEXT');
  db.exec("CREATE INDEX IF NOT EXISTS idx_plan_tasks_iteration ON plan_tasks(iteration_id)");
  // 任务父子层级（T00450 / PRD UX-3）：parent_id 指向父任务（epic→task 两级）；子任务紧随父任务展示
  ensureColumn('tasks', 'parent_id', 'parent_id TEXT');
  // 手动排序权重（T00446）：拖拽排序结果；REAL 支持插入中间位置无需整体重编；pinned 组内生效
  ensureColumn('tasks', 'user_sort', 'user_sort REAL');
  // T00463：提示词/通用需求条目拖拽排序权重（与 req_entries 既有列对齐）
  ensureColumn('prompts', 'sort_weight', 'sort_weight INTEGER NOT NULL DEFAULT 0');
  // T00837：可选的「通用需求分类」归属——指向 req_categories（独立于自身提示词分类；空=未归属）
  ensureColumn('prompts', 'req_category_id', "req_category_id TEXT DEFAULT ''");
  // T03683：收藏位——与 pinned 语义正交（置顶管排序、收藏管筛选），两页共用同一列名口径。
  // 默认 0，存量数据不因为上线新功能被凭空标成收藏
  ensureColumn('prompts', 'is_favorited', 'is_favorited INTEGER NOT NULL DEFAULT 0');
  ensureColumn('req_entries', 'is_favorited', 'is_favorited INTEGER NOT NULL DEFAULT 0');
  // T09299：提示词 / 通用需求「分组」置顶位——存量库幂等补列，默认 0 不改变原排序
  ensureColumn('prompt_categories', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  ensureColumn('req_categories', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  // T03685：通用需求条目归档——补齐与 prompts / plan_tasks 同构的归档模型（删除改归档），
  // 使此前「需求侧无归档列」而置灰的归档入口可以真正落地；archived_at 供归档页展示「归档于」
  ensureColumn('req_entries', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn('req_entries', 'archived_at', 'archived_at TEXT');
  // T09176：需求菜单批量复制待办所需可选元数据（缺失不阻塞，按映射规则留空/默认）
  ensureColumn('req_entries', 'req_no', "req_no TEXT DEFAULT ''");
  ensureColumn('req_entries', 'priority', "priority TEXT DEFAULT ''");
  ensureColumn('req_entries', 'plan_start_date', "plan_start_date TEXT DEFAULT ''");
  ensureColumn('req_entries', 'plan_end_date', "plan_end_date TEXT DEFAULT ''");
  ensureColumn('req_entries', 'owner', "owner TEXT DEFAULT ''");
  // T09176：待办侧映射字段（计划开始/截止 + 操作人作负责人/创建人）
  ensureColumn('tasks', 'start_date', "start_date TEXT DEFAULT ''");
  ensureColumn('tasks', 'assignee', "assignee TEXT DEFAULT ''");
  ensureColumn('tasks', 'created_by', "created_by TEXT DEFAULT ''");
  // 收藏筛选是「分类内只看收藏」的组合查询（GET /prompts?favorited=1），与既有 order 索引并列补一条
  db.exec("CREATE INDEX IF NOT EXISTS idx_prompts_favorited ON prompts(category_id, is_favorited)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_req_entries_favorited ON req_entries(category_id, is_favorited)");
  // T02165：控制台周期类任务的多项目范围（JSON id 数组串，空=全部项目）——
  // 任务落库后异步运行，切页/重启都要能按原范围复现取数，故范围必须持久化而非只随请求传
  ensureColumn('console_jobs', 'project_ids', "project_ids TEXT DEFAULT ''");
  // 老库 queue_jobs 的 task_id/tool_id 外键缺 ON DELETE CASCADE，删除关联任务/工具/项目时
  // 会被外键约束阻断（500）。SQLite 不支持 ALTER 外键，需整表重建，按幂等方式检测后执行
  ensureQueueJobsCascade();
  // T06076：队列回执采纳标记——记录「这条回执已写入任务处理结果」的时刻。
  // 必须放在 ensureQueueJobsCascade 之后：老库整表重建只复制固定列，先加会被重建丢掉。
  ensureColumn('queue_jobs', 'adopted_at', "adopted_at TEXT DEFAULT ''");
  // 采纳前快照（status/handle_result/ai_state 的 JSON）——撤回采纳时原样恢复，避免误采纳不可逆
  ensureColumn('queue_jobs', 'adopt_snapshot', "adopt_snapshot TEXT DEFAULT ''");
  // T08751：记录附件缩略图列（老库幂等补齐；BLOB 不参与列表查询，仅缩略图请求读取）
  ensureColumn('record_images', 'thumb', 'thumb BLOB');
  ensureColumn('record_images', 'thumb_mime', 'thumb_mime TEXT');
  // T06076 历史兼容：旧入口曾经只把回执写进 handle_result（或写错到 ai_summary），没有 adopted_at。
  // 只在「任务处理结果与回执正文逐字一致」时回填，避免把误写到 ai_summary 的旧记录当成已采纳。
  db.exec(`
    UPDATE queue_jobs
       SET adopted_at = COALESCE(finished_at, sent_at, '')
     WHERE COALESCE(adopted_at, '') = ''
       AND status = 'success'
       AND length(trim(COALESCE(response_payload, ''))) > 0
       AND EXISTS (
         SELECT 1 FROM tasks t
          WHERE t.id = queue_jobs.task_id
            AND replace(replace(trim(COALESCE(t.handle_result, '')), char(10), ''), char(13), '')
              = replace(replace(trim(COALESCE(queue_jobs.response_payload, '')), char(10), ''), char(13), '')
       )
  `);
  // T01872：需求编号项目内唯一——数据库层兜底约束（存量重复时只告警不建索引，见函数注释）
  ensurePrdReqNoUnique();
  // T04891（裁决 A）：老库 memory_review_log 的 verdict CHECK 仍是 keep/reject，需整表重建
  // 扩为 PRD §5 三分类并迁移历史映射（SQLite 无法 ALTER CHECK）
  ensureReviewLogVerdictEnum();
  // T06071（T06068 §9 Phase 0）：记忆分层/作用域/权威/双时间轴，老库幂等补列 + 回填 + 索引
  ensureMemoryLayeringColumns();
  // T06293（REQ-036 / PRD §B6）：统一 Agent Run / RunStep 增量表；不动旧队列、会话与用量表
  ensureAgentRunSchema();
  // T06299（REQ-007 / PRD §B7）：风险策略、审批暂停与不可篡改审计；依赖 Run/RunStep 表
  ensureAgentRunRiskSchema();
  // T06295（REQ-032 / PRD §A2）：可操作收件箱增量表；不动任务、执行会话与通知表
  ensureInboxSchema();
  // T06303（REQ-009 / PRD §B1）：保存视图配置表；只存筛选/排序/视图配置，不复制任务
  ensureSavedViewSchema();
  // T06304（REQ-010 / PRD §B2）：导入去重键表；来源+外部 ID 唯一，重复项跳过并报告
  ensureImportKeySchema();
  // T06305（REQ-010 / PRD §B2）：任务/项目模板与实例化记录；内置模板只读，实例可撤销
  ensureTemplateSchema();
  // T06311（REQ-038 / PRD §B9）：模型路由与成本预算增量表；不动 ai_tools/队列/用量既有列
  ensureModelRoutingSchema();
  // T01115：三张业务表补 merged_into + merge_logs 审计表（幂等）
  ensureMergeSchema();
  // T06470（十一期 M1.1）：测试地图/草稿/运行/报告增量表；纯增量、老库启动自动建表
  ensureTestSchema();
  // T06629（十一期 JMeter 性能卡）：压测运行/阶段流水/端点聚合三表；纯增量、老库启动自动建表
  ensurePerfSchema();
  // T06676（十一期 Jenkins CI/CD）：设置/Job/构建/产物/审计五表；纯增量、老库启动自动建表
  ensureJenkinsSchema();

  seedPromptCategories();
  // 移动端随手记默认归属项目（收件箱）：确定性 id，保证每次启动只创建一次
  seedInboxProject();
}

/**
 * 种子「收件箱」系统项目：移动端随手记在用户未指定默认记事项目时，任务落入此处，
 * 与桌面端共享同一 SQLite，避免引入独立移动库。id 固定，幂等。
 */
function seedInboxProject(): void {
  const db = getDb();
  const id = 'sys-inbox';
  if (db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) return;
  const t = new Date().toISOString();
  db.prepare('INSERT INTO projects (id, name, description, sort_weight, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, '收件箱', '移动端随手记默认归属项目（系统）', -1000, t, t);
}

/** 首次启动预制通用提示词分类与示例提示词（仅分类表为空时播种） */
function seedPromptCategories(): void {
  const db = getDb();
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM prompt_categories').get() as { c: number };
  if (c > 0) return;

  const t = new Date().toISOString();
  const insertCat = db.prepare(
    'INSERT INTO prompt_categories (id, name, description, sort_weight, builtin, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  );
  const insertPrompt = db.prepare(
    'INSERT INTO prompts (id, category_id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const rnd = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  const seed = (name: string, description: string, weight: number, prompts: [string, string][]) => {
    const catId = rnd();
    insertCat.run(catId, name, description, weight, t, t);
    for (const [title, content] of prompts) insertPrompt.run(rnd(), catId, title, content, t, t);
  };

  const tx = db.transaction(() => {
    seed('通用提示词', '适用于日常对话、角色设定与通用任务的基础模板', 0, [
      ['万能 AI 助手', '你是一位博学、严谨、耐心的 AI 助手。回答问题时请遵循：1. 先给出直接结论；2. 再展开关键依据与推理过程；3. 如信息不足，明确列出需要补充的信息而不是臆测。回答使用与提问相同的语言。'],
      ['结构化思考', '请以结构化方式分析以下问题：先拆解问题要素，再逐一分析，最后给出综合结论与可执行建议。问题：{在此填写问题}'],
    ]);
    seed('编程开发', '面向编码、调试与技术方案设计的提示词', 1, [
      ['代码实现', '你是资深软件工程师。请根据以下需求实现代码：{需求描述}。要求：遵循语言惯用写法，添加必要注释，考虑边界情况与错误处理，并附上简要使用说明。'],
      ['Bug 排查', '以下代码出现了异常行为：{异常描述}。请分析可能的根因，按可能性从高到低列出，并给出对应的修复方案与验证方法。相关代码：\n{粘贴代码}'],
    ]);
    seed('代码评审', '用于 AI 辅助 Code Review 的提示词', 2, [
      ['代码评审', '请以严格评审者的视角审查以下代码，重点关注：1. 逻辑正确性与边界情况；2. 安全漏洞（注入、越权、敏感信息泄露）；3. 性能问题；4. 可读性与可维护性。对每个问题标注严重程度（高/中/低）并给出修改建议。代码：\n{粘贴代码}'],
    ]);
    seed('文档写作', '技术文档、需求说明与变更记录类提示词', 3, [
      ['README 生成', '请根据以下项目信息生成一份 README：包含项目简介、核心功能、技术栈、快速开始、目录结构说明。语言简洁专业。项目信息：{填写项目信息}'],
    ]);
    seed('翻译润色', '中英互译与文案润色类提示词', 4, [
      ['专业翻译', '请将以下内容翻译为{目标语言}，保持专业术语准确、语句通顺自然，不遗漏也不添加信息。原文：\n{粘贴原文}'],
    ]);
  });
  tx();
}

/** 幂等补列：列不存在时 ALTER TABLE 添加 */
function ensureColumn(table: string, column: string, ddl: string): void {
  const db = getDb();
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

/**
 * T06071（T06068 §9 Phase 0）：记忆分层、作用域、权威与双时间轴。
 *
 * 兼容策略：旧库 ALTER 加列（不带 CHECK，SQLite 不能给已有表补 CHECK），
 * 随后只回填 NULL 行，重复启动不会覆盖用户/服务后续写入的显式值。
 * 新库由 CREATE TABLE 直接带默认值 + CHECK；查询侧仍以 memoryLayers.ts 兜底。
 */
function ensureMemoryLayeringColumns(): void {
  const db = getDb();
  ensureColumn('memories', 'memory_kind', 'memory_kind TEXT');
  ensureColumn('memories', 'scope', 'scope TEXT');
  ensureColumn('memories', 'authority', 'authority TEXT');
  ensureColumn('memories', 'valid_at', 'valid_at TEXT');
  ensureColumn('memories', 'invalid_at', 'invalid_at TEXT');
  ensureColumn('memories', 'expired_at', 'expired_at TEXT');
  ensureColumn('memories', 'revision', 'revision INTEGER NOT NULL DEFAULT 1');
  ensureColumn('memories', 'invalidated_reason', 'invalidated_reason TEXT');

  // 旧 type → 新分层；scope/authority 由现有字段推导；valid_at 以 created_at 为历史锚点。
  db.exec(`UPDATE memories SET memory_kind = CASE
      WHEN type = 'project' THEN 'episodic'
      WHEN type = 'feedback' THEN 'procedural'
      ELSE 'semantic' END
    WHERE memory_kind IS NULL OR memory_kind = ''`);
  db.exec(`UPDATE memories SET scope = CASE
      WHEN project_id IS NULL THEN 'product' ELSE 'project' END
    WHERE scope IS NULL OR scope = ''`);
  db.exec(`UPDATE memories SET authority = CASE
      WHEN source_kind IN ('user_said','manual') THEN 'user'
      WHEN source_kind = 'tool_output' THEN 'tool'
      WHEN source_kind = 'inferred' THEN 'inferred'
      ELSE 'system' END
    WHERE authority IS NULL OR authority = ''`);
  db.exec(`UPDATE memories SET valid_at = created_at
    WHERE valid_at IS NULL OR valid_at = ''`);
  db.exec(`UPDATE memories SET invalid_at = invalidated_at
    WHERE invalid_at IS NULL AND invalidated_at IS NOT NULL`);
  db.exec(`UPDATE memories SET revision = 1 WHERE revision IS NULL OR revision < 1`);
  db.exec(`UPDATE memories SET invalidated_reason = CASE
      WHEN superseded_by = 'capacity-overflow' THEN 'capacity-overflow'
      WHEN superseded_by = 'organize:stale' THEN 'organize:stale'
      WHEN superseded_by = 'organize:task-archived' THEN 'organize:task-archived'
      WHEN superseded_by IS NOT NULL THEN 'superseded'
      ELSE 'legacy-invalidated' END
    WHERE invalidated_at IS NOT NULL AND (invalidated_reason IS NULL OR invalidated_reason = '')`);

  // 分层/作用域/有效期各一条索引；产品维度前缀保证作用域查询仍走索引。
  db.exec("CREATE INDEX IF NOT EXISTS idx_memories_product_kind ON memories(product_key, memory_kind)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_memories_product_scope ON memories(product_key, scope)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_memories_product_validity ON memories(product_key, invalid_at, expired_at)");
}

/**
 * T04576：`ux_task_git_links` 的唯一键从 `(task_id, sha)` 扩到 `(task_id, sha, repo_sub)`。
 *
 * 不扩会让「同一 SHA 出现在两个仓库」互相顶掉：第二个仓库回写时被判幂等跳过，
 * 该任务在子仓库口径下的 `missing` 永远补不上。SQLite 不能 ALTER 索引定义，
 * 只能 DROP 后重建；旧索引名相同，按定义里是否含 `repo_sub` 判定是否要迁移。
 */
function ensureTaskGitLinkRepoSubIndex(): void {
  const db = getDb();
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_git_links'").get();
  if (!table) return;
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'ux_task_git_links'").get() as
    | { sql: string | null }
    | undefined;
  if (row && !/repo_sub/i.test(row.sql ?? '')) db.exec('DROP INDEX ux_task_git_links');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_task_git_links ON task_git_links(task_id, sha, repo_sub)');
}

/**
 * 老库任务编号回填：仅给 task_no 为空的存量任务补发编号。
 * 编号从当前已有编号的最大序号 +1 起递增，保证与后续新任务的编号不冲突。
 * 事务内逐条 UPDATE，幂等（空编号才处理，重启不重复发号）。
 */
function backfillTaskNo(): void {
  const db = getDb();
  const exist = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get();
  if (!exist) return;
  const cols = db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'task_no')) return;
  // 取当前最大序号（T 前缀后数字），纯数字正则防脏数据干扰；无存量则从 1 起
  const m = db.prepare("SELECT task_no FROM tasks WHERE task_no IS NOT NULL").all() as { task_no: string }[];
  let max = 0;
  for (const r of m) {
    const n = /^T(\d+)$/.exec(r.task_no);
    if (n) max = Math.max(max, Number(n[1]));
  }
  const rows = db.prepare('SELECT id FROM tasks WHERE task_no IS NULL').all() as { id: string }[];
  if (rows.length === 0) return;
  const upd = db.prepare('UPDATE tasks SET task_no = ? WHERE id = ?');
  db.transaction(() => {
    for (const { id } of rows) {
      max += 1;
      upd.run(`T${String(max).padStart(5, '0')}`, id);
    }
  })();
}

/**
 * T01872：需求编号项目内唯一的数据库层兜底约束。
 * 服务层 resolveReqNo 只挡走接口的新写入，SQL 迁移脚本、外部工具直改库、
 * 未来新增的批量入口仍能写出同号行——索引把这扇门也关上。
 *
 * 三点口径：
 * 1. 用**部分**唯一索引排除空值（req_no 可为 NULL/''，手工新建常留空），
 *    这样未编号的行继续共存，迁移里也无需改写用户数据做「归一」。
 * 2. 存量重复会让 CREATE 触发 SQLITE_CONSTRAINT——只告警、不建索引、下次启动自动重试，
 *    绝不静默改号（用户手里的引用编号不能被动）。清理通道是既有的矩阵重复标记（T01873）+ 改号接口。
 * 3. 索引只挡「字面同号」；REQ-01 与 REQ-001 的同一性等价判定仍由服务层 reqNoKey 守
 *    （SQLite 索引表达式做不到归一），故本约束是补漏、不替代服务层。
 */
function ensurePrdReqNoUnique(): void {
  const db = getDb();
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_prd_req_project_no
             ON prd_requirements(project_id, req_no)
             WHERE req_no IS NOT NULL AND req_no <> ''`);
  } catch (e) {
    // console.warn 由 LogService 环形缓冲捕获，前端日志页可查——迁移降级不能静默
    const groups = db.prepare(
      `SELECT project_id, req_no, COUNT(*) AS c
       FROM prd_requirements
       WHERE req_no IS NOT NULL AND req_no <> ''
       GROUP BY project_id, req_no HAVING c > 1
       ORDER BY c DESC, req_no`,
    ).all() as Array<{ project_id: string; req_no: string; c: number }>;
    const sample = groups.slice(0, 8).map((g) => `${g.req_no}×${g.c}`).join('、');
    console.warn(
      `[schema] 需求编号唯一索引未建立：库内已有 ${groups.length} 组同号行（${sample}${groups.length > 8 ? ' …' : ''}）。`
      + '请在需求跟踪矩阵把重复行改号（重复编号已行内标红、可一键定位），下次启动会自动重试。'
      + `原因：${String((e as Error).message ?? e)}`,
    );
  }
}

/**
 * 幂等迁移：老库 queue_jobs 外键缺 ON DELETE CASCADE 时整表重建。
 * SQLite 无法 ALTER 外键，唯一途径是 rename → create → copy → drop；
 * 全程包在事务里，任一步失败回滚保留原表，避免迁移中途崩溃丢数据。
 */
function ensureQueueJobsCascade(): void {
  const db = getDb();
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'queue_jobs'").get() as
    | { sql: string }
    | undefined;
  if (!row) return; // 表不存在：本次 create 已按新定义建表
  // 检测必须针对 task_id/tool_id 两列本身：旧表 queue_id 已带 CASCADE 且 REFERENCES 共 3 处，
  // 仅按「含 CASCADE + 引用计数」判断会把旧定义误判为新定义
  const ok = row.sql.includes('REFERENCES tasks(id) ON DELETE CASCADE')
    && row.sql.includes('REFERENCES ai_tools(id) ON DELETE CASCADE');
  if (ok) return;
  const tx = db.transaction(() => {
    db.exec('ALTER TABLE queue_jobs RENAME TO queue_jobs_old');
    db.exec(`
      CREATE TABLE queue_jobs_new (
        id               TEXT PRIMARY KEY,
        queue_id         TEXT NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
        task_id          TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        tool_id          TEXT NOT NULL REFERENCES ai_tools(id) ON DELETE CASCADE,
        order_index      INTEGER NOT NULL DEFAULT 0,
        status           TEXT NOT NULL DEFAULT 'queued',
        request_payload  TEXT,
        response_payload TEXT,
        error            TEXT,
        sent_at          TEXT,
        finished_at      TEXT,
        ticket           TEXT,
        submitted_at     TEXT
      );
    `);
    db.exec(`
      INSERT INTO queue_jobs_new (id, queue_id, task_id, tool_id, order_index, status,
                                  request_payload, response_payload, error, sent_at, finished_at, ticket, submitted_at)
      SELECT id, queue_id, task_id, tool_id, order_index, status,
             request_payload, response_payload, error, sent_at, finished_at, ticket, submitted_at
      FROM queue_jobs_old;
    `);
    db.exec('DROP TABLE queue_jobs_old');
    db.exec('ALTER TABLE queue_jobs_new RENAME TO queue_jobs');
  });
  tx();
  // 重建后恢复索引（索引随 DROP 一并消失）
  db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_queue ON queue_jobs(queue_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_queue_status ON queue_jobs(queue_id, status)');
}

/**
 * T04891（裁决 A）：memory_review_log 的 verdict CHECK 从 ('keep','reject')
 * 扩为 PRD §5 权威三分类 ('worth','not_worth','poor_writing')。
 *
 * SQLite 无法 ALTER CHECK 约束，只能 rename → create → copy → drop → rename（与
 * ensureQueueJobsCascade 同族），全程事务，任一步失败回滚保留原表。
 * 历史数据映射：keep→worth、reject→not_worth（已是新枚举的行原样保留），
 * 保证评审回归基线不丢、规则迭代统计口径连续（T04890 的 ruleRejectStats 已同时认
 * 'reject'/'not_worth'，迁移前后拒杀率不跳变）。
 * 幂等：按 sqlite_master 的表 DDL 是否含旧 CHECK 判定，新库/已迁移库直接跳过。
 */
function ensureReviewLogVerdictEnum(): void {
  const db = getDb();
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_review_log'").get() as
    | { sql: string }
    | undefined;
  if (!row) return; // 表不存在：本次 create 已按新定义建表
  const needMigrate = /verdict\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*verdict\s+IN\s*\(\s*'keep'\s*,\s*'reject'\s*\)\s*\)/i.test(row.sql);
  if (!needMigrate) return; // 已是三分类（或未来再扩），不动
  const tx = db.transaction(() => {
    db.exec('ALTER TABLE memory_review_log RENAME TO memory_review_log_old');
    db.exec(`
      CREATE TABLE memory_review_log_new (
        id          TEXT PRIMARY KEY,
        batch_id    TEXT NOT NULL,
        memory_id   TEXT NOT NULL,
        verdict     TEXT NOT NULL CHECK(verdict IN ('worth','not_worth','poor_writing')),
        hit_rule    TEXT,
        reviewer    TEXT,
        created_at  TEXT NOT NULL
      );
    `);
    db.exec(`
      INSERT INTO memory_review_log_new (id, batch_id, memory_id, verdict, hit_rule, reviewer, created_at)
      SELECT id, batch_id, memory_id,
             CASE verdict WHEN 'keep' THEN 'worth' WHEN 'reject' THEN 'not_worth' ELSE verdict END,
             hit_rule, reviewer, created_at
      FROM memory_review_log_old;
    `);
    db.exec('DROP TABLE memory_review_log_old');
    db.exec('ALTER TABLE memory_review_log_new RENAME TO memory_review_log');
  });
  tx();
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_review_log_batch ON memory_review_log(batch_id, created_at)');
}
