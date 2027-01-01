// سيرفر قرية أبو خالد: غرفة وحدة توصل حركة كل لاعب للباقين بسرعة
import { DurableObject } from 'cloudflare:workers';

const PRE = 'akvillage/v1/';
const OK_ORIGIN = (o) => !o || o === 'https://bukhalid-salalah.github.io' || /^http:\/\/localhost(:\d+)?$/.test(o);

export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.ret = null; this.saved = 0; this.rate = new WeakMap(); }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/where') {            // وين السيرفر شغال؟
      let colo = '?'; try { const t = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text(); colo = (t.match(/colo=(\w+)/) || [])[1] || '?'; } catch (e) {}
      return new Response(JSON.stringify({ room: colo, players: this.ctx.getWebSockets().length }), { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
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
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  cast(from, text) { for (const s of this.ctx.getWebSockets()) { if (s === from) continue; try { s.send(text); } catch (e) {} } }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== 'string' || msg.length > 1500) return;
    const now = Date.now(); let r = this.rate.get(ws); if (!r || now - r.t > 1000) { r = { t: now, n: 0, m: r ? r.m : 0 }; this.rate.set(ws, r); } if (++r.n > 40) return;      // حماية من الإغراق
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    if (Array.isArray(m) && m[0] === 'q') { try { ws.send(JSON.stringify(['q', m[1]])); } catch (e) {} return; }      // قياس سرعة الاتصال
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
    if (url.pathname !== '/ws' && url.pathname !== '/where') return new Response('abukhalid game server');
    if (url.pathname === '/ws' && !OK_ORIGIN(req.headers.get('Origin'))) return new Response('no', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName('village-1'), { locationHint: 'me' }).fetch(req);
  },
};
