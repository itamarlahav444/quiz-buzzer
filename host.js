(() => {
  const $ = (id) => document.getElementById(id);
  const STORE = 'buzzer.host';
  const OFFLINE_AFTER_MS = 11000;

  let room = null;   // the authoritative room state lives here, on the host screen
  let client = null;
  let T = null;
  let brokerIdx = Net.brokerIndex();
  let lastWinnerKey = null;
  let soundOn = localStorage.getItem('buzzer.sound') !== 'off';

  // ---------- Sound (synthesised, no files needed) ----------
  let ctx = null;
  const audio = () => {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };
  document.addEventListener('pointerdown', () => { try { audio(); } catch {} });

  function playBuzz() {
    if (!soundOn) return;
    try {
      const a = audio();
      const t = a.currentTime;
      const gain = a.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.setValueAtTime(0.3, t + 0.55);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
      gain.connect(a.destination);
      [140, 147, 280].forEach((f) => {
        const o = a.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.connect(gain);
        o.start(t);
        o.stop(t + 0.82);
      });
    } catch {}
  }
  const renderSoundBtn = () => ($('soundBtn').textContent = soundOn ? '🔊 צליל פועל' : '🔇 צליל כבוי');

  // ---------- Persistence (survives a refresh of the host screen) ----------
  function save() {
    if (!room) return;
    const { firstT, ...rest } = room;
    sessionStorage.setItem(STORE, JSON.stringify({ ...rest, brokerIdx }));
  }
  function load() {
    try {
      const r = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (!r || !r.code) return null;
      brokerIdx = r.brokerIdx || 0;
      // rebuild the monotonic reference for the current round
      r.firstT = r.firstWall ? performance.now() - (Date.now() - r.firstWall) : null;
      return r;
    } catch { return null; }
  }

  // ---------- Room state ----------
  const newRoom = () => ({
    code: String(Math.floor(1000 + Math.random() * 9000)),
    players: {},   // id -> { name, lastSeen }
    kicked: [],
    presses: [],   // { id, name, delta }
    firstT: null,  // performance.now() of the first press this round
    firstWall: null,
    locked: false,
    round: 1,
  });

  const isOn = (p) => Date.now() - (p.lastSeen || 0) < OFFLINE_AFTER_MS;

  function publicState() {
    return {
      v: 1,
      code: room.code,
      round: room.round,
      locked: room.locked,
      status: room.locked ? 'locked' : room.presses.length ? 'buzzed' : 'open',
      players: Object.entries(room.players).map(([id, p]) => ({ id, name: p.name, connected: isOn(p) })),
      presses: room.presses.map((p, i) => ({ id: p.id, name: p.name, rank: i + 1, delta: p.delta })),
      ts: Date.now(),
    };
  }

  function publish() {
    save();
    render();
    if (client?.connected) Net.send(client, T.state, publicState(), { retain: true });
  }

  const reply = (id, msg) => client?.connected && Net.send(client, T.to(id), msg);

  function onUp(msg, t) {
    if (!msg || typeof msg.id !== 'string' || msg.id.length > 64) return;
    const p = room.players[msg.id];
    switch (msg.type) {
      case 'buzz': {
        if (!p || room.locked || msg.round !== room.round) return;
        if (room.presses.some((x) => x.id === msg.id)) return;
        if (!room.presses.length) { room.firstT = t; room.firstWall = Date.now(); }
        room.presses.push({ id: msg.id, name: p.name, delta: (t - room.firstT) / 1000 });
        p.lastSeen = Date.now();
        return publish();
      }
      case 'join': {
        if (room.kicked.includes(msg.id)) return reply(msg.id, { type: 'joinResult', ok: false, kicked: true });
        const name = Net.cleanName(msg.name);
        if (!name) return reply(msg.id, { type: 'joinResult', ok: false, error: 'נא להזין שם.' });
        const taken = Object.entries(room.players).some(([id, x]) => id !== msg.id && x.name.toLowerCase() === name.toLowerCase());
        if (taken) return reply(msg.id, { type: 'joinResult', ok: false, error: 'השם הזה כבר תפוס בחדר. בחרו שם אחר.' });
        room.players[msg.id] = { name, lastSeen: Date.now() };
        reply(msg.id, { type: 'joinResult', ok: true, name, code: room.code, round: room.round });
        return publish();
      }
      case 'hb': {
        if (!p) return reply(msg.id, { type: 'rejoin' });
        const was = isOn(p);
        p.lastSeen = Date.now();
        if (!was) publish();
        return;
      }
      case 'gone': {
        if (!p) return;
        p.lastSeen = 0;
        return publish();
      }
      case 'leave': {
        if (!p) return;
        delete room.players[msg.id];
        return publish();
      }
    }
  }

  function kick(id) {
    if (!room.players[id]) return;
    delete room.players[id];
    room.kicked.push(id);
    room.presses = room.presses.filter((x) => x.id !== id);
    reply(id, { type: 'kicked' });
    publish();
  }

  function reset() {
    if (!room) return;
    room.presses = [];
    room.firstT = room.firstWall = null;
    room.locked = false;
    room.round += 1;
    publish();
  }

  // ---------- Connection ----------
  let connectTimer = null;
  function connect() {
    client?.end(true);
    T = Net.topics(room.code);
    client = Net.connect({ index: brokerIdx });
    let everConnected = false;
    clearTimeout(connectTimer);
    connectTimer = setTimeout(() => {
      // broker unreachable: fall back to the next one
      if (!everConnected && !new URLSearchParams(location.search).get('broker')) {
        brokerIdx = (brokerIdx + 1) % Net.BROKERS.length;
        showLink();
        connect();
      }
    }, 9000);

    client.on('connect', () => {
      everConnected = true;
      clearTimeout(connectTimer);
      $('conn').classList.add('hidden');
      client.subscribe(T.up, { qos: 1 });
      publish();
    });
    client.on('message', (_topic, payload) => {
      const t = performance.now(); // receipt time, taken first
      onUp(Net.parse(payload), t);
    });
    client.on('offline', () => $('conn').classList.remove('hidden'));
    client.on('reconnect', () => $('conn').classList.remove('hidden'));
  }

  function showLink() {
    const p = Net.linkParams(brokerIdx);
    p.set('room', room.code);
    const base = location.href.replace(/[?#].*$/, '').replace(/host(\.html)?$/, '');
    const url = `${base}?${p.toString()}`;
    $('joinLink').textContent = url.replace(/^https?:\/\//, '');
    try {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      $('qr').src = qr.createDataURL(8, 2);
    } catch {}
  }

  function start(r) {
    room = r;
    $('startScreen').classList.add('hidden');
    $('hostScreen').classList.remove('hidden');
    $('code').textContent = room.code;
    document.title = `באזר - חדר ${room.code}`;
    showLink();
    render();
    connect();
  }

  // Mark players offline when their heartbeats stop
  setInterval(() => {
    if (!room) return;
    const sig = Object.values(room.players).map(isOn).join();
    if (sig !== render.lastSig) publish();
  }, 3000);

  // ---------- Rendering ----------
  const fmtDelta = (sec) => `<bdi dir="ltr">+${sec.toFixed(2)}</bdi> שניות`;

  function render() {
    if (!room) return;
    const s = publicState();
    const { players, presses, locked, round } = s;
    render.lastSig = Object.values(room.players).map(isOn).join();

    const list = $('players');
    list.innerHTML = '';
    if (!players.length) {
      list.innerHTML = '<li class="empty" style="background:none;justify-content:center">עדיין אין שחקנים. סרקו את הקוד כדי להצטרף!</li>';
    }
    players.forEach((p) => {
      const li = document.createElement('li');
      if (!p.connected) li.classList.add('off');
      li.innerHTML = `<span class="dot ${p.connected ? 'on' : ''}" title="${p.connected ? 'מחובר' : 'מנותק'}"></span><span class="name"></span><button class="kick" title="הוצאת השחקן">הוצאה ✕</button>`;
      li.querySelector('.name').textContent = p.name;
      li.querySelector('.kick').onclick = () => {
        if (confirm(`להוציא את ${p.name} מהחדר?`)) kick(p.id);
      };
      list.appendChild(li);
    });
    $('playerCount').textContent = players.filter((p) => p.connected).length;
    $('round').textContent = `שאלה ${round}`;

    $('lockBtn').textContent = locked ? '🔓 פתיחת באזר' : '🔒 נעילת באזר';
    $('lockBtn').classList.toggle('locked', locked);

    const hasPress = presses.length > 0;
    $('winnerBox').classList.toggle('hidden', !hasPress);
    $('statusBox').classList.toggle('hidden', hasPress);

    if (!hasPress) {
      lastWinnerKey = null;
      $('statusBox').className = 'status ' + (locked ? 'locked' : 'open');
      $('statusTitle').textContent = locked ? 'הבאזר נעול 🔒' : 'הבאזר פתוח - מחכה ללחיצה...';
      $('statusTitle').classList.toggle('pulse', !locked);
      $('statusSub').textContent = locked
        ? 'לחצו "פתיחת באזר" כדי לאפשר לחיצות'
        : players.length ? `${players.length} שחקנים בחדר` : 'מחכים לשחקנים שיצטרפו';
      return;
    }

    const [first, ...others] = presses;
    $('winnerName').textContent = first.name;
    const key = `${round}:${first.id}`;
    if (key !== lastWinnerKey) {
      const isNew = lastWinnerKey !== undefined && lastWinnerKey !== '__restored';
      lastWinnerKey = key;
      if (isNew) {
        playBuzz();
        const f = $('flash');
        f.classList.remove('go');
        void f.offsetWidth;
        f.classList.add('go');
      }
    }

    const rest = $('rest');
    rest.innerHTML = '';
    others.forEach((p) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="rank">#${p.rank}</span><span class="rname"></span><span class="delta">${fmtDelta(p.delta)}</span>`;
      li.querySelector('.rname').textContent = p.name;
      rest.appendChild(li);
    });
    if (locked) {
      const li = document.createElement('li');
      li.style.cssText = 'background:none;color:var(--red);font-size:1.1em';
      li.textContent = '🔒 הבאזר נעול';
      rest.appendChild(li);
    }
  }

  // ---------- Controls ----------
  $('createBtn').onclick = () => { try { audio(); } catch {} start(newRoom()); };
  $('resetBtn').onclick = reset;
  $('lockBtn').onclick = () => { room.locked = !room.locked; publish(); };
  $('soundBtn').onclick = () => {
    soundOn = !soundOn;
    localStorage.setItem('buzzer.sound', soundOn ? 'on' : 'off');
    renderSoundBtn();
  };
  renderSoundBtn();

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || $('hostScreen').classList.contains('hidden')) return;
    if (e.target.closest('input, textarea')) return;
    e.preventDefault();
    if (!e.repeat) reset();
  });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space') e.preventDefault(); });
  document.addEventListener('click', (e) => e.target.closest('button')?.blur());

  // Resume after a refresh (no sound for a winner that was already shown)
  const saved = load();
  if (saved) {
    lastWinnerKey = '__restored';
    start(saved);
    if (saved.presses.length) lastWinnerKey = `${saved.round}:${saved.presses[0].id}`;
  }
})();
