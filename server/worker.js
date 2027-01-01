// سيرفر قرية أبو خالد: غرفة وحدة توصل حركة كل لاعب للباقين بسرعة
import { DurableObject } from 'cloudflare:workers';

const PRE = 'akvillage/v1/';
const IDLE_MS = 30 * 86400000;      // شهر
const HOMES = 32, BASE = (i) => (i >= 20 ? ((i - 20) % 3 === 2 ? 80000 : 50000) : i % 3 !== 1 ? 5000 : 3000);   // 20 بيت + 12 فيلا في حي القصور (50 ألف، واللي على النافورة 80 ألف)
//          // نفس أسعار اللعبة: دورين 5000، دور واحد 3000
const OK_ORIGIN = (o) => !o || o === 'https://bukhalid-salalah.github.io' || /^http:\/\/localhost(:\d+)?$/.test(o);

export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.ret = null; this.saved = 0; this.rate = new WeakMap(); this.own = null; }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/where') {            // وين السيرفر شغال؟
      let colo = '?'; try { const t = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text(); colo = (t.match(/colo=(\w+)/) || [])[1] || '?'; } catch (e) {}
      return new Response(JSON.stringify({ room: colo, players: this.ctx.getWebSockets().length }), { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
    }
    if (url.pathname === '/export-own') { await this.loadOwn(); return new Response(JSON.stringify(this.own)); }      // داخلي: ما يوصله أحد من برا
    if (req.headers.get('x-main') === '1' && !this.own && !(await this.ctx.storage.get('mig'))) {
      try { const old = await (await this.env.ROOM.get(this.env.ROOM.idFromName('village-11')).fetch('https://x/export-own')).json(); if (old && Array.isArray(old.h)) { await this.ctx.storage.put('own', { h: old.h, cr: old.cr || {} }); await this.ctx.storage.put('mig', 1); } } catch (e) {}
    }
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('ws only', { status: 426 });
    const id = url.searchParams.get('id') || '';
    if (!/^[a-z0-9]{4,12}$/.test(id)) return new Response('bad id', { status: 400 });
    if (this.ctx.getWebSockets().length >= 80) return new Response('full', { status: 503 });
    const pair = new WebSocketPair(), ws = pair[1];
    this.ctx.acceptWebSocket(ws); ws.serializeAttachment({ id });
    if (!this.ret) this.ret = (await this.ctx.storage.get('ret')) || {};
    const old = Date.now() - 1800000;
    for (const k in this.ret) { if (this.ret[k][1] < old) { delete this.ret[k]; continue; } try { ws.send(JSON.stringify(['x', k, this.ret[k][0]])); } catch (e) {} }
    await this.loadOwn(); try { ws.send(this.ownList('')); } catch (e) {}
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // ===== البيوت: 20 بيت، كل واحد له صاحب (اسم + مفتاح سري) وسعر بيع =====
  async loadOwn() { if (!this.own) { this.own = (await this.ctx.storage.get('own')) || { h: [], cr: {} }; for (let i = 0; i < HOMES; i++) if (!this.own.h[i]) this.own.h[i] = null; this.own.h.length = HOMES; const now = Date.now(); for (const x of this.own.h) if (x && !x.t) x.t = now; } }
  // صاحب البيت لو ما دخل اللعبة شهر كامل، بيته يرجع للقرية
  ownSweep(now) { let ch = false; for (let i = 0; i < HOMES; i++) { const x = this.own.h[i]; if (x && now - (x.t || now) > IDLE_MS) { this.own.h[i] = null; ch = true; } } return ch; }
  ownList(key) { return JSON.stringify(['o', 'l', this.own.h.map(x => x ? [x.n, x.p, key && x.k === key ? 1 : 0, x.c ? (key && x.k === key ? x.c : 1) : 0] : 0)]); }
  ownCast() { for (const s of this.ctx.getWebSockets()) { try { s.send(this.ownList((s.deserializeAttachment() || {}).k || '')); } catch (e) {} } }
  async ownPay(key) { const amt = this.own.cr[key]; if (!(amt > 0)) return; let sent = false; for (const s of this.ctx.getWebSockets()) { if (((s.deserializeAttachment() || {}).k) !== key) continue; try { s.send(JSON.stringify(['o', 'cr', amt])); sent = true; } catch (e) {} break; } if (sent) delete this.own.cr[key]; }
  async house(ws, m, r, now) {
    await this.loadOwn(); const att = ws.deserializeAttachment() || {}, op = m[1], name = (s) => String(s || '').replace(/[\u0000-\u001f<>&"'`\\\/]/g, '').trim().slice(0, 14) || 'لاعب';
    if (op === 'hi') { if (typeof m[2] !== 'string' || !/^[a-z0-9]{20,40}$/.test(m[2])) return; att.k = m[2]; ws.serializeAttachment(att); const nm = name(m[3]); let ch = false, seen = false; for (const x of this.own.h) if (x && x.k === att.k) { if (now - (x.t || 0) > 43200000) { x.t = now; seen = true; } if (x.n !== nm) { x.n = nm; ch = true; } } if (this.ownSweep(now)) ch = true;
      const had = this.own.cr[att.k] > 0; await this.ownPay(att.k); if (ch) this.ownCast(); else try { ws.send(this.ownList(att.k)); } catch (e) {} if (ch || had || seen) await this.ctx.storage.put('own', this.own); return; }
    if (!att.k || now - (r.o || 0) < 800) return; r.o = now; const i = m[2], h = this.own.h; if (!Number.isInteger(i) || i < 0 || i >= HOMES) return;
    const reply = (ok, amt, why) => { try { ws.send(JSON.stringify(['o', 'r', op, i, ok ? 1 : 0, amt || 0, why || ''])); } catch (e) {} }, cur = h[i], mine = h.filter(x => x && x.k === att.k).length;
    if (op === 'buy') { const price = cur ? cur.p : BASE(i); if ((cur && (cur.k === att.k || !(cur.p > 0))) || m[3] !== price) return reply(false, 0, 'no'); if (mine >= 3) return reply(false, 0, 'max');
      if (cur) this.own.cr[cur.k] = (this.own.cr[cur.k] || 0) + price; const code = cur && cur.c ? cur.c : String(1000 + Math.floor(Math.random() * 9000));          // الرمز يبقى مع البيت: الجديد له رمز خاص، والمباع رمزه يروح للمشتري
      h[i] = { n: name(m[4]), k: att.k, p: 0, c: code, t: now }; try { ws.send(JSON.stringify(['o', 'r', op, i, 1, price, '', code])); } catch (e) {} if (cur) await this.ownPay(cur.k); }
    else if (op === 'sell') { const p = m[3]; if (!cur || cur.k !== att.k || !Number.isInteger(p) || p < 0 || p > 999999) return reply(false); cur.p = p; reply(true, p); }
    else if (op === 'in') {                      // دخول البيت: صاحبه، أو اللي معه الرمز
      if (cur && cur.k === att.k) return reply(true);
      if (now < (r.lock || 0)) return reply(false, 0, 'wait');
      if (cur && cur.c && typeof m[3] === 'string' && m[3] === cur.c) { r.bad = 0; return reply(true); }
      r.bad = (r.bad || 0) + 1; if (r.bad >= 5) { r.bad = 0; r.lock = now + 60000; } return reply(false, 0, 'code'); }
    else if (op === 'code') { const c = m[3]; if (!cur || cur.k !== att.k || typeof c !== 'string' || !/^(\d{4})?$/.test(c)) return reply(false); cur.c = c; reply(true, c ? 1 : 0); }
    else if (op === 'take') {                    // صاحب اللعبة يسحب أي بيت ويرجعه للقرية
      if (typeof m[3] !== 'string' || !/^[0-9a-f]{64}$/.test(m[3]) || now < (r.lock || 0)) return reply(false, 0, 'wait');
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ak-adm:' + m[3]))), hx = Array.from(d).map(x => x.toString(16).padStart(2, '0')).join('');
      if (!this.own.adm) { if (!h[11] || h[11].k !== att.k) return reply(false, 0, 'no'); this.own.adm = hx; }          // أول مرة: من جهاز صاحب بيت أبو خالد بس
      if (this.own.adm !== hx) { r.bad = (r.bad || 0) + 1; if (r.bad >= 3) { r.bad = 0; r.lock = now + 300000; } return reply(false, 0, 'no'); }
      if (!cur) return reply(false, 0, 'no'); h[i] = null; reply(true); }
    else if (op === 'drop') return reply(false, 0, 'no');          // البيت ما يرجع للقرية: لازم ينباع للاعب ثاني
    else return;
    await this.ctx.storage.put('own', this.own); this.ownCast();
  }

  cast(from, text) { for (const s of this.ctx.getWebSockets()) { if (s === from) continue; try { s.send(text); } catch (e) {} } }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== 'string' || msg.length > 1500) return;
    const now = Date.now(); let r = this.rate.get(ws); if (!r || now - r.t > 1000) { r = { t: now, n: 0, m: r ? r.m : 0, o: r ? r.o : 0, g: r ? r.g : 0, bad: r ? r.bad : 0, lock: r ? r.lock : 0 }; this.rate.set(ws, r); } if (++r.n > 40) return;      // حماية من الإغراق
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    if (Array.isArray(m) && m[0] === 'q') { try { ws.send(JSON.stringify(['q', m[1]])); } catch (e) {} return; }      // قياس سرعة الاتصال
    if (Array.isArray(m) && m[0] === 'o') return this.house(ws, m, r, now);
    if (Array.isArray(m) && m[0] === 'g') {                    // لاعب يعطي فلوس للاعب ثاني موجود
      const from = (ws.deserializeAttachment() || {}).id, to = m[1], amt = m[2]; if (now - (r.g || 0) < 2000) return; r.g = now;
      let dst = null; if (typeof to === 'string' && to !== from && Number.isInteger(amt) && amt >= 1 && amt <= 100000) for (const s of this.ctx.getWebSockets()) if ((s.deserializeAttachment() || {}).id === to) { dst = s; break; }
      let ok = 0; if (dst) { try { dst.send(JSON.stringify(['g', 'in', amt, from, String(m[3] || '').slice(0, 14)])); ok = 1; } catch (e) {} }
      try { ws.send(JSON.stringify(['g', 'r', ok, ok ? amt : 0, to])); } catch (e) {} return;
    }
    if (!Array.isArray(m) || m[0] !== 'x' || typeof m[1] !== 'string' || m[1].length > 60 || m[1].indexOf(PRE) !== 0) return;
    const id = (ws.deserializeAttachment() || {}).id, topic = m[1], kind = topic.charAt(PRE.length);
    if ((kind === 'p' || kind === 't' || kind === 'h' || kind === 'm') && topic !== PRE + kind + '/' + id) return;
    if (kind === 'm') { if (now - (r.m || 0) < 1500) return; r.m = now; if (!Array.isArray(m[2]) || String(m[2][2] || '').length > 60) return; }      // الشات: رسالة كل ثانية ونص، وما تزيد عن 60 حرف      // ما أحد يتكلم باسم غيره
    this.cast(ws, JSON.stringify(['x', topic, m[2]]));
    if (m[3] && kind === 'c') {                  // آخر مكان وقفت فيه كل سيارة
      if (!this.ret) this.ret = (await this.ctx.storage.get('ret')) || {};
      this.ret[topic] = [m[2], now];
      if (now - this.saved > 30000) { this.saved = now; await this.ctx.storage.put('ret', this.ret); }
    }
  }

  async webSocketClose(ws) { this.bye(ws); try { ws.close(); } catch (e) {} }
  async webSocketError(ws) { this.bye(ws); }
  bye(ws) { const id = (ws.deserializeAttachment() || {}).id; if (id) this.cast(ws, JSON.stringify(['x', PRE + 'p/' + id, { bye: 1 }])); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/me') return new Response(JSON.stringify({ colo: (req.cf && req.cf.colo) || '?', country: (req.cf && req.cf.country) || '?' }), { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });      // من أي مدينة داخل اللاعب على الشبكة
    if (url.pathname !== '/ws' && url.pathname !== '/where') return new Response('abukhalid game server');
    if (url.pathname === '/ws' && !OK_ORIGIN(req.headers.get('Origin'))) return new Response('no', { status: 403 });
    const r = url.searchParams.get('r');                       // غرف تجربة في أماكن ثانية، عشان نقيس أي مكان أسرع للاعبين
    if (r === 'sin') return env.ROOM.get(env.ROOM.idFromName('village-5'), { locationHint: 'apac' }).fetch(req);      // غرفة تجربة في سنغافورة
    if (r && ['me', 'eeur', 'weur', 'apac', 'afr', 'enam'].indexOf(r) >= 0) return env.ROOM.get(env.ROOM.idFromName('probe2-' + r), { locationHint: r }).fetch(req);
    // الغرفة الرئيسية في سنغافورة: القياس من عمان طلعها أسرع مكان (123ms). أول مرة تنقل بيوت الغرفة القديمة
    const n = url.searchParams.get('n'); if (url.pathname === '/where' && /^(1?\d)$/.test(n || '')) return env.ROOM.get(env.ROOM.idFromName('village-' + n), { locationHint: 'apac' }).fetch(req);      // مؤقت: نشوف أي غرفة طلعت في هونج كونج
    const h = new Headers(req.headers); h.set('x-main', '1');
    return env.ROOM.get(env.ROOM.idFromName('village-3'), { locationHint: 'apac' }).fetch(new Request(req, { headers: h }));
  },
};
