# 云边咖啡 · 独立扫码点单系统部署与正式微信支付对接手册

本模块作为**完全独立的业务子系统**挂载在现有 `wt-wantie-app` 容器中，与健身房共用同一台 Sealos 容器实例（**零额外服务器费用**），但实现了**数据库物理隔离、账号体系隔离、界面与域名完全隔离**：

| 维度 | WT·顽铁健身房 | 云边咖啡扫码点单 |
|---|---|---|
| 数据文件 | `/app/data/wt_wantie.sqlite` | `/app/data/coffee.sqlite`（独立文件） |
| 密钥与登录态 | `APP_SECRET` / 独立 JWT | `COFFEE_APP_SECRET` / `scope: coffee` 隔离 |
| 共享域名入口 | `/`（会员端）、`/site`、`/admin` | `/coffee/`（点单端）、`/coffee/admin`（吧台后台） |
| 独立域名入口 | `wt.yourdomain.com` | 绑定 `COFFEE_HOSTS=coffee.yourdomain.com` 后直接 `/` 与 `/admin` |
| 默认演示账号 | 会员 `13800138000`/`123456`，店长 `admin`/`wt2026` | 顾客 `13800138888`/`123456`，主理人 `coffee_admin`/`yb2026` |

---

## 一、零成本共用 Sealos 服务器部署步骤

无需在 Sealos 新开容器，直接沿用现有的 `wt-wantie` 应用：

1. 将更新后的 `wt-wantie-app/` 推送到 GitHub 仓库，GitHub Actions 会自动构建最新镜像并推送到 GHCR。
2. 在 **Sealos「应用管理」** 打开现有的 `wt-wantie` 容器 → 点击 **变更（更新配置）**：
   - 保持现有存储卷 `/app/data`（重启后健身房数据 `wt_wantie.sqlite` 与咖啡数据 `coffee.sqlite` 都会安全持久化在 `/app/data` 下）。
   - 在 **环境变量** 中新增推荐配置：
     - `COFFEE_ADMIN_PASSWORD` = `设置咖啡主理人强密码`
     - `COFFEE_APP_SECRET` = `任意 32 位以上随机字符串`
3. 点击 **确认变更** 重启容器后立即生效：
   - 健身房原有网址（`/`、`/site`、`/admin`）100% 不受影响。
   - 咖啡扫码点单端：`https://<你的公网域名>/coffee/`（带桌号示例：`https://<你的公网域名>/coffee/?table=A03`）
   - 咖啡吧台接单后台：`https://<你的公网域名>/coffee/admin`

---

## 二、绑定独立咖啡域名（可选，让顾客完全感知不到健身房）

如果希望顾客扫码看到的是纯咖啡专属域名（如 `https://coffee.yourdomain.com`）：

1. 在 Sealos「应用管理」→ `wt-wantie` → **网络配置** 中，为同一个 `3000` 端口添加第二条 **自定义域名**（如 `coffee.yourdomain.com`），并在域名服务商处做好 CNAME 解析。
2. 在 Sealos 环境变量中添加：
   ```text
   COFFEE_HOSTS=coffee.yourdomain.com
   ```
3. 重启后，系统会自动按访问域名分流：
   - 访问 `https://coffee.yourdomain.com/` → 直接打开云边咖啡点单首页（带桌号 `/?table=A01`）
   - 访问 `https://coffee.yourdomain.com/admin` → 直接打开云边咖啡吧台接单后台
   - 访问原健身房域名 → 仍只显示 WT·顽铁健身房

---

## 三、对接正式微信支付 API v3（JSAPI + H5 + 自动回调 + 原路退款）

后端已基于 Node.js 原生 `node:crypto` 实现完整的微信支付 API v3 协议（零第三方包依赖）。顾客在拥有**已认证的微信服务号**与**微信支付商户号（个体户或企业营业执照均可申请）**后，只需配置以下环境变量：

| 环境变量 | 说明 | 是否必需 |
|---|---|---|
| `WX_APPID` | 微信服务号 AppID（用于微信内 JSAPI 支付与静默拿 OpenID） | 必需 |
| `WX_APPSECRET` | 微信服务号 AppSecret（用于 `snsapi_base` OAuth 换取 OpenID） | 必需 |
| `WX_MCHID` | 微信支付商户号（10 位数字） | 必需 |
| `WX_SERIAL_NO` | 商户 API 证书序列号 | 必需 |
| `WX_PRIVATE_KEY` | 商户 API 私钥 `apiclient_key.pem` 内容（换行符可用 `\n` 代替）；或挂载文件后设 `WX_PRIVATE_KEY_PATH` | 必需 |
| `WX_APIV3_KEY` | 32 位 APIv3 密钥（用于 AES-256-GCM 解密微信异步支付回调） | 必需 |
| `WX_PLATFORM_PUBLIC_KEY` | 微信支付公钥（或平台证书公钥 PEM）用于回调验签；或设 `WX_PLATFORM_PUBLIC_KEY_PATH` | 强烈推荐 |
| `WX_NOTIFY_URL` | 异步回调地址，如 `https://coffee.yourdomain.com/api/pay/wechat/notify`（共享路径则 `/coffee/api/pay/wechat/notify`） | 可选（不填自动推导） |

### 微信公众平台 & 微信支付商户平台 3 处必配项

1. **微信公众平台（mp.weixin.qq.com）→ 设置与开发 → 公众号设置 → 功能设置**：
   - 将咖啡公网域名配置到 **网页授权域名**（保证微信扫码点单可静默获取 OpenID）。
2. **微信支付商户平台（pay.weixin.qq.com）→ 产品中心 → 开发配置**：
   - 在 **JSAPI 支付授权目录** 中添加点单页目录：
     - 独立域名填：`https://coffee.yourdomain.com/`
     - 共享域名填：`https://<你的域名>/coffee/`
   - （若需支持微信外手机浏览器支付）在 **H5 支付域名** 中添加对应域名。
3. **验证配置状态**：
   - 登录咖啡吧台后台（`/coffee/admin`）→ 进入 **「门店与微信支付」** 页面，即可实时看到每一项环境变量的绿灯状态与可直接复制的回调地址。
   - 在未填齐商户参数前，系统默认平滑运行在 **演示模式**，随时可给顾客演示下单、微信风格收银台、取餐码生成与吧台接单响铃全流程；参数配齐重启后自动切换为正式微信真支付！

---

## 四、后续如需封装原生微信小程序说明

由于所有咖啡接口（`/coffee/api/*`）均为标准 REST + JSON + JWT Token 设计，未来顾客若决定额外申请独立微信小程序 AppID：
- 仅需在小程序前端调用同一套 `/coffee/api/bootstrap`、`/coffee/api/orders` 与 `/coffee/api/orders/:id/pay` 接口（或直接用 `<web-view>` 嵌入独立 HTTPS 域名），后台、数据库、吧台接单看板与桌码全部 100% 复用，零重复开发。
