/* 亚裔挺身学院请愿签名后台，一个 Cloudflare Worker 加一个 D1 数据库。2026-12-30。
   存什么：名字、住的地方、地区、市议员选区、团体名、日期。邮箱只存一个还原不出来的编号，用来去掉重复；
   本人勾了“有进展告诉我”，才存邮箱原文。不存 IP。
   公开什么：只有人数。名单只有 /admin 里看得到，要用 ADMIN_KEY 登录。
   没填 ADMIN_KEY 也能收签名，只是名单打不开。表第一次用时自动建好。 */
const ORIGINS = ['https://asiansstandup.org', 'https://www.asiansstandup.org', 'https://tangerinesmile.github.io'];
const AREAS = ['nyc', 'ny', 'ca', 'us', 'intl'];
const MINUTE = 6, PERDAY = 120;   // 同一个网络每分钟、每天最多签几次。活动现场会共用一个网络，所以每天的数放宽。
const TABLES = [
  "CREATE TABLE IF NOT EXISTS signs (id INTEGER PRIMARY KEY, mh TEXT NOT NULL UNIQUE, name TEXT NOT NULL, place TEXT NOT NULL, area TEXT NOT NULL, cd INTEGER, org TEXT NOT NULL DEFAULT '', mail TEXT NOT NULL DEFAULT '', lang TEXT NOT NULL DEFAULT 'zh', at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS counts (k TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS rl (k TEXT NOT NULL, m INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (k, m))"
];
class Bad extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }
const SAFE = {'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'};
const cors = o => o ? {'Access-Control-Allow-Origin': o, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400'} : {};
const json = (x, status = 200, o = '') => new Response(JSON.stringify(x), {status, headers: {...cors(o), ...SAFE, 'content-type': 'application/json; charset=utf-8'}});
const now = () => new Date().toISOString().slice(0, 19) + 'Z';
const txt = (d, k, n) => String(d[k] ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const mac = async (key, s) => hex(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', new TextEncoder().encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']), new TextEncoder().encode(s)));

let ready, salt;
async function open(env) {
  if (!env.DB) throw new Bad('not_configured', 503);
  await (ready ||= env.DB.batch(TABLES.map(s => env.DB.prepare(s))).catch(e => { ready = null; throw e; }));
  if (!salt) {
    await env.DB.prepare("INSERT INTO meta VALUES('salt',?) ON CONFLICT(k) DO NOTHING").bind(hex(crypto.getRandomValues(new Uint8Array(32)))).run();
    salt = (await env.DB.prepare("SELECT v FROM meta WHERE k='salt'").first()).v;
  }
}
/* 限流：只放“加盐的代号 + 第几分钟或第几天”，每天换盐，过期就删，还原不出 IP */
async function limit(req, env, what, perMin, perDay) {
  const ip = req.headers.get('CF-Connecting-IP') || 'none', min = Math.floor(Date.now() / 60000), day = Math.floor(min / 1440), k = (await mac(salt, [what, ip, day].join('|'))).slice(0, 24);
  const hit = async (key, m) => (await env.DB.prepare('INSERT INTO rl VALUES(?,?,1) ON CONFLICT(k,m) DO UPDATE SET n=n+1 RETURNING n').bind(key, m).first()).n;
  if (await hit(k, min) > perMin) throw new Bad('rate', 429);
  if (perDay && await hit('d' + k, day) > perDay) throw new Bad('rate_day', 429);
  if (Math.random() < .05) await env.DB.prepare("DELETE FROM rl WHERE (k LIKE 'd%' AND m<?) OR (k NOT LIKE 'd%' AND m<?)").bind(day, min - 10).run();
}
async function body(req, max) {
  if (!/json/i.test(req.headers.get('content-type') || '')) throw new Bad('json');
  const raw = await req.text(); if (raw.length > max) throw new Bad('long', 413);
  let d; try { d = JSON.parse(raw); } catch { throw new Bad('json'); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Bad('json'); return d;
}
const norm = m => { let [u, h] = m.toLowerCase().split('@'); u = u.replace(/\+.*$/, ''); if (/^(gmail|googlemail)\.com$/.test(h)) { u = u.replace(/\./g, ''); h = 'gmail.com'; } return u + '@' + h; };
const mh = m => mac(salt, 'mail|' + norm(m)), MAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i, LINK = /https?:|www\.|\.(com|net|ru|xyz)\b/i;

async function count(env) {
  const c = Object.fromEntries((await env.DB.prepare("SELECT k,n FROM counts WHERE k NOT LIKE 'day:%'").all()).results.map(x => [x.k, x.n]));
  return {total: (c.all || 0) + (c.paper || 0), online: c.all || 0, paper: c.paper || 0, orgs: c.org || 0, by: Object.fromEntries(AREAS.map(a => [a, c['a:' + a] || 0]))};
}
const bump = (env, k, n) => env.DB.prepare('INSERT INTO counts VALUES(?,?) ON CONFLICT(k) DO UPDATE SET n=MAX(0,n+excluded.n)').bind(k, n);
async function sign(d, env) {
  const name = txt(d, 'name', 60), place = txt(d, 'place', 80), org = txt(d, 'org', 100), mail = txt(d, 'email', 120), cd = Number(d.cd);
  if (name.length < 2 || !/\p{L}/u.test(name) || LINK.test(name)) throw new Bad('name');
  if (place.length < 2 || !/\p{L}/u.test(place) || LINK.test(place)) throw new Bad('place');
  if (LINK.test(org)) throw new Bad('org');
  if (!AREAS.includes(d.area)) throw new Bad('area');
  if (!MAIL.test(mail)) throw new Bad('email');
  if (d.agree !== true) throw new Bad('agree');
  const at = now(), r = await env.DB.prepare('INSERT INTO signs(mh,name,place,area,cd,org,mail,lang,at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(mh) DO NOTHING RETURNING id')
    .bind(await mh(mail), name, place, d.area, d.area === 'nyc' && Number.isInteger(cd) && cd > 0 && cd < 52 ? cd : null, org, d.news === true ? mail : '', d.lang === 'en' ? 'en' : 'zh', at).first();
  if (r) await env.DB.batch([bump(env, 'all', 1), bump(env, 'a:' + d.area, 1), bump(env, 'day:' + at.slice(0, 10), 1), ...(org ? [bump(env, 'org', 1)] : [])]);
  return {ok: true, ...await count(env)};   // 签过的邮箱也回同样的话，免得别人拿邮箱来试谁签过
}
async function drop(env, where, v) {
  const r = await env.DB.prepare(`DELETE FROM signs WHERE ${where}=? RETURNING area,org,at`).bind(v).first(); if (!r) return {ok: false};
  await env.DB.batch([bump(env, 'all', -1), bump(env, 'a:' + r.area, -1), bump(env, 'day:' + r.at.slice(0, 10), -1), ...(r.org ? [bump(env, 'org', -1)] : [])]); return {ok: true};
}

/* 签名册：同一个网址加 /admin。密码只放在请求头里，不进网址 */
const cell = s => { s = String(s ?? ''); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
async function admin(req, env, path) {
  if (typeof env.ADMIN_KEY !== 'string' || env.ADMIN_KEY.length < 20) throw new Bad('no_admin_key', 503);
  await limit(req, env, 'admin', 30);
  const a = await sha('k' + (req.headers.get('x-admin') || '')), b = await sha('k' + env.ADMIN_KEY); let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  if (x) throw new Bad('login', 401);
  if (path === '/admin/list') return json({...await count(env), days: (await env.DB.prepare("SELECT substr(k,5) day,n FROM counts WHERE k LIKE 'day:%' ORDER BY k DESC LIMIT 60").all()).results, rows: (await env.DB.prepare('SELECT id,name,place,area,cd,org,mail,lang,at FROM signs ORDER BY id DESC LIMIT 300').all()).results});
  const m = path.match(/^\/admin\/(council|news)\.csv$/);
  if (m) {
    const news = m[1] === 'news', cols = news ? ['name', 'mail', 'lang', 'at'] : ['name', 'place', 'area', 'cd', 'org', 'at'], out = ['\ufeff' + cols.join(',')]; let last = 0;
    for (let i = 0; i < 40; i++) { const r = (await env.DB.prepare(`SELECT id,${cols.join(',')} FROM signs WHERE id>?${news ? " AND mail<>''" : ''} ORDER BY id LIMIT 5000`).bind(last).all()).results; if (!r.length) break; last = r[r.length - 1].id; for (const x of r) out.push(cols.map(c => cell(x[c])).join(',')); }
    return new Response(out.join('\r\n'), {headers: {...SAFE, 'content-type': 'text/csv; charset=utf-8'}});
  }
  if (req.method === 'POST') {
    const d = await body(req, 2000);
    if (path === '/admin/drop') return json(d.email ? await drop(env, 'mh', await mh(String(d.email).trim())) : await drop(env, 'id', Number(d.id) || 0));
    if (path === '/admin/paper') { const n = Number(d.n); if (!Number.isInteger(n) || n < 0 || n > 1e6) throw new Bad('value'); await env.DB.prepare("INSERT INTO counts VALUES('paper',?) ON CONFLICT(k) DO UPDATE SET n=excluded.n").bind(n).run(); return json(await count(env)); }
  }
  throw new Bad('not_found', 404);
}
const PAGE = `<!DOCTYPE html><html lang="zh-Hans"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>签名册</title><style>body{margin:0;background:#16382c;color:#f1e9d6;font:16px/1.7 "PingFang SC","Noto Sans SC",sans-serif}main{max-width:900px;margin:auto;padding:24px 16px}h1{font-family:"Songti SC",serif}.b{background:#f4ecd8;color:#2a2520;padding:16px;border-radius:4px;margin:12px 0;overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:8px 10px;border-bottom:1px solid #d6caa9;text-align:left;vertical-align:top}button{min-height:42px;padding:0 16px;border:0;border-radius:4px;background:#d4ac5a;font:inherit;font-weight:700;margin:4px 6px 4px 0}button.x{background:#8e2f37;color:#f4ecd8;min-height:34px;padding:0 10px}input{min-height:42px;padding:0 12px;font:inherit;width:min(100%,320px);box-sizing:border-box}b.n{font-size:44px;line-height:1.1;display:block}</style><main><h1>签名册</h1><form id="l"><input type="password" id="k" autocomplete="current-password" placeholder="密码" aria-label="密码"> <button>打开</button></form><p id="m" role="status"></p><div id="q" hidden><div class="b"><b class="n" id="t"></b><p id="by"></p><p id="dy"></p></div><p><button id="c1">下载名单（交给市议会，不含邮箱）</button><button id="c2">下载要收进展的人（含邮箱）</button></p><form id="pf"><input id="pn" inputmode="numeric" placeholder="纸质表核对过的总人数" aria-label="纸质表总人数"> <button>更新纸质人数</button></form><form id="df"><input id="de" type="email" placeholder="要撤回的邮箱" aria-label="要撤回的邮箱"> <button>按邮箱删掉</button></form><div class="b"><table><thead><tr><th>日期</th><th>名字</th><th>住哪里</th><th>团体</th><th></th></tr></thead><tbody id="r"></tbody></table></div></div></main><script>
const $=i=>document.getElementById(i);let K="";const A={nyc:"纽约市",ny:"纽约州其他地方",ca:"加州",us:"别的州",intl:"美国以外"};
const call=async(p,b)=>{const r=await fetch(p,{method:b?"POST":"GET",headers:{"x-admin":K,"content-type":"application/json"},body:b?JSON.stringify(b):undefined});if(!r.ok)throw Error((await r.json().catch(()=>({}))).error||r.status);return r};
const td=x=>{const e=document.createElement("td");e.textContent=x==null?"":x;return e};
async function load(){const d=await(await call("/admin/list")).json();$("l").hidden=true;$("q").hidden=false;$("t").textContent=d.total+" 人";$("by").textContent="网上 "+d.online+"，纸质 "+d.paper+"，团体 "+d.orgs+"。"+Object.entries(d.by).map(([k,n])=>A[k]+" "+n).join("，");$("dy").textContent="每天："+d.days.map(x=>x.day.slice(5)+" "+x.n).join("，");$("r").replaceChildren(...d.rows.map(x=>{const t=document.createElement("tr");t.append(td(x.at.slice(0,10)),td(x.name),td(x.place+"（"+A[x.area]+(x.cd?"，第 "+x.cd+" 选区":"")+"）"),td(x.org));const c=td(""),b=document.createElement("button");b.className="x";b.textContent="删掉";b.onclick=async()=>{if(confirm("删掉以后找不回来，确定吗？")){await call("/admin/drop",{id:x.id});load()}};c.append(b);t.append(c);return t}))}
const save=async(p,n)=>{const u=URL.createObjectURL(await(await call(p)).blob()),a=document.createElement("a");a.href=u;a.download=n;a.click();setTimeout(()=>URL.revokeObjectURL(u),4000)};
const run=f=>async e=>{e.preventDefault();$("m").textContent="";try{await f()}catch(x){$("m").textContent={login:"密码不对。",no_admin_key:"还没设密码。去 Cloudflare 这个 Worker 的 Settings 里加一个 Secret，名字 ADMIN_KEY，至少 20 个字符。",rate:"太快了，等一分钟再试。"}[x.message]||"没成功："+x.message}};
$("l").onsubmit=run(async()=>{K=$("k").value;await load()});$("c1").onclick=run(()=>save("/admin/council.csv","petition-signatures.csv"));$("c2").onclick=run(()=>save("/admin/news.csv","petition-updates.csv"));
$("pf").onsubmit=run(async()=>{await call("/admin/paper",{n:Number($("pn").value)});await load()});$("df").onsubmit=run(async()=>{const r=await(await call("/admin/drop",{email:$("de").value})).json();await load();$("m").textContent=r.ok?"删掉了。":"没找到这个邮箱。"});
</script></html>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/', from = req.headers.get('Origin') || '', o = ORIGINS.includes(from) ? from : '';
    try {
      if (path === '/admin' && req.method === 'GET') return new Response(PAGE, {headers: {...SAFE, 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
      if (path.startsWith('/admin/')) { if (from && from !== url.origin) throw new Bad('origin_not_allowed', 403); await open(env); return await admin(req, env, path); }
      if (path === '/') return new Response('Asians Stand Up petition service. https://asiansstandup.org/petition/', {headers: {...SAFE, 'content-type': 'text/plain; charset=utf-8'}});
      if (!o) throw new Bad('origin_not_allowed', 403);
      if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors(o)});
      await open(env);
      if (path === '/count' && req.method === 'GET') return json(await count(env), 200, o);
      if (path === '/sign' && req.method === 'POST') {
        const d = await body(req, 4000);
        if (d.website) return json({ok: true, ...await count(env)}, 201, o);   // 只有机器人才会填的空格
        await limit(req, env, 'sign', MINUTE, PERDAY);
        return json(await sign(d, env), 201, o);
      }
      throw new Bad('not_found', 404);
    } catch (e) { if (!(e instanceof Bad)) console.error(e?.message); return json({error: e instanceof Bad ? e.code : 'server'}, e instanceof Bad ? e.status : 500, o); }
  }
};
