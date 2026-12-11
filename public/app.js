let platform="qq", currentUser=null, csrfToken="";
const $=id=>document.getElementById(id);
async function api(url,opts={}) {
  const r=await fetch(url,{...opts,headers:{"Content-Type":"application/json",...(csrfToken?{"X-CSRF-Token":csrfToken}:{}),...(opts.headers||{})}});
  const d=await r.json(); if(!r.ok) throw new Error(d.message||"请求失败"); return d;
}
function msg(id,text){$(id).hidden=false;$(id).textContent=text;}
async function deriveKey(password,saltBytes){
  const enc=new TextEncoder();
  const material=await crypto.subtle.importKey("raw",enc.encode(password),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",salt:saltBytes,iterations:310000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
function b64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes)));}
function unb64(s){return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
async function encryptCode(code,password){
  const salt=crypto.getRandomValues(new Uint8Array(16)), nonce=crypto.getRandomValues(new Uint8Array(12));
  const key=await deriveKey(password,salt);
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},key,new TextEncoder().encode(code));
  return {ciphertext:b64(cipher),salt:b64(salt),nonce:b64(nonce)};
}
async function decryptCode(item,password){
  const key=await deriveKey(password,unb64(item.salt));
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(item.nonce)},key,unb64(item.ciphertext));
  return new TextDecoder().decode(plain);
}
async function refresh(){
  const me=await api("/api/me");
  if(!me.logged_in){$("auth").hidden=false;$("dashboard").hidden=true;return;}
  currentUser=me.user;csrfToken=me.csrf_token||"";$("auth").hidden=true;$("dashboard").hidden=false;
  $("welcome").textContent=`已登录：${me.user.username}（${me.user.role==="admin"?"管理员":"普通用户"}）`;
  $("admin").hidden=me.user.role!=="admin";
  await loadPlatform();await loadCredentials();
  if(me.user.role==="admin") await loadAdmin();
}
async function loadPlatform(){
  $("platform-title").textContent=platform==="qq"?"QQ 农场":"微信农场";
  const d=await api(`/api/auth-config/${platform}`);
  $("auth-status").textContent=d.message;
}
async function loadCredentials(){
  const d=await api("/api/credentials");
  $("credentials").innerHTML="";
  if(!d.items.length){$("credentials").textContent="尚未保存凭证";return;}
  d.items.forEach(item=>{
    const div=document.createElement("div");div.className="credential";
    const name=document.createElement("strong");name.textContent=item.platform==="qq"?"QQ 农场":"微信农场";
    const meta=document.createElement("span");meta.textContent=`${item.label||"未填写备注"} · 已加密保存`;
    const btn=document.createElement("button");btn.className="small";btn.textContent="解密查看";
    btn.onclick=async()=>{
      const pw=prompt("输入保存时设置的凭证加密密码：");if(!pw)return;
      try{
        const raw=await fetch("/api/credentials/raw/"+item.platform);
        if(!raw.ok)throw new Error("无法读取密文");
        const payload=await raw.json();const code=await decryptCode(payload,pw);
        prompt("你的 Code（请勿分享给他人）：",code);
      }catch(e){alert("解密失败：密码错误或数据损坏。");}
    };
    div.append(name,meta,btn);$("credentials").append(div);
  });
}
async function loadAdmin(){
  const d=await api("/api/admin/status");
  $("admin-data").textContent=d.items.length?d.items.map(x=>`${x.username} · ${x.platform} · ${x.status} · ${x.account_label||"无备注"}`).join("\n"):"暂无授权记录";
}
$("login").onclick=async()=>{try{await api("/api/login",{method:"POST",body:JSON.stringify({username:$("username").value,password:$("password").value})});csrfToken="";await refresh();}catch(e){msg("auth-msg",e.message);}};
$("register").onclick=async()=>{try{await api("/api/register",{method:"POST",body:JSON.stringify({username:$("username").value,password:$("password").value})});await refresh();}catch(e){msg("auth-msg",e.message);}};
$("logout").onclick=async()=>{await api("/api/logout",{method:"POST"});await refresh();};
document.querySelectorAll(".tab").forEach(b=>b.onclick=async()=>{platform=b.dataset.platform;document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));await loadPlatform();});
$("save").onclick=async()=>{
  const code=$("code").value.trim(),pw=$("vault-password").value;
  if(!code){msg("save-msg","请先输入 Code");return;}
  if(pw.length<12){msg("save-msg","加密密码至少 12 位");return;}
  try{
    const encrypted=await encryptCode(code,pw);
    await api(`/api/credentials/${platform}`,{method:"PUT",body:JSON.stringify({...encrypted,label:$("label").value})});
    $("code").value="";$("vault-password").value="";
    msg("save-msg","已在浏览器加密并保存。服务器只持有密文。");
    await loadCredentials();if(currentUser.role==="admin")await loadAdmin();
  }catch(e){msg("save-msg",e.message);}
};
refresh().catch(()=>{});
