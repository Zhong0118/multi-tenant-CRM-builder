# 百杰 CRM 公开首页

路由 `/`，正式站点地址、常见问题和开通说明见 [content.ts](content.ts)。登录、注册、找回密码与本页共用[百杰标志](../../components/brand/logo-mark.tsx)和全局主题。按[角色矩阵](../../../../../docs/product.md)核对权限和入口，注册只创建个人账号，公司由平台开通。

## 预览和操作

- [工作区实景](workspace-preview.tsx)切换八张真实页面截图。方向键、Home 和 End 移动焦点，点击当前图可放大，Esc 返回。窄屏放大直接对准业务区，`start` 为内容起始横坐标占图宽的比例，取 1 时滚到最右侧。
- [业务表](table-preview.tsx)选中一条合成商机，将客户名称和预计金额带入合同预览。关闭员工金额可见性时，示例规则因缺少字段权限而无法预览。切换只作用于示例，不发布配置。
- [AI 建表](builder-preview.tsx)和正式建表页共用[三段行业描述](../table-builder/builder-examples.ts)。表与字段为本地预设，正式方案须在公司工作区生成、审查和发布。
- [客户流程](record-journey.tsx)展示办公家具销售的配置示例。所有阶段始终在文档流里，进度线和段落出场只在浏览器支持滚动时间轴且允许动效时启用。
- [交互试用](demo/product-demo.tsx)使用[本地合成数据](demo/demo-data.ts)，与截图的演示租户相互独立。示例可以导入、领取和跟进，也能按期间核对商机和安排任务。团队预计金额与明细共用一份筛选结果。AI 问答与跟进共用待办，完成后从查询结果移除，确认送样后可到跟进场景查看。重置保留当前场景，清空各场景的操作。

直接进入场景使用 `#try-ai`、`#try-import` 等片段。锚点统一在示例顶部，访客多次点击相同链接时也能看到完整面板。`#ai` 指向建表示例，`#tables` 指向跨表预览。

预览和试用不读取登录会话或公司业务接口，不写入真实记录，不调用外部服务。登录、注册和密码重置使用实际认证流程。

## 更新截图

按[本地演示指南](../../../../../docs/guides/local-development.md#复现产品演示)准备合成数据。桌面视口 1440 × 900、像素比 2、浅色主题。先审查 PNG 中的公司名、账号、联系方式、通知和地址栏，再在仓库根目录用 libwebp 的 `cwebp` 更新发布资源。构建和部署不需要安装转换工具。

```sh
for name in admin employee records record-detail details designer platform; do
  cwebp -quiet -q 90 -m 6 "docs/screenshots/$name.png" \
    -o "apps/web/src/features/landing/screens/$name.webp"
done
```

另有一张 `assistant.webp` 直接由同规格的浏览器截图压缩。演示管理员打开跟单商机，点击「助手」，输入「帮我筛选预计金额超过 5 万元，还在方案报价阶段的商机」后截图，不发送请求。截图作为静态模块由 Next.js 生成带哈希的 URL。初始页面只加载当前预览，切换时按需加载。更换截图后核对窄屏放大时的可见区域和文案，执行 `pnpm --filter @crm/web exec vitest run src/features/landing src/features/auth src/features/table-builder`。
