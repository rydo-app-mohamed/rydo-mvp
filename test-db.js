// Restart-survival test for the Neon persistence layer.
// Runs a mock Neon SQL-over-HTTP endpoint in-process, boots the real server against it
// twice (simulating a Render restart), and checks that accounts, wallets, rides,
// complaints, documents and photos survive.
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');

const store = { state: null, blobs: new Map(), queries: [] }; // the "database", lives across both boots
const AK = { 'x-admin-key': 'rydo-admin' };
const ADMIN_HASH = crypto.createHash('sha256').update('rydo-admin').digest('hex');
const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const docs = { idFront: img, idBack: img, license: img };
const ok = (c, n) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// minimal emulation of the Neon HTTP SQL endpoint for exactly the queries server.js makes
const mock = http.createServer((req, res) => {
  let s = ''; req.on('data', c => s += c); req.on('end', () => {
    const { query, params } = JSON.parse(s || '{}');
    store.queries.push(query.slice(0, 60));
    let rows = [];
    if (/^CREATE TABLE/.test(query) || /^SELECT 1/.test(query)) rows = [];
    else if (/^INSERT INTO rydo_state/.test(query)) { store.state = params[0]; rows = []; }
    else if (/^SELECT data FROM rydo_state/.test(query)) rows = store.state ? [{ data: store.state }] : [];
    else if (/^INSERT INTO rydo_blobs/.test(query)) { store.blobs.set(params[0], params[1]); rows = []; }
    else if (/^SELECT k FROM rydo_blobs/.test(query)) rows = [...store.blobs.keys()].map(k => ({ k }));
    else if (/^SELECT data FROM rydo_blobs/.test(query)) rows = store.blobs.has(params[0]) ? [{ data: store.blobs.get(params[0]) }] : [];
    else { res.writeHead(400); return res.end(JSON.stringify({ message: 'mock: unknown query' })); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ command: 'OK', rowCount: rows.length, rows, fields: [], rowAsArray: false }));
  });
});

const boot = port => new Promise((resolve, reject) => {
  const env = { ...process.env, PORT: port, SEED_DEMO: '0', ADMIN_HASH,
    DATABASE_URL: 'postgresql://user:pass@ep-test-123.eu-central-1.aws.neon.tech/rydo',
    NEON_SQL_URL: 'http://127.0.0.1:4999/sql' };
  const s = spawn('node', ['server.js'], { env, cwd: __dirname });
  s.stdout.on('data', d => { process.stdout.write('  [srv] ' + d); if (String(d).includes('Rydo running')) resolve(s); });
  s.stderr.on('data', d => process.stdout.write('  [srv!] ' + d));
  s.on('exit', c => reject(new Error('server exited early ' + c)));
  setTimeout(() => reject(new Error('boot timeout')), 15000);
});

const f = async (port, p, m = 'GET', b, t, h = {}) => {
  const r = await fetch('http://localhost:' + port + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}), ...h }, body: b ? JSON.stringify(b) : undefined });
  return { s: r.status, j: await r.json().catch(() => null), r };
};

let cur = null;
mock.listen(4999, async () => { try {
  // ---- first boot: empty Neon, server should seed and work normally ----
  let s = cur = await boot(4111);
  const a0 = await f(4111, '/api/admin/data', 'GET', null, null, AK);
  ok(a0.j.dbmode === 'neon', 'server reports neon mode');
  const r = await f(4111, '/api/register', 'POST', { name: 'راكب', phone: '01000000001', role: 'rider', otp: '1234' });
  const d = await f(4111, '/api/register', 'POST', { name: 'كابتن', phone: '01000000002', role: 'driver', otp: '1234', car: 'لانسر', plate: '123', color: 'أبيض', vehicleType: 'car', docs, photo: img, carPhoto: img });
  ok(r.j.token && d.j.token, 'register rider+captain (boot 1)');
  await f(4111, `/api/admin/drivers/${d.j.user.id}/approve`, 'POST', null, null, AK);
  await f(4111, `/api/admin/drivers/${d.j.user.id}/credit`, 'POST', { amount: 200 }, null, AK);
  const from = { lat: 29.3084, lng: 30.8428 }, to = { lat: 29.33, lng: 30.86 };
  const ride = await f(4111, '/api/rides', 'POST', { from, to, vehicleType: 'car' }, r.j.token);
  await f(4111, `/api/rides/${ride.j.id}/accept`, 'POST', null, d.j.token);
  for (const x of ['arrived', 'start', 'complete']) await f(4111, `/api/rides/${ride.j.id}/${x}`, 'POST', null, d.j.token);
  await f(4111, '/api/complaints', 'POST', { text: 'تجربة' }, r.j.token);
  await f(4111, '/api/rides/' + ride.j.id + '/rate', 'POST', { stars: 5 }, r.j.token);
  await sleep(900); // debounced persist
  ok(store.state && store.state.length > 50, 'state row written to neon');
  ok(store.state && !store.state.includes('data:image'), 'state row has no photo/doc blobs');
  ok(store.blobs.get('docs:' + d.j.user.id) && store.blobs.get('docs:' + d.j.user.id).includes('data:image'), 'docs blob row written');
  ok(store.blobs.get('photo:' + d.j.user.id) === img && store.blobs.get('car:' + d.j.user.id) === img, 'photo + car photo blob rows written');
  s.kill('SIGTERM'); await new Promise(res => s.on('exit', res)).catch(() => {});
  await sleep(300);

  // ---- second boot: same neon data, no local file (Render wipes the FS on restart) ----
  require('fs').rmSync(__dirname + '/data.json', { force: true });
  const qBefore = store.queries.length;
  s = cur = await boot(4222);
  const me = await f(4222, '/api/me', 'GET', null, r.j.token);
  ok(me.s === 200 && me.j.name === 'راكب', 'rider session survives restart');
  const sm = await f(4222, '/api/driver/summary', 'GET', null, d.j.token);
  ok(Math.abs(sm.j.wallet - (200 - ride.j.fare * 0.15)) < 0.02, 'captain wallet survives restart (' + sm.j.wallet + ')');
  ok(sm.j.todayTrips === 1 && sm.j.rating === 5, 'completed ride + rating survive restart');
  const ad = await f(4222, '/api/admin/data', 'GET', null, null, AK);
  ok(ad.j.dbmode === 'neon', 'boot 2 reports neon mode');
  ok(ad.j.complaints.length === 1 && ad.j.stats.done === 1, 'complaints + ride stats survive restart');
  const dd = await f(4222, '/api/admin/docs/' + d.j.user.id, 'GET', null, null, AK);
  ok(dd.j.idFront === img && dd.j.photo === img && dd.j.carPhoto === img, 'documents + photos survive restart');
  const av = await fetch('http://localhost:4222/api/avatar/' + d.j.user.id);
  ok(av.status === 200 && (av.headers.get('content-type') || '').startsWith('image/'), 'avatar served after restart');
  const blobWrites = store.queries.slice(qBefore).filter(q => q.startsWith('INSERT INTO rydo_blobs')).length;
  ok(blobWrites === 0, 'unchanged blobs not rewritten on boot (' + blobWrites + ' writes)');
  // a new change after restart persists too
  await f(4222, '/api/complaints', 'POST', { text: 'بعد التشغيل' }, r.j.token);
  await sleep(900);
  ok(store.state.includes('بعد التشغيل'), 'writes after restart persist');
  s.kill('SIGTERM'); await new Promise(res => s.on('exit', res)).catch(() => {});
} catch (e) { console.log('ERR', e); process.exitCode = 1; try { cur && cur.kill('SIGKILL'); } catch {} }
  require('fs').rmSync(__dirname + '/data.json', { force: true });
  mock.close(); process.exit(process.exitCode || 0);
});
