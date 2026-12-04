// Shared transport: a free public MQTT broker over secure WebSockets relays
// messages between the host screen and the phones. No server of our own.
// The HOST screen is the referee: it stamps every press with its own
// high-resolution clock the moment it arrives, so phone clocks never matter.
window.Net = (() => {
  const BROKERS = [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
  ];
  const NS = 'qbuzz-he-v1-7f3a9c';
  const params = new URLSearchParams(location.search);
  const custom = params.get('broker'); // only for local testing

  function brokerIndex() {
    const b = Number(params.get('b') ?? sessionStorage.getItem('buzzer.b') ?? 0);
    return Number.isInteger(b) && b >= 0 && b < BROKERS.length ? b : 0;
  }

  const topics = (code) => ({
    up: `${NS}/${code}/up`,       // phones -> host
    state: `${NS}/${code}/state`, // host -> everyone (retained)
    to: (id) => `${NS}/${code}/to/${id}`, // host -> one phone
  });

  function connect({ index = brokerIndex(), will } = {}) {
    const url = custom || BROKERS[index];
    return mqtt.connect(url, {
      clientId: 'qb_' + Math.random().toString(36).slice(2, 12),
      keepalive: 20,
      reconnectPeriod: 1500,
      connectTimeout: 8000,
      clean: true,
      will,
    });
  }

  function linkParams(index) {
    const p = new URLSearchParams();
    if (custom) p.set('broker', custom);
    else if (index) p.set('b', String(index));
    return p;
  }

  const send = (client, topic, obj, opts = {}) =>
    client.publish(topic, JSON.stringify(obj), { qos: 1, ...opts });

  const parse = (buf) => {
    try { return JSON.parse(buf.toString()); } catch { return null; }
  };

  const newId = () =>
    (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');

  const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 24);

  return { BROKERS, topics, connect, linkParams, send, parse, newId, cleanName, brokerIndex };
})();
