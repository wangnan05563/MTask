/**
 * 全端点压测种子脚本 v3（2026-09-18 轮次）。
 * 用法：node perf/seed/seed-v3.js            # 幂等；已播种则跳过
 *       node perf/seed/seed-v3.js --reset    # 先清空再去播种
 *
 * 相对 v2 的新增（对应 09-13 之后新增的端点）：
 *   - projects.workspace_path：给 proj-main 绑定沙箱工作空间，使 /api/workspace/* 可测
 *   - 生成工作空间文件树（perf/sandbox/ws）：600 个源码/文档文件，用于衡量 FS 检索真实成本
 *   - workspace_symbols：预置 ~4000 行索引，供 /api/workspace/symbols 查询 & LIKE 走查
 *   - prd_docs / prd_requirements / prd_issues：需求跟踪矩阵夹具
 *   - 历史资产快照：projects.history_at 非空的项目 + 其任务/计划，供 /api/history/* 可测
 *
 * 目标库：perf/sandbox/data3（与 data/data2 隔离，绝不触碰生产库 %APPDATA%\mtask\data）
 */
const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const DATA_DIR = path.join(__dirname, '..', 'sandbox', 'data3');
const WS_DIR = path.join(__dirname, '..', 'sandbox', 'ws');

if (process.argv.includes('--reset') && fs.existsSync(DATA_DIR)) {
  for (const f of fs.readdirSync(DATA_DIR)) fs.rmSync(path.join(DATA_DIR, f), { recursive: true, force: true });
}
process.env.MTask_DATA_DIR = DATA_DIR;
fs.mkdirSync(DATA_DIR, { recursive: true });

// 复用后端 initSchema 建表（含全部 CREATE TABLE / 索引 / 迁移 / 内置种子），保证与实际运行一致
const { initSchema } = require('../../server/dist/db/schema.js');
initSchema();

const db = new Database(path.join(DATA_DIR, 'mtask.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const t = new Date().toISOString();
const dayMs = 86400000;
const dayAgo = (d) => new Date(Date.now() - d * dayMs).toISOString();
const dayStr = (offset) => new Date(Date.now() + offset * dayMs).toISOString().slice(0, 10);
const P = (n) => String(n).padStart(3, '0');

// ============================================================================
// 0) 工作空间文件树（GET /workspace/search|file 的被测对象）
// ============================================================================
// 注意：必须避开 WorkspaceService.DEFAULT_IGNORE_DIRS（node_modules/dist/build/out/
// release*/coverage/.git/.workbuddy 等），否则文件会被忽略规则过滤掉，测不到真实遍历成本。
function makeWorkspaceTree() {
  if (fs.existsSync(path.join(WS_DIR, 'src'))) {
    let n = 0;
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { n++; if (e.isDirectory()) walk(path.join(d, e.name)); } };
    walk(WS_DIR);
    console.log(`[seed-v3] 工作空间已存在（约 ${n} 个条目），跳过生成`);
    return;
  }
  fs.mkdirSync(WS_DIR, { recursive: true });
  const dirs = [];
  const top = ['src', 'lib', 'services', 'docs', 'test', 'scripts', 'assets', 'config', 'internal', 'pkg'];
  for (const a of top) {
    for (let i = 0; i < 4; i++) {
      const d = path.join(WS_DIR, a, `mod${i + 1}`);
      fs.mkdirSync(d, { recursive: true });
      dirs.push({ dir: d, prefix: `${a}/mod${i + 1}` });
    }
  }
  const exts = ['.ts', '.ts', '.ts', '.js', '.md', '.py', '.json', '.yml'];
  let made = 0;
  for (const { dir, prefix } of dirs) {
    for (let f = 0; f < 15; f++) {
      const ext = exts[(f + made) % exts.length];
      const name = `${['handler', 'service', 'util', 'model', 'ctrl', 'index', 'repo', 'type'][f % 8]}_${f}${ext}`;
      const body = [
        `// ${prefix}/${name}`,
        ...Array.from({ length: 40 }, (_, i) =>
          ext === '.md' || ext === '.yml'
            ? `- item ${i}: 压测样例内容 perf-keyword-${f} 说明文本`
            : `export async function fn${i}_${f}(a: number, b: string): Promise<void> { /* line ${i} */ }`),
      ].join('\n');
      fs.writeFileSync(path.join(dir, name), body);
      made++;
    }
  }
  console.log(`[seed-v3] 工作空间文件树生成：${made} 个文件 / ${dirs.length} 个目录 → ${WS_DIR}`);
}
makeWorkspaceTree();

// 幂等哨兵
if (db.prepare("SELECT 1 FROM projects WHERE id = 'proj-main'").get()) {
  console.log('[seed-v3] 已播种，跳过');
  db.close();
  process.exit(0);
}

const insProject = db.prepare('INSERT INTO projects (id,name,description,sort_weight,created_at,updated_at) VALUES (?,?,?,?,?,?)');
const insTask = db.prepare(
  'INSERT INTO tasks (id,task_no,project_id,title,description,priority,status,verified,archived,archived_at,ai_summary,pinned,category_id,created_at,updated_at,parent_id,user_sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
);
const insCat = db.prepare('INSERT INTO task_categories (id,name,sort_weight,created_at,updated_at) VALUES (?,?,?,?,?)');
const insTool = db.prepare(
  'INSERT INTO ai_tools (id,name,type,purpose,endpoint,api_key_enc,model,temperature,max_tokens,timeout_ms,enabled,is_default_organize,is_default_develop,remark,console_url,pinned,sort_weight,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
);
const insQueue = db.prepare('INSERT INTO queues (id,name,date,status,created_at) VALUES (?,?,?,?,?)');
const insQueueJob = db.prepare('INSERT INTO queue_jobs (id,queue_id,task_id,tool_id,order_index,status,request_payload,response_payload,error,sent_at,finished_at,ticket,submitted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
const insPromptCat = db.prepare('INSERT INTO prompt_categories (id,name,description,sort_weight,builtin,created_at,updated_at) VALUES (?,?,?,?,?,?,?)');
const insPrompt = db.prepare('INSERT INTO prompts (id,category_id,title,content,pinned,sort_weight,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)');
const insReqCat = db.prepare('INSERT INTO req_categories (id,name,sort_weight,created_at,updated_at) VALUES (?,?,?,?,?)');
const insReq = db.prepare('INSERT INTO req_entries (id,category_id,title,content,pinned,sort_weight,fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
const insConsole = db.prepare('INSERT INTO console_jobs (id,title,prompt,category,period,status,answer,error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
const insPlan = db.prepare('INSERT INTO plan_tasks (id,project_id,title,description,start_date,end_date,duration_days,progress,status,assignee,sort_order,linked_task_id,archived,archived_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const insHoliday = db.prepare('INSERT OR REPLACE INTO holidays (date,name) VALUES (?,?)');
const insUsage = db.prepare('INSERT INTO ai_usage (id,tool_id,tool_name,model,kind,ok,duration_ms,content_chars,error,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
const insImage = db.prepare('INSERT INTO task_images (id,task_id,mime_type,data,created_at) VALUES (?,?,?,?,?)');
const insPrdDoc = db.prepare('INSERT INTO prd_docs (id,project_id,filename,content_md,created_at,updated_at) VALUES (?,?,?,?,?,?)');
const insPrdReq = db.prepare('INSERT INTO prd_requirements (id,project_id,req_no,title,content,source_ref,priority,status,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
const insPrdIssue = db.prepare('INSERT INTO prd_issues (id,project_id,prd_id,question,answer,status,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
const insSym = db.prepare('INSERT INTO workspace_symbols (id,project_id,path,symbol,line,kind,file_mtime) VALUES (?,?,?,?,?,?,?)');

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

db.transaction(() => {
  // ---------------- 项目 ----------------
  insProject.run('proj-main', '压测主项目', '全端点压测主项目', 0, t, t);
  insProject.run('proj-secondary', '压测副项目', '', 1, t, t);
  insProject.run('proj-tri', '压测第三项目', '', 2, t, t);
  for (let i = 1; i <= 60; i++) insProject.run(`proj-del-${P(i)}`, `删除夹具项目-${i}`, '', 90 + i, t, t);
  // 历史资产快照项目（history_at 非空 → /api/history/* 的被测数据，且不出现在常规项目列表）
  for (let i = 1; i <= 6; i++) {
    insProject.run(`proj-hist-${P(i)}`, `历史快照项目-${i}`, '已沉淀为组织过程资产', 500 + i, dayAgo(200 + i * 10), t);
    db.prepare('UPDATE projects SET history_at = ? WHERE id = ?').run(dayAgo(i * 30), `proj-hist-${P(i)}`);
  }
  // T00776：给主项目绑定工作空间（/api/workspace/* 依赖它）
  db.prepare('UPDATE projects SET workspace_path = ? WHERE id = ?').run(WS_DIR, 'proj-main');

  // ---------------- 分类 ----------------
  insCat.run('cat-perf', '压测分类', 0, t, t);
  for (let i = 1; i <= 4; i++) insCat.run(`cat-extra-${P(i)}`, `辅助分类-${i}`, i, t, t);
  for (let i = 1; i <= 60; i++) insCat.run(`cat-del-${P(i)}`, `删除夹具分类-${i}`, 100 + i, t, t);

  // ---------------- 任务（活跃 500 + 归档 60 + 父子 30）----------------
  for (let i = 1; i <= 500; i++) {
    const id = `task-${String(i).padStart(4, '0')}`;
    const no = `T${String(i).padStart(5, '0')}`;
    const proj = i <= 300 ? 'proj-main' : 'proj-secondary';
    const created = dayAgo(i % 30);
    insTask.run(id, no, proj, `压测任务-${i}`, `描述-${i}`.repeat((i % 5) + 1),
      i % 4 === 0 ? 'high' : 'normal', i % 3 === 0 ? 'done' : 'todo', i % 5 === 0 ? 1 : 0,
      0, null, null, i % 7 === 0 ? 1 : 0, i % 6 === 0 ? 'cat-perf' : null,
      created, created, null, i <= 50 ? i : null);
  }
  for (let i = 1; i <= 60; i++) {
    insTask.run(`task-a${P(i)}`, `T${String(500 + i).padStart(5, '0')}`, i % 2 === 0 ? 'proj-main' : 'proj-secondary',
      `归档任务-${i}`, `归档描述-${i}`, 'normal', 'done', 0, 1, dayAgo(i), null, 0, null, dayAgo(40 + i), dayAgo(i), null, null);
  }
  for (let i = 1; i <= 5; i++) {
    insTask.run(`task-p-${P(i)}`, `T${String(561 + i - 1).padStart(5, '0')}`, 'proj-main', `父任务-${i}`, 'epic 根', 'high', 'todo', 0, 0, null, null, 0, null, t, t, null, null);
  }
  for (let i = 1; i <= 25; i++) {
    insTask.run(`task-c-${P(i)}`, `T${String(566 + i - 1).padStart(5, '0')}`, 'proj-main', `子任务-${i}`, 'epic 子项',
      'normal', i % 2 ? 'todo' : 'done', 0, 0, null, null, 0, null, t, t, `task-p-${P(((i - 1) % 5) + 1)}`, null);
  }
  // 历史快照项目内的任务（供 /api/history/list 的 N+1 路径构造足够体量）
  for (let i = 1; i <= 6; i++) {
    for (let j = 1; j <= 60; j++) {
      insTask.run(`task-h${P(i)}-${P(j)}`, `T9${i}${P(j)}`, `proj-hist-${P(i)}`, `历史任务-${i}-${j}`,
        `历史任务描述-${i}-${j}`, j % 4 === 0 ? 'high' : 'normal', j % 3 === 0 ? 'done' : 'todo',
        j % 5 === 0 ? 1 : 0, 0, null, null, 0, null, dayAgo(300 + j), dayAgo(300 + j), null, null);
    }
  }

  // ---------------- AI 工具 ----------------
  insTool.run('tool-perf', '压测工具', 'openaiCompat', 'develop', 'http://127.0.0.1:9', null, 'gpt-4o', 0.2, 4096, 60000, 1, 0, 1, '', '', 0, 0, t, t);
  insTool.run('tool-claude', '压测 Claude', 'claude', 'organize', 'http://127.0.0.1:9', null, 'claude-3-5-sonnet', 0.2, 4096, 60000, 1, 1, 0, '', '', 0, 1, t, t);
  insTool.run('tool-ollama', '压测 Ollama', 'ollama', 'develop', 'http://127.0.0.1:9', null, 'qwen2.5', 0.2, 4096, 60000, 1, 0, 0, '', '', 0, 2, t, t);
  insTool.run('tool-perf2', '压测工具-归档', 'openaiCompat', 'develop', 'http://127.0.0.1:9', null, 'gpt-4o', 0.2, 4096, 60000, 1, 0, 0, '', '', 0, 3, dayAgo(5), dayAgo(5));
  db.prepare('UPDATE ai_tools SET archived = 1 WHERE id = ?').run('tool-perf2');
  for (let i = 1; i <= 60; i++) {
    insTool.run(`tool-del-${P(i)}`, `删除夹具工具-${i}`, 'openaiCompat', 'develop', 'http://127.0.0.1:9', null, 'gpt-4o', 0.2, 4096, 60000, 1, 0, 0, '', '', 0, 100 + i, t, t);
  }

  // ---------------- 队列 + 明细 ----------------
  insQueue.run('queue-perf', '压测队列', dayStr(0), 'draft', t);
  insQueue.run('queue-2', '压测队列2', dayStr(-1), 'draft', t);
  insQueue.run('queue-3', '压测队列3', dayStr(-2), 'done', t);
  for (let i = 1; i <= 50; i++) {
    insQueueJob.run(`job-perf-${P(i)}`, 'queue-perf', `task-${String(i).padStart(4, '0')}`, 'tool-perf', i,
      i % 4 === 0 ? 'failed' : 'queued', null, null, null, null, null, null, null);
  }

  // ---------------- 提示词仓库 ----------------
  insPromptCat.run('cat-prompt-perf', '压测提示词分类', '', 0, 0, t, t);
  insPromptCat.run('cat-prompt-2', '压测提示词分类2', '', 1, 0, t, t);
  for (let i = 1; i <= 40; i++) insPromptCat.run(`cat-prompt-del-${P(i)}`, `删除夹具提示词分类-${i}`, '', 100 + i, 0, t, t);
  insPrompt.run('prompt-perf', 'cat-prompt-perf', '压测提示词', '# 压测提示词\n内容', 0, 0, t, t);
  for (let i = 1; i <= 39; i++) insPrompt.run(`prompt-${P(i)}`, 'cat-prompt-perf', `提示词-${i}`, `提示词内容-${i}`, i % 9 === 0 ? 1 : 0, i, t, t);
  for (let i = 1; i <= 60; i++) insPrompt.run(`prompt-del-${P(i)}`, 'cat-prompt-perf', `删除夹具提示词-${i}`, 'x', 0, 200 + i, t, t);

  // ---------------- 通用需求仓库 ----------------
  insReqCat.run('req-cat-perf', '压测需求分类', 0, t, t);
  insReqCat.run('req-cat-2', '压测需求分类2', 1, t, t);
  for (let i = 1; i <= 40; i++) insReqCat.run(`req-cat-del-${P(i)}`, `删除夹具需求分类-${i}`, 100 + i, t, t);
  insReq.run('req-perf', 'req-cat-perf', '压测需求', '# 压测通用需求\n内容', 0, 0, '', t, t);
  for (let i = 1; i <= 39; i++) insReq.run(`req-${P(i)}`, 'req-cat-perf', `需求条目-${i}`, `需求内容-${i}`, i % 8 === 0 ? 1 : 0, i, '', t, t);
  for (let i = 1; i <= 60; i++) insReq.run(`req-del-${P(i)}`, 'req-cat-perf', `删除夹具需求-${i}`, 'x', 0, 200 + i, '', t, t);

  // ---------------- 项目计划 ----------------
  for (let i = 1; i <= 40; i++) {
    insPlan.run(`plan-${P(i)}`, 'proj-main', `计划任务-${i}`, `计划描述-${i}`, dayStr(i * 2 - 2), dayStr(i * 2 - 1), 2,
      i % 5 === 0 ? 100 : (i * 7) % 100, i % 5 === 0 ? 'done' : 'todo', i % 3 === 0 ? '张三' : '', i, null, 0, null, t, t);
  }
  for (let i = 1; i <= 10; i++) {
    insPlan.run(`plan-a${P(i)}`, 'proj-main', `归档计划-${i}`, '', dayStr(-30 - i), dayStr(-29 - i), 2, 0, 'todo', '', 200 + i, null, 1, dayAgo(i), t, t);
  }
  for (let i = 1; i <= 40; i++) {
    insPlan.run(`plan-del-${P(i)}`, 'proj-tri', `删除夹具计划-${i}`, '', dayStr(i), dayStr(i + 1), 2, 0, 'todo', '', i, null, 0, null, t, t);
  }
  // 历史快照项目内的计划
  for (let i = 1; i <= 6; i++) {
    for (let j = 1; j <= 20; j++) {
      insPlan.run(`plan-h${P(i)}-${P(j)}`, `proj-hist-${P(i)}`, `历史计划-${i}-${j}`, '', dayStr(-400 + j), dayStr(-399 + j), 2,
        j % 3 === 0 ? 100 : 20, j % 4 === 0 ? 'done' : 'todo', '', j, null, 0, null, dayAgo(300), dayAgo(300));
    }
  }

  // ---------------- 迭代与成员事件（覆盖 /api/iterations/* 与项目燃尽） ----------------
  db.prepare('INSERT INTO project_iterations (id,project_id,name,goal,dod,start_date,end_date,status,archived,archived_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('iter-perf-001', 'proj-main', '压测迭代-1', '验证迭代查询与燃尽', '全部计划行完成', dayStr(-14), dayStr(14), 'active', 0, null, t, t);
  db.prepare('INSERT INTO project_iterations (id,project_id,name,goal,dod,start_date,end_date,status,archived,archived_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('iter-perf-002', 'proj-main', '压测迭代-已归档', '', '', dayStr(-60), dayStr(-31), 'done', 1, dayAgo(30), dayAgo(60), dayAgo(30));
  db.prepare("UPDATE plan_tasks SET iteration_id = 'iter-perf-001' WHERE id IN ('plan-0001','plan-0002','plan-0003')").run();
  db.prepare('INSERT INTO iteration_events (id,iteration_id,project_id,plan_task_id,kind,detail,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('iter-event-001', 'iter-perf-001', 'proj-main', 'plan-0001', 'attach', 'perf seed', t);

  // ---------------- 节假日 ----------------
  insHoliday.run('2026-01-01', '元旦');
  insHoliday.run('2026-02-17', '春节');
  insHoliday.run('2026-05-01', '劳动节');
  insHoliday.run('2026-10-01', '国庆节');
  insHoliday.run('2026-12-25', '删除夹具节假日');

  // ---------------- 控制台任务 ----------------
  for (let i = 1; i <= 30; i++) {
    insConsole.run(`console-${P(i)}`, `控制台任务-${i}`, `分析提示-${i}`, 'custom', 'week', 'done', `分析结果-${i}`, null, dayAgo(i % 15), dayAgo(i % 15));
  }

  // ---------------- AI 用量 ----------------
  const kinds = ['organize', 'report', 'classify', 'chat'];
  const tools = [['tool-perf', '压测工具', 'gpt-4o'], ['tool-claude', '压测 Claude', 'claude-3-5-sonnet'], ['tool-ollama', '压测 Ollama', 'qwen2.5']];
  for (let i = 1; i <= 400; i++) {
    const [tid, tname, tmodel] = tools[i % 3];
    insUsage.run(`usage-${String(i).padStart(4, '0')}`, tid, tname, tmodel, kinds[i % 4], i % 11 === 0 ? 0 : 1,
      300 + (i % 900), 200 + (i % 1500), i % 11 === 0 ? 'timeout' : null, dayAgo(i % 20));
  }

  // ---------------- 任务图片 ----------------
  for (let i = 1; i <= 10; i++) insImage.run(`img-${String(i).padStart(4, '0')}`, 'task-0001', 'image/png', PNG_1x1, t);

  // ---------------- 需求跟踪矩阵：PRD 文档 / 需求 / 待确认问题 ----------------
  for (let i = 1; i <= 6; i++) {
    const md = Array.from({ length: 120 },
      (_, n) => n === 0 ? `# PRD ${i} 压测文档` : `- 第 ${n} 节：需求背景与目标描述 ${i}-${n}`).join('\n');
    insPrdDoc.run(`prd-${P(i)}`, 'proj-main', `压测PRD-${i}.md`, md, t, t);
  }
  for (let i = 1; i <= 400; i++) {
    insPrdReq.run(`prq-${P(i)}`, 'proj-main', `R-${P(i)}`, `需求项-${i}`,
      `需求描述-${i} `.repeat(4), `PRD-${(i % 6) + 1} 第${(i % 10) + 1}节`,
      ['high', 'normal', 'low'][i % 3], ['todo', 'doing', 'done'][i % 3], i, t, t);
  }
  for (let i = 1; i <= 80; i++) {
    insPrdIssue.run(`pri-${P(i)}`, 'proj-main', `prd-${P((i % 6) + 1)}`,
      `待确认问题-${i}：该功能的边界如何处理？`, i % 4 === 0 ? `结论-${i}` : '',
      i % 4 === 0 ? 'resolved' : 'open', i, t, t);
  }

  // ---------------- 工作空间符号索引（模拟"已建索引"的稳定态） ----------------
  const wsFiles = [];
  for (const a of ['src', 'lib', 'services', 'docs', 'test', 'scripts', 'assets', 'config', 'internal', 'pkg']) {
    for (let m = 1; m <= 4; m++) {
      for (let f = 0; f < 15; f++) {
        wsFiles.push(`${a}/mod${m}/${['handler', 'service', 'util', 'model', 'ctrl', 'index', 'repo', 'type'][f % 8]}_${f}.ts`);
      }
    }
  }
  let sidx = 0;
  for (const pth of wsFiles) {
    for (let k = 0; k < 7; k++) {
      insSym.run(`ws-${String(sidx++).padStart(6, '0')}`, 'proj-main', pth, `fn${k}`, k * 5 + 1, ['function', 'class', 'const'][k % 3], 1700000000);
    }
  }

  // ---------------- 本地状态型端点夹具（全部仅在 perf/sandbox/data3） ----------------
  const insCase = db.prepare(`INSERT INTO test_cases
    (id,project_id,req_id,case_no,module,title,preconditions,expected,test_data,postconditions,priority,type,method,status,last_result,tags,source_key,source_hash,sort_order,created_at,updated_at,archived,archived_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (let i = 1; i <= 5; i++) {
    insCase.run(`testcase-perf-${P(i)}`, 'proj-main', i === 5 ? null : `prq-${P(i)}`, `TC-PERF-${P(i)}`,
      '压测模块', `压测用例-${i}`, '系统已启动', '操作成功', '{}', '无残留', 'P1', 'functional', 'manual',
      'draft', 'untested', 'perf', '', '', i, t, t, 0, null);
  }
  db.prepare('INSERT INTO case_steps (id,case_id,step_no,action,expected,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('case-step-perf-001', 'testcase-perf-001', 1, '打开页面', '页面可见', t, t);

  db.prepare('INSERT INTO project_fields (id,project_id,name,type,options,sort_weight,archived,archived_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('field-perf-001', 'proj-main', '压测自定义字段', 'text', '[]', 1, 0, null, t, t);
  db.prepare('INSERT INTO recurring_rules (id,project_id,title,description,priority,freq,next_run_at,enabled,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('recurring-perf-001', 'proj-main', '压测循环任务', '隔离沙箱', 'normal', 'weekly', dayStr(30), 1, t);
  db.prepare('INSERT INTO recurring_rules (id,project_id,title,description,priority,freq,next_run_at,enabled,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('recurring-perf-002', 'proj-main', '压测循环任务-删除', '', 'low', 'weekly', dayStr(31), 1, t);
  db.prepare('INSERT INTO api_tokens (id,name,token,scope,enabled,created_at) VALUES (?,?,?,?,?,?)')
    .run('token-perf-001', 'perf-token-update', 'perf-token-seed-001', 'read', 1, t);
  db.prepare('INSERT INTO api_tokens (id,name,token,scope,enabled,created_at) VALUES (?,?,?,?,?,?)')
    .run('token-perf-002', 'perf-token-delete', 'perf-token-seed-002', 'read', 1, t);

  const insView = db.prepare('INSERT INTO saved_views (id,project_id,name,type,config,visibility,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
  for (let i = 1; i <= 3; i++) {
    insView.run(`saved-view-perf-${P(i)}`, 'proj-main', `压测视图-${i}`, 'list', '{"filters":{},"sort":"manual"}', 'private', 'local', t, t);
  }
  db.prepare('INSERT INTO templates (id,type,name,description,schema_json,version,builtin,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('template-perf-001', 'task', '压测自定义模板', '隔离沙箱', JSON.stringify({ title: '模板任务', priority: 'normal' }), 1, 0, t, t);
  db.prepare('INSERT INTO templates (id,type,name,description,schema_json,version,builtin,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('template-perf-002', 'task', '压测删除模板', '', JSON.stringify({ title: '待删模板任务' }), 1, 0, t, t);
  db.prepare("INSERT INTO tasks (id,task_no,project_id,title,description,priority,status,verified,archived,created_at,updated_at) VALUES (?,?,?,?,?,?,'todo',0,0,?,?)")
    .run('task-template-001', 'T-PERF-TEMPLATE', 'proj-main', '模板实例专用任务', '', 'normal', t, t);
  db.prepare('INSERT INTO template_instances (id,template_id,template_type,project_id,task_ids,created_at,undone_at) VALUES (?,?,?,?,?,?,?)')
    .run('template-instance-perf-001', 'template-perf-001', 'task', 'proj-main', JSON.stringify(['task-template-001']), t, null);
  db.prepare('INSERT INTO template_instances (id,template_id,template_type,project_id,task_ids,created_at,undone_at) VALUES (?,?,?,?,?,?,?)')
    .run('template-instance-perf-002', 'template-perf-001', 'task', 'proj-main', '[]', t, null);

  db.prepare(`INSERT INTO jenkins_jobs
    (id,product_id,product_name,environment,job_name,job_full_name,repo_url,branch,install_dir,script_path,node_label,template,stages_json,config_xml,status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('jenkins-job-perf-001', 'perf-product', '压测产品', 'dev', 'perf-job', 'MTask-perf-job',
      'https://example.invalid/perf.git', 'main', 'D:/perf/sandbox/install', 'Jenkinsfile', 'perf', 'served', '{}', '<project/>', 'idle', t, t);
  db.prepare(`INSERT INTO jenkins_builds
    (id,job_id,build_number,status,stage_source,params_json,stages_json,started_at,finished_at,duration_ms,log_text,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('jenkins-build-perf-001', 'jenkins-job-perf-001', 1, 'success', 'wfapi', '{}', '[]', dayAgo(1), dayAgo(1), 1000, '[perf] build succeeded\n', t, t);
  db.prepare('INSERT INTO jenkins_artifacts (id,build_id,name,path,url,size_bytes,kind,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('jenkins-artifact-perf-001', 'jenkins-build-perf-001', 'result.txt', 'result.txt', '', 12, 'artifact', t);

  const insInbox = db.prepare(`INSERT INTO inbox_items
    (id,type,source,task_id,run_id,project_id,title,body,severity,status,assignee,event_key,event_version,unread,resolution,created_at,updated_at,claimed_at,claim_expires_at,resolved_at,last_seen_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const inboxSpecs = [
    ['audit', 'open', ''], ['claim', 'open', ''], ['convert', 'open', ''], ['force', 'open', '我'],
    ['ignore', 'open', ''], ['reopen', 'ignored', ''], ['unclaim', 'open', '我'],
  ];
  for (const [suffix, status, assignee] of inboxSpecs) {
    insInbox.run(`inbox-perf-${suffix}`, 'system', 'manual', null, '', 'proj-main', `压测收件箱-${suffix}`,
      '隔离沙箱夹具', 'warning', status, assignee, `perf-inbox-${suffix}`, '1', 1, '', t, t,
      assignee ? t : null, assignee ? dayStr(1) : null, status === 'ignored' ? t : null, t);
  }

  db.prepare('INSERT INTO exec_sessions (id,platform,session_id,task_ids,status,progress,phase,last_heartbeat,started_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('exec-perf-001', 'perf', 'session-perf-001', JSON.stringify(['task-0001']), 'completed', 100, 'done', t, dayAgo(1));
  db.prepare(`INSERT INTO agent_runs
    (id,task_id,project_id,status,trigger_type,executor,started_at,ended_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('run-perf-001', 'task-0001', 'proj-main', 'succeeded', 'manual', 'perf', dayAgo(1), dayAgo(1), t, t);
  db.prepare(`INSERT INTO agent_runs
    (id,task_id,project_id,status,trigger_type,executor,started_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('run-perf-gate-001', 'task-0002', 'proj-main', 'running', 'manual', 'perf', t, t, t);
  db.prepare('INSERT INTO agent_run_steps (id,run_id,seq,type,status,input,output,risk_level,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('run-step-perf-001', 'run-perf-001', 0, 'prompt', 'succeeded', 'perf', 'ok', 'R0', t, t);
  db.prepare('INSERT INTO agent_run_steps (id,run_id,seq,type,status,input,output,risk_level,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('run-step-perf-gate-001', 'run-perf-gate-001', 0, 'tool', 'pending', '{}', '', 'R0', t, t);
  db.prepare(`INSERT INTO agent_run_approvals
    (id,run_id,step_id,approval_step_id,project_id,risk_level,action,impact,diff,preview,requester,status,reason,expires_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('approval-perf-001', 'run-perf-001', 'run-step-perf-001', 'run-step-perf-001', 'proj-main', 'R2',
      'perf action', 'sandbox', '', '', 'perf', 'pending', '', dayStr(1), t, t);

  db.prepare('INSERT INTO task_result_history (id,task_id,prev_result,replaced_at) VALUES (?,?,?,?)')
    .run('result-history-perf-001', 'task-0003', 'previous result', t);
  db.prepare(`INSERT INTO prd_parse_failures
    (id,project_id,doc_hash,filename,chunk_index,chunk_total,chunk_start,chunk_end,reason,message,chars,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('prd-failure-perf-001', 'proj-main', 'perf-hash', 'perf.md', 0, 1, 0, 10, 'parse', 'perf failure', 10, t, t);
  db.prepare(`INSERT INTO estimate_items
    (id,project_id,plan_id,phase,unit,optimistic,likely,pessimistic,source,note,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('estimate-detached-perf-001', 'proj-main', 'plan-missing-perf', 'dev', 'man_day', 1, 2, 3, 'manual', '', t, t);

  // 真实 Git 夹具：仅初始化沙箱工作空间，不读取或改写用户仓库。
  if (!fs.existsSync(path.join(WS_DIR, '.git'))) {
    execFileSync('git', ['init', '-q'], { cwd: WS_DIR });
    execFileSync('git', ['config', 'user.name', 'MTask Perf Sandbox'], { cwd: WS_DIR });
    execFileSync('git', ['config', 'user.email', 'perf@example.invalid'], { cwd: WS_DIR });
    fs.writeFileSync(path.join(WS_DIR, 'perf-fixture.txt'), 'MTask isolated performance fixture\n');
    execFileSync('git', ['add', 'perf-fixture.txt'], { cwd: WS_DIR });
    execFileSync('git', ['commit', '-q', '-m', 'perf fixture'], { cwd: WS_DIR });
  }
  const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: WS_DIR, encoding: 'utf8' }).trim();
  db.prepare('INSERT INTO task_git_links (id,task_id,sha,repo_sub,workspace_path,source,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('git-link-perf-001', 'task-0001', gitSha, '', WS_DIR, 'agent', t);
  db.prepare('INSERT INTO task_git_links (id,task_id,sha,repo_sub,workspace_path,source,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('git-link-perf-002', 'task-0002', gitSha, '', WS_DIR, 'manual', t);

  // ---------------- 应用设置 ----------------
  db.prepare('INSERT OR REPLACE INTO app_settings (key,value) VALUES (?,?)').run('defaultNoteProjectId', 'proj-main');

  // ---------------- 本地 memory / perf 结果探针夹具 ----------------
  db.prepare('INSERT INTO projects (id,name,description,sort_weight,product_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('proj-memory', '压测记忆项目', '隔离 memory CRUD 夹具', 900, 'perf-product', t, t);
  db.prepare('INSERT INTO projects (id,name,description,sort_weight,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run('proj-reattach', '压测标签挂回项目', '隔离孤儿标签夹具', 901, t, t);
  const insMemory = db.prepare(`INSERT INTO memories
    (id,product_key,project_id,type,title,content,tags,source_kind,memory_kind,scope,authority,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insMemory.run('mem-perf-001', 'perf-product', 'proj-memory', 'reference', '压测记忆',
    '用于隔离沙箱的单发更新与删除探针', '["perf"]', 'manual', 'semantic', 'project', 'user', t, t);
  insMemory.run('mem-perf-orphan', 'perf-orphan', null, 'reference', '压测孤儿记忆',
    '用于隔离沙箱的标签挂回探针', '["perf"]', 'manual', 'semantic', 'product', 'user', t, t);
  const perfSnapshot = JSON.stringify({ mode: 'jmeter', target: { baseUrl: 'http://127.0.0.1:39899' }, threads: 1, durationSec: 1 });
  db.prepare(`INSERT INTO perf_runs
    (id,project_id,mode,target_base_url,sandbox_enabled,sandbox_port,scenario,jmx_path,jmx_sha256,
     threads,ramp_sec,duration_sec,config_snapshot,status,stage,started_at,finished_at,samples,
     err_rate_assert,err_rate_http,err_rate_defect,p50_ms,p95_ms,p99_ms,avg_ms,tps_avg,gate_result,
     created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('perf-run-completed', 'proj-main', 'jmeter', 'http://127.0.0.1:39899', 1, 39899, 'read',
      'perf/smoke.jmx', 'perf-fixture-sha256', 1, 0, 1, perfSnapshot, 'succeeded', 'done', dayAgo(1), dayAgo(1),
      10, 0, 0, 0, 5, 10, 15, 6, 10, 'pass', 'perf', t);
})();

const counts = {};
for (const tbl of ['projects', 'tasks', 'task_categories', 'ai_tools', 'queues', 'queue_jobs', 'prompt_categories',
  'prompts', 'req_categories', 'req_entries', 'plan_tasks', 'holidays', 'console_jobs', 'ai_usage', 'task_images',
  'prd_docs', 'prd_requirements', 'prd_issues', 'workspace_symbols', 'memories', 'perf_runs']) {
  try { counts[tbl] = db.prepare(`SELECT COUNT(*) c FROM ${tbl}`).get().c; } catch { counts[tbl] = 'n/a'; }
}
console.log('[seed-v3] 完成:', JSON.stringify(counts));
db.close();
