const KEYS = ["n", "d", "dt", "c", "s", "e", "x", "z", "r"];
const clean = (b) => { const o = {}; for (const k of KEYS) if (k in b) o[k] = b[k]; return o; };
const enc = (s) => new TextEncoder().encode(s);
const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc(s)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32);
const TXT = { ms: "Pasangan tambah: ", en: "Partner added: " };

// Next time (ms, UTC) a task should notify; z = creator's getTimezoneOffset()
export function nextTs(t, now) {
  const [hh, mm] = String(t.s || "08:00").split(":").map(Number), z = t.z || 0, last = t.f || 0, lead = (t.r || 0) * 60000;
  if (t.dt) {
    const [y, m, d] = t.dt.split("-").map(Number);
    const ts = Date.UTC(y, m - 1, d, hh, mm) + z * 60000 - lead;
    return ts > last && ts > now - 300000 ? ts : null;
  }
  const base = now - z * 60000;
  for (let i = 0; i < 9; i++) {
    const L = new Date(base + i * 864e5);
    if (L.getUTCDay() !== t.d) continue;
    const ts = Date.UTC(L.getUTCFullYear(), L.getUTCMonth(), L.getUTCDate(), hh, mm) + z * 60000 - lead;
    if (ts > last && ts > now - 300000) return ts;
  }
  return null;
}

let keyCache;
async function vapid(env) {
  if (!keyCache) {
    const k = await (await env.KEYS.get(env.KEYS.idFromName("k")).fetch("https://k/")).json();
    keyCache = { pub: k.pub, key: await crypto.subtle.importKey("jwk", k.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
  }
  return keyCache;
}
async function ping(env, endpoint) {
  const v = await vapid(env);
  const h = b64(enc(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const p = b64(enc(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: "mailto:jadual-harian@users.noreply.github.com" })));
  const sig = b64(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, enc(h + "." + p))));
  return fetch(endpoint, { method: "POST", body: "", headers: { TTL: "3600", Urgency: "high", Authorization: `vapid t=${h}.${p}.${sig}, k=${v.pub}` } });
}

async function sendPing(env, endpoint) {
  let r = null;
  for (let i = 0; i < 3; i++) {
    try { r = await ping(env, endpoint); if (r.status < 500 && r.status !== 429) return r; } catch (e) { r = null; }
    await new Promise((res) => setTimeout(res, 600 * (i + 1)));
  }
  return r;
}

export class Keys {
  constructor(state) { this.s = state.storage; }
  async fetch() {
    let k = await this.s.get("k");
    if (!k) {
      const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      k = { pub: b64(new Uint8Array(await crypto.subtle.exportKey("raw", p.publicKey))), jwk: await crypto.subtle.exportKey("jwk", p.privateKey) };
      await this.s.put("k", k);
    }
    return Response.json(k);
  }
}

export class Inbox {
  constructor(state) { this.s = state.storage; }
  async fetch(req) {
    let q = (await this.s.get("q")) || [];
    if (new URL(req.url).pathname === "/add") {
      q = q.concat(await req.json()).slice(-20);
      await this.s.put("q", q);
      return new Response("ok");
    }
    await this.s.delete("q");
    return Response.json(q);
  }
}

export class Room {
  constructor(state, env) { this.s = state.storage; this.env = env; }
  async schedule() {
    const now = Date.now(); let nx = Infinity;
    for (const [, t] of await this.s.list({ prefix: "t:" })) {
      if (t.x) continue;
      const ts = nextTs(t, now); if (ts && ts < nx) nx = ts;
    }
    if (nx < Infinity) await this.s.setAlarm(nx); else await this.s.deleteAlarm();
  }
  async alarm() {
    const now = Date.now(), fire = [];
    for (const [k, t] of await this.s.list({ prefix: "t:" })) {
      if (t.x) continue;
      const ts = nextTs(t, now);
      if (ts && ts <= now) { fire.push(t); await this.s.put(k, { ...t, f: ts }); }
    }
    if (fire.length) await this.notify(() => fire.map((t) => t.n + (t.s ? " (" + t.s + ")" : "")), null, "rem");
    await this.schedule();
  }
  async log(kind, status) {
    const l = (await this.s.get("lg")) || [];
    l.push({ t: Date.now(), k: kind, s: status });
    await this.s.put("lg", l.slice(-10));
  }
  async notify(texts, except, kind) {
    for (const [k, u] of await this.s.list({ prefix: "u:" })) {
      const id = k.slice(2); if (id === except) continue;
      let status = 0;
      try {
        const items = texts(u.lang || "ms").map((body) => ({ title: "Jadual Harian", body }));
        await this.env.INBOX.get(this.env.INBOX.idFromName(id)).fetch("https://i/add", { method: "POST", body: JSON.stringify(items) });
        const r = await sendPing(this.env, u.endpoint);
        status = r ? r.status : 0;
        if (status === 404 || status === 410) await this.s.delete(k);
      } catch (e) { status = -1; }
      await this.log(kind, status);
    }
  }
  async fetch(req) {
    const u = new URL(req.url), id = u.searchParams.get("id");
    if (u.pathname.startsWith("/api/sub/")) {
      if (req.method !== "POST") return new Response("method", { status: 405 });
      let b; try { b = await req.json(); } catch { return new Response("bad", { status: 400 }); }
      const ep = b && b.sub && b.sub.endpoint;
      if (typeof ep !== "string" || !ep.startsWith("https://") || ep.length > 600) return new Response("bad", { status: 400 });
      const sid = await hex(ep);
      if (!(await this.s.get("u:" + sid)) && (await this.s.list({ prefix: "u:", limit: 21 })).size > 20) return new Response("full", { status: 429 });
      await this.s.put("u:" + sid, { endpoint: ep, lang: b.lang === "en" ? "en" : "ms" });
      return Response.json({ subId: sid });
    }
    if (u.pathname.startsWith("/api/test/")) {
      const sid = req.headers.get("x-sub"), rec = sid && (await this.s.get("u:" + sid));
      if (!rec) return Response.json({ error: "not registered" });
      await this.env.INBOX.get(this.env.INBOX.idFromName(sid)).fetch("https://i/add", { method: "POST", body: JSON.stringify([{ title: "Jadual Harian", body: "Ujian notifikasi OK" }]) });
      const r = await sendPing(this.env, rec.endpoint), status = r ? r.status : 0;
      await this.log("test", status);
      return Response.json({ status, log: ((await this.s.get("lg")) || []).slice(-5) });
    }
    if (req.method === "GET") {
      const m = await this.s.list({ prefix: "t:" });
      return Response.json([...m].map(([k, v]) => ({ id: k.slice(2), ...v })));
    }
    if (!id || !/^[\w-]{1,40}$/.test(id)) return new Response("bad id", { status: 400 });
    const k = "t:" + id;
    if (req.method === "DELETE") { await this.s.delete(k); await this.schedule(); return new Response("ok"); }
    const txt = await req.text();
    if (txt.length > 2000) return new Response("too big", { status: 413 });
    let b; try { b = JSON.parse(txt); } catch { return new Response("bad json", { status: 400 }); }
    if (typeof b !== "object" || !b) return new Response("bad json", { status: 400 });
    if (req.method === "PUT") {
      const old = await this.s.get(k), isNew = !old;
      if (isNew && (await this.s.list({ prefix: "t:", limit: 501 })).size > 500) return new Response("full", { status: 429 });
      const rec = clean(b);
      if (old && old.f && ["s", "dt", "d", "r", "z"].every((f) => (old[f] ?? null) === (rec[f] ?? null))) rec.f = old.f;
      await this.s.put(k, rec);
      await this.schedule();
      if (isNew && typeof b.n === "string") await this.notify((l) => [TXT[l] + b.n.slice(0, 60)], req.headers.get("x-sub"), "add");
    } else if (req.method === "PATCH") {
      const o = await this.s.get(k);
      if (o) { await this.s.put(k, { ...o, ...clean(b) }); await this.schedule(); }
    } else return new Response("method", { status: 405 });
    return new Response("ok");
  }
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url), p = u.pathname;
    const m = p.match(/^\/api\/(r|sub|test)\/(.+)$/);
    if (m) {
      const code = decodeURIComponent(m[2]);
      if (!/^[\w-]{8,64}$/.test(code)) return new Response("bad code", { status: 400 });
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
    }
    if (p === "/api/vapid") return Response.json({ pub: (await vapid(env)).pub });
    if (p === "/api/take" && req.method === "POST") {
      let b; try { b = await req.json(); } catch { return new Response("bad", { status: 400 }); }
      if (!b || typeof b.endpoint !== "string") return new Response("bad", { status: 400 });
      return env.INBOX.get(env.INBOX.idFromName(await hex(b.endpoint))).fetch("https://i/take", { method: "POST" });
    }
    return env.ASSETS.fetch(req);
  },
};
