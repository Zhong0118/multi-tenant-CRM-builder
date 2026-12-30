# 本地开发与演示

[项目首页](../../README.md) · [工程入口](../../HANDOFF.md) · [角色与业务流程](../product.md)

使用 Node.js 24、pnpm 11.19.0、PostgreSQL 18 与 Redis 7.4。以下命令从仓库根目录执行。API、Worker 和 Prisma 读取根目录的本地配置。Web 的 `NEXT_PUBLIC_API_ORIGIN`、`API_ORIGIN` 默认均指向 `http://localhost:3001`。更改端口时为 Web 进程单独设置这两项。

## 文件正文

应用最新迁移后，上传后可立即下载，离线 Worker 自动提取 UTF-8 TXT、Markdown、CSV、文字版 PDF、DOCX、XLSX 和 PPTX。PDF 需要 `pdftotext`，macOS 可用 `brew install poppler`，Debian 可用 `apt-get install poppler-utils`。用 `pdftotext -v` 检查 Worker 进程使用的环境。Docker 运行镜像已声明该依赖。单份正文上限 1 MiB，结构信息 512 KiB。PDF 最多 200 页、5 秒。Office 和 CSV 限 10 秒。压缩包最多 1,500 项、单项展开 12 MiB、合计 32 MiB，拒绝加密、宏和高压缩比。工作簿最多 10 张表，每表或 CSV 最多 500 行 × 30 列，CSV 单条记录最多 64 KiB，PPTX 最多 100 页。超限、扫描件或解析工具缺失时可下载原件。

在「文件与知识库」搜索正文，点高亮片段可定位命中版本。视口宽度达到 1200 像素时，右侧默认预览首条结果，点其他行可切换。只读取当前选中且允许阅读的版本，预览不会调用模型。点「详情与版本」或「打开资料」查看操作，点「收起预览」展开表格各列。在窄屏或收起预览后，点文件名直接打开详情，已解析的正文随详情展开。

旧资料不会自动回填。具备管理权限的人可在版本记录里点「补解析」「解析正文」或「重新解析」。已有正文在重试期间和失败后仍可阅读。设置 `FILE_TEXT_ENABLED=false` 并重启 API 和 Worker 可保留文件名搜索和原件下载，停用正文提取、检索、阅读和知识库。已有收录会保留。

### 按需识别文字

1. 应用迁移 0093，确认 `pdfinfo -v`、`pdftoppm -v` 和 `pdftotext -v` 可用。仅需普通 PostgreSQL。平台测试并分配 vision 模型，填写输入、输出单价，给目标套餐勾选「文档文字识别（OCR）」。
2. API 与 ai-worker 使用 `FILE_TEXT_ENABLED=true`、`FILE_OCR_ENABLED=true`，共享受限数据库、Redis、附件目录和模型密钥环。运行 `pnpm --filter @crm/api ai-worker:dev`。默认按开关选择任务，手动指定 `BACKGROUND_WORKER_KINDS` 时仅可选已启用的 `FILE_OCR`、`KNOWLEDGE_EMBED`，同时选择用逗号分隔。离线 worker 不读取模型配置。
3. 在文件中心打开可管理的 JPEG、PNG、WebP 或离线解析提示未发现文字层的 PDF（含记录附件）。点「识别文字（OCR）」核对版本、供应商、模型和费用后确认。静态原图上限 3200 万像素，PDF 最多 10 页，超过请拆分。渲染目标 150 DPI，长边最多 1800 像素，每页 JPEG 最多 1 MiB，Poppler 每个进程限 5 秒。每页视觉调用限 45 秒、最多 4096 输出 token。按请求字节数含图片编码保守预留输入额度，实际用量按账本结算。
4. 任务进度按已完成页显示。额度不足时补足后继续，限流时自动退避。暂停保留完成页，取消清除临时页，重新发起会重新计费。请核对原件，尤其是表格、编号和金额。

离线回归在专用测试库运行 `pnpm --filter @crm/api test:e2e --runTestsByPath test/document-ocr.e2e-spec.ts`，使用合成图片、PDF 和模拟模型。在已安装可选向量 SQL 的独立测试库加 `TEST_FILE_VECTORS=true` 验证自动建索引入队。

### 收录与查找条款

1. 在「全部文件」打开文件详情。选择版本记录中的「加入公司知识库」或「加入我的知识库」。只有已解析且符合收录条件的版本才显示按钮。库内少于 4 份资料且未设置搜索或筛选条件时，还可直接从「近期可收录的文件」选择。个人库由本人操作，公司库由公司管理员操作。这里从最近 20 份可见来源文件中最多列出 3 份符合条件的版本，找不到时回到「全部文件」查找。
2. 公司管理员可收录生效的公司资料。个人文件、获准读取的业务表资料和记录附件可收录到本人在这家公司的知识库。选择已有分类或输入新分类，最多 40 字，留空会归到「未分类」。
3. 在相应知识库选择分类，输入「审批 退款」可找到两词不相邻的段落。只命中部分词的结果也可能出现。知道合同号时可搜「HT-2026-0038 退款」，要求完整编号匹配。点击片段核对命中版本、章节、起始段落和 PDF 页码。仅标题或文件名命中时从开头阅读。
4. 标注「正文仅支持原文匹配」的旧资料由公司库管理员或私人引用本人打开，点击「补建关键词索引」。补建只处理当前版本，保留原分类。完成后重新搜索即可查看定位。
5. 需要调整时打开该版本，点「调整分类」或「移出知识库」。移出不删除原件。公司新版生效后请重新核对并收录，旧版不会自动恢复。记录附件引用随原有权限变化，恢复阅读权限后仍可使用原引用。

### 可选的语义检索

默认关闭，普通上传、收录、关键词查找和刷新均不会发送资料。需要试用时按以下顺序操作。

1. 先按[镜像和扩展说明](../deployment/internal-trial-runbook.md#可选的知识库向量检索)在开发库安装可选 SQL 并开启 API 开关。平台管理员在「系统设置 → AI 模型」分配通过校验的 1,024 维向量模型，配置密钥与输入单价。在目标公司套餐勾选「知识库语义检索」和「知识库向量索引」，核对可用额度。只开检索时不能新建索引。
2. 企业管理员在「公司知识库 → 语义检索设置」核对供应商和模型。确认资料外发范围、处理地域、保留期及费用后再允许使用。授权覆盖公司库和本公司成员的个人库。更换模型分配后需重新授权，即使新模型维度相同。
3. 设置 `FILE_VECTOR_ENABLED=true`，重启 API 和离线 worker，再用 `pnpm --filter @crm/api ai-worker:dev` 启动独立进程，编译后可用 `ai-worker:start`。沿用相同的 `DATABASE_URL`、`REDIS_URL`、`AI_MODEL_KEYRING`。只启用向量时默认领取 `KNOWLEDGE_EMBED`。没有消费者时任务保持排队。打开已收录版本，确认「建立语义索引」后关闭页面，重新打开检查进度。每批最多 10 段，可暂停、继续或取消。额度不足暂停，补足后点「继续」。上游限流自动退避。
   在「语义检索设置」按需开启「新收录资料自动后台建索引」。公司库由管理员开启，个人库由本人独立开启。老授权不自动开启，开启后新收录、补建关键词索引或重解析重建分块会发送有效正文。删除语义索引后同一引用不再自动重建。
4. 在对应知识库选择分类，点击「语义检索」。弹窗默认「混合检索」，兼顾关键词与相近表达，标注每份资料的命中方式。识别到 `HT-2026-0038` 这类完整编号时只在库内精确查找。切换「仅语义」会只查已建语义索引的资料。确认后如需调用模型，仅发送本次检索内容。搜索框同步显示确认的检索词，点「返回列表」恢复原来的关键词和列表，不会重新调用模型。最多显示 20 份候选，点开核对原文。两种模式均不生成答案。
5. 「删除语义索引」保留原件和关键词索引。「移出知识库」同时删除该引用的向量。暂停授权保留已建向量。失去原件访问权后，该资料不再参与检索。

本地回归可使用[专用测试库](#回归测试)和模拟模型。在隔离测试库完成常规迁移和可选 SQL 后，设置两个测试数据库 URL，运行 `TEST_FILE_VECTORS=true pnpm --filter @crm/api test:e2e --runInBand --runTestsByPath test/file-semantic.e2e-spec.ts`。该用例不需要真实密钥。

#### 可选的知识库精排

迁移 0092 后，在平台模型页为模型声明「精排模型」，填写输入单价并测试、分配。硅基流动等兼容接口用自定义 HTTPS 基址，服务追加 `/rerank`。百炼预设的 `/compatible-mode/v1` 自动映射到同域的 [DashScope 原生排序接口](https://help.aliyun.com/zh/model-studio/text-rerank-api)，也可填写完整原生地址。为公司套餐添加「对话助手」和「知识库精排」。在租户授权页核对模型并开启「企业知识库 AI 问答」。精排可用于关键词候选，无需 pgvector。

#### 离线复现检索对照

使用同样的专用本地测试库和 `TEST_DATABASE_URL`、`TEST_DATABASE_ADMIN_URL`。脚本使用并清理 E2E 固定租户，请单独运行。在已装可选向量 SQL 的专用库上直接执行 `pnpm --filter @crm/api eval:knowledge`，默认以字符计数向量和二字重叠分数验证流程，不代表模型效果。要使用真实离线向量，提前准备 [Qwen3-Embedding-0.6B 的固定版本](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/tree/97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3) 的 `config.json`、`tokenizer.json`、`tokenizer_config.json` 和 `model.safetensors`，将目录设为 `MODEL_DIR`。以下命令在项目根目录执行，Python 仅用于本地评测。

```bash
work=$(mktemp -d)
uv venv --python 3.12 "$work/venv"
uv pip install --python "$work/venv/bin/python" --only-binary=:all: torch==2.8.0 transformers==4.57.3 'numpy<2.4'
HF_HUB_OFFLINE=1 "$work/venv/bin/python" apps/api/test/evals/knowledge/embed.py "$MODEL_DIR" "$work/vectors.json"
pnpm --filter @crm/api eval:knowledge "$work/vectors.json"
```

[样例](../../apps/api/test/evals/knowledge/samples.json)含 24 篇单段正文、31 条正例和 4 条负例。第一个可选参数是以正文或检索词为键、1,024 维数组为值的 JSON 文件。第二个参数可提供预计算精排分数，格式为 `{"检索词":{"文档标题":0.95}}`，应覆盖每个候选，分数越高越优先。使用绝对路径。脚本等待后台解析，核对分块与向量输入，以员工身份比较关键词、语义、混合与混合加精排。每种取前 12 项，完整编号在两个混合模式均只查关键词。输出逐题排名、正例首位和前三命中数、平均倒数排名（未命中计零）、负例空命中率以及 p50/p95 毫秒数，耗时不含模型推理、计费和 HTTP。[口径和局限](../ai-roadmap.md#4d-本地检索对照)随参数调整同步更新。临时目录内的虚拟环境和向量可在运行后删除。

### 查知识库并核对回答

1. 部署完成[迁移 0075](../../packages/database/prisma/migrations/0075_knowledge_answer_access/migration.sql)，已启用文件正文和对话助手，并有可用文字模型。租户管理员在「助手 → 查知识库」中检查供应商、模型、地域、保留与费用条件，按公司政策授权。此授权独立于向量检索，普通关键词选段无需 pgvector。
2. 在对话、记录助手或记录详情的「帮我写」中点「查知识库」。选择公司库或我的知识库，输入 180 字以内的问题。默认用关键词在库内查询。若另有向量授权，可勾选混合检索，此时可能先向向量模型发送问题并计费。
3. 在最多 8 份候选资料中检查版本与正文，勾选 1 至 3 段。点「确认发送并回答」才向文字模型发送问题和勾选片段，按对话助手计费。预览 10 分钟后失效，编辑问题、切库或授权改变后请重新选择。普通对话仅在另行开启企业知识库 AI 问答后可自动查库。
4. 点回答下的资料名称核对原版本和位置。金额、币种、时限和例外都要核对原文。有冲突时核对两方，证据不足时补选资料。助手只从本次选择中摘录句子，无法判断库中是否还有未选择的例外。引用保留在本人会话中，不会自动写入草稿或业务记录。

停用问答可在「查知识库」中暂停文字模型授权。原件撤回、换版、移出库或阅读权变化后，重开会话时会重新核验，失效的回答不再展示原句。平台和公司管理员不能凭管理身份打开员工的私人会话。

### 模型域名预检

关键词预览成功、确认回答后返回 502 时，先区分本地连接失败和供应商返回的 HTTP 错误。在 API 所在的网络环境中，从仓库根目录执行以下检查。将最后一个参数换成实际模型域名，只填主机名。这条命令只做 DNS 解析和公网地址校验，不加载模型配置，也不提交问答。

```sh
cd apps/api && node -r ts-node/register/transpile-only -e '
  const { resolvePublicAddresses } = require("./src/modules/ai/governance/model-transport")
  resolvePublicAddresses(process.argv[1]).then(
    rows => console.log("公网地址校验通过", rows.length),
    err => { console.error(err.code); process.exitCode = 1 }
  )
' api.deepseek.com
```

- `DNS_FAILED` 表示解析失败。检查 API 所在主机或容器的解析服务。
- `NON_PUBLIC_ENDPOINT` 表示缺少可用地址，或结果中含非公网地址。若代理的 Fake-IP 模式返回 `198.18.0.0/15` 中的地址，在获准的开发环境中让该域名返回真实公网地址，再运行预检。不要放开保留网段、固定 CDN 地址或关闭 TLS 校验。
- 预检通过仅说明地址符合要求。再核对 TLS 连接和供应商 HTTP 状态。关键词选段后回答使用文字模型，不需要配置向量模型。

## 第一次启动

```bash
# 保留工作树已有的配置
test -f .env || cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm --filter @crm/contracts --filter @crm/database build
```

确认两个数据库 URL 都指向本机开发库。默认 Compose 映射 PostgreSQL 5432 和 Redis 6379，只在可信开发环境中启动。需要产品截图数据时，直接按下一节操作。空白起步运行以下命令。

```bash
pnpm --filter @crm/database prisma:migrate:deploy
pnpm dev
```

`pnpm dev` 同时启动导入与解析共用的离线 Worker。磁盘模式下确保 API 与 Worker 的 `ATTACHMENTS_STORAGE_DIR` 指向同一目录。分开启动 Web 和 API 时，另用 `pnpm --filter @crm/worker dev` 启动消费者。导入任务需要迁移 0083 和受限角色 `crm_app`。详见[导入进程说明](../deployment/internal-trial-runbook.md#后台导入进程)。

[知识库二期作业](../architecture.md#文件与知识库后台作业)需要 0087 至 0089。也可运行 `pnpm --filter @crm/api worker:dev`，脚本只加载本地离线设置。用下文的专用测试库完成迁移后，可运行 `pnpm --filter @crm/api test:e2e --runTestsByPath test/background-jobs.e2e-spec.ts test/record-import-jobs.e2e-spec.ts`，测试会等待一次真实的 20 秒续租。

单独调试解析可用 `pnpm --filter @crm/api bg-worker:dev` 或构建后用 `pnpm --filter @crm/api bg-worker:start`。配置受限的 `DATABASE_URL` 和独立的 `BACKGROUND_WORKER_HEARTBEAT` 文件路径。`BACKGROUND_WORKER_KINDS` 只填 `FILE_PARSE`。空配置、未注册类型和混合网络边界均拒绝启动。

打开 [Web](http://localhost:3000)、[API 存活检查](http://localhost:3001/api/v1/health)、[依赖就绪检查](http://localhost:3001/api/v1/health/ready) 或[非生产 API 文档](http://localhost:3001/api/docs)。本地验证码见自己配置的 `DEV_VERIFICATION_CODE`，生产必须接入真实短信服务。

先在注册页验证本地测试账号，再在新终端中为它授权。将 `LOCAL_ADMIN_PHONE` 设置成刚注册的测试号码。

```bash
set -a
source .env
set +a
pnpm --filter @crm/api platform-admin:grant -- \
  --phone "${LOCAL_ADMIN_PHONE:?请指定本地已验证的测试账号}" \
  --reason "初始化本地平台管理员"
```

## 复现产品演示

只在隔离的本机开发环境执行。以默认 Compose 为例，以下命令创建专用库。已有同名库时先确认用途，可直接使用已有演示或另启隔离的数据库实例。脚本拒绝生产环境、非回环地址、URL 查询参数、其他库名，以及已有用户或公司的库。示例连接只用于本机默认 Compose。

```bash
docker compose exec -T postgres createdb -U crm -O crm crm_showcase
export DATABASE_ADMIN_URL=postgresql://crm:crm@127.0.0.1:5432/crm_showcase
export DATABASE_URL=postgresql://crm_app:crm_app@127.0.0.1:5432/crm_showcase
pnpm --filter @crm/database prisma:migrate:deploy
# 在本机密码管理器中生成至少 12 位的独立随机演示密码
read -rs CRM_SHOWCASE_PASSWORD
export CRM_SHOWCASE_PASSWORD
pnpm --filter @crm/api demo:seed -- --showcase
unset CRM_SHOWCASE_PASSWORD
pnpm dev
```

演示账号使用刚输入的密码。命令只打印合成账号和公司概要，不回显演示密码。保留两个数据库环境变量再启动开发服务，另开终端时重新设置。若要长期保留开发配置，可只在该工作树被忽略的 `.env` 中设置这两个 URL。不要将管理员 URL 或演示口令传入浏览器构建变量。

- 平台账号见 `platformAdmin`。另五家公司有待接受、过期、已接受等首管邀请，账号见 `invitedAdmins`。在演示环境内核对开通条件，避免连真实短信或邮件渠道。
- 星云科技演示公司有 2 名管理员和 8 名员工。使用 `accounts` 的首个管理员和首个员工，分别打开管理与个人工作台。六张业务表各有 16 条记录。时段相对初始化日期生成，编号和金额固定，UUID、日期和同时间记录的顺序会变化。
- 要复现[多公司选择](../screenshots/workspaces.webp)，用已启用的禾川供应链管理员邀请星云的员工王宁。用王宁账号接受邀请后回到「我的工作区」。在[个人资料](../screenshots/profile.webp)中只为禾川填写职位，刷新确认另一家公司不受影响。若已有成员身份，直接使用现有关系。
- 在公司管理员的跟单商机列表中打开「显示」，隐藏下次跟进与推进说明。可另存为个人视图「商机进展」。工作台进入数据分析，开启对比上期，再点预计金额的查看明细。配置器位于设置的工作台配置。
- 员工先截图今日待办，再完成逾期项并填入合成沟通结果。通过已完成列表进入记录的动态页。去跟单商机的公共池领取并修改，重新查看首页、本期明细和公司汇总。详情可返回原始清单或统计时段。
- 统一浅色、100% 缩放，桌面视口 1440 × 900，窄屏 390 × 844。截图不要带地址栏、验证码、手机号、密钥、浏览器用户资料或真实客户内容。产品图在 [screenshots](../screenshots/)，历史对照放[验收目录](../audits/product-renewal/)。当前使用真实浏览器走查，未新增浏览器运行时依赖。

复测查询时先停止其他构建和测试。在另一个终端以相同方式设置 `CRM_SHOWCASE_PASSWORD`，执行 `node scripts/measure-workspace.mjs`。默认只连接本机 3001。也可用 `node scripts/measure-workspace.mjs 13001 13002` 在两个仅供本地测试的 API 实例间交替测量，须为两者准备相同数据和口令。脚本通过正常登录为每个端点预热 3 次、顺序读取 30 次，以毫秒报告中位数与第 95 百分位。登录会产生会话和审计。记录查询本身不会更改业务数据。

## 使用本机 PostgreSQL

用管理角色建立本地开发库。在尚未创建运行角色的新集群中，用 psql 执行以下命令。`\password` 会单独提示输入，不把口令写在脚本里。

```sql
CREATE DATABASE crm;
CREATE ROLE crm_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\password crm_app
GRANT CONNECT ON DATABASE crm TO crm_app;
\connect crm
GRANT USAGE ON SCHEMA public TO crm_app;
```

在本地配置中将 `DATABASE_ADMIN_URL` 指向该库迁移角色，`DATABASE_URL` 指向该库的 `crm_app`，`REDIS_URL` 指向本机 Redis。按上面的命令构建共享包、迁移并启动。生产角色授权见[部署指南](../deployment/internal-trial-runbook.md)。

## 回归测试

在专用终端运行。Redis 测试需单独配置 `TEST_REDIS_URL`。数据库集成与 API E2E 会写入和清理数据，只允许使用隔离测试库，且同一数据库上依次执行。

```bash
pnpm lint
pnpm typecheck
pnpm contracts:check
TEST_REDIS_URL=redis://127.0.0.1:6379/13 pnpm test
pnpm build
pnpm --filter @crm/database prisma:validate
docker compose -f compose.test.yaml up -d --wait
(
  set -e
  export NODE_ENV=test
  export TEST_DATABASE_ADMIN_URL=postgresql://crm:crm@127.0.0.1:5433/crm_test
  export TEST_DATABASE_URL=postgresql://crm_app:crm_app@127.0.0.1:5433/crm_test
  export DATABASE_ADMIN_URL="$TEST_DATABASE_ADMIN_URL"
  export DATABASE_URL="$TEST_DATABASE_URL"
  pnpm --filter @crm/database prisma:migrate:deploy
  pnpm --filter @crm/api test:e2e
  pnpm --filter @crm/database test:integration
)
```

全量和关键 API E2E 均由 Jest 的单个工作进程逐套执行。两条命令共用测试库时请分开运行。每套完成后若堆使用量超过 1 GB，Jest 会换一个工作进程继续。该阈值不限制单套峰值，也不延长测试或数据库事务超时。请保留默认参数，显式加 `--runInBand` 会让套件留在主进程中。

日常按变更范围选择测试，快速链路可执行 `pnpm --filter @crm/api test:e2e:critical`。停止本机服务前确认当前 Compose 项目，分别用 `docker compose -f compose.test.yaml down` 和 `docker compose down`，保留数据卷。
