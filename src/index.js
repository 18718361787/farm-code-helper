const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const now = () => Math.floor(Date.now() / 1000);
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")), c => c.charCodeAt(0));
async function digest(value) { return b64url(await crypto.subtle.digest("SHA-256", enc.encode(value))); }
async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", salt:fromB64url(salt), iterations:310000, hash:"SHA-256" }, material, 256);
  return b64url(bits);
}
function cookieValue(request, name) {
  const raw = request.headers.get("Cookie") || "";
  const item = raw.split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="));
  return item ? decodeURIComponent(item.slice(name.length+1)) : "";
}
function cookie(token, maxAge) {
  return `farm_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function currentUser(request, env) {
  const token = cookieValue(request, "farm_session");
  if (!token) return null;
  const row = await env.DB.prepare("SELECT s.user_id,s.csrf_token,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?").bind(await digest(token), now()).first();
  return row || null;
}
function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}
async function api(request, env) {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  if (!sameOrigin(request)) return json({ok:false,message:"请求来源无效"},403);
  if (method === "POST" && path === "/api/register") {
    const d = await request.json().catch(()=>({}));
    const username = String(d.username||"").trim(), password = String(d.password||"");
    if (username.length < 3 || username.length > 32 || password.length < 12) return json({ok:false,message:"用户名须为3–32位，密码至少12位"},400);
    const exists = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    if (exists.n > 0) return json({ok:false,message:"当前版本暂未开放公开注册，请先配置管理员初始化流程"},403);
    const id = crypto.randomUUID(), salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(password,salt), t = now();
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO users(id,username,password_salt,password_hash,role,created_at) VALUES(?,?,?,?,?,?)").bind(id,username,salt,hash,"admin",t),
        env.DB.prepare("INSERT INTO auth_status(user_id,platform,status,updated_at) VALUES(?,?,?,?)").bind(id,"qq","not_connected",t),
        env.DB.prepare("INSERT INTO auth_status(user_id,platform,status,updated_at) VALUES(?,?,?,?)").bind(id,"wechat","not_connected",t)
      ]);
    } catch { return json({ok:false,message:"注册失败，用户名可能已存在"},409); }
    return await createSession(id, username, "admin", env);
  }
  if (method === "POST" && path === "/api/login") {
    const d = await request.json().catch(()=>({}));
    const user = await env.DB.prepare("SELECT id,username,role,password_salt,password_hash FROM users WHERE username=?").bind(String(d.username||"").trim()).first();
    if (!user || await passwordHash(String(d.password||""),user.password_salt) !== user.password_hash) return json({ok:false,message:"用户名或密码错误"},401);
    return await createSession(user.id,user.username,user.role,env);
  }
  if (method === "POST" && path === "/api/logout") {
    const token = cookieValue(request,"farm_session");
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await digest(token)).run();
    return json({ok:true},{headers:{ "set-cookie":cookie("",0) }});
  }
  const user = await currentUser(request,env);
  if (method === "GET" && path === "/api/me") return user ? json({logged_in:true,user:{id:user.user_id,username:user.username,role:user.role},csrf_token:user.csrf_token}) : json({logged_in:false});
  if (!user) return json({ok:false,message:"请先登录"},401);
  if (["POST","PUT","DELETE"].includes(method) && request.headers.get("X-CSRF-Token") !== user.csrf_token) return json({ok:false,message:"安全验证失败，请刷新页面重新登录"},403);
  if (method === "GET" && path === "/api/credentials") {
    const {results=[]} = await env.DB.prepare("SELECT platform,label,created_at,updated_at FROM credentials WHERE user_id=?").bind(user.user_id).all();
    return json({items:results});
  }
  const save = path.match(/^\/api\/credentials\/(qq|wechat)$/);
  if (method === "PUT" && save) {
    const d = await request.json().catch(()=>({}));
    const ciphertext=String(d.ciphertext||""), salt=String(d.salt||""), nonce=String(d.nonce||""), label=String(d.label||"").slice(0,80);
    if (!ciphertext || !salt || !nonce || ciphertext.length>12000 || salt.length>128 || nonce.length>128) return json({ok:false,message:"加密数据无效"},400);
    const t=now(), platform=save[1];
    await env.DB.prepare("INSERT INTO credentials(user_id,platform,label,ciphertext,salt,nonce,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user_id,platform) DO UPDATE SET label=excluded.label,ciphertext=excluded.ciphertext,salt=excluded.salt,nonce=excluded.nonce,updated_at=excluded.updated_at").bind(user.user_id,platform,label,ciphertext,salt,nonce,t,t).run();
    await env.DB.prepare("UPDATE auth_status SET status='credential_saved',account_label=?,updated_at=? WHERE user_id=? AND platform=?").bind(label,t,user.user_id,platform).run();
    return json({ok:true,message:"加密凭证已保存"});
  }
  const raw = path.match(/^\/api\/credentials\/raw\/(qq|wechat)$/);
  if (method === "GET" && raw) {
    const row=await env.DB.prepare("SELECT ciphertext,salt,nonce FROM credentials WHERE user_id=? AND platform=?").bind(user.user_id,raw[1]).first();
    return row ? json(row) : json({ok:false,message:"没有保存凭证"},404);
  }
  const config=path.match(/^\/api\/auth-config\/(qq|wechat)$/);
  if (method === "GET" && config) return json({ok:true,configured:false,message:"真实农场扫码接口尚未取得服务方认可的 API/SDK，暂不提供扫码。"});
  if (method === "GET" && path === "/api/admin/status") {
    if (user.role!=="admin") return json({ok:false,message:"需要管理员权限"},403);
    const {results=[]}=await env.DB.prepare("SELECT u.username,s.platform,s.status,s.account_label,s.updated_at FROM auth_status s JOIN users u ON u.id=s.user_id ORDER BY s.updated_at DESC").all();
    return json({items:results});
  }
  return json({ok:false,message:"接口不存在"},404);
}
async function createSession(id,username,role,env) {
  const token=b64url(crypto.getRandomValues(new Uint8Array(32))), csrf=b64url(crypto.getRandomValues(new Uint8Array(24))), t=now();
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,created_at) VALUES(?,?,?,?,?)").bind(await digest(token),id,csrf,t+28800,t).run();
  return json({ok:true,user:{username,role},csrf_token:csrf},200,{"set-cookie":cookie(token,28800)});
}
export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    let response;
    if (url.pathname.startsWith("/api/")) response=await api(request,env);
    else {
      const assetUrl=new URL(request.url);
      if (assetUrl.pathname==="/") assetUrl.pathname="/index.html";
      response=await env.ASSETS.fetch(new Request(assetUrl,request));
    }
    const h=new Headers(response.headers);
    h.set("X-Content-Type-Options","nosniff"); h.set("X-Frame-Options","DENY"); h.set("Referrer-Policy","same-origin");
    h.set("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    return new Response(response.body,{status:response.status,headers:h});
  }
};
