# Internal-trial deployment runbook

Status: **repository preparation; external deployment not tested**. The commands below are operator instructions, not actions automatically performed by this repository. Obtain authorization and approved DNS/TLS, secrets, backup retention, and rollback details before executing them on a deployment target. The Tencent SMS adapter is implemented; production delivery remains unverified. Supply approved credentials, app/sign/template identifiers, and verify delivery before accepting the account bootstrap. Never enable a fixed development code in production.

## Authoritative status: 2026-10-06 remediation in progress

Work in `.worktrees/crm-product-experience-v2-slice-4`, local branch `codex/internal-trial-preparation`; root `main` is behind and must not be used. PR #26 remains OPEN and unmerged, remote branch `codex/crm-product-experience-v2-slice-4`. Code SHA `58da1ce` run `37444823699`, remediation `3432aa4` run `37445633285`, and documentation follow-up `df90be3` run `37446164020` all have six required checks SUCCESS. The 2026-10-07 P2-R record-draft fix lands after `df90be3`; its checks are the ones reported for the PR #26 HEAD. These are recorded evidence, not a permanent latest SHA; merge and deployment remain forbidden. User-authorized work covers D01-D04, F01-F03, verification-code persistence and PR CI. PR updates/push are authorized; merge, deployment and cleanup remain forbidden. Preserve the user's untracked review and frontend brief.

The [remediation ledger](../audits/2026-10-06/internal-trial-remediation.md) is the current evidence source. Docker now copies root `tsconfig.base.json` and shares build-time-prepared pnpm 11.19.0 tooling with runtime (`COREPACK_ENABLE_NETWORK=0`). Old local baseline/fixed builds stopped on npm `fetch failed`; retain that as historical network limitation only. Code run `37444823699` Build (2m50) passed no-cache full Docker, offline pnpm, and internal-network migration twice. D01/D02 are verified at code/CI level; this does not authorize deployment.

Real local Caddy browser observation at `https://localhost:3443` covers login, `/workspace/nebula-demo`, refresh with a complete dashboard, and logout followed by protected-route redirect to login. The cookie was Secure, HttpOnly, host-only `localhost` and cleared on logout. This used an internal/self-signed certificate with browser trust bypass, Web3100/API3101 and isolated PostgreSQL55435/`crm_browser_review`; it does not verify public DNS, public certificate trust or deployment. F01 delayed real PATCH200 retained the cancelled/reopened session's new remark with save enabled. F02 also has a real local Playwright + AntD PATCH500 failure-retention PASS: isolated DB fixture session, no AI provider call, visible dialog, retained `draft retained browser` input and role-alert retry error; old-session race remains component-test evidence only. Real AuthService + Prisma main recheck passed Critical API E2E 2 suites/11 tests; database integration passed36, and full typecheck/build/contracts exited0. F03's clean23 migrations and runtime ACL/RLS/DRAFT/ACTIVE versus SUSPENDED/CLOSED boundary were verified. A final reviewer then found an Important pool risk: independent error-count persistence asks for another connection while a transaction already occupies the pool, so10 or more concurrent attempts may starve it. The pool Important is resolved in code: mismatch uses only private `ChallengeCodeMismatch`, REGISTER/RESET increment after the awaited transaction catch, and the 12-concurrency regression is green. `queryconnection_limit` is not a valid effective setting here; do not claim a configured pool-size safeguard (default pg pool10 applies). Code/CI is a merge candidate, but this runbook does not authorize merge or deployment. Migration `0023` is an unpublished consolidated repair; the probe must remain restricted and `NOBYPASSRLS`. Real SMS delivery/limiting, real AI provider, production server/DNS/TLS, external databases/Redis and backups are **NOT VERIFIED**.

## Topology and configuration

For the proposed Ubuntu 24.04 / 4 CPU / 8 GB target, [Compose](../../deploy/compose.production.yaml) runs API, Web, the import worker, PostgreSQL 18, authenticated Redis, and [Caddy](../../deploy/Caddyfile). Only Caddy publishes 80/443. API uses the actual `@crm/api start:prod` command (`node dist/main`); Web uses `@crm/web start` (`next start`). Each has a separate container `PORT` (3001 and 3000). The [worker](../../apps/api/src/import-worker.ts) runs the same application image as a separate Node process on the private network. It has no listening port and receives the restricted database URL, offline flags, read-only attachment directory and two heartbeat paths.

Copy the [environment template](../../.env.internal-trial.example) to ignored `.env.internal-trial`, restrict its permissions to 0600, and replace every placeholder. `WEB_HOST` is a hostname without a scheme. Use one public HTTPS `WEB_ORIGIN`: Caddy routes `/api/v1/*` to API and all other paths to Web, preserving the host-only session cookie for browser requests and SSR. Compose supplies the browser build argument and API public origin from `WEB_ORIGIN`; keep the template's `API_ORIGIN` and `NEXT_PUBLIC_API_ORIGIN` aligned with it. Web SSR uses private `http://api:3001` and forwards incoming cookies. Do not restore split app/API domains without a separately verified session design. Supply unique owner, `crm_app`, and Redis passwords; passwords in connection URLs must be URL-encoded. Runtime URLs use Compose hostnames `postgres` and `redis`, not localhost. Keep `CRM_APP_PASSWORD` consistent with `DATABASE_URL`, and `REDIS_PASSWORD` with `REDIS_URL`. Environment-backed AI uses the existing AI settings. Production requires `SMS_PROVIDER=tencent` plus all `TENCENT_SMS_*` credentials and approved provider identifiers in the template. Compose forwards them only to API; Web and build arguments receive no SMS or AI secrets.

### 文件解析

先应用当前版本全部常规迁移，再切换到新镜像。镜像的运行阶段安装了 `poppler-utils`。可在部署目录执行 `docker compose --env-file .env.internal-trial -f deploy/compose.production.yaml exec -T worker pdftotext -v` 确认。解析后的正文、标题和词频位于 PostgreSQL，即使原件使用磁盘卷，备份也包含这些内容，需按原件的保密要求保管。

关键词检索无需安装 pgvector。首次收录会自动建立关键词索引，迁移不会批量读取存量正文。旧收录保留字面搜索，可[按版本补建](../guides/local-development.md#收录与查找条款)。升级后抽查一份新资料和一份旧资料，确认多词检索和原文定位生效。

要暂停此能力，在部署环境设置 `FILE_TEXT_ENABLED=false`，按正常发布流程同步重建 API 和 worker 容器，导入继续运行，待处理的解析任务在恢复后继续。已有正文和知识库收录保留，知识库暂停访问，用户仍可按原有权限查文件名、标题和下载原件。恢复后可在文件详情逐个解析停用期间上传的文件。无需重传原件或回滚数据库。

### 可选的知识库问答

按正常流程应用 [0075](../../packages/database/prisma/migrations/0075_knowledge_answer_access/migration.sql)，默认不向文字模型发送原文。使用关键词选段时可继续使用原有 PostgreSQL 镜像。核对文字模型的服务地址、处理地域、数据保留政策及 `assistant` 额度后，由租户管理员在[助手内授权](../guides/local-development.md#查知识库并核对回答)。更换分配后需重新授权。需要暂停问答时关闭「管理问答授权」，无需删除原件或回滚数据库。下方的向量检索独立控制。

### 可选的知识库向量检索

本地、测试和部署 Compose 均默认使用 `postgres:18-alpine`，API 默认 `FILE_VECTOR_ENABLED=false`。需要[向量检索](../adr/0005-knowledge-vector-retrieval.md)时，在目标架构构建[扩展镜像](../../infrastructure/postgres/Dockerfile.pgvector)。它沿用 PostgreSQL 18 Alpine 的入口、权限和数据目录，仅提供 pgvector 1.0.0 文件。离线服务器可在 [Internal Trial Image](../../.github/workflows/internal-trial-image.yml) 手动构建时勾选 `pgvector`，下载并校验镜像包。

```sh
docker build -t crm-postgres:18-alpine-pgvector-1.0.0 \
  -f infrastructure/postgres/Dockerfile.pgvector infrastructure/postgres
```

1. 已有部署先安排维护窗口，暂停写入并验证[恢复点](#database-and-file-recovery-point)。保留原 Compose 项目名和 PostgreSQL 数据卷。在对应的 Compose 环境文件中设置 `CRM_POSTGRES_IMAGE=crm-postgres:18-alpine-pgvector-1.0.0`，按原启动命令重建数据库容器。记录实际镜像 ID 并将镜像随备份保留，避免后续重建标签改变基础镜像。
2. 完成常规迁移（含 `0074`）后，在业务库用数据库管理员执行[启用脚本](../../scripts/deployment/enable-file-vectors.sql)。例如从项目根目录选择下列一条命令，先确认目标数据库。

```sh
# 本地开发库
docker compose exec -T postgres psql -X -U crm -d crm -v ON_ERROR_STOP=1 \
  < scripts/deployment/enable-file-vectors.sql
# 已获授权的部署环境
docker compose --env-file .env.internal-trial -f deploy/compose.production.yaml exec -T postgres \
  sh -ec 'exec psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
  < scripts/deployment/enable-file-vectors.sql
```

3. 先在独立实例完成一次含向量的[空库恢复](#database-only-backup-and-shared-restore-prerequisites)，再核对嵌入模型分配、租户授权、外发范围和费用上限。保持 `FILE_TEXT_ENABLED=true`，将 `FILE_VECTOR_ENABLED=true` 传给 API、worker 和可选 ai-worker。暂停时先停止 ai-worker，再改回 `false` 并重建 API 和 worker。数据库仍需保留扩展镜像，关键词检索可继续工作。

### 平台模型主密钥的首次设置与备份

在服务器部署目录运行以下命令。部署文件按实际环境选择，示例使用 Compose 已读取的 `.env.internal-trial`。命令生成 32 字节随机密钥，以 0600 权限原子更新该文件，不输出密钥。遇到已有的非空配置会停止。多 API 实例从同一份受控配置分发，避免每台机器各自生成。

```sh
python3 - .env.internal-trial <<'PYTHON'
import base64, json, os, re, secrets, sys, tempfile
from pathlib import Path

path = Path(sys.argv[1])
data = path.read_text()
pattern = re.compile(r"^AI_MODEL_KEYRING=.*$", re.M)
matches = pattern.findall(data)
if len(matches) > 1 or any(line.partition("=")[2].strip() for line in matches):
    raise SystemExit("发现已有主密钥配置，请按轮换步骤处理")
key = base64.b64encode(secrets.token_bytes(32)).decode("ascii")
ring = json.dumps({"activeKeyId":"v1","keys":{"v1":key}}, separators=(",",":"))
line = "AI_MODEL_KEYRING='" + ring + "'"
data = pattern.sub(line, data) if matches else data.rstrip("\n") + "\n" + line + "\n"
with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
    tmp.write(data)
    tmp.flush()
    os.fsync(tmp.fileno())
os.replace(tmp.name, path)
PYTHON
```

将完整 keyring（含 key ID）离线备份到独立的加密介质或受控密码库，和数据库备份分开保管。用隔离恢复环境检验备份能解密已保存的测试 Key。恢复旧数据库备份时也需要当时的主密钥；轮换后保留相应旧版本的离线副本。若所有副本丢失，平台录入的厂商 Key 都需要逐个重新录入、测试并重新分配。CRM 业务数据不受影响。主密钥轮换流程见[设计规格第 2.2 节](../superpowers/specs/2026-11-24-ai-models-and-sales-daily-design.md#22-key地址与测试)。



Compose explicitly passes only the API settings needed at runtime; the API and Web do not receive database-owner credentials. The database owner is privileged and used only for provisioning, migrations, and deliberate administrative jobs. Docker administrators can inspect container environment values; restrict Docker/socket access. The [Docker ignore file](../../.dockerignore) excludes local env files, keys, dependency directories, build outputs, and dumps from build context. Never store secrets under ordinary source names.

`NEXT_PUBLIC_API_ORIGIN` is a Docker build argument embedded into the browser bundle. Changing it requires rebuilding the image; runtime environment changes cannot update the bundle. [Dockerfile](../../Dockerfile) builds all packages and retains tooling for the explicit migration/admin jobs. It installs Bookworm’s libssl3 for Prisma, builds packages serially, and leaves the Next.js build cache out of the runtime image. The image still runs as root. Restrict access to the host and Docker daemon.

Prefer building on a separate runner when memory is tight. With 3.83 GiB shared between compilation and the trial stack, an earlier parallel build exhausted the local Docker VM’s memory and Redis was killed. Check container restarts and `State.OOMKilled` alongside both health routes after a build on a shared host. A successful build alone does not confirm that the existing services survived.

Attachments use private API-mediated disk storage at `/var/lib/crm/attachments`, persisted in `attachments_data`; metadata remains in PostgreSQL. Back up both database and this volume together. This is single-host private storage, not verified private object storage, and requires a single API instance or shared storage before scaling.

头像保存在 API 使用的独立卷 `avatars_data:/var/lib/crm/avatars`。限制宿主机访问权限，多 API 实例必须挂载同一共享目录。暂停头像写入后，同时备份数据库、附件卷和头像卷。恢复时使用同一批次的数据库和卷。

先执行数据库迁移，再部署 API 和 Web。确认账号页可用后，根据 [腾讯云发信开通说明](email-tencent-ses.md) 填写 SMTP 配置。设置 `MAIL_PROVIDER=smtp` 并重启 API。生产 `WEB_ORIGIN` 必须包含 `https://crm.baijiehub.com`。用平台管理员本人的已验证邮箱试发并查看近七天统计。清空 `MAIL_PROVIDER` 可停用发信，回滚应用时保留数据库结构和头像卷。

本地运行 `docker compose --profile mail up -d mailpit`。开发 API 依照示例设置发件人，并配置 `SMTP_HOST=127.0.0.1`、`SMTP_PORT=1025`、`MAIL_PROVIDER=smtp` 和 `WEB_ORIGIN=http://localhost:3000`。在 `http://127.0.0.1:8025` 查看本机捕获的邮件。


Compose fixes edge subnet `172.30.26.0/24`, Caddy `.2`, API `.3`, Web `.4`. API trusts only exact Caddy peer `172.30.26.2`; Caddy replaces incoming `X-Forwarded-For` with the actual client address. Never use unconditional proxy trust or arbitrary trusted subnets. Check subnet conflicts before a separately authorized startup. Real client containers `.10`/`.11` sending the same forged XFF were observed upstream with distinct real client addresses and remote peer `.2`; bounded-proxy tests passed 8 cases including untrusted spoof, default deny and safe exact IP. Actual Nest controller/service/limiter tests also passed (3 suites/11 tests, 63 HTTP requests): each of two clients independently accepts20/hour then429, untrusted spoof cannot avoid the limit, and rejected requests do not create challenges/send SMS. Repository/sender boundaries are fake in that test; it does not verify external SMS delivery or the public deployment.

## Review-only checks

From the repository root:

```sh
# Validates the example model without starting containers or printing secrets.
docker compose --env-file .env.internal-trial.example -f deploy/compose.production.yaml --profile maintenance config --quiet
# Validate actual operator-supplied configuration without dumping resolved credentials.
docker compose --env-file .env.internal-trial -f deploy/compose.production.yaml --profile maintenance config --quiet
```

Compose `--env-file` supplies YAML interpolation; no environment file is copied into the image. A successful config check proves configuration syntax only. It does not prove image builds, PostgreSQL role provisioning, migrations, provider access, or DNS/TLS.

## Explicit initial provisioning and release sequence

These commands create/change deployment resources. Run only on the approved target, after backups and release review. Do not use `up --profile maintenance`: maintenance jobs are deliberately invoked individually.

```sh
# The shorthand is local to this shell, with no automatic production operation.
crm_compose() { docker compose --env-file .env.internal-trial -f deploy/compose.production.yaml "$@"; }
crm_compose build api
crm_compose up -d --wait postgres redis
# First install only; rerunning deliberately rotates crm_app to CRM_APP_PASSWORD.
crm_compose run --rm provision
# Exactly once per release; never run migrations from API startup or every replica.
crm_compose run --rm migrate
# Review successful migration output before starting application traffic.
crm_compose up -d --wait --wait-timeout 90 api web worker caddy
HEALTH_URL=https://app.example.invalid/api/v1/health scripts/deployment/health.sh
```

The explicit [provision job](../../scripts/deployment/provision-runtime-role.sh) creates/resets `crm_app` as `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` with the supplied password in one transaction, then reuses the [existing SQL](../../infrastructure/postgres/init/001-create-app-role.sql) for connect/schema grants. It precreates the role so the development default password is never applied. It is not mounted as an automatic PostgreSQL initialization hook. Migrations depend on this exact role name and apply table-specific grants/RLS; no blanket table grants are added. Review existing role memberships/ownership on reused databases: altering role flags does not remove inherited privilege memberships. PostgreSQL image initialization variables only affect an empty data volume; existing owner credentials require a deliberate rotation procedure.

For upgrades: retain a known-good immutable `RELEASE_ID` image, stop writers including the worker, create a database plus attachment backup, run the migration job once, then recreate API, Web and worker from the same image. Do not rerun provision on every release. No automatic migration rollback is provided. Managed databases/Redis need a separately reviewed topology; this template provisions local services.

The optional [host build script](../../scripts/deployment/build.sh) requires exported `NEXT_PUBLIC_API_ORIGIN`. [Host migrations](../../scripts/deployment/migrate.sh) require a host-reachable `DATABASE_ADMIN_URL`, not the internal Compose hostname. The public health route is `GET /api/v1/health`; it proves liveness only. Check `GET /api/v1/health/ready` separately for bounded database and Redis readiness (503 on dependency failure). Runtime dependency status is also exposed to authenticated platform administrators. A dependency probe does not establish SMS, AI, or disk-storage readiness.

### 后台导入进程

启动前应用迁移 `0083_record_import_jobs`。Compose 的 `worker` 服务只需一个实例。开发环境可在仓库根目录执行 `pnpm dev` 一起启动，或在构建共享包后单独用 `pnpm --filter @crm/worker dev`。使用指向目标开发库的 `DATABASE_URL`，进程会校验连接角色为非超级用户且无 BYPASSRLS 的 `crm_app`。

- 发布后用 `crm_compose ps worker` 核对镜像和 `healthy`。API 和 Worker 必须使用同一版 Compose。每次轮询数据库成功都会刷新共享内存卷上的心跳，API 只读挂载供平台管理员查看，含队列为空的情况。连续失败时轮询间隔从 1 秒逐步延长至 30 秒。心跳超过 30 秒后探测失败，连续两次失败触发 `unhealthy`。这只证明消费循环最近能返回，仍需在授权的测试租户核对一次导入进度和结果。
- API 的 `/health/ready` 单独检查 API 依赖。若导入积压，先检查 `crm_compose logs --tail 50 worker`、迁移版本、受限连接和数据库锁。Compose 的重启策略只在进程退出时生效。确认数据库正常后可单独 `crm_compose restart worker`，用原任务查看进度。
- 停写备份、升级或回退前先停止接收请求，再执行 `crm_compose stop worker`。SIGTERM 会停止下一轮领取并等待本批事务，Compose 最多等待 45 秒。强制中止时未提交事务回滚，重启后按数据库租约恢复。核对任务和已提交行后再恢复流量。旧镜像若没有 Worker，保持该服务停止，待兼容版本上线后再继续处理积压。回退 API 还须通过[会话兼容性检查](#回退前的会话兼容性)。

### 通用作业部署边界

先用原迁移所有者应用 0087 至 0093，再同时切换 API 与 worker。普通库无需安装 pgvector。首次启用向量时使用同版安装脚本。不要将导入入口替换成 `background-worker.js`。

- 现有 `worker` 在 private 内网兼跑 `FILE_PARSE`，只读挂载 `attachments_data:/var/lib/crm/attachments:ro`。不接入 edge，不传模型密钥或 Redis 连接。Office 子进程使用空环境。用 `crm_compose exec -T worker test -r /var/lib/crm/attachments` 和合成文件验证上传、立即下载、解析状态与定位。禁用解析时不检查解析心跳。
- 后台建索引需要同版可选服务。先在主机防火墙为独立的 `model-egress` 网络配置仅允许 DNS 和批准的供应商 HTTPS 出口。Compose 网络本身不限制域名，应用层模型传输拒绝私网地址和重定向。确认 `FILE_VECTOR_ENABLED=true`，配置与 API 相同的 Redis 和模型密钥环，再运行 `crm_compose --profile ai-worker up -d ai-worker`。默认 profile 不启动该进程，未启动时手动和自动任务都保持排队。检查 `crm_compose --profile ai-worker ps ai-worker`、独立心跳 `/tmp/ai-heartbeat` 和合成资料进度。仅启用向量时领取 `KNOWLEDGE_EMBED`，不挂载附件卷。两种进程均只接受无超级用户和 BYPASSRLS 权限的 `crm_app`。
- 升级不会替老租户授权自动发送。公司管理员和个人分别确认范围、模型和费用后开启。关闭自动开关取消对应未完成的自动任务。停写、恢复及回退前运行 `crm_compose --profile ai-worker stop ai-worker`，核对授权和积压后才恢复消费。
- 通用作业使用独立 `BACKGROUND_WORKER_HEARTBEAT` 文件，只有成功轮询（含空队列）或成功续租才刷新。解析每秒续租，Compose 同时检查导入心跳和 `/run/crm-imports/parse`，单项超过 30 秒即探测失败。启用后须把该进程纳入停写、备份和回退流程。SIGTERM 和 SIGINT 停止领取并通知处理器中止，未完成作业等待租约过期。`CRM_RECOVERY_MODE=true` 时入口直接退出。

### 可选的扫描件识别

- 默认 `FILE_OCR_ENABLED=false`，常驻服务仍为 6 个。仅 OCR 无需向量扩展。先核对处理地域、保留期限、单价、预算、平台 vision 模型的测试与分配，以及目标套餐的 `document_ocr`。沿用上面的模型出口白名单、受限数据库、Redis 和密钥环。核对可选进程的 `pdfinfo -v`、`pdftoppm -v` 和只读卷权限。
- 启用时在环境文件中设置 `FILE_TEXT_ENABLED=true`、`FILE_OCR_ENABLED=true`。在现有 Compose 文件列表最后追加 `-f deploy/compose.ocr.yaml`，启用 `--profile ai-worker`。保留站点原有覆盖文件和项目名。先用 `config --services` 确认 7 个服务，再按发布流程重建 API 与 ai-worker。只有该覆盖文件为 ai-worker 提供只读附件卷，生产环境缺少目录设置时拒绝启动。两个功能同时开启仍共用一个 ai-worker，自动领取 `FILE_OCR,KNOWLEDGE_EMBED`，拒绝导入和离线解析。
- 用合成资料检查普通上传没有视觉调用，逐次确认后才产生计费，暂停恢复保留进度，收录后按页命中。数据库备份包括未完成作业的临时页，按原件保护。停用时先停止 ai-worker，关闭开关、撤下 OCR 覆盖文件并重建 API。如保留向量服务，以基础配置重建 ai-worker。重新启用前核对尚未结束的任务和原授权。

## Bootstrap, tenant, and invited member workflow

1. Keep `PUBLIC_REGISTRATION_ENABLED=false`. Set `FIRST_ADMIN_PHONE` to the approved platform bootstrap phone in normalized `+86...` form, then recreate API. This is a registration allowlist, not a platform-admin grant.
2. With supported verification delivery, request `POST /api/v1/auth/verification-challenges` (`purpose: REGISTER`), then `POST /api/v1/auth/register`. This creates a verified active user/session, without a tenant or platform-admin privilege. Verify Tencent SMS delivery with approved test recipients and record evidence; repository checks do not prove delivery.
3. Explicitly grant the registered account through the audited owner-only CLI; the API runtime role must not perform this grant:

   ```sh
   crm_compose run --rm --no-deps migrate pnpm --filter @crm/api platform-admin:grant \
     --phone '+8613800138000' --reason 'Approved bootstrap change reference'
   ```

   Use the approved account rather than the example phone. The CLI requires an existing active, verified user and records `platform.admin.granted` in the audit log. Never insert an admin directly or enable public registration as a shortcut.
4. Log in via `POST /api/v1/auth/login`. The platform admin creates a tenant and first-admin invitation using `POST /api/v1/platform/tenants`. Correct a phone with `PATCH /api/v1/platform/tenants/:tenantId/first-admin-phone`; renew with `POST /api/v1/platform/tenants/:tenantId/first-admin-invitation/renew`.
5. Invited users must have an account/session. With public registration disabled, the intended invitation boundary permits DRAFT first-admin bootstrap and ACTIVE tenants, while excluding SUSPENDED/CLOSED tenants and expired/revoked invitations. The baseline omitted tenant status. Unpublished migration `0023` passed clean23-migration and runtime ACL/RLS regression for this boundary; production has not been migrated. Verification-code failure counts are written after the business transaction releases its connection; correct-code consumption and business writes remain atomic. Code/follow-up commits `58da1ce`, `3432aa4`, and `df90be3` passed all six required checks; `df90be3` is tied to run `37446164020`. These repository and isolated-database results do not establish production readiness. Subsequent PR changes require checks for their own HEAD. Keep `FIRST_ADMIN_PHONE` restricted to approved bootstrap administrators; current production validation requires it to remain nonempty. Do not run the platform-admin grant for tenant admins or members.
6. The authenticated invitee lists invitations with `GET /api/v1/me/invitations` and accepts with `POST /api/v1/me/invitations/:invitationId/accept`. There is no invitation-token accept route. Use the returned invitation ID, then select the workspace with `GET /api/v1/me/workspaces`. Tenant calls use `/api/v1/workspaces/:tenantCode/...` and require active membership and tenant.
7. Tenant admins invite members using `POST /api/v1/workspaces/:tenantCode/invitations`; repeat invitation-authorized account registration and personal invitation acceptance as needed. Verify roles, status, and cross-tenant isolation.

Invitation delivery and verification are not externally tested. Keep the bootstrap allowlist minimal, and record delivery and registration evidence separately.

## Backup and restore drill

定时备份、异机仓库、故障告警、原机失联后的恢复和本地复现见[整机恢复手册](disaster-recovery.md)。新建完整恢复点需备份角色能执行 `pg_control_system()`，用于离线演练时排除原集群。下文保留发布前停写采集及原库在线时的身份核对流程。

### Database and file recovery point

Use [recovery-point.mjs](../../scripts/deployment/recovery-point.mjs) on a trusted maintenance host with Node 24, Bash, and PostgreSQL 18 clients. Supply host-reachable libpq URIs without Prisma's `schema` parameter. For password-free command lines use a private `PGPASSFILE` and URIs without embedded passwords. Keep dumps, logs, and the private volume mounts outside the checkout and build context. The tool creates plaintext recovery points. Encrypt them and keep the printed manifest digest in a separate trusted backup index.

1. Stop writes and background maintenance on **all** API instances and stop the import worker for the copy window. Mount both source volumes read-only. Set `DATABASE_BACKUP_URL` to a backup connection that can read all tenants, including tables with forced RLS. Set `ATTACHMENTS_STORAGE_DIR` and `AVATARS_STORAGE_DIR` to the actual mounted paths, and `BACKUP_DIR` to a private backup location.
2. Run the following command from the checkout root. Record the returned `point`, `digest`, and `originals` count with the release ID. Never treat a `.pending-*` directory as a recovery point. Resume writers once the recovery point has been published and verified.

```sh
node scripts/deployment/recovery-point.mjs create
# Set RECOVERY_POINT to the returned directory, RECOVERY_SHA256 to the trusted digest.
node scripts/deployment/recovery-point.mjs verify
```

The read-only transaction exports a PostgreSQL snapshot to `pg_dump` and lists disk references in that same snapshot. The private copy includes live record attachments, all nondeleted workspace versions (including superseded ones) and current WebP avatars. Inline bytea stays in the database. Orphans and temporary files are excluded. UUID paths, sizes and SHA-256 are checked. Missing files or noncanonical keys block publication. The application writes new immutable paths, but deletion or external in-place changes during a copy can invalidate this assumption. The manifest protects the saved bytes from later corruption. Its digest alone cannot establish whether an original was already damaged.

3. Prepare a separate instance with the correct owner and limited roles, as below. Use a new empty drill database. Export `DATABASE_URL` and `DATABASE_ADMIN_URL` for source identity checks, `DRILL_DATABASE_URL` for the target owner, and `DRILL_STORAGE_DIR` for a **nonexistent** directory under a private parent. Keep the recovery point mounted read-only. Set the two verification variables from the independent backup index.
4. Run the drill. It verifies the manifest and dump, copies and verifies each named original, then runs the guarded database restore in one transaction. Failure cleans up the new directory. If interrupted, inspect both targets before retrying. Never point a live process at an unverified drill.

```sh
node scripts/deployment/recovery-point.mjs drill
```

5. Start the isolated API with a fresh restricted connection to the drill database and the restored `attachments` and `avatars` subdirectories. Keep provider traffic disabled. Load the corresponding keyring separately from the secret store. Check that a test envelope decrypts only with the expected key, without logging plaintext. Check RLS, object ownership, a record download, a versioned workspace download and a current avatar using an authorized user and an unrelated company. Compare bytes and record elapsed times. Test the disk and role recovery separately from any release rollback.

### Database-only backup and shared restore prerequisites

含向量的备份须用与来源一致的[扩展镜像](#可选的知识库向量检索)启动独立恢复实例。在演练主机将 `CRM_POSTGRES_IMAGE` 设为已核对的镜像 ID。另备权限为 0600 的 `DRILL_ENV_FILE`，只含 `POSTGRES_USER`（与来源同名的库所有者）和独立的 `POSTGRES_PASSWORD`。以下命令使用独立的临时卷，端口只绑定回环地址。容器停止后演练数据随之清除。

```sh
drill_id="$(docker run --rm -d --env-file "${DRILL_ENV_FILE:?}" \
  -e POSTGRES_DB=drill_crm -p 127.0.0.1::5432 "${CRM_POSTGRES_IMAGE:?}")"
docker port "$drill_id" 5432/tcp
```

根据返回端口设置 `DRILL_DATABASE_URL` 并单独配置下文所列集群角色。在目标库运行 `SELECT default_version, installed_version FROM pg_available_extensions WHERE name='vector'`，恢复前应返回 `1.0.0` 和 `NULL`。保持目标为空，不预执行迁移、启用脚本或 `CREATE EXTENSION`。恢复脚本会在目标缺少扩展文件时提前退出。恢复完成后核对 `installed_version`、`file_vectors` 行数和受限角色的数据隔离。向量和备份与原文采用相同的保密要求。

The [backup script](../../scripts/deployment/backup.sh) requires `DATABASE_BACKUP_URL`, a host-reachable owner/backup connection covering all RLS-protected data. `crm_app` cannot take a complete tenant backup. Use PostgreSQL 18-compatible client tools for the local PostgreSQL 18 topology. Use a local filesystem with hard-link support. The script publishes a unique .dump file only after pg_dump succeeds. Use the exact path printed on success. Restrict and encrypt backups and preserve the attachment and avatar volumes and cluster globals/roles separately.

```sh
DATABASE_BACKUP_URL='<approved host-reachable backup connection>' \
BACKUP_DIR=/secure/path scripts/deployment/backup.sh
BACKUP_FILE='/secure/path/crm-<timestamp>.<id>.dump' \
DRILL_DATABASE_URL='<approved empty drill connection>' \
DATABASE_URL='<host-reachable runtime connection>' \
DATABASE_ADMIN_URL='<host-reachable owner connection>' \
scripts/deployment/restore-empty-drill-db.sh
```

The [restore drill](../../scripts/deployment/restore-empty-drill-db.sh) accepts an empty `drill_*` / `*_drill` database. It compares actual server/database identities, rejects runtime and admin targets, checks for residual relations, functions and types, and checks the local `pg_restore` major against the server. It keeps ownership, ACLs and policies, uses a single transaction and never runs `--clean`.

Cluster roles are separate from a database dump. Review and provision only the required roles on the drill instance before restoring. For the current schema these include the migration owner, `crm_app` (restricted login), and five `NOLOGIN NOINHERIT NOBYPASSRLS` function owners — `crm_registration_probe`, `crm_pool_reclaimer`, `crm_notification_writer`, `crm_ai_writer` and `crm_telephony_writer`. They must not be superusers. The restore script checks the application login, elevated flags, membership in function-owner or elevated roles, and existing function-owner flags before importing. The database-only command does not create roles or check every grant. The [offline recovery path](disaster-recovery.md#原机失联后的恢复步骤) can provision these roles after checking the target. The application login must not have membership in privileged roles or bypass RLS. Use independent drill credentials and verify the resulting grants. Do not replay unreviewed cluster globals into a shared installation.

## 回退前的会话兼容性

应用 [0081](../../packages/database/prisma/migrations/0081_membership_session_cutoff/migration.sql) 后，数据库在复职时写入截止时间，拦截旧会话由 API 执行。**禁止切回忽略截止时间的镜像或混跑旧副本**，即使迁移成功、健康检查正常，旧设备仍可能重新获得权限。不要清空截止时间、撤销迁移或为回退应用而覆盖现有业务数据。

1. 先停写并停止 Worker。使用有本轮修复的兼容镜像，核对摘要及提交记录。在切换 `RELEASE_ID` 或发布指针前，对已下载的候选镜像执行以下离线检查。任一检查失败则保留当前安全版本或停止流量，在兼容分支上修复后重新构建。
2. 在隔离测试库运行候选提交的 [membership-session](../../apps/api/test/membership-session.e2e-spec.ts) 和 [record-pool-lifecycle](../../apps/api/test/record-pool-lifecycle.e2e-spec.ts) 回归。用合成账号核对候选 API 的实际结果。成员复职后，两台设备上的原会话访问甲公司均为 403，获准的乙公司仍为 200，重新登录后访问甲公司为 200。排队旧请求不得写入数据或成功审计。确认所有副本版本一致再恢复流量。
3. 切换后核对 Worker 租约和积压。若只需恢复旧域名或代理配置，保留兼容的应用版本。

```sh
# ROLLBACK_RELEASE 为已下载并核验的候选镜像标签。仅检查镜像能力，不连接数据库。
sudo docker run --pull=never --rm -i --network none --entrypoint node "crm-app:${ROLLBACK_RELEASE:?}" - <<'JS'
const assert = require('node:assert/strict')
const { matchesLockedActor, sessionMembershipFilter } = require('./apps/api/dist/common/tenancy/session-membership.js')
const cutoff = new Date(1000)
const role = 'EMPLOYEE'
assert.equal(typeof sessionMembershipFilter, 'function')
for (const offset of [-1, 0, 1]) {
  const sessionCreatedAt = new Date(cutoff.getTime() + offset)
  assert.equal(matchesLockedActor({ role, sessionCreatedAt }, { role, cutoff }), offset > 0)
}
JS
```

## Rollback and acceptance

Use the retained known-good `RELEASE_ID` image and reviewed deployment procedure to recreate applications only if migrations remain compatible. The [release-pointer script](../../scripts/deployment/rollback-release-pointer.sh) only changes an explicit platform pointer; it does not control Compose, restart applications, or reverse migrations. Stop traffic and use an approved forward-fix/restore plan if schema rollback is unsafe. Never guess a release ID.

Record release/image identity, build output, migration output, liveness and dependency checks, backup/restore and attachment evidence, bootstrap/tenant/member identities (non-secret references), and AI smoke results. Mark hosting, DNS/TLS, secret management, databases/Redis, SMS, object storage, alerting, and AI delivery individually `PASS`, `FAIL`, or `NOT TESTED`. Repository-only checks do not establish production readiness.
