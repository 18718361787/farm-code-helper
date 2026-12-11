# Farm Code Center V3

多用户 QQ / 微信农场授权管理框架，支持本地运行与 Docker 云部署。

## 当前实现
- 用户注册、登录、退出；首个注册账户成为初始管理员。
- 用户数据按 user_id 隔离。
- 管理员查看用户、平台授权状态、账号备注等元数据。
- 用户可保存自己的凭证密文，并在浏览器输入独立加密密码后解密查看。
- Code 在浏览器端使用 Web Crypto API（PBKDF2-SHA-256 + AES-256-GCM）加密；服务端仅存储密文、盐和 nonce。
- 管理员 API 不返回凭证明文或密文。
- 本地运行与 Docker 部署配置。

## 安全边界和重要限制
1. 浏览器端加密主要降低数据库泄露风险；网站运营者仍控制网页代码，恶意篡改前端脚本可能窃取用户输入。
2. 忘记凭证加密密码将无法恢复 Code。
3. 当前没有 QQ 农场或微信农场服务方认可的授权 API/SDK，故不生成假二维码、不声称已完成扫码授权。用户只能在已通过可信、合法授权流程取得 Code 后手动保存。
4. 不要把 Code、Cookie、Ticket、Token 写入日志、工单或公开聊天。
5. 初始管理员是首个注册账户。公开部署前应关闭公开注册或增加邀请机制；当前示例注册接口开放，仅供测试。
6. 这是安全架构示例，未经第三方安全审计，不应直接作为公开生产服务。

## 本地运行
Python 3.10+
```bash
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# Linux/macOS/Termux: source .venv/bin/activate
pip install -r requirements.txt
python app.py
```
访问 http://127.0.0.1:5000

## Docker 部署
```bash
cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(48))"
# 把输出填入 .env 的 FLASK_SECRET_KEY
docker compose up -d --build
```
在 Nginx/Caddy 后配置 HTTPS，反向代理到 127.0.0.1:8000。正式环境设置 COOKIE_SECURE=1、TRUST_PROXY=1。不要直接将应用端口暴露公网。

## API
- POST /api/register
- POST /api/login
- POST /api/logout
- GET /api/me
- GET /api/credentials
- PUT /api/credentials/qq
- PUT /api/credentials/wechat
- GET /api/admin/users
- GET /api/admin/status
- GET /api/auth-config/qq
- GET /api/auth-config/wechat

## GitHub Pages
本项目依赖 Flask + SQLite，GitHub Pages 只能托管静态文件，不能运行 app.py、用户登录接口或数据库。上传到 GitHub 不等于网站已上线；需要另行部署后端。

## 下一步真实授权
需要取得农场服务方认可的授权 API/SDK 和回调规则，再分别实现 QQ、微信授权适配器。不要把普通 OAuth code 当作农场 Code，也不要通过截取第三方登录会话代替授权。
