# 知识库向量检索复用 PostgreSQL，先按权限精确搜索

2026-12-14 · [第 4 阶段](../ai-roadmap.md) 4C 已在本地分支实现，默认关闭。[运行边界](../architecture.md#可选语义检索) · [镜像与可选安装](../deployment/internal-trial-runbook.md#可选的知识库向量检索)

## 选择

采用 [pgvector](https://github.com/pgvector/pgvector#filtering)（PostgreSQL 许可证），首版用 `vector(1024)` 和余弦距离 `<=>`。每条向量本体 [4,104 字节](https://github.com/pgvector/pgvector#vector-type)，10 万段约 391 MiB，另计表、索引、备份及重建空间。现阶段无需单独部署向量数据库。

沿用[知识库引用](../architecture.md#知识库引用)与强制 RLS。先限定本租户、可用模型版本和当前可读的文件版本或记录附件，再对授权片段排序，取前 K 项。禁止先跨租户取候选再过滤。用精确查询测召回和延迟，出现明确瓶颈再评估分区和 HNSW，防止共享近似索引在严格过滤下漏掉候选。

## 模型与成本

- 允许外发时，先试 [百炼 `text-embedding-v4`](https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api/)。支持中文、OpenAI 兼容接口和默认 1,024 维，单批最多 10 条。按选型时北京同步接口标价，100 万输入 token 约 0.50 元。同平台 `qwen3.7-text-embedding-flash` 约 0.125 元，可作为成本对照。均为估算，按实际地域、合同和账单核验。用同一批中文条款对照关键词基线后再选生产模型。
- 私有部署优先评估 [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)（Apache-2.0），备选 [BGE-M3](https://huggingface.co/BAAI/bge-m3) 的稠密向量（MIT）。两者均可输出 1,024 维。需单独评估推理内存、CPU 和吞吐。[现有网络策略](../../apps/api/src/modules/ai/governance/model-transport.ts)拒绝内网地址。私有推理需另设受控适配器，保留公网连接限制。

## 接入条件

复用[模型探测](../../apps/api/src/modules/ai/governance/model-runtime.ts)和[分配版本](../../apps/api/src/modules/ai/governance/model-admin.service.ts)。模型修订、切块规则或输入模板变化时，在新版本内增量构建，核验后整体切换，禁止混用同维度的不同模型。索引和查询分开记账，按租户限额。外发默认关闭，启用前确认租户与资料授权、地域和保留期。发送片段或问题前重新验权，失败或超额时继续提供关键词检索。

## 本地兼容性实测

- 在临时 Docker 容器中用 [项目数据库镜像](../../deploy/compose.production.yaml) `postgres:18-alpine`（18.6、Alpine 3.24.1、ARM64）编译 [pgvector 1.0.0](https://github.com/pgvector/pgvector/tree/v1.0.0)。[Homebrew 发布的源码校验值](https://formulae.brew.sh/api/formula/pgvector.json)与下载包一致，SHA-256 为 `4c51677b5620bce4544f06b34e354805ce05662be58927ae6119ce54c4d15952`。GCC 15.2 默认编译缺少 `FLT16_MAX`，使用 `make with_llvm=no OPTFLAGS=-U__FLT16_MAX__` 走软件转换路径后成功。
- 仅使用合成表与 5 条 1,024 维向量。受限角色 `crm_app` 经租户、个人 RLS 与有效性过滤后按距离返回 2、1，排除更近的其他租户、他人私有和失效数据。停用 2 后只返回 1。
- 用仓库[逻辑备份](../../scripts/deployment/backup.sh)和[空库恢复脚本](../../scripts/deployment/restore-empty-drill-db.sh)恢复到已安装扩展文件的空库，5 行、强制 RLS 和过滤结果均保留。同一备份在原版 Alpine 镜像恢复失败，报 `extension "vector" is not available`。

- 接入后用[可选镜像](../../infrastructure/postgres/Dockerfile.pgvector)实测从本地 ARM64 业务库恢复至模拟 Linux AMD64 空库。完整迁移至 0074，业务库另装可选 SQL，写入合成公司资料和一条 1,024 维向量。恢复后向量相关三表仍强制 RLS，切换租户可见行数为 0、1、0，同一向量余弦距离为 0。恢复脚本会提前拒绝向缺少扩展的服务器恢复向量备份，普通备份不受影响。

部署前需给业务库及恢复库提供同版本[扩展文件](https://www.postgresql.org/docs/18/sql-createextension.html)，保持恢复目标库为空，让备份创建扩展。仍需在实际部署环境演练全库恢复并核验模型召回、费用及性能。
