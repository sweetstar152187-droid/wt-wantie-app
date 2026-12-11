# WT·顽铁 — Sealos 北京区（火山引擎 `bja.sealos.run`）部署手册

本应用为**单容器零依赖全栈架构**（Node.js 24 内置 SQLite WAL 持久化 + 零外链 CDN 静态资源），内存占用仅 ~40MB，完美适配 **Sealos 北京区（火山引擎）最低成本方案（约 ¥100~130 / 年）**。

## 内置访问入口与演示账号
- **WT·顽铁健身房 — 手机 H5 会员端（默认首页）**：`/`（演示会员：`13800138000` / `123456`）
- **WT·顽铁健身房 — 品牌展示官网**：`/site`
- **WT·顽铁健身房 — 店长运营后台**：`/admin`（默认店长：`admin` / `wt2026`，强烈建议部署时通过环境变量 `ADMIN_PASSWORD` 修改）
- **云边咖啡（独立扫码点单系统）— 顾客扫码点单端**：`/coffee/`（带桌号示例：`/coffee/?table=A03`；演示顾客：`13800138888` / `123456`）
- **云边咖啡 — 吧台接单与门店管理后台**：`/coffee/admin`（默认主理人：`coffee_admin` / `yb2026`，强烈建议通过 `COFFEE_ADMIN_PASSWORD` 修改）
- **独立域名与正式微信支付配置指南**：详见同目录 [COFFEE_DEPLOY_AND_WXPAY.md](./COFFEE_DEPLOY_AND_WXPAY.md)
- **健康检查接口**：`/api/health`（健身房）与 `/coffee/api/health`（云边咖啡）

---

## 方式一：通过 Sealos DevBox 2 分钟上线预览（无需 Docker，最简单）

1. 登录 **Sealos 北京区（火山引擎）**：`https://bja.sealos.run`
2. 打开桌面的 **DevBox** → 新建项目：
   - **运行环境**：选择 `Node.js`（22 或 24 版本）
   - **配置**：`0.2 核 CPU / 512Mi 内存`
   - **网络端口**：填 `3000`，打开 **外网访问（HTTPS）**
3. 将本地 `wt-wantie-app/` 代码上传或推送到 Git 仓库后拉取进 DevBox，运行 `npm start`。
4. 在 DevBox 点击 **发布版本 → 上线到应用管理**，立即获得公网 HTTPS 预览链接（如 `https://xxxx.sealosbja.site`），直接发给客户在微信/手机上打开预览！

---

## 方式二：通过 Sealos「应用管理」直接部署容器镜像（推荐长期生产）

1. 将本目录推到你的 GitHub 仓库，仓库内置的 `.github/workflows/publish-ghcr.yml` 会自动构建 `linux/amd64` 镜像并发布到 `ghcr.io/<你的用户名>/<仓库名>:latest`（在 GitHub Package 设置里将镜像设为 Public 或在 Sealos 填访问凭证）。
2. 登录 **Sealos 北京区**：`https://bja.sealos.run` → 打开 **应用管理** → 点击 **新建应用**：
   - **应用名称**：`wt-wantie`
   - **镜像名**：`ghcr.io/<你的用户名>/<仓库名>:latest`
   - **部署模式**：固定实例 `1` 副本（SQLite 必须保持单副本）
   - **CPU / 内存**：`0.2 核` / `512 MiB`（月均仅约 ¥8~10）
   - **容器端口**：`3000`，开启 **外网访问**（自动获得免费 HTTPS 预览域名）
   - **环境变量**（高级配置）：
     - `ADMIN_PASSWORD` = `你设置的强密码`
     - `APP_SECRET` = `随机32位以上字符串`
     - `DATA_DIR` = `/app/data`
   - **本地存储（关键！防重启丢数据）**：添加存储卷，容量 `2 GiB`，挂载路径 `/app/data`
3. 点击 **部署应用**，约 20 秒变绿后即可访问外网预览地址！

---

## 后续：绑定火山引擎已备案正式域名
当客户完成火山引擎域名备案后：
1. 在 Sealos「应用管理」→ `wt-wantie` → **网络配置** → 点击 **自定义域名**，填入客户备案好的域名（如 `wt.yourdomain.com`）。
2. 到域名解析控制台添加一条 **CNAME 记录**，指向 Sealos 提供的默认公网域名。
3. 等待 1~2 分钟，Sealos 会自动签发免费 HTTPS 证书，正式生效！
