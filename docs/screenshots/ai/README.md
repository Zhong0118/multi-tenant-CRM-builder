# AI、文件与知识库实景图册

2026-12-14 · 本地工作区 · 23 张新版截图，5 张改前对照

[角色与权限](../../product.md#ai-功能明细) · [本地操作步骤](../../guides/local-development.md#文件正文) · [历史模型评测](../../audits/product-renewal/ai-evals.md)

[12 月 15 日补充截图](../../audits/product-renewal/ai-acceptance-2026-12-15/README.md)对照同一会话在记录转交、转回和重新收录后的变化，另有混合检索与手机长文档定位。

## 员工如何核对一笔退款

在「文件与知识库」打开公司制度。左侧点文件，右侧直接核对受理条件、审批人和到账回访要求。点「详情与版本」可查看发布记录或收录资料。

![员工浏览 10 份文件，同时核对售后服务与退款流程](files.webp)

1. 搜索「退款」。[关键词结果](search.webp)中点第二份资料，预览定位到命中段落。另经授权后可用[混合检索](hybrid.webp)，结果标明哪些同时匹配关键词与语义。
2. 从[助手](assistant.webp)、[商机列表](table-assistant.webp)、[商机详情](record-assistant.webp)或[帮我写](writing.webp)进入「查知识库」。输入「退款需要哪些发票凭证」，核对[候选段落及发送范围](passages.webp)，只选《发票申请与退款凭证》的第 1 段。
3. [查看回答和引用](answer.webp)，点击出处打开[原文及版本](source.webp)，确认原句提到原始发票、入账记录和客户书面说明。图中由本地模拟模型选句。

![回答旁展开 V1 原文，标出所引用的段落](source.webp)

## 同一页面改前与改后

| 页面 | 改前 | 改后 | 查看重点 |
| --- | --- | --- | --- |
| 全部文件 | [原列表](../../audits/product-renewal/before/ai-files.webp) | [默认预览](files.webp) · [展开各列](full-table.webp) | 同一批 10 份文件。时间不再换行，状态和归属靠近标题 |
| 公司知识库 | [原列表](../../audits/product-renewal/before/ai-company.webp) | [制度与正文](company.webp) | 同样 7 份资料，切行读原文，保留分类与检索 |
| 我的知识库 | [原列表](../../audits/product-renewal/before/ai-personal.webp) | [个人库与可收录文件](personal.webp) | 只有 1 份资料时也能直接阅读、收录下一份。候选不计入已收录数量 |
| 新会话 | [原首页](../../audits/product-renewal/before/ai-assistant.webp) | [快捷提问](assistant.webp) | 会话记录与新建动作同排，输入框去掉投影 |
| 选择原文 | [原弹窗](../../audits/product-renewal/before/ai-pick.webp) | [已选第 2 份](passages.webp) | 复选框对齐标题，版本与段落位置同排，确认前说明发送范围和费用 |

公司库和选段对照拍摄时，改后环境还开启了可选混合检索。选段两图的问题和勾选状态不同，仅用于观察交互布局。

![只有一份资料的个人库，左下可直接收录近期文件，右侧展示当前版本](personal.webp)

**其他操作**　[首次上传与资料归属](empty.webp) · [单份资料建立语义索引前的确认](index-dialog.webp)。后者拍摄于第二份资料收录后，走查结束已移出该引用，保留原件。

**手机**　[文件与分类](mobile-files.webp) → [阅读正文及版本](mobile-reader.webp) · [个人库收录](mobile-personal.webp) · [问答及来源](mobile-answer.webp)

## 谁能开启这些功能

| 身份 | 页面 | 操作范围 |
| --- | --- | --- |
| 平台管理员 | [模型用途](platform-models.webp) · [套餐功能](platform-plan.webp) | 分配模型、控制套餐。演示环境的视觉模型未配置 |
| 公司管理员 | [授权语义检索](admin-vectors.webp) · [授权知识库问答](admin-knowledge.webp) | 两项独立。确认向量模型的授权不会自动授权文字模型 |
| 员工 | [选取资料](passages.webp) · [核对原文](source.webp) | 只可查询当前有权读取的资料。发送前由本人核对问题和选段 |

## 历史业务 AI 截图

以下是[上次九项走查](../../audits/product-renewal/role-walkthrough.md#九项-ai-在正式工作区的表现)的原图，界面和模型配置与本页新版有差异。保留当时的失败样本和模拟结果。

| 场景 | 相关截图 |
| --- | --- |
| 查业务、改记录 | [对话来源](../../audits/product-renewal/roles/ai-sources.webp) · [写入提议](../../audits/product-renewal/roles/ai-proposal.webp) → [本人确认](../../audits/product-renewal/roles/ai-confirmed.webp) · [一句话筛选](../../audits/product-renewal/roles/ai-filter.webp) |
| 跟进和汇报 | [今日建议](../../audits/product-renewal/roles/employee-advice.webp) · [整理沟通](../../audits/product-renewal/roles/ai-communication.webp) · [帮我写草稿](../../audits/product-renewal/roles/ai-writing.webp) · [写日报](../../audits/product-renewal/roles/employee-report.webp) |
| 配置与用量 | [AI 建表](../../audits/product-renewal/roles/ai-table.webp) → [发布](../../audits/product-renewal/roles/ai-published.webp) · [导入对列](../../audits/product-renewal/roles/ai-mapping.webp) · [公司用量](../../audits/product-renewal/roles/ai-usage.webp) |

## 拍摄条件

新版为本地浏览器实拍，桌面视口 1440 × 900，手机视口 390 × 844，均为浅色主题、2 倍像素密度。星云科技演示公司用于员工操作，印桥文创用于空列表和管理员授权。两家均为隔离库中的合成数据。文件、收录、权限、检索和引用由本地 API 和 PostgreSQL 处理。

演示使用本机中文向量和固定规则的文字模型替身，未调用外部供应商。替身会将两段互补的资料也标为冲突，图中单段选句仅展示流程。截图不能证明外部模型的判断、延迟或账单。
