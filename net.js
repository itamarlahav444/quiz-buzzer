// Shared transport: a free public MQTT broker over secure WebSockets relays
// messages between the host screen and the phones. No server of our own.
// The HOST screen is the referee: it stamps every press with its own
// high-resolution clock the moment it arrives, so phone clocks never matter.
window.Net = (() => {
  const parse = (buf) => {
    try { return JSON.parse(buf.toString()); } catch { return null; }
  };
  const BROKERS = [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://test.mosquitto.org:8081/mqtt',
  ];
  const NS = 'qbuzz-he-v1-7f3a9c';
  const params = new URLSearchParams(location.search);
  const custom = params.get('broker'); // only for local testing

  const topics = (code) => ({
    up: `${NS}/${code}/up`,       // phones -> host
    state: `${NS}/${code}/state`, // host -> everyone (retained)
    to: (id) => `${NS}/${code}/to/${id}`, // host -> one phone
  });

  // Connects to EVERY broker at once and treats them as one channel, so the
  // app keeps working on networks that block one of them. Each message has an
  // id and duplicates are dropped, so the first copy to arrive is the one used.
  function connect({ will } = {}) {
    const urls = custom ? custom.split(',') : BROKERS;
    const handlers = { connect: [], message: [], offline: [], reconnect: [] };
    const subs = [];
    const seen = new Map();
    const fire = (ev, ...a) => handlers[ev].forEach((fn) => fn(...a));
    const clients = urls.map((url) => {
      const c = mqtt.connect(url, {
        clientId: 'qb_' + Math.random().toString(36).slice(2, 12),
        keepalive: 20,
        reconnectPeriod: 2000,
        connectTimeout: 8000,
        clean: true,
        will,
      });
      c.on('connect', () => {
        const wasUp = clients.filter((x) => x !== c && x.connected).length > 0;
        if (subs.length) c.subscribe(subs, { qos: 1 });
        if (!wasUp) fire('connect');
      });
      c.on('message', (topic, payload) => {
        const text = payload.toString();
        const msg = parse(text);
        const key = topic + '|' + (msg && msg.mid ? msg.mid : text);
        if (seen.has(key)) return;
        seen.set(key, Date.now());
        if (seen.size > 2000) for (const [k, t] of seen) { if (Date.now() - t > 60000) seen.delete(k); }
        fire('message', topic, text);
      });
      const down = () => { if (!clients.some((x) => x.connected)) fire('offline'); };
      c.on('offline', down);
      c.on('close', down);
      c.on('error', () => {});
      return c;
    });
    return {
      get connected() { return clients.some((c) => c.connected); },
      on(ev, fn) { handlers[ev]?.push(fn); return this; },
      subscribe(topics, opts, cb) {
        [].concat(topics).forEach((t) => subs.includes(t) || subs.push(t));
        clients.filter((c) => c.connected).forEach((c) => c.subscribe(topics, opts));
        cb?.();
      },
      publish(topic, str, opts) {
        clients.forEach((c) => { if (c.connected) c.publish(topic, str, opts); });
      },
      end(force) { clients.forEach((c) => c.end(force)); },
    };
  }

  function linkParams() {
    const p = new URLSearchParams();
    if (custom) p.set('broker', custom);
    return p;
  }

  const mid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const send = (client, topic, obj, opts = {}) =>
    client.publish(topic, JSON.stringify({ ...obj, mid: mid() }), { qos: 1, ...opts });


  const newId = () =>
    (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');

  const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 24);

  return { BROKERS, topics, connect, linkParams, send, parse, newId, cleanName };
})();
