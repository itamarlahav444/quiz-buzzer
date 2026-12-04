(() => {
  const $ = (id) => document.getElementById(id);
  const STORE = 'buzzer.player';
  const params = new URLSearchParams(location.search);

  if (params.get('b')) sessionStorage.setItem('buzzer.b', params.get('b'));

  let playerId = sessionStorage.getItem('buzzer.pid') || Net.newId();
  sessionStorage.setItem('buzzer.pid', playerId);

  let session = null; // { code, name } once joined
  try { session = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch {}
  let client = null;
  let T = null;
  let state = null;
  let pressedRound = null;
  let lastRankShown = null;
  let joinTimer = null;
  let hbTimer = null;
  let pending = null; // join attempt waiting for the host's answer

  const vibrate = (p) => { try { navigator.vibrate?.(p); } catch {} };

  // ---------- Block page gestures that break buzzer mashing ----------
  document.addEventListener('touchmove', (e) => { if (!e.target.closest('input')) e.preventDefault(); }, { passive: false });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  let lastTouchEnd = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - lastTouchEnd < 350 && !e.target.closest('input, .go, .leave')) e.preventDefault();
    lastTouchEnd = now;
  }, { passive: false });

  // ---------- Screens ----------
  function show(id) {
    ['joinScreen', 'playScreen', 'kickedScreen'].forEach((s) => $(s).classList.toggle('hidden', s !== id));
  }

  function showJoin(err = '') {
    show('joinScreen');
    const code = params.get('room') || session?.code || '';
    if (!$('codeInput').value) $('codeInput').value = code.replace(/\D/g, '').slice(0, 4);
    if (!$('nameInput').value && session?.name) $('nameInput').value = session.name;
    $('joinErr').textContent = err;
    $('joinBtn').disabled = false;
    $('joinBtn').textContent = 'הצטרפות למשחק';
  }

  // ---------- Connection ----------
  function disconnect() {
    clearInterval(hbTimer);
    clearTimeout(joinTimer);
    if (client) client.end(true);
    client = null;
  }

  function connect(code) {
    disconnect();
    T = Net.topics(code);
    client = Net.connect({
      will: { topic: T.up, payload: JSON.stringify({ type: 'gone', id: playerId }), qos: 1, retain: false },
    });
    client.on('connect', () => {
      $('conn').classList.add('hidden');
      client.subscribe([T.state, T.to(playerId)], { qos: 1 }, () => {
        if (pending) sendJoin();
        else if (session) Net.send(client, T.up, { type: 'join', id: playerId, name: session.name });
      });
    });
    client.on('message', (topic, payload) => {
      const msg = Net.parse(payload);
      if (!msg) return;
      if (topic === T.state) onState(msg);
      else onDirect(msg);
    });
    client.on('offline', () => $('conn').classList.remove('hidden'));
    client.on('reconnect', () => $('conn').classList.remove('hidden'));
    hbTimer = setInterval(() => {
      if (session && client?.connected) client.publish(T.up, JSON.stringify({ type: 'hb', id: playerId }), { qos: 0 });
    }, 4000);
  }

  function sendJoin() {
    Net.send(client, T.up, { type: 'join', id: playerId, name: pending.name });
    clearTimeout(joinTimer);
    joinTimer = setTimeout(() => {
      if (!pending) return;
      pending = null;
      disconnect();
      showJoin('החדר לא נמצא. בדקו את הקוד ושמסך המנחה פתוח.');
    }, 7000);
  }

  function attemptJoin(code, name) {
    pending = { code, name };
    $('joinBtn').disabled = true;
    $('joinBtn').textContent = 'מתחבר...';
    $('joinErr').textContent = '';
    connect(code);
  }

  function enterGame(code, name) {
    session = { code, name };
    sessionStorage.setItem(STORE, JSON.stringify(session));
    if (params.get('room')) {
      const keep = new URLSearchParams(location.search);
      keep.delete('room');
      history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
    }
    $('me').textContent = name;
    $('roomCode').textContent = code;
    show('playScreen');
    if (state) render();
  }

  function onDirect(msg) {
    if (msg.type === 'joinResult') {
      clearTimeout(joinTimer);
      if (msg.kicked) return onKicked();
      if (!msg.ok) {
        const wasPending = !!pending;
        pending = null;
        session = null;
        sessionStorage.removeItem(STORE);
        disconnect();
        return showJoin(wasPending ? msg.error || 'שגיאה בהצטרפות' : msg.error || '');
      }
      const code = pending?.code || session?.code;
      pending = null;
      enterGame(code, msg.name);
    } else if (msg.type === 'kicked') {
      onKicked();
    } else if (msg.type === 'rejoin' && session) {
      Net.send(client, T.up, { type: 'join', id: playerId, name: session.name });
    }
  }

  function onKicked() {
    pending = null;
    session = null;
    state = null;
    sessionStorage.removeItem(STORE);
    disconnect();
    playerId = Net.newId(); // a fresh id lets them rejoin only by choice
    sessionStorage.setItem('buzzer.pid', playerId);
    show('kickedScreen');
    vibrate(300);
  }

  $('joinScreen').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('codeInput').value.trim();
    const name = Net.cleanName($('nameInput').value);
    if (!/^\d{4}$/.test(code)) return ($('joinErr').textContent = 'קוד החדר הוא 4 ספרות');
    if (!name) return ($('joinErr').textContent = 'נא להזין שם');
    attemptJoin(code, name);
  });
  $('codeInput').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
    if (e.target.value.length === 4) $('nameInput').focus();
  });
  $('leaveBtn').onclick = () => {
    if (client?.connected) Net.send(client, T.up, { type: 'leave', id: playerId });
    session = null;
    state = null;
    sessionStorage.removeItem(STORE);
    setTimeout(disconnect, 300);
    showJoin();
  };
  $('backBtn').onclick = () => { $('nameInput').value = ''; showJoin(); };

  // ---------- Buzzer ----------
  const btn = $('buzz');
  const canPress = () =>
    session && state && client?.connected && !state.locked && pressedRound !== state.round &&
    !state.presses.some((p) => p.id === playerId);

  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!canPress()) { vibrate(20); return; }
    pressedRound = state.round;
    client.publish(T.up, JSON.stringify({ type: 'buzz', id: playerId, round: state.round }), { qos: 1 }); // sent first
    vibrate(80);
    btn.className = 'sent';
    btn.textContent = '✓';
    $('result').className = 'result';
    $('result').textContent = 'נשלח...';
  });
  btn.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });

  function onState(s) {
    if (!s || s.v !== 1) return;
    if (Date.now() - (s.ts || 0) > 1000 * 60 * 60 * 6 && !session) return; // stale room from long ago
    if (state && s.round !== state.round) { pressedRound = null; lastRankShown = null; }
    state = s;
    if (session) render();
  }

  function render() {
    const { status, presses, locked, round } = state;
    const mine = presses.find((p) => p.id === playerId);
    if (mine) pressedRound = round;

    const rs = $('roomStatus');
    rs.className = 'roomstatus ' + status;
    rs.textContent =
      status === 'locked' ? '🔒 הבאזר נעול' :
      status === 'buzzed' ? `🔔 ${presses[0].name} לחץ ראשון` :
      '🟢 הבאזר פתוח - לחצו!';

    const res = $('result');
    if (mine) {
      const first = mine.rank === 1;
      btn.className = first ? 'first' : 'later';
      btn.textContent = String(mine.rank);
      res.className = 'result ' + (first ? 'first' : 'later');
      if (first) res.textContent = 'מקום 1! לחצת ראשון! 🎉';
      else {
        res.innerHTML = `מקום ${mine.rank} (<bdi dir="ltr">+${mine.delta.toFixed(2)}</bdi>&nbsp;שניות)`;
      }
      const key = `${round}:${mine.rank}`;
      if (lastRankShown !== key) {
        if (lastRankShown === null) vibrate(first ? [120, 60, 120, 60, 200] : 60);
        lastRankShown = key;
      }
    } else if (pressedRound === round && !locked) {
      btn.className = 'sent';
      btn.textContent = '✓';
    } else if (locked) {
      btn.className = 'disabled';
      btn.textContent = '🔒';
      res.className = 'result';
      res.textContent = 'חכו שהמנחה יפתח את הבאזר';
    } else {
      btn.className = '';
      btn.textContent = 'לחץ!';
      res.className = 'result';
      res.textContent = '';
    }
  }

  // ---------- Start ----------
  if (session) {
    // refresh: go straight back to the buzzer and silently rejoin
    $('me').textContent = session.name;
    $('roomCode').textContent = session.code;
    show('playScreen');
    connect(session.code);
  } else {
    showJoin();
  }
})();
