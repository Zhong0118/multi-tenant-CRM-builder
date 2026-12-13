# 百杰 CRM 公开首页

路由 `/`，正式站点地址、常见问题和开通说明见 [content.ts](content.ts)。登录、注册、找回密码与本页共用[百杰标志](../../components/brand/logo-mark.tsx)和全局主题。按[角色矩阵](../../../../../docs/product.md)核对权限和入口，注册只创建个人账号，公司由平台开通。

## 预览和操作

首屏的 [ledger.webp](../../components/brand/ledger.webp) 是 AI 生成的品牌插画。报价和跟进建议是可操作的页面链接。下方[产品演示](demo/product-demo.tsx)（`#scenarios`）使用[本地合成数据](demo/demo-data.ts)，可切换十二个场景。重置会清空所有场景的操作并保留当前入口。键盘可用方向键、Home 和 End 选择场景。

| 分组 | 场景链接 | 可核对的结果 |
| --- | --- | --- |
| 客户经营 | `#try-import`、`#try-pool`、`#try-follow-up`、`#try-workflow` | 采用表头建议并补齐必填项，领取导入的客户，登记通话并安排回访。另可退回报价，重新提交并通过后查合同和跟进任务 |
| 业务搭建 | `#try-template`、`#try-builder`、`#try-design`、`#try-tables` | 从模板复制表结构，切换[三种行业](../table-builder/builder-examples.ts)，发布字段后查看员工表单。在[跨表预览](table-preview.tsx)中隐藏员工的金额列，核对合同预览为何受限 |
| 销售协作 | `#try-ai`、`#try-writing`、`#try-daily`、`#try-team` | 确认送样后到跟进场景核对待办，按金额筛选商机，编辑微信草稿。保存员工日报后切到团队查看，切换周期核对商机合计和明细 |

`#intelligence` 按工作列出九个 AI 用法，部分共用同一场景。`#try-ai-draft` 与 `#try-ai-proposal` 分别直达沟通整理和跟进建议。旧链接 `#ai` 仍打开建表，`#tables` 仍打开跨表预览。演示不读取登录会话，不调用公司接口或模型，不写入真实记录。登录、注册和重置密码仍走实际认证流程。

[客户流程](record-journey.tsx)展示办公家具销售的配置示例。浏览器不支持滚动时间轴或用户偏好减少动效时，所有阶段仍可阅读。[工作区实景](workspace-preview.tsx)（`#product`）使用八张演示租户的真实截图。点击当前图可放大，Esc 返回。窄屏放大时，`start` 为内容起始横坐标占图宽的比例，取 1 时滚到最右侧。

## 更新截图

按[本地演示指南](../../../../../docs/guides/local-development.md#复现产品演示)准备合成数据。桌面视口 1440 × 900、像素比 2、浅色主题。先审查 PNG 中的公司名、账号、联系方式、通知和地址栏，再在仓库根目录用 libwebp 的 `cwebp` 更新发布资源。构建和部署不需要安装转换工具。

```sh
for name in admin employee records record-detail details designer platform; do
  cwebp -quiet -q 90 -m 6 "docs/screenshots/$name.png" \
    -o "apps/web/src/features/landing/screens/$name.webp"
done
```

另有一张 `assistant.webp` 直接由同规格的浏览器截图压缩。演示管理员打开跟单商机，点击「助手」，输入「帮我筛选预计金额超过 5 万元，还在方案报价阶段的商机」后截图，不发送请求。截图作为静态模块由 Next.js 生成带哈希的 URL。实景图滚动到附近后按需加载，切换时只加载选中图。更换截图后核对窄屏放大时的可见区域和文案，执行 `pnpm --filter @crm/web exec vitest run src/features/landing src/features/auth src/features/table-builder`。

公开首页本身的截图放在 `docs/screenshots/landing*.webp`。在本机生产构建中截取首页（桌面 1440 × 900、手机 390 × 844），另在桌面截取字段发布、跨表预览、装修工程建表、确认送样前的 AI 建议和本周团队进展。保留像素比 2 并检查演示数据，不要将公开试用画面用作正式工作区验收证据。
