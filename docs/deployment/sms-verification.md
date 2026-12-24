# 生产短信验证码接入准备

API 通过 `VerificationSender` 发送注册、重置密码和外呼坐席换号验证码。生产环境使用腾讯云，缺少注册或重置密码所需配置时拒绝启动。坐席换号模板单独选配。

## 建议首选：腾讯云短信

国内手机号场景可先使用腾讯云。官方资料：

- [国内短信快速入门](https://cloud.tencent.com/document/product/382/37745)
- [Node.js SDK](https://cloud.tencent.com/document/product/382/43197)
- [签名审核标准](https://cloud.tencent.com/document/product/382/39022)
- [正文模板管理](https://cloud.tencent.com/document/product/382/37795)

## 你需要先完成

1. 用实际运营主体完成腾讯云企业实名认证，并开通短信服务。
2. 完成国内短信实名资质报备。
3. 申请一个与企业主体一致、已通过审核且运营商报备可用的短信签名。
4. 注册和重置密码各需一个已审核模板，启用坐席自助换号时加第三个模板。
   - 注册验证码，例如：`您的注册验证码为 {1}，10 分钟内有效，请勿泄露。`
   - 重置密码验证码，例如：`您的密码重置验证码为 {1}，10 分钟内有效，请勿泄露。`
   - 接听手机换号，例如 `您正在更换外呼坐席接听手机，验证码为 {1}，10 分钟内有效，请勿泄露。`
5. 创建短信应用并取得 `SmsSdkAppId`。
6. 建议创建只拥有短信发送权限的 CAM 子账号，生成 `SecretId` 与 `SecretKey`；不要使用主账号长期密钥。
7. 购买或开通足够的国内短信额度。

模板文字和变量格式以控制台最终审核结果为准。模板只能传验证码变量，手机号由发送 API 的独立字段传入。

## 完成后发给开发侧的信息

可以发配置项名称与非敏感值：

```text
SMS_PROVIDER=tencent
TENCENT_SMS_SDK_APP_ID=...
TENCENT_SMS_SIGN_NAME=...
TENCENT_SMS_REGISTER_TEMPLATE_ID=...
TENCENT_SMS_RESET_TEMPLATE_ID=...
# 启用坐席换号时填写
TENCENT_SMS_TELEPHONY_TEMPLATE_ID=...
TENCENT_SMS_REGION=ap-guangzhou
```

`SecretId`、`SecretKey` 属于敏感信息。最好由你直接写入部署平台的 Secret/环境变量，不要贴到聊天、前端配置、Git 仓库或数据库：

```text
TENCENT_SMS_SECRET_ID=...
TENCENT_SMS_SECRET_KEY=...
```

如果当前协作环境只能由开发侧完成联调，可以提供一组权限最小、可随时轮换的临时 CAM 密钥，联调后立即轮换。

## 发送方式与换号要求

API 使用现有腾讯云短信发送器，根据用途选择对应的模板 ID，发送 `+86` 号码和一个验证码参数。模板缺失时不借用其他用途的模板。部署时通过 `deploy/compose.production.yaml` 将变量传给 API。

启用员工自助换号还需在公司设置中单独授权，操作和坐席费用见[换号说明](../integrations/yunsheng-telephony.md#更换本人的接听手机)。开发验证码仅能用于模拟坐席。云升真实线路拒绝开发验证码，即使服务器允许外呼。

## 上线前验收

- 注册与找回密码各发送一次并成功校验。启用坐席换号时，另用已获授权的测试坐席和新号码验证专用模板、换绑结果与费用，核对登录号保持不变。
- 同一验证码不能重复使用，10 分钟后失效，连续输错 5 次锁定。
- 手机号、IP、设备限流仍然生效。
- API 响应、服务日志和审计日志中没有明文验证码或 SecretKey。
- 关闭 `DEV_VERIFICATION_CODE`，以生产模式启动并确认不再使用固定验证码。
