# 整机故障时如何恢复 CRM

**生产采用单机备份。** 2026-12-27 已启用下述定时器，未接入外部存储、告警或个人电脑。整机或磁盘丢失可能同时丢失备份和密钥。本文后半部分的异机方案留作将来参考，未启用。

## 单机自动备份

生产 Compose 主机每小时第 17 分执行 [crm-local-backup.service](../../deploy/backup/crm-local-backup.service)。服务器使用自身 PostgreSQL 容器的只读会话，复用[恢复点工具](../../scripts/deployment/recovery-point.mjs)在同一快照下读取数据库和原件清单。仅复制仍被引用的附件、工作区文件版本和头像。临时明文位于服务专属的 768 MiB 内存文件系统，退出时自动卸载。每次验证原件哈希、数据库归档目录及加密后的逐字节回读，再发布到 `/var/backups/crm-local/`。只在发布成功后轮换，保留最近 24 份、最近 7 个有备份的 UTC 日和 4 个有备份的周各自最新的一份，重叠不重复保存。只轮换该目录内匹配自动命名的普通文件。

此任务覆盖业务数据。发布前仍需单独保存环境配置、密钥、部署文件与 Redis。不要修改或清理已有发布备份。主机余量不足 11 GiB、暂存超限、缺件、锁等待超时或校验失败时保留旧归档，检查服务日志。每小时为执行频率，未承诺恢复时间和最大数据损失。

```sh
sudo systemctl list-timers --all crm-local-backup.timer
sudo systemctl show crm-local-backup.service -p Result -p ExecMainStatus
sudo journalctl -u crm-local-backup.service -n 20 --no-pager
sudo ls -lh /var/backups/crm-local/
```

**维护**　使用与 [单机脚本](../../scripts/deployment/local-backup.sh) 一致的 Compose 容器名、卷路径和发布锁。仅在生产 Linux 主机由 root 安装。需要 Docker、Node、Bash、GNU tar、GnuPG 和 systemd。用 0700 目录保存脚本和归档。在独立的 root 专用目录 `/var/backups/crm-recovery-keys/scheduled-v1/` 首次生成 0600 的高熵随机口令文件 `archive.key`。禁止覆盖已有密钥。将 `local-backup.sh`、`local-backup.mjs`、`recovery-point.mjs` 安装至 `/usr/local/lib/crm-local-backup/`，将 `deploy/backup/crm-local-backup.{service,timer}` 安装至 `/etc/systemd/system/`。执行 `systemctl daemon-reload`、`systemctl start crm-local-backup.service`，完成一次隔离恢复后执行 `systemctl enable --now crm-local-backup.timer`。暂停时只需 `systemctl disable --now crm-local-backup.timer`，让在途任务正常完成。

**恢复**　在服务器隔离环境，以 root 在私有临时内存目录解密选定的归档，保持口令在文件中。用同一次任务日志里的 manifest SHA256 调用 `verifyPoint` 或 Node 24 下的 [verify 命令](../../scripts/deployment/recovery-point.mjs)。按[还原要求](internal-trial-runbook.md#database-only-backup-and-shared-restore-prerequisites)准备断网、不同集群标识的全新 PostgreSQL 18 和空卷，先核对原件、角色、记录与隔离，再决定是否切换。禁止直接覆盖现网。首次实测用这条路径恢复了 83 张表、39,879 条业务记录和 82 项迁移，33 个原件哈希匹配，受限账号无租户上下文时可见记录为零。

## 异机方案（暂缓）

### 在本地复现

在干净的开发环境中按[本地指南](../guides/local-development.md)安装依赖并生成 Prisma 客户端。以普通用户准备 Node 24、pnpm、同一套 PostgreSQL 服务端与客户端（含 initdb、pg_ctl）、[restic](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html) 和 [rest-server](https://github.com/restic/rest-server)。以下命令在仓库根目录执行。

```sh
pnpm --filter @crm/contracts --filter @crm/database build
DRILL_ROWS=200000 scripts/deployment/local-recovery-drill.sh
```

[演练脚本](../../scripts/deployment/local-recovery-drill.sh)清空继承的环境变量，只在私有临时目录、随机回环端口和新建的两个集群中工作。无需现有数据库连接或供应商密钥。仅本地模拟允许使用无认证回环 HTTP 和 `BACKUP_LOCAL_DRILL=1`。正常退出或普通错误退出时脚本关闭临时服务并清理目录。不要在生产主机运行造数脚本。

[验收夹具](../../apps/api/test/helpers/recovery-drill.ts)向迁移后的空库写入两家公司的合成记录，通过 API 上传附件、个人文件的两个版本和头像。备份后再提交一次修改，停掉源库并移走原卷和发送端状态。恢复端从备份仓库查询回执，新建数据库和角色，从单独保管的密钥环中取回历史密钥。原始回执仅在验收结束后用于对照。

### 本地实测

2026-12-27，macOS arm64、Node 24.19.0、PostgreSQL 15.19、restic 0.20.0、rest-server 0.15.0，迁移至 0080。最终一次演练中两租户各 100,000 条短记录，数据库大小 121,716,071 字节，4 份小原件。

- **备份 3.492 秒**。从发起任务到完成加密上传、全量回读、校验和回执复核。
- **故障时快照年龄上界 3.547 秒**。从请求数据库快照前开始计时，至主动停库前为止。备份后提交的那次修改没有进入恢复库，恢复出的值与快照一致。这是特意紧接备份制造故障的样本。
- **恢复 7.348 秒**。从开始停库到查找回执、取回数据、新建集群、恢复数据与文件、启动测试 API 并验收完成。验收覆盖受限角色与 RLS、两公司数量、甲的旧会话、乙的密码登录、跨公司 403/404、记录修改与版本回读、4 份原件逐字节一致、轮换后仍能解开合成的旧凭据。无模型请求。
- 另用错误仓库口令验证上传失败时保留上次回执，并从该回执成功取回数据。实际同集群空库被拒绝。回环 HTTP 检查验证了告警、重试、去重、恢复通知和健康心跳。

这是同机回环测试。生产使用 PostgreSQL 18，另需按实际情况核对 pgvector。没有计入跨机带宽、真实文件规模、值班响应、机器采购或开机、取密钥、拉镜像、Redis、Web、网关和 DNS 切换。此结果不能作为生产 RPO 或 RTO 承诺。

### 本轮修复复测

- 双集群离线演练使用 PostgreSQL 15.19、restic 0.20.0 和 rest-server 0.15.0，迁移至 0083。两家公司合计 200 条合成记录、4 份原件。先指定非空演练库，确认拒绝后集群中新建的 CRM 角色为零，再用空库恢复并通过 API 验收。
- 另用本机 PostgreSQL 18.4、独立 Redis 和生产模式 API 验证隔离开关。就绪、密码登录均返回 200。经过 122 秒，到期记录仍为原负责人、版本 1，过期发送租约的邮件仍为 `sending`，旧头像临时文件保留。这轮使用合成数据，未切换生产流量。

## 上线前的准备

1. 在独立故障域准备受认证 HTTPS 的 rest-server，限制发送端为追加写入，保留管理凭据在另一台可信机器上。初始化独立仓库一次。仓库地址文件一行，形如 `rest:https://USER:PASSWORD@backup.example.invalid/crm/`，凭据按 URL 编码。仓库解密口令独立生成。两个文件由运行用户拥有、权限 0600，单独离线托管。禁止将口令、地址、主密钥、数据库副本或日志提交到 Git。
2. 为每个发布保存可取得的镜像摘要、Compose/Caddy 配置、数据库所有者与必要角色、扩展版本及完整配置的受控副本。按[主密钥备份规定](internal-trial-runbook.md#平台模型主密钥的首次设置与备份)单独托管当前和历史密钥。回执只记录发布和托管版本号，脚本不会上传部署环境文件，也无法证明托管副本齐全。每次发布、密钥轮换后更新两个版本号并实际验证取回。
3. 维护机安装 Node 24、Bash、与源匹配的 PostgreSQL 客户端及 restic。使用独立的 `crm-backup` 系统用户，提供只读的附件和头像卷、专用加密暂存盘、私有 `PGPASSFILE` 和能读取所有租户及执行 `pg_control_system()` 的备份连接。应用仍用受限的 `crm_app`。Compose 的数据库位于私网，使用维护机可达的地址，容器重建后复核连通性。不要对公网发布 5432，也不要将 Docker 套接字交给备份进程。
4. [定时器样例](../../deploy/backup/)假设脚本部署在 `/opt/crm/scripts/deployment`，Node 位于 `/usr/bin/node`，其余工具在服务 PATH 中。状态目录 `/var/lib/crm-backup` 由 systemd 创建，模式 0700。确保该磁盘能容纳一次完整明文恢复点、临时文件和增长余量，避免填满数据库盘。脚本路径由维护人员管理，服务用户只读。以下两个环境文件由 root 管理，权限 0600，替换全部示例值。

`/etc/crm-backup/capture.env`

```dotenv
DATABASE_BACKUP_URL=postgresql://crm_owner@postgres.internal:5432/crm
PGPASSFILE=/etc/crm-backup/pgpass
ATTACHMENTS_STORAGE_DIR=/mnt/crm/attachments
AVATARS_STORAGE_DIR=/mnt/crm/avatars
RESTIC_REPOSITORY_FILE=/etc/crm-backup/repository
RESTIC_PASSWORD_FILE=/etc/crm-backup/password
BACKUP_RELEASE_ID=release-id
BACKUP_ESCROW_ID=escrow-version
```

`/etc/crm-backup/monitor.env`

```dotenv
BACKUP_ALERT_WEBHOOK_URL=https://alerts.example.invalid/crm
BACKUP_HEARTBEAT_URL=https://watch.example.invalid/crm
BACKUP_READY_URL=https://crm.example.invalid/api/v1/health/ready
BACKUP_MAX_AGE_SECONDS=4500
BACKUP_MIN_FREE_BYTES=10737418240
BACKUP_DISK_DIR=/var/lib/crm-backup
```

备份示例每小时执行一次，超时 45 分钟。巡检每 5 分钟执行一次，快照超过 75 分钟、磁盘可用量低于 10 GiB 时告警。按实际容量调整阈值。巡检只检查配置的挂载点，数据库盘、文件卷和远端仓库在其他分区时须分别监控。就绪地址与心跳地址可选，生产应设置两者。外部接收器应在连续缺失心跳时独立告警，例如 15 分钟。用独立网络另行检查用户入口。

升级时同时更新 `backup.mjs`、`backup-monitor.mjs` 和 `crm-backup.service`，执行下方的 `daemon-reload`。采集和巡检应使用同一系统账号与 PID 命名空间。确认目的地和告警接收人后，在 Linux 维护机先手动运行一次。查看日志中的阶段和回执，确认独立机器能取回、恢复并验收，再启用定时器。

```sh
sudo install -m 0644 deploy/backup/crm-backup*.service deploy/backup/crm-backup*.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/crm-backup*.service /etc/systemd/system/crm-backup*.timer
sudo systemctl daemon-reload
sudo systemctl start crm-backup.service
sudo systemctl start crm-backup-monitor.service
sudo journalctl -u crm-backup.service -u crm-backup-monitor.service -n 20
# 通过异机恢复、模拟告警与恢复通知验收后执行
sudo systemctl enable --now crm-backup.timer crm-backup-monitor.timer
sudo systemctl list-timers 'crm-backup*'
```

## 怎样判断备份可用

[采集任务](../../scripts/deployment/backup.mjs)复用[恢复点工具](../../scripts/deployment/recovery-point.mjs)。数据库逻辑导出和文件清单使用同一 MVCC 快照。文件按不可变路径读取，磁盘与数据库没有跨介质事务。删除导致缺件、路径不符或尺寸异常时任务失败。定时任务不暂停业务。重大变更前需要严格一致的副本时仍按[发布手册](internal-trial-runbook.md#backup-and-restore-drill)暂停所有写入和维护任务。

[上传](https://restic.readthedocs.io/en/stable/040_backup.html)生成 `crm-point` 快照。脚本清掉暂存副本，再按完整 ID [下载并验证](https://restic.readthedocs.io/en/stable/050_restore.html)，核对清单、数据库和每个原件的 SHA-256。通过后另存 `crm-verified` 回执快照。回读回执成功后才更新本机 `status.json` 成功时间。将回执 ID、数据快照 ID 和清单摘要写入独立可信的发布或备份索引，防止发送机失联后无法核对。验证通过表明字节可取回，仍需实际恢复验证角色、密钥和应用。

- 由独立管理员按保留策略成对保留回执与对应数据，定期做仓库完整性检查。示例为保留最近 48 小时、30 个日点、12 个月点，需业务批准。清理前核对回执引用、保留期及不可变窗口，先做 dry run。采集任务不会删除仓库中的历史快照。
- `status.json` 的 `snapshotAt` 是最近完整副本采集开始时刻，`lastVerifiedAt` 是验证完成时刻。失败保留上次有效回执，`lastAttemptAt`、`stage` 定位本次故障。检查配置、数据库读取和原件、上传、回读、回执签发与本地空间。异常断电可能留下 `.running`，后续任务会拒绝覆盖。先确认服务及子进程已退出，再由维护人员隔离并清理该次明文暂存，重跑并验证回执。
- 进程超时、异常退出或残留锁导致服务启动失败时，`ExecStopPost` 写入 `backup.failed`，`OnFailure` 触发巡检。巡检也核对 `running` 状态的进程是否仍存活。即使上次快照还新，也应收到 `backup_failed`，健康心跳暂停。不要手动清除失败标记。下一次完整验证成功后脚本自动移除，确认收到恢复通知和心跳。
- [巡检](../../scripts/deployment/backup-monitor.mjs)向 webhook POST JSON。字段为 `source=crm-backup`、`event=alert|recovery`、`issues`、`resolved` 和 `at`。检查项包括 `backup_failed`、`backup_unverified`、`backup_stale`、`disk_low`、`disk_unavailable`、`api_unready`。状态变化时发送，要求 2xx，不跟随跳转。失败下轮重投，接收端按事件内容和时间去重。退出码 0 表示健康，1 表示有异常，2 表示配置、状态或投递故障。仅健康时向心跳地址发送空 POST，主机宕机、巡检停摆、投递失败都能在外部看到心跳中断。

## 原机失联后的恢复步骤

1. 记录故障时刻，隔离旧主库和写入流量，避免双写。新环境隔离外网业务出口，停用短信、邮件、模型、电话、回收和自动化任务，避免重放。只允许取回备份和依赖。按已托管版本准备匹配的数据库镜像及客户端，首次演练使用全新的独立集群。不要预跑迁移或创建扩展。
2. 从独立托管处取回仓库配置和口令，使用受信任的完整回执 ID 和摘要。若需从仓库找回列表，按标签列出回执，核对时间及可信索引。拒绝使用 `latest`、截短 ID 或直接选取未验证的数据快照。

```sh
umask 077
export RESTIC_REPOSITORY_FILE=/secure/repository RESTIC_PASSWORD_FILE=/secure/password
restic --no-cache snapshots --tag crm-verified --json
export BACKUP_RECEIPT_ID='<64 位回执 ID>' BACKUP_RESTORE_DIR=/secure/drill/point
node scripts/deployment/backup.mjs fetch
```

3. 核对返回的 `snapshotId`、`digest`、`release` 和 `escrow`。在私有父目录下使用尚不存在的目标目录。使用与源同名的数据库所有者建空库，仅绑定回环地址，通过受保护的 `PGPASSFILE` 认证。在私有环境中为全新实例单独导出强随机的 `DRILL_APP_PASSWORD`。不要提前创建角色。若已由维护人员配置好全部角色，取消设置该变量。备份若含向量，先按[扩展前置条件](internal-trial-runbook.md#database-only-backup-and-shared-restore-prerequisites)核对镜像。

```sh
export DRILL_DATABASE_URL=postgresql://crm_owner@127.0.0.1:55435/drill_crm
export RECOVERY_POINT="$BACKUP_RESTORE_DIR" RECOVERY_SHA256='<核对后的清单摘要>'
export DRILL_STORAGE_DIR=/secure/drill/volumes
node scripts/deployment/recovery-point.mjs drill-offline
```

4. [离线恢复](../../scripts/deployment/restore-empty-drill-db.sh)先核对清单、原件、源与目标集群标识、回环连接、演练库名、空库和扩展条件。通过后，若设置了 `DRILL_APP_PASSWORD`，在独立事务中创建受限应用角色及五个函数所有者。角色重名则整组回滚。再检查权限，单事务恢复数据库，保留所有权、RLS 和授权。若角色已提交而数据恢复失败，排除故障后使用全新实例，或复核空库及角色并取消设置该变量后重试。旧清单缺少集群标识时仅可验证或[在线演练](internal-trial-runbook.md#backup-and-restore-drill)。
5. 核对[候选镜像兼容性](internal-trial-runbook.md#回退前的会话兼容性)，在隔离网络先重建独立 Redis，禁止指向原实例。挂载恢复的两个卷，核对属主，取回原密钥环。使用新的受限角色密码和隔离 Redis 地址，在隔离实例设置 `CRM_RECOVERY_MODE=true`，仅启动 API，保持导入 Worker 和公网入口停止。
   - 此开关在进程启动时生效。API 跳过公海回收、通知生成、邮件队列维护及启动时头像清理。误启的新版 Worker 在连接数据库前退出。仍需隔离供应商出口和外部流量，模式允许正常请求写入，登录也会产生会话。若使用 Compose，显式指定启动服务，避免 Worker 被自动反复拉起。
   - 确认 `/api/v1/health/ready` 返回 200，再验证密码登录、撤权、租户隔离、受控读写、文件历史、头像和密钥解密。核对迁移和记录数、会话、限流、租约、邮件与外呼未决状态，禁止自动重发。检查恢复点中排队、执行中和已完成的导入，按源行号对账。
   - 完成 Web、API、网关与域名验收，确认到期归属、待发送任务和可能丢失的写入。经负责人批准后，将开关改回 `false`，重建 API 并再次确认就绪。此时定时任务开始运行。切换流量，按[操作说明](internal-trial-runbook.md#后台导入进程)重建并启用 Worker，核对首批处理结果。
6. 记录故障到业务通过验收的时间，以及故障到最近可恢复业务数据的间隔。按期间的业务流水核对遗漏写入，保留证据并销毁临时明文。建议每季度和重大存储变更后演练。若要求 15 分钟 RPO，小时级全量任务无法满足，需另行设计连续日志归档与对应的文件版本保留。
