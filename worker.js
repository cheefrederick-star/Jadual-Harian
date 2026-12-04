const KEYS = ["n", "d", "dt", "c", "s", "e", "x"];
const clean = (b) => { const o = {}; for (const k of KEYS) if (k in b) o[k] = b[k]; return o; };

export class Room {
  constructor(state) { this.s = state.storage; }
  async fetch(req) {
    const id = new URL(req.url).searchParams.get("id");
    if (req.method === "GET") {
      const m = await this.s.list({ prefix: "t:" });
      return Response.json([...m].map(([k, v]) => ({ id: k.slice(2), ...v })));
    }
    if (!id || !/^[\w-]{1,40}$/.test(id)) return new Response("bad id", { status: 400 });
    const k = "t:" + id;
    if (req.method === "DELETE") { await this.s.delete(k); return new Response("ok"); }
    const txt = await req.text();
    if (txt.length > 2000) return new Response("too big", { status: 413 });
    let b; try { b = JSON.parse(txt); } catch { return new Response("bad json", { status: 400 }); }
    if (typeof b !== "object" || !b) return new Response("bad json", { status: 400 });
    if (req.method === "PUT") {
      if (!(await this.s.get(k)) && (await this.s.list({ prefix: "t:", limit: 501 })).size > 500)
        return new Response("full", { status: 429 });
      await this.s.put(k, clean(b));
    } else if (req.method === "PATCH") {
      const o = await this.s.get(k);
      if (o) await this.s.put(k, { ...o, ...clean(b) });
    } else return new Response("method", { status: 405 });
    return new Response("ok");
  }
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname.startsWith("/api/r/")) {
      const code = decodeURIComponent(u.pathname.slice(7));
      if (!/^[\w-]{8,64}$/.test(code)) return new Response("bad code", { status: 400 });
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};
