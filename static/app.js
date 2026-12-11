let platform="qq", currentUser=null;
const $=id=>document.getElementById(id);
async function api(url,opts={}) {
  const r=await fetch(url,{...opts,headers:{"Content-Type":"application/json",...(opts.headers||{})}});
  const d=await r.json(); if(!r.ok) throw new Error(d.message||"请求失败"); return d;
}
function msg(id,text){$(id).hidden=false;$(id).textContent=text;}
async function refresh(){
  const me=await api("/api/me");
  if(!me.logged_in){$("auth").hidden=false;$("dashboard").hidden=true;return;}
  currentUser=me.user;$("auth").hidden=true;$("dashboard").hidden=false;
  $("welcome").textContent=`已登录：${me.user.username}（${me.user.role==="admin"?"管理员":"普通用户"}）`;
  $("admin").hidden=me.user.role!=="admin";
  await loadPlatform();
  if(me.user.role==="admin") await loadAdmin();
}
async function loadPlatform(){
  const isQQ=platform==="qq";
  $("platform-title").textContent=isQQ?"QQ 农场":"微信农场";
  $("qr-heading").textContent=isQQ?"QQ 农场扫码入口":"微信农场扫码入口";
  $("qr-description").textContent="当前尚未连接真实扫码服务，因此不会显示虚假二维码。";
  $("qr-state").textContent="接口未连接";
  $("provider-doc").href=isQQ?"https://github.com/lkeme/QRLib":"https://github.com/CGuys/qq_farm_bot";
  $("provider-api").href=isQQ?"https://github.com/lkeme/QRLib/blob/main/API.md":"https://github.com/CGuys/qq_farm_bot";
  $("provider-doc").textContent=isQQ?"查看 QQ 接口项目":"查看微信接口项目";
  $("provider-api").textContent=isQQ?"查看 QQ 接口文档":"查看微信项目说明";
  try {
    const d=await api(`/api/auth-config/${platform}`);
    $("auth-status").textContent=d.message;
  } catch(e) {
    $("auth-status").textContent="授权配置暂不可用："+e.message;
  }
}
async function loadAdmin(){
  const d=await api("/api/admin/status");
  $("admin-data").textContent=d.items.length?d.items.map(x=>`${x.username} · ${x.platform} · ${x.status} · ${x.account_label||"无备注"}`).join("\\n"):"暂无授权记录";
}
$("login").onclick=async()=>{try{await api("/api/login",{method:"POST",body:JSON.stringify({username:$("username").value,password:$("password").value})});await refresh();}catch(e){msg("auth-msg",e.message);}};
$("register").onclick=async()=>{try{await api("/api/register",{method:"POST",body:JSON.stringify({username:$("username").value,password:$("password").value})});await refresh();}catch(e){msg("auth-msg",e.message);}};
$("logout").onclick=async()=>{await api("/api/logout",{method:"POST"});await refresh();};
document.querySelectorAll(".tab").forEach(b=>b.onclick=async()=>{platform=b.dataset.platform;document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));await loadPlatform();});
refresh().catch(()=>{});
