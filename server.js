// Rydo MVP backend - zero dependencies. Run: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const DB = process.env.DB_FILE || path.join(__dirname, 'data.json');
let db = { users: {}, rides: {}, docs: {}, complaints: [], coupons: { RYDO10: { discount: 10, active: true, firstOnly: true } }, notices: [] };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
function normalizeDb() {
  db.docs = db.docs || {}; db.complaints = db.complaints || []; db.notices = db.notices || []; db.adminLinks = db.adminLinks || {}; db.adminPass = db.adminPass || { set: false }; db.coupons = db.coupons || {}; if (db.coupons.RYDO10) delete db.coupons.RYDO10;
  if (db.coupons.RAYDO10 && !db.coupons.RYDO10) { db.coupons.RYDO10 = db.coupons.RAYDO10; delete db.coupons.RAYDO10; }
}
normalizeDb();

// Persistence: data.json is the local cache. When DATABASE_URL (Neon Postgres, free tier) is set,
// Neon is the durable copy and survives Render restarts. Core data (accounts, rides, wallets,
// complaints, coupons, notices) lives in one rydo_state row; photos and documents live in per-key
// rydo_blobs rows and are written only when they change. Queries go over Neon's SQL-over-HTTP
// endpoint, so there are no npm dependencies.
const DBURL = process.env.DATABASE_URL || '', SQL_URL = process.env.NEON_SQL_URL || ''; // NEON_SQL_URL is a test/override hook
let neonOn = false, persistTimer = null, persistRunning = false, persistAgain = false, persistFails = 0;
const lastBlobSha = {};
function neonEndpoint() { // same derivation as Neon's serverless driver: first host segment becomes "api"
  if (SQL_URL) return SQL_URL;
  return 'https://' + new URL(DBURL).hostname.replace(/^[^.]+\./, 'api.') + '/sql';
}
async function sql(query, params = []) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(neonEndpoint(), { method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': DBURL },
      body: JSON.stringify({ query, params: params.map(p => p == null ? null : String(p)) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('neon ' + r.status + ': ' + String(j.message || JSON.stringify(j)).slice(0, 300));
    return j.rows || [];
  } finally { clearTimeout(t); }
}
function blobMap() { // documents and photos, keyed so each is written only when it changes
  const m = {};
  for (const [uid, d] of Object.entries(db.docs || {})) m['docs:' + uid] = JSON.stringify(d);
  for (const u of Object.values(db.users)) { if (u.photo) m['photo:' + u.id] = u.photo; if (u.carPhoto) m['car:' + u.id] = u.carPhoto; }
  return m;
}
function coreJson() { const c = JSON.parse(JSON.stringify(db)); c.docs = {}; for (const u of Object.values(c.users)) { u.photo = ''; u.carPhoto = ''; } return JSON.stringify(c); }
const save = () => { fs.writeFileSync(DB, JSON.stringify(db)); persistSoon(); };

// ---- Captain notifications: free Web Push (the browser's own push service, no paid provider) ----
let webpush = null;
try { webpush = require('web-push'); } catch (e) { console.log('push: web-push not installed, captain push is off'); }
function ensureVapid() {
  if (!webpush) return null;
  if (!db.vapid || !db.vapid.publicKey || !db.vapid.privateKey) { db.vapid = webpush.generateVAPIDKeys(); save(); console.log('push: VAPID keys generated'); }
  try { webpush.setVapidDetails('mailto:support@rydo.app', db.vapid.publicKey, db.vapid.privateKey); } catch (e) { console.log('push: vapid details failed', e.message); return null; }
  return db.vapid;
}
const POLL_WINDOW = 90000; // a captain is reachable if his phone has a live push subscription or his app polled in the last 90s
const liveSubs = u => ((db.push && db.push[u.id]) || []).length > 0;
const polledRecently = u => (Date.now() - (u.seenAt || 0)) < POLL_WINDOW;
const reachable = u => liveSubs(u) || polledRecently(u);
const onlineOfType = t => Object.values(db.users).filter(u => u.role === 'driver' && u.approved && !u.rejected && u.online && u.vehicleType === t && gateOk(u) && !paused(u) && reachable(u)).length;
const pushLog = [];
function logPush(o) { pushLog.push({ at: Date.now(), ...o }); if (pushLog.length > 40) pushLog.shift(); }
const clientLog = [];
function logClient(o) { clientLog.push({ at: Date.now(), ...o }); if (clientLog.length > 40) clientLog.shift(); }
// ---- Dispatch reliability record: what happened to every request, so a lost rider can be explained ----
const DISPATCH_CAP = 800;
function dispatchFor(id) { return (db.dispatch || []).find(x => x.rideId === id); }
function dispatchRec(ride) {
  const matching = Object.values(db.users).filter(u => u.role === 'driver' && u.approved && !u.rejected && u.online && u.vehicleType === ride.vehicleType && !paused(u));
  const rec = { rideId: ride.id, t: ride.created || Date.now(), vehicleType: ride.vehicleType, fare: ride.fare, km: ride.km,
    riderId: ride.riderId, onlineMatching: matching.map(u => u.id), gateBlocked: matching.filter(u => !gateOk(u)).map(u => u.id),
    pushTargets: [], pushes: [], declines: 0, outcome: 'requested', outcomeAt: 0, acceptedBy: '', cancelledBy: '' };
  db.dispatch = db.dispatch || []; db.dispatch.push(rec);
  if (db.dispatch.length > DISPATCH_CAP) db.dispatch.splice(0, db.dispatch.length - DISPATCH_CAP);
  return rec;
}
function recPush(rideId, driverId, ch, res, status) { const d = rideId && dispatchFor(rideId); if (d) { d.pushes.push({ id: driverId, ch, res, status, t: Date.now() }); } }
async function pushToDriver(u, payload) {
  if (!webpush) { logPush({ to: u.id, kind: payload.kind, res: 'webpush-missing' }); recPush(payload.rideId, u.id, 'web', 'missing', 0); return 0; }
  const subs = (db.push && db.push[u.id]) || []; let ok = 0;
  for (const s of subs.slice()) {
    try { const rr = await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: 240, urgency: 'high' }); ok++; logPush({ to: u.id, kind: payload.kind, res: 'sent', status: (rr && rr.statusCode) || 201 }); recPush(payload.rideId, u.id, 'web', 'sent', (rr && rr.statusCode) || 201); }
    catch (e) { const code = e && (e.statusCode || e.status); logPush({ to: u.id, kind: payload.kind, res: 'failed', status: code || 0, msg: String((e && e.message) || e).slice(0, 160) }); recPush(payload.rideId, u.id, 'web', 'failed', code || 0); if (code === 404 || code === 410) { db.push[u.id] = (db.push[u.id] || []).filter(x => x.endpoint !== s.endpoint); if (!db.push[u.id].length && u.online) u.online = false; save(); } else console.log('push failed', u.id, code || (e && e.message)); }
  }
  return ok;
}
// Every captain who could take this ride gets a real notification: right type, approved, not paused, gate ok, has not declined it.
function notifyRide(ride, kind) {
  if (!ride || ride.status !== 'requested') return 0;
  const targets = Object.values(db.users).filter(u => u.role === 'driver' && u.approved && !u.rejected && u.vehicleType === ride.vehicleType && gateOk(u) && !paused(u) && !(ride.declined || []).includes(u.id) && reachable(u));
  const title = kind === 'again' ? 'الرحلة لسه مستنية.. مفيش حد قبلها' : 'رحلة جديدة قريبة منك';
  const body = ride.fare + ' جنيه • ' + ride.km + ' كم' + (ride.toText ? ' • ' + ride.toText : '') + (ride.payment === 'vodafone' ? ' • فودافون كاش' : '');
  if (!targets.length) logPush({ ride: ride.id, kind, res: 'no-targets', online: onlineOfType(ride.vehicleType), subs: Object.values(db.users).filter(u => u.role === 'driver' && u.vehicleType === ride.vehicleType && ((db.push && db.push[u.id]) || []).length).map(u => ({ id: u.id, online: !!u.online, approved: !!u.approved, gate: gateOk(u), paused: paused(u), declined: (ride.declined || []).includes(u.id), subs: (db.push[u.id] || []).length })) });
  const drec = dispatchFor(ride.id); if (drec) { if (kind === 'new') { drec.pushTargets = targets.map(u => u.id); drec.notifyAt = Date.now(); } else { drec.escalated = (drec.escalated || 0) + 1; drec.pushTargets = [...new Set([...(drec.pushTargets || []), ...targets.map(u => u.id)])]; } }
  targets.forEach(u => pushToDriver(u, { title, body, rideId: ride.id, kind, tag: 'rydo-ride-' + ride.id, url: '/driver.html' }).catch(() => {}));
  return targets.length;
}
// Every request that nobody accepted is closed and stamped on the server, whether or not any app is open.
function dropUnreachableOnline() {
  let changed = 0;
  for (const u of Object.values(db.users || {})) {
    if (u.role !== 'driver' || !u.online) continue;
    if (reachable(u)) continue;
    u.online = false; u.offlineReason = 'unreachable'; changed++;
  }
  if (changed) save();
  return changed;
}
function expireStaleRides() {
  const now = Date.now(); let changed = 0;
  for (const x of Object.values(db.rides || {})) {
    if (x.status !== 'requested' || x.driverId) continue;
    const limit = x.expireAt || (x.schedAt ? Math.max(x.schedAt + 15 * 60000, x.created + 10 * 60000) : x.created + 10 * 60000);
    if (now <= limit) continue;
    x.status = 'cancelled'; x.cancelledBy = 'system'; (x.tl = x.tl || []).push({ s: 'cancelled', t: x.cancelAt, by: 'system' }); x.cancelReason = 'مفيش كابتن متاح'; x.cancelAt = now;
    const d = dispatchFor(x.id); if (d && d.outcome === 'requested') { d.outcome = 'expired'; d.outcomeAt = now; }
    clearEscalation(x.id); changed++;
  }
  if (changed) save();
  return changed;
}
setInterval(() => { try { expireStaleRides(); dropUnreachableOnline(); } catch (e) { console.error('expire sweep failed:', e.message); } }, 30000);
setTimeout(() => { try { expireStaleRides(); dropUnreachableOnline(); } catch (e) { console.error('expire sweep failed:', e.message); } }, 2000); // and once right after boot, for rides that aged out while the server was down
const escTimers = {};
function armEscalation(ride) {
  clearTimeout(escTimers[ride.id]);
  escTimers[ride.id] = setTimeout(() => { const r = db.rides[ride.id]; if (r && r.status === 'requested') notifyRide(r, 'again'); }, 60000);
}
function clearEscalation(id) { if (escTimers[id]) { clearTimeout(escTimers[id]); delete escTimers[id]; } }
function persistSoon() { if (!neonOn) return; clearTimeout(persistTimer); persistTimer = setTimeout(() => persistLoop().catch(onPersistErr), 400); }
function onPersistErr(e) { console.error('persist failed:', e.message); if (persistFails++ < 20) setTimeout(() => persistLoop().catch(onPersistErr), 5000); }
async function persistLoop() {
  if (!neonOn) return;
  if (persistRunning) { persistAgain = true; return; }
  persistRunning = true;
  try {
    do {
      persistAgain = false;
      const core = coreJson(), blobs = blobMap();
      await sql('INSERT INTO rydo_state (id, data, updated) VALUES (1, $1, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated = now()', [core]);
      for (const [k, v] of Object.entries(blobs)) {
        const h = sha(v);
        if (lastBlobSha[k] === h) continue;
        await sql('INSERT INTO rydo_blobs (k, data) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET data = EXCLUDED.data', [k, v]);
        lastBlobSha[k] = h;
      }
      persistFails = 0;
    } while (persistAgain);
  } finally { persistRunning = false; }
}
async function initDb() { // runs before listen: Neon, when configured, is the source of truth; otherwise data.json seeds it
  if (!DBURL) { console.log('persistence: local data.json only (no DATABASE_URL)'); return; }
  let lastErr;
  const waits = [2000, 4000, 8000, 16000, 30000, 30000]; // a suspended free compute can take up to a minute to wake
  for (let i = 0; i <= waits.length; i++) {
    try { await sql('SELECT 1'); lastErr = null; break; } catch (e) { lastErr = e; if (i < waits.length) { console.log('neon not ready (' + e.message + '), retry ' + (i + 1) + '/' + waits.length + ' in ' + waits[i] / 1000 + 's'); await new Promise(r => setTimeout(r, waits[i])); } }
  }
  if (lastErr) throw lastErr;
  await sql('CREATE TABLE IF NOT EXISTS rydo_state (id smallint PRIMARY KEY, data text NOT NULL, updated timestamptz NOT NULL DEFAULT now())');
  await sql('CREATE TABLE IF NOT EXISTS rydo_blobs (k text PRIMARY KEY, data text NOT NULL)');
  const rows = await sql('SELECT data FROM rydo_state WHERE id = 1');
  if (rows.length && rows[0].data) {
    const loaded = JSON.parse(rows[0].data); loaded.docs = {};
    const keys = await sql('SELECT k FROM rydo_blobs');
    for (const { k } of keys) {
      const r = await sql('SELECT data FROM rydo_blobs WHERE k = $1', [k]);
      if (!r.length) continue;
      const v = r[0].data, uid = k.slice(k.indexOf(':') + 1);
      lastBlobSha[k] = sha(v);
      if (k.startsWith('docs:')) loaded.docs[uid] = JSON.parse(v);
      else if (k.startsWith('photo:') && loaded.users[uid]) loaded.users[uid].photo = v;
      else if (k.startsWith('car:') && loaded.users[uid]) loaded.users[uid].carPhoto = v;
    }
    db = loaded;
    console.log('persistence: neon - loaded', Object.keys(db.users).length, 'users,', Object.keys(db.rides).length, 'rides,', keys.length, 'blobs');
  } else console.log('persistence: neon - first run, seeding from local data');
  neonOn = true; normalizeDb();
  await persistLoop(); // seed a fresh database, or refresh after a blob-stripping upgrade
}
const id = () => crypto.randomBytes(6).toString('hex');
try { const I = require('./icons.js'); for (const [k, v] of Object.entries(I)) { const p = path.join(__dirname, 'public', k); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(v, 'base64')); } } catch (e) { console.log('icons skipped', e.message); }
const PRICE = { car: { perKm: 8 }, moto: { perKm: 6 } }; // pricing from the owner (2026-12-06, price cut): a fixed start amount plus per-km: car 20 start then 8 EGP/km, moto 15 start then 6 EGP/km, no long-trip taper; real road distance is ~1.3x straight line
const r05 = x => Math.round((+x || 0) * 2) / 2;
const loyFare = (f, t) => Math.max(START[t] || START.car, r05(f * 0.9)); // 10% off the whole fare, never below the start amount
const completedCount = u => Object.values(db.rides).filter(r => r.riderId === u.id && r.status === 'completed').length;
const completedDriverCount = u => Object.values(db.rides).filter(r => r.driverId === u.id && r.status === 'completed').length; // commission never enters this count
const loyaltyReady = u => { if (!u || u.role !== 'rider') return false; const n = completedCount(u); return n > 0 && n % 5 === 0 && Math.floor(n / 5) > (u.loyaltyRedeemed || 0); }; // money a person sees is a whole or a half pound
const TRIAL_CREDIT = 100, TRIAL_FREE_RIDES = 5; // captain trial: 100 EGP credit and 5 commission-free rides
const COMMISSION = 0.15, MIN_WALLET = 20, MIN_FIRST_TOPUP = 100, START_WALLET = 0; // simulated bookkeeping only, no real money. A captain's FIRST top-up must be at least MIN_FIRST_TOPUP; after that any amount, and MIN_WALLET is the balance needed to receive requests.
// The 20 EGP gate: while the captain still has commission-free rides left, his trial credit counts.
// Once the 5th free ride is done, only real topped-up money counts toward the gate.
const paidBalance = u => r05((u.wallet || 0) - (u.trialCredit || 0));
const gateOk = u => (u.freeRides || 0) > 0 ? (u.wallet || 0) >= MIN_WALLET : paidBalance(u) >= MIN_WALLET;
const GATE_MSG = 'لازم تشحن محفظتك (20 جنيه على الأقل) قبل ما تستقبل طلبات';
const GATE_MSG_TRIAL_DONE = 'خلصت رحلاتك المجانية، اشحن محفظتك علشان تستقبل طلبات';
const gateMsg = u => (u.freeRides || 0) > 0 ? GATE_MSG : GATE_MSG_TRIAL_DONE;
const OTP_CODE = process.env.OTP_CODE || '1234'; // SIMULATED code for the free test. Real SMS needs a provider.
const VT = ['car', 'moto'];
const km = (a, b) => { const R = 6371, r = x => x * Math.PI / 180;
  const dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa/2)**2 + Math.cos(r(a.lat))*Math.cos(r(b.lat))*Math.sin(dLo/2)**2;
  return 2 * R * Math.asin(Math.sqrt(h)); };
const MIN_KM = 0.5; // owner (2026-12-06): any trip under 500 m is counted as 500 m
const START = { car: 20, moto: 15 }; // owner (2026-12-06, price cut): meter start (base fare) paid on every trip: car 20 EGP, moto 15 EGP, added on top of the per-km charge
const fare = (d, t) => { const p = PRICE[t] || PRICE.car; return (START[t] || START.car) + Math.round(p.perKm * d); };
const ROAD_FACTOR = 1.3, rcache = new Map();
// Real driving distance from Mapbox Directions (free tier); falls back to straight line x ROAD_FACTOR if it fails.
const roadKm = async (a, b) => {
  const s = km(a, b), key = [a.lat, a.lng, b.lat, b.lng].map(x => (+x).toFixed(4)).join(',');
  if (rcache.has(key)) return rcache.get(key);
  let out = { km: s * ROAD_FACTOR, road: false };
  const tk = process.env.MAPBOX_TOKEN;
  if (tk && s > 0.05) { try {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 4000);
    const r = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false&access_token=${tk}`, { signal: ac.signal });
    clearTimeout(t); const j = await r.json();
    if (j.routes && j.routes[0] && j.routes[0].distance > 0) out = { km: j.routes[0].distance / 1000, road: true };
  } catch (e) {} }
  if (rcache.size > 500) rcache.clear(); rcache.set(key, out); return out;
};
const day0 = () => { const d = new Date(Date.now() + 2 * 3600e3); d.setUTCHours(0, 0, 0, 0); return d.getTime() - 2 * 3600e3; };
const hits = {}; // simple in-memory rate limit per IP+route (anti-abuse for the free tier)
const limited = (req, key, max, ms) => { const k = key + (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0]; const n = Date.now(); hits[k] = (hits[k] || []).filter(t => n - t < ms); if (hits[k].length >= max) return true; hits[k].push(n); return false; };
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const body = req => new Promise(r => { let s = ''; req.on('data', c => { s += c; if (s.length > 6e6) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });
const auth = req => { const t = (req.headers.authorization || '').replace('Bearer ', ''); return Object.values(db.users).find(u => u.token === t); };
const ADMIN_HASH = process.env.ADMIN_HASH || '069388259d705a9939c3314d881d6285bacff8539daf8e56fdc23eccc0217f66'; // sha256 of the admin key (key itself lives only in the vault)
const sha = x => require('crypto').createHash('sha256').update(x).digest('hex');
const ACK = 'rydo_adm';
const cookiesOf = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))]; }));
const ackSig = exp => sha(exp + '|' + ADMIN_HASH);
const ackOk = req => { const v = cookiesOf(req)[ACK]; if (!v) return false; const [exp, sig] = String(v).split('.'); if (!exp || !sig || !(Number(exp) > Date.now())) return false; return sig === ackSig(exp); };
const pbk = (pass, salt) => crypto.pbkdf2Sync(String(pass), salt, 60000, 32, 'sha256').toString('hex');
const passOk = h => { const p = db.adminPass; if (!p || !p.set || !p.salt || !p.hash || !h || h.length < 6) return false; try { return crypto.timingSafeEqual(Buffer.from(pbk(h, p.salt), 'hex'), Buffer.from(p.hash, 'hex')); } catch (e) { return false; } };
const keyOk = req => { let h = String(req.headers['x-admin-key'] || ''); try { h = decodeURIComponent(h); } catch { } h = h.trim(); return sha(h) === ADMIN_HASH || passOk(h) || ackOk(req); }; // the shared key, his own passcode, or the 8h cookie a login link sets
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const routes = {
  'POST /api/login': async (req, res) => { // phone + password only, no codes anywhere
    if (limited(req, 'login', 30, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const b = await body(req); const phone = String(b.phone || '').trim();
    if (!/^01\d{9}$/.test(phone)) return send(res, 400, { error: 'رقم الموبايل غير صحيح' });
    const role = ['rider', 'driver'].includes(b.role) ? b.role : 'rider';
    const u = Object.values(db.users).find(x => x.phone === phone && x.role === role);
    if (!u) return send(res, 404, { error: 'مفيش حساب بالرقم ده، سجّل الأول' });
    const pass = String(b.pass || '');
    if (!pass) return send(res, 400, { error: 'اكتب الباسورد' });
    const hasPass = !!(u.pass && u.pass.set && u.pass.salt && u.pass.hash);
    if (!hasPass) {
      // accounts created before passwords existed: a rider may set one on the spot, a captain must get an admin link (his wallet matters)
      if (role === 'driver') return send(res, 409, { error: 'حساب الكابتن ده محتاج باسورد من الإدارة. اطلب رابط باسورد من الإدارة على فيسبوك Rydo.Official.', adminLink: true });
      return send(res, 409, { error: 'الحساب ده لسه مفيش له باسورد. اكتب باسورد جديد دلوقتي وهيتحفظ ويبقى باسوردك.', needsPass: true });
    }
    const h = pbk(pass, u.pass.salt);
    const ok = h.length === u.pass.hash.length && crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(u.pass.hash, 'hex'));
    if (!ok) return send(res, 401, { error: 'الباسورد غلط' });
    return send(res, 200, { token: u.token, user: pub(u), hasPass: true });
  },
  'POST /api/pass/set-first': async (req, res) => { // first password for a rider account created before passwords existed
    if (limited(req, 'setfirst', 10, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const b = await body(req); const phone = String(b.phone || '').trim();
    if (!/^01\d{9}$/.test(phone)) return send(res, 400, { error: 'رقم الموبايل غير صحيح' });
    const u = Object.values(db.users).find(x => x.phone === phone && x.role === 'rider');
    if (!u) return send(res, 404, { error: 'مفيش حساب بالرقم ده' });
    // A phone number alone must not set a password and hand out a session: the caller must already be signed in on
    // this device as that account (his token), otherwise he needs a one-time link from the admin like a captain does.
    const cur = auth(req);
    if (!(cur && cur.id === u.id)) return send(res, 403, { error: 'سجّل دخولك الأول أو اطلب رابط باسورد من الإدارة على فيسبوك Rydo.Official.', adminLink: true });
    if (u.pass && u.pass.set) return send(res, 409, { error: 'الحساب ده عنده باسورد بالفعل. لو نسيته اطلب رابط باسورد من الإدارة.' });
    const pass = String(b.pass || '').trim();
    if (pass.length < 6) return send(res, 400, { error: 'الباسورد لازم 6 حروف على الأقل' });
    if (pass.length > 64) return send(res, 400, { error: 'الباسورد طويل أوي، خليه أقل من 64 حرف' });
    const salt = crypto.randomBytes(16).toString('hex');
    u.pass = { set: true, salt, hash: pbk(pass, salt), at: Date.now() }; save();
    return send(res, 200, { token: u.token, user: pub(u), hasPass: true });
  },
  'POST /api/pass/set-self': async (req, res) => { // choose a passcode while signed in (first time, or changing it)
    const u = auth(req); if (!u) return send(res, 401, {});
    const b = await body(req); const pass = String(b.pass || '').trim();
    if (pass.length < 6) return send(res, 400, { error: 'الباسورد لازم 6 حروف على الأقل' });
    if (pass.length > 64) return send(res, 400, { error: 'الباسورد طويل أوي، خليه أقل من 64 حرف' });
    const salt = crypto.randomBytes(16).toString('hex');
    u.pass = { set: true, salt, hash: pbk(pass, salt), at: Date.now() }; save();
    return send(res, 200, { ok: true });
  },

  'POST /api/register': async (req, res) => {
    if (limited(req, 'reg', 20, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const b = await body(req);
    if (!b.phone || !b.name || !['rider', 'driver'].includes(b.role)) return send(res, 400, { error: 'بيانات ناقصة' });
    if (!/^01\d{9}$/.test(b.phone)) return send(res, 400, { error: 'رقم الموبايل غير صحيح' });
    const newPass = String(b.pass || '').trim();
    if (!b.resume) { if (newPass.length < 6) return send(res, 400, { error: 'الباسورد لازم 6 حروف على الأقل' }); if (newPass.length > 64) return send(res, 400, { error: 'الباسورد طويل أوي، خليه أقل من 64 حرف' }); }
    let u = Object.values(db.users).find(x => x.phone === b.phone && x.role === b.role);
    if (b.resume && !u) return send(res, 401, {});
    if (u && !b.resume) return send(res, 409, { error: 'الرقم ده مسجل بالفعل. ادخل برقمك والباسورد.' });
    if (u && b.resume) {
      // A phone number alone must never mint a session: resume only continues a device that already holds this
      // account's token, or one that also gives the account password.
      const cur = auth(req);
      const sameDevice = !!(cur && cur.id === u.id);
      const hasPass = !!(u.pass && u.pass.set && u.pass.salt && u.pass.hash);
      const given = String(b.pass || '');
      let passOkNow = false;
      if (hasPass && given) { const h = pbk(given, u.pass.salt); passOkNow = h.length === u.pass.hash.length && crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(u.pass.hash, 'hex')); }
      if (!sameDevice && !passOkNow) return send(res, 401, { error: 'لازم تدخل برقمك والباسورد', needsLogin: true });
    }
    if (!u) {
      if (b.role === 'driver') {
        if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(String(b.photo || ''))) return send(res, 400, { error: 'لازم ترفع صورتك الشخصية (JPG أو PNG)' });
        if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(String(b.carPhoto || ''))) return send(res, 400, { error: 'لازم ترفع صورة العربية من الأمام (JPG أو PNG)' });
        if (String(b.carPhoto).length > 700000) return send(res, 400, { error: 'صورة العربية كبيرة، اختار صورة تانية' });
        if (String(b.photo).length > 400000) return send(res, 400, { error: 'الصورة الشخصية كبيرة، اختار صورة تانية' });
        if (!VT.includes(b.vehicleType) || !b.car || !b.plate) return send(res, 400, { error: 'اكمل بيانات العربية' });
        if (!b.docs || !b.docs.idFront || !b.docs.idBack || !b.docs.license) return send(res, 400, { error: 'لازم ترفع صورة البطاقة (وش وضهر) والرخصة' });
      }
      u = { id: id(), phone: b.phone, name: b.name, role: b.role, token: id() + id(), approved: b.role === 'rider' || process.env.AUTO_APPROVE === '1', online: false,
        car: b.car || '', plate: b.plate || '', color: b.color || '', vehicleType: b.role === 'driver' ? b.vehicleType : '', wallet: b.role === 'driver' ? TRIAL_CREDIT : START_WALLET, trialCredit: b.role === 'driver' ? TRIAL_CREDIT : 0, freeRides: b.role === 'driver' ? TRIAL_FREE_RIDES : 0, tx: b.role === 'driver' ? [{ t: Date.now(), amount: TRIAL_CREDIT, note: 'رصيد تجريبي من رايدو' }] : [], rejected: false, ratingSum: 0, ratingCount: 0, photo: b.role === 'driver' ? String(b.photo) : '', carPhoto: b.role === 'driver' ? String(b.carPhoto) : '' };
      db.users[u.id] = u;
      { const salt = crypto.randomBytes(16).toString('hex'); u.pass = { set: true, salt, hash: pbk(newPass, salt), at: Date.now() }; }
      if (b.role === 'driver' && !['idFront', 'idBack', 'license'].every(k => /^data:image\/(jpeg|png|webp);base64,/.test(String(b.docs[k])))) return send(res, 400, { error: 'الصور لازم تكون JPG أو PNG' });
      if (b.role === 'driver') db.docs[u.id] = { idFront: String(b.docs.idFront).slice(0, 2e6), idBack: String(b.docs.idBack).slice(0, 2e6), license: String(b.docs.license).slice(0, 2e6) };
    }
    save(); send(res, 200, { token: u.token, user: pub(u), hasPass: !!(u.pass && u.pass.set && u.pass.salt && u.pass.hash) });
  },
  'GET /api/me': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); if (u.role === 'driver') u.seenAt = Date.now(); send(res, 200, pub(u)); },
  // the map worker loads the Arabic text plugin with importScripts, which the browser refuses cross-origin: serve our own copy
  'GET /api/rtl-text.js': async (req, res) => { try { if (!global.__rtlText) { const rr = await fetch('https://api.mapbox.com/mapbox-gl-js/plugins/mapbox-gl-rtl-text/v0.3.0/mapbox-gl-rtl-text.js', { signal: AbortSignal.timeout(15000) }); global.__rtlText = await rr.text(); } res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(global.__rtlText); } catch (e) { console.log('rtl plugin serve failed', e.message); res.writeHead(502, { 'Content-Type': 'text/plain' }); return res.end(''); } },
  'GET /api/config': async (req, res) => send(res, 200, { testMode: process.env.AUTO_APPROVE === '1', mapboxToken: process.env.MAPBOX_TOKEN || '', minWallet: MIN_WALLET, minFirstTopup: MIN_FIRST_TOPUP }),
  'POST /api/estimate': async (req, res) => { const b = await body(req); if (!b.from || !b.to || typeof b.from.lat !== 'number' || typeof b.to.lat !== 'number') return send(res, 400, { error: 'حدد مكان الانطلاق والوجهة' }); const rd = await roadKm(b.from, b.to), d = Math.max(MIN_KM, rd.km); const uu = auth(req), loy = loyaltyReady(uu), base = { car: fare(d, 'car'), moto: fare(d, 'moto') }; send(res, 200, { km: +d.toFixed(1), road: rd.road, loyalty: loy, base, fares: { car: loy ? loyFare(base.car, 'car') : base.car, moto: loy ? loyFare(base.moto, 'moto') : base.moto } }); },
  'POST /api/rides': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'rider') return send(res, 401, {});
    const b = await body(req);
    if (!b.from || !b.to || typeof b.from.lat !== 'number' || typeof b.from.lng !== 'number' || typeof b.to.lat !== 'number' || typeof b.to.lng !== 'number') return send(res, 400, { error: 'حدد مكان الانطلاق والوجهة' });
    if (u.blockedUntil > Date.now()) return send(res, 429, { error: 'كتر الإلغاء. جرب تاني بعد ساعة' });
    if (Object.values(db.rides).some(r => r.riderId === u.id && ['requested', 'accepted', 'arrived', 'started'].includes(r.status))) return send(res, 409, { error: 'عندك رحلة شغالة' });
    const vtype = b.vehicleType, to = b.to;
    if (!VT.includes(vtype)) return send(res, 400, { error: 'اختار نوع المركبة' });
    const d = Math.max(MIN_KM, (await roadKm(b.from, to)).km);
    const base = fare(d, vtype), loy = loyaltyReady(u);
    const f = loy ? loyFare(base, vtype) : base, discount = base - f, coupon = '';
    let schedAt = 0; if (b.schedAt) { schedAt = Number(b.schedAt); if (!(schedAt >= Date.now() + 14 * 60000 && schedAt <= Date.now() + 7 * 86400e3)) return send(res, 400, { error: 'ميعاد الرحلة لازم يكون بعد ربع ساعة على الأقل وفي خلال 7 أيام' }); }
    const pm = b.payment === 'vodafone' ? 'vodafone' : 'cash';
    const r = { id: id(), riderId: u.id, riderName: u.name, riderPhone: u.phone, from: b.from, to, fromText: b.fromText || '', toText: b.toText || '', km: +d.toFixed(1), vehicleType: vtype, fareBefore: base, discount, loyalty: loy, fare: f, payment: pm, status: 'requested', schedAt, share: id() + id(), driverId: null, created: Date.now() };
    if (loy) u.loyaltyRedeemed = (u.loyaltyRedeemed || 0) + 1;
    r.tl = [{ s: 'requested', t: r.created }];
    db.rides[r.id] = r; dispatchRec(r); save();
    const counts = { car: onlineOfType('car'), moto: onlineOfType('moto') };
    const reachedN = notifyRide(r, 'new') || 0; armEscalation(r);
    // honest window: a request that reached a captain's phone gets 15 minutes; one that reached nobody gets 4
    r.reached = reachedN; if (!schedAt) r.expireAt = Date.now() + (reachedN > 0 ? 15 * 60000 : 4 * 60000); save();
    send(res, 200, { ...r, online: counts, noCaptains: counts[vtype] === 0, otherType: vtype === 'car' ? 'moto' : 'car', otherOnline: counts[vtype === 'car' ? 'moto' : 'car'] });
  },
  'GET /api/rides/current': async (req, res) => {
    const u = auth(req); if (!u) return send(res, 401, {});
    // Captains stop seeing an unaccepted ride 10 minutes after it is created (15 after a scheduled time), so close it
    // instead of leaving the rider stuck on a ride nobody can accept.
    expireStaleRides();
    const r = Object.values(db.rides).filter(x => (u.role === 'rider' ? x.riderId : x.driverId) === u.id && ['requested', 'accepted', 'arrived', 'started'].includes(x.status)).pop();
    const counts = { car: onlineOfType('car'), moto: onlineOfType('moto') };
    send(res, 200, r ? { ...withDriver(r), online: counts, otherType: r.vehicleType === 'car' ? 'moto' : 'car', otherOnline: counts[r.vehicleType === 'car' ? 'moto' : 'car'] } : null);
  },
  'GET /api/rides/open': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {});
    if (!u.approved) return send(res, 403, { error: 'حسابك مستني موافقة الإدارة' });
    if (!gateOk(u)) return send(res, 403, { error: gateMsg(u) });
    const url = new URL(req.url, 'http://x'); const near = u.loc;
    const list = Object.values(db.rides).filter(r => r.status === 'requested' && r.vehicleType === u.vehicleType && !(r.declined || []).includes(u.id) && (r.schedAt ? (Date.now() >= r.schedAt - 30 * 60000 && Date.now() < r.schedAt + 15 * 60000) : Date.now() - r.created < 10 * 60000))
      .map(r => ({ ...r, away: near ? +km(near, r.from).toFixed(1) : null })).sort((a, b) => (a.away ?? 0) - (b.away ?? 0));
    send(res, 200, list);
  },
  'POST /api/driver/online': async (req, res) => { const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {}); const b = await body(req); if (b.online && paused(u)) return send(res, 403, { error: pauseMsg(u) }); if (b.online && !gateOk(u)) return send(res, 403, { error: gateMsg(u) });
    u.online = !!b.online; u.seenAt = Date.now(); if (b.online && !liveSubs(u)) u.pollOnly = true; else if (b.online) u.pollOnly = false; save();
    if (u.online) Object.values(db.rides).filter(r => r.status === 'requested' && r.vehicleType === u.vehicleType && !(r.declined || []).includes(u.id)).forEach(r => notifyRide(r, 'new'));
    send(res, 200, pub(u)); },
  'POST /api/driver/location': async (req, res) => { const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {}); const b = await body(req); u.loc = { lat: b.lat, lng: b.lng, t: Date.now() }; send(res, 200, { ok: true }); },
  'GET /api/rides/history': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); send(res, 200, Object.values(db.rides).filter(x => (u.role === 'rider' ? x.riderId : x.driverId) === u.id && ['completed', 'cancelled'].includes(x.status)).slice(-30).reverse().map(withDriver)); },
  'GET /api/driver/summary': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {});
    const t0 = day0(), mine = Object.values(db.rides).filter(x => x.driverId === u.id && x.status === 'completed' && (x.done || 0) >= t0);
    send(res, 200, { trialCredit: r05(u.trialCredit || 0), freeRidesLeft: u.freeRides || 0, topupPending: db.complaints.some(c => c.userId === u.id && c.status === 'open' && String(c.text).startsWith('طلب شحن محفظة')), wallet: r05(u.wallet), paid: paidBalance(u), gateOk: gateOk(u), gateMsg: gateOk(u) ? '' : gateMsg(u), minWallet: MIN_WALLET, minFirstTopup: MIN_FIRST_TOPUP, toppedUp: (u.tx || []).some(x => x.amount > 0), todayTrips: mine.length, todayGross: r05(mine.reduce((s, x) => s + x.fare, 0)), todayNet: r05(mine.reduce((s, x) => s + x.fare - (x.commission || 0), 0)), rating: u.ratingCount ? +(u.ratingSum / u.ratingCount).toFixed(1) : null, ratingCount: u.ratingCount || 0, tx: (u.tx || []).slice(-20).reverse() });
  },
  'GET /api/push/key': async (req, res) => { const v = ensureVapid(); send(res, 200, { key: v ? v.publicKey : '', on: !!v }); },
  'POST /api/push/sub': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {});
    const b = await body(req), sb = b && b.subscription;
    if (!sb || !sb.endpoint || !sb.keys || !sb.keys.p256dh || !sb.keys.auth) return send(res, 400, { error: 'subscription' });
    db.push = db.push || {};
    const list = (db.push[u.id] = (db.push[u.id] || []).filter(x => x.endpoint !== sb.endpoint));
    list.push({ endpoint: String(sb.endpoint).slice(0, 900), keys: { p256dh: String(sb.keys.p256dh).slice(0, 200), auth: String(sb.keys.auth).slice(0, 100) }, at: Date.now(), ua: String(req.headers['user-agent'] || '').slice(0, 140) });
    if (list.length > 5) db.push[u.id] = list.slice(-5);
    save(); send(res, 200, { ok: true, devices: db.push[u.id].length });
  },
  'POST /api/push/off': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); db.push = db.push || {}; db.push[u.id] = []; save(); send(res, 200, { ok: true }); },
  'POST /api/push/test': async (req, res) => { const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {}); const n = await pushToDriver(u, { title: 'إشعار تجربة من رايدو', body: 'لو الإشعار ده وصلك بصوت، يبقى كل حاجة شغالة', kind: 'test', tag: 'rydo-test', url: '/driver.html' }); send(res, 200, { sent: n }); },
  'GET /api/admin/pushlog': async (req, res) => { if (!keyOk(req)) return send(res, 401, {}); send(res, 200, { log: pushLog.slice(-25).reverse() }); },
  'POST /api/clientlog': async (req, res) => { const b = await body(req); const e = b && b.e; if (e) { logClient({ u: String(b.u || '').slice(0, 80), m: String((e.m || '')).slice(0, 200), f: String((e.f || '')).slice(0, 80), l: +e.l || 0, s: String((e.s || '')).slice(0, 700) }); console.error('CLIENTERR', JSON.stringify(clientLog[clientLog.length - 1])); } send(res, 200, { ok: true }); },
  'GET /api/admin/clientlog': async (req, res) => { if (!keyOk(req)) return send(res, 401, {}); send(res, 200, { log: clientLog.slice(-25).reverse() }); },
  'GET /api/admin/dispatch': async (req, res) => {
    if (!keyOk(req)) return send(res, 401, {});
    const q = new URL(req.url, 'http://x'), since = +(q.searchParams.get('since') || 0), limit = Math.min(500, +(q.searchParams.get('limit') || 300));
    const recs = (db.dispatch || []).filter(x => x.t > since).slice(-limit);
    const drv = Object.values(db.users).filter(u => u.role === 'driver' && u.approved && !u.rejected);
    send(res, 200, {
      count: recs.length, next: recs.length ? recs[recs.length - 1].t : since, records: recs,
      onlineNow: drv.filter(u => u.online).map(u => ({ id: u.id, name: u.name, phone: u.phone, vehicleType: u.vehicleType, gate: gateOk(u), paused: paused(u), subs: ((db.push && db.push[u.id]) || []).length })),
      gateBlockedNow: drv.filter(u => u.online && !gateOk(u)).map(u => ({ id: u.id, name: u.name, phone: u.phone, vehicleType: u.vehicleType, wallet: r05(u.wallet || 0), trialCredit: r05(u.trialCredit || 0), freeRides: u.freeRides || 0, subs: ((db.push && db.push[u.id]) || []).length })),
      now: Date.now()
    });
  },
  'GET /api/captains/online': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); send(res, 200, { car: onlineOfType('car'), moto: onlineOfType('moto') }); },
  'GET /api/notices': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); send(res, 200, db.notices.filter(n => (n.to === 'all' || n.to === u.role) && Date.now() - n.t < 86400e3).slice(-3).reverse()); },
  'POST /api/complaints': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); const b = await body(req); if (!String(b.text || '').trim()) return send(res, 400, { error: 'اكتب الشكوى' }); if (String(b.text).startsWith('طلب شحن محفظة') && db.complaints.some(c => c.userId === u.id && c.status === 'open' && String(c.text).startsWith('طلب شحن محفظة'))) return send(res, 409, { error: 'طلب الشحن متبعت بالفعل ومستني رد الإدارة' }); db.complaints.push({ id: id(), userId: u.id, name: u.name, phone: u.phone, role: u.role, rideId: b.rideId || '', text: String(b.text).slice(0, 500), status: 'open', t: Date.now() }); save(); send(res, 200, { ok: true }); },
  'POST /api/admin/watch-token': async (req, res) => { // mint a fresh token for the read-only complaints feed
    if (!keyOk(req)) return send(res, 401, {});
    db.watchToken = crypto.randomBytes(24).toString('hex'); save();
    send(res, 200, { token: db.watchToken });
  },
  'GET /api/watch/complaints': async (req, res) => { // read-only feed for a watcher: own token, since= paging, admin key not needed
    const tok = String(req.headers['x-watch-key'] || '');
    if (!db.watchToken || tok.length !== db.watchToken.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(db.watchToken))) return send(res, 401, { error: 'مفتاح المشاهدة غلط' });
    const q = new URL(req.url, 'http://x'); const since = Math.max(0, +(q.searchParams.get('since') || 0)) || 0;
    const cap = Math.min(500, Math.max(1, +(q.searchParams.get('limit') || 200)));
    const all = db.complaints.filter(c => c.t > since).sort((a, b) => a.t - b.t);
    const page = all.slice(0, cap);
    send(res, 200, { count: page.length, more: all.length > page.length, next: page.length ? page[page.length - 1].t : since, complaints: page });
  },
  'GET /api/admin/data': async (req, res) => {
    if (!keyOk(req)) return send(res, 401, {});
    const rides = Object.values(db.rides);
    const t0 = day0(), done = rides.filter(r => r.status === 'completed');
    send(res, 200, { dbmode: neonOn ? 'neon' : 'file', drivers: Object.values(db.users).filter(u => u.role === 'driver').map(pub), riders: Object.values(db.users).filter(u => u.role === 'rider').length, riderList: Object.values(db.users).filter(u => u.role === 'rider').sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 60).map(u => ({ id: u.id, name: u.name, phone: u.phone, completed: completedCount(u), joined: u.created || 0, hasPass: !!(u.pass && u.pass.set) })),  complaints: db.complaints.slice(-30).reverse(), coupons: db.coupons, todayRides: { created: rides.filter(r => (r.created || 0) >= t0).length, completed: rides.filter(r => r.status === 'completed' && (r.done || 0) >= t0).length, cancelled: rides.filter(r => r.status === 'cancelled' && (r.created || 0) >= t0).length, bySystem: rides.filter(r => r.status === 'cancelled' && r.cancelledBy === 'system' && (r.created || 0) >= t0).length, byRider: rides.filter(r => r.status === 'cancelled' && r.cancelledBy === 'rider' && (r.created || 0) >= t0).length, byDriver: rides.filter(r => r.status === 'cancelled' && r.cancelledBy === 'driver' && (r.created || 0) >= t0).length }, pushDevices: Object.fromEntries(Object.entries(db.push || {}).map(([k, v]) => [k, (v || []).map(x => ({ host: String(x.endpoint).split('/')[2], ua: (x.ua || '').slice(0, 60), at: x.at }))])),
    liveRides: rides.filter(r => ['requested', 'accepted', 'arrived', 'started'].includes(r.status)).sort((a, b) => b.created - a.created).slice(0, 40).map(r => ({ id: r.id, status: r.status, vehicleType: r.vehicleType, fare: r.fare, payment: r.payment, riderName: r.riderName, riderPhone: r.riderPhone, created: r.created, schedAt: r.schedAt || 0, ageMin: Math.round((Date.now() - r.created) / 60000), driver: (db.users[r.driverId] || {}).name || '', toText: r.toText || '' })), sos: rides.filter(r => r.sos && Date.now() - r.sos < 864e5).map(r => ({ id: r.id, rider: r.riderName, phone: r.riderPhone, at: r.sos, live: ['accepted', 'arrived', 'started'].includes(r.status), driver: (db.users[r.driverId] || {}).name || '' })), today: { trips: done.filter(r => (r.done || 0) >= t0).length, revenue: done.filter(r => (r.done || 0) >= t0).reduce((s, r) => s + r.fare, 0), commission: done.reduce((s, r) => s + (r.commission || 0), 0) }, online: Object.values(db.users).filter(u => u.role === 'driver' && u.online).length, pending: Object.values(db.users).filter(u => u.role === 'driver' && !u.approved && !u.rejected).length,
      rides: rides.slice(-50).reverse(), stats: { total: rides.length, done: rides.filter(r => r.status === 'completed').length, revenue: rides.filter(r => r.status === 'completed').reduce((s, r) => s + r.fare, 0) } });
  },
  'POST /api/admin/login-link': async (req, res) => {
    if (!keyOk(req)) return send(res, 401, {});
    if (limited(req, 'alink', 10, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const now = Date.now(); db.adminLinks = db.adminLinks || {};
    for (const k of Object.keys(db.adminLinks)) if (!(db.adminLinks[k].exp > now)) delete db.adminLinks[k];
    const t = crypto.randomBytes(24).toString('hex'); db.adminLinks[sha(t)] = { exp: now + 30 * 60000, kind: 'link' }; save();
    const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    return send(res, 200, { url: proto + '://' + req.headers.host + '/admin-login?t=' + t, expiresMin: 30 });
  },
  'POST /api/admin/pass-link': async (req, res) => {
    if (!keyOk(req)) return send(res, 401, {});
    if (limited(req, 'plink', 10, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const now = Date.now(); db.adminLinks = db.adminLinks || {};
    for (const k of Object.keys(db.adminLinks)) if (!(db.adminLinks[k].exp > now)) delete db.adminLinks[k];
    const t = crypto.randomBytes(24).toString('hex'); db.adminLinks[sha(t)] = { exp: now + 60 * 60000, kind: 'pass' }; save();
    const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    return send(res, 200, { url: proto + '://' + req.headers.host + '/admin-pass.html?t=' + t, expiresMin: 60 });
  },
  'POST /api/admin/pass-set': async (req, res) => {
    if (limited(req, 'pset', 15, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const b = await body(req); const t = String(b.t || ''); const pass = String(b.pass || '').trim();
    const rec = t && db.adminLinks && db.adminLinks[sha(t)];
    if (!rec || !(rec.exp > Date.now()) || rec.kind !== 'pass') return send(res, 403, { error: 'الرابط انتهى أو اتستخدم قبل كده' });
    if (pass.length < 6) return send(res, 400, { error: 'الباسورد لازم 6 حروف على الأقل' });
    if (pass.length > 64) return send(res, 400, { error: 'الباسورد طويل أوي، خليه أقل من 64 حرف' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.adminPass = { set: true, salt, hash: pbk(pass, salt), at: Date.now() };
    delete db.adminLinks[sha(t)]; save();
    const exp = Date.now() + 8 * 3600e3;
    const secure = (req.headers['x-forwarded-proto'] || 'https').split(',')[0] === 'https' ? '; Secure' : '';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': ACK + '=' + exp + '.' + ackSig(String(exp)) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800' + secure });
    res.end(JSON.stringify({ ok: true }));
  },
  'POST /api/admin/logout': async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': ACK + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    res.end(JSON.stringify({ ok: true }));
  },
};
const pauseMsg = u => 'اتوقف استقبالك للطلبات ساعة لأنك لغيت أكتر من 5 طلبات. تقدر ترجع بعد ' + Math.max(1, Math.ceil(((u.pausedUntil || 0) - Date.now()) / 60000)) + ' دقيقة';
const paused = u => (u.pausedUntil || 0) > Date.now();
const pub = u => ({ pushCount: ((db.push && db.push[u.id]) || []).length, topupPending: (db.complaints || []).some(c => c.userId === u.id && c.status === 'open' && String(c.text).startsWith('طلب شحن محفظة')), pausedUntil: u.pausedUntil || 0, id: u.id, name: u.name, phone: u.phone, role: u.role, approved: u.approved, online: u.online, car: u.car, plate: u.plate, color: u.color, vehicleType: u.vehicleType, loc: u.loc, wallet: r05(u.wallet), trialCredit: r05(u.trialCredit || 0), freeRidesLeft: u.freeRides || 0, rejected: u.rejected, completedRides: u.role === 'rider' ? completedCount(u) : completedDriverCount(u), loyaltyAvailable: loyaltyReady(u), hasPass: !!(u.pass && u.pass.set && u.pass.salt && u.pass.hash), hasPhoto: !!u.photo, hasCarPhoto: !!u.carPhoto, rating: u.ratingCount ? +(u.ratingSum / u.ratingCount).toFixed(1) : null, ratingCount: u.ratingCount || 0 });
const wd0 = r => { const d = r.driverId && db.users[r.driverId]; return { ...r, driver: d ? { id: d.id, hasPhoto: !!d.photo, hasCarPhoto: !!d.carPhoto, name: d.name, phone: d.phone, car: d.car, plate: d.plate, color: d.color, vehicleType: d.vehicleType, loc: d.loc, rating: d.ratingCount ? +(d.ratingSum / d.ratingCount).toFixed(1) : null } : null }; };
const withDriver = r => { const o = wd0(r); const dd = dispatchFor(r.id); o.reached = r.reached != null ? r.reached : ((dd && dd.pushTargets) ? dd.pushTargets.length : 0); o.expireAt = r.expireAt || 0; if (o.driver && o.driver.loc && ['accepted', 'arrived', 'started'].includes(o.status)) { const d = km(o.driver.loc, o.status === 'started' ? o.to : o.from) * 1.3; o.awayKm = +d.toFixed(1); o.etaMin = Math.max(1, Math.round(d / 30 * 60)); } return o; }; // ETA is a rough estimate: straight line x1.3 at 30 km/h

async function action(req, res, url) {
  let m;
  if ((m = url.match(/^\/api\/(avatar|carphoto)\/(\w+)$/)) && req.method === 'GET') { const d = db.users[m[2]]; const mm = d && (m[1] === 'carphoto' ? d.role === 'driver' : true) && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec((m[1] === 'carphoto' ? d.carPhoto : d.photo) || ''); if (!mm) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': mm[1], 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' }); return res.end(Buffer.from(mm[2], 'base64')); }
  // a rider or captain may replace only their own photo; the id comes from the session, never from the request
  if (url === '/api/me/photo' && req.method === 'POST') {
    const u = auth(req); if (!u) return send(res, 401, {});
    const b = await body(req);
    const mm = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+\/=]+)$/.exec(String(b.photo || ''));
    if (!mm) return send(res, 400, { error: 'الصورة مش واضحة، اختار صورة تانية' });
    if (mm[2].length > 400000) return send(res, 413, { error: 'الصورة كبيرة، اختار صورة أصغر' });
    u.photo = 'data:' + mm[1] + ';base64,' + mm[2];
    save(); return send(res, 200, pub(u));
  }
  if ((m = url.match(/^\/api\/track\/(\w+)$/)) && req.method === 'GET') { const r = Object.values(db.rides).find(x => x.share === m[1]); if (!r) return send(res, 404, { error: 'اللينك مش صحيح' }); const w = withDriver(r); return send(res, 200, { status: w.status, from: w.from, to: w.to, toText: w.toText, etaMin: w.etaMin, awayKm: w.awayKm, driver: w.driver ? { name: w.driver.name.split(' ')[0], car: w.driver.car, color: w.driver.color, plate: w.driver.plate, loc: w.driver.loc } : null }); }
  if ((m = url.match(/^\/api\/rides\/(\w+)\/(accept|arrived|start|complete|cancel|decline)$/)) && req.method === 'POST') {
    const u = auth(req); const r = db.rides[m[1]]; if (!u || !r) return send(res, 404, {});
    const a = m[2];
    if (a === 'cancel') { if (u.id !== r.riderId && u.id !== r.driverId) return send(res, 403, {}); if (['completed', 'cancelled'].includes(r.status)) return send(res, 409, {}); if (u.id === r.riderId && r.status !== 'requested') { const b = await body(req); r.cancelReason = String(b.reason || '').slice(0, 100); const rc = Object.values(db.rides).filter(x => x.riderId === u.id && x.status === 'cancelled' && x.cancelledBy === 'rider' && Date.now() - (x.cancelAt || 0) < 36e5).length; if (rc >= 3) { u.blockedUntil = Date.now() + 36e5; } } else if (u.id === r.driverId) { const b = await body(req); r.cancelReason = String(b.reason || '').slice(0, 100); }
      clearEscalation(r.id); r.cancelledBy = u.id === r.riderId ? 'rider' : 'driver'; r.cancelAt = Date.now(); r.status = 'cancelled'; (r.tl = r.tl || []).push({ s: 'cancelled', t: r.cancelAt, by: u.id === r.riderId ? 'rider' : 'driver' }); { const dC = dispatchFor(r.id); if (dC && dC.outcome === 'requested') { dC.outcome = r.cancelledBy === 'rider' ? 'rider-cancelled' : 'driver-cancelled'; dC.outcomeAt = Date.now(); } } if (u.id === r.driverId) { r.driverId = r.driverId; const dc = Object.values(db.rides).filter(x => x.driverId === u.id && x.status === 'cancelled' && x.cancelledBy === 'driver' && Date.now() - (x.cancelAt || 0) < 36e5).length; if (dc > 5) { u.pausedUntil = Date.now() + 36e5; u.online = false; } } }
    else if (a === 'decline') { if (u.role !== 'driver') return send(res, 403, {}); r.declined = r.declined || []; if (!r.declined.includes(u.id)) { r.declined.push(u.id); const dD = dispatchFor(r.id); if (dD) dD.declines = (dD.declines || 0) + 1; } save(); return send(res, 200, { ok: true }); }
    else {
      if (u.role !== 'driver' || !u.approved) return send(res, 403, { error: 'غير مسموح' });
      if (a === 'accept') { clearEscalation(r.id); if (paused(u)) return send(res, 403, { error: pauseMsg(u) }); if (r.status !== 'requested') return send(res, 409, { error: 'الرحلة اتاخدت' }); if (r.vehicleType !== u.vehicleType) return send(res, 403, { error: 'نوع المركبة مختلف' }); if (!gateOk(u)) return send(res, 403, { error: gateMsg(u) }); r.status = 'accepted'; r.driverId = u.id; (r.tl = r.tl || []).push({ s: 'accepted', t: Date.now(), d: u.id }); const dA = dispatchFor(r.id); if (dA && dA.outcome === 'requested') { dA.outcome = 'accepted'; dA.outcomeAt = Date.now(); dA.acceptedBy = u.id; } }
      else if (r.driverId !== u.id) return send(res, 403, {});
      else if (a === 'arrived' && r.status === 'accepted') { r.status = 'arrived'; (r.tl = r.tl || []).push({ s: 'arrived', t: Date.now() }); }
      else if (a === 'start' && r.status === 'arrived') { r.status = 'started'; (r.tl = r.tl || []).push({ s: 'started', t: Date.now() }); }
      else if (a === 'complete' && r.status === 'started') { r.status = 'completed'; r.done = Date.now(); (r.tl = r.tl || []).push({ s: 'completed', t: r.done }); const free = (u.freeRides || 0) > 0; r.freeRide = free; if (free) u.freeRides = u.freeRides - 1;
        r.commission = free ? 0 : r05(r.fare * COMMISSION); r.net = +(r.fare - r.commission).toFixed(2);
        u.wallet = r05((u.wallet || 0) - r.commission);
        const fromTrial = Math.min(u.trialCredit || 0, r.commission); u.trialCredit = r05((u.trialCredit || 0) - fromTrial);
        (u.tx = u.tx || []).push({ t: Date.now(), amount: -r.commission, note: free ? 'رحلة بدون عمولة (عرض الكابتن الجديد)' : 'عمولة رايدو 15٪' }); }
      else return send(res, 409, { error: 'حالة غير صالحة' });
    }
    save(); return send(res, 200, withDriver(r));
  }
  if ((m = url.match(/^\/api\/rides\/(\w+)\/(rate|sos)$/)) && req.method === 'POST') {
    const u = auth(req); const r = db.rides[m[1]]; if (!u || !r || u.id !== r.riderId) return send(res, 404, {});
    if (m[2] === 'sos') { if (!['accepted', 'arrived', 'started'].includes(r.status)) return send(res, 409, { error: 'مفيش رحلة شغالة' }); r.sos = Date.now(); save(); return send(res, 200, { ok: true }); }
    const b = await body(req), st = Math.round(+b.stars);
    if (r.status !== 'completed' || r.rating || !(st >= 1 && st <= 5)) return send(res, 409, { error: 'مش ممكن التقييم' });
    r.rating = st; r.review = String(b.comment || '').slice(0, 300); const d = db.users[r.driverId]; if (d) { d.ratingSum = (d.ratingSum || 0) + st; d.ratingCount = (d.ratingCount || 0) + 1; } save(); return send(res, 200, { ok: true });
  }
  if ((m = url.match(/^\/api\/rides\/(\w+)\/messages$/))) {
    const u = auth(req); const r = db.rides[m[1]]; if (!u || !r || (u.id !== r.riderId && u.id !== r.driverId)) return send(res, 404, {});
    r.msgs = r.msgs || [];
    if (req.method === 'POST') { if (!['accepted', 'arrived', 'started'].includes(r.status)) return send(res, 409, { error: 'الشات متاح أثناء الرحلة بس' }); if (limited(req, 'msg' + u.id, 30, 60000)) return send(res, 429, { error: 'بالراحة شوية' }); const b = await body(req); const t = String(b.text || '').trim().slice(0, 300); if (!t) return send(res, 400, {}); r.msgs.push({ from: u.id === r.riderId ? 'rider' : 'driver', text: t, t: Date.now() }); if (r.msgs.length > 100) r.msgs.shift(); save(); return send(res, 200, r.msgs); }
    if (req.method === 'GET') return send(res, 200, r.msgs);
  }
  if (req.url.startsWith('/api/admin/') && req.method === 'POST' && keyOk(req) && (m = url.match(/^\/api\/admin\/(coupons|complaints|broadcast|drivers|users|rides)(?:\/(\w+)(?:\/(\w+))?)?$/))) {
    const b = await body(req);
    if (m[1] === 'broadcast') { if (!String(b.text || '').trim()) return send(res, 400, { error: 'اكتب الرسالة' }); db.notices.push({ id: id(), to: ['driver', 'rider'].includes(b.to) ? b.to : 'all', text: String(b.text).slice(0, 300), t: Date.now() }); save(); return send(res, 200, { ok: true }); }
    if (m[1] === 'coupons') {
      if (!m[2]) { const c = String(b.code || '').trim().toUpperCase(), dsc = +b.discount; if (!/^[A-Z0-9]{3,12}$/.test(c) || !(dsc > 0 && dsc <= 500)) return send(res, 400, { error: 'بيانات الكوبون غلط' }); db.coupons[c] = { discount: dsc, active: true, firstOnly: !!b.firstOnly }; }
      else if (m[3] === 'toggle' && db.coupons[m[2]]) db.coupons[m[2]].active = !db.coupons[m[2]].active; else return send(res, 404, {});
      save(); return send(res, 200, db.coupons);
    }
    if (m[1] === 'complaints' && m[3] === 'resolve') { const c = db.complaints.find(x => x.id === m[2]); if (!c) return send(res, 404, {}); c.status = 'resolved'; save(); return send(res, 200, c); }
    if (m[1] === 'drivers' && m[2] && m[3] === 'del') { const d = db.users[m[2]]; if (!d || d.role !== 'driver') return send(res, 404, {}); if (Object.values(db.rides).some(r => r.driverId === m[2] && ['accepted', 'arrived', 'started'].includes(r.status))) return send(res, 409, { error: 'الكابتن في رحلة شغالة، اقفل الرحلات الأول' }); delete db.users[m[2]]; delete db.docs[m[2]]; Object.values(db.rides).forEach(r => { if (r.driverId === m[2]) { r.driverId = null; } }); db.complaints = (db.complaints || []).filter(c => c.userId !== m[2]); save(); return send(res, 200, { ok: true, removed: m[2] }); }
    if (m[1] === 'rides' && m[2] && m[3] === 'del') { const r = db.rides[m[2]]; if (!r) return send(res, 404, {}); if (['accepted', 'arrived', 'started'].includes(r.status)) return send(res, 409, { error: 'الرحلة شغالة، اقفلها الأول' }); delete db.rides[m[2]]; save(); return send(res, 200, { ok: true, removed: m[2] }); }
    if (m[1] === 'users' && m[2] && m[3] === 'del') { const u = db.users[m[2]]; if (!u) return send(res, 404, {}); if (Object.values(db.rides).some(r => (r.riderId === m[2] || r.driverId === m[2]) && ['accepted', 'arrived', 'started'].includes(r.status))) return send(res, 409, { error: 'الحساب في رحلة شغالة، اقفل الرحلات الأول' }); delete db.users[m[2]]; if (db.docs) delete db.docs[m[2]]; save(); return send(res, 200, { ok: true }); }
    if (m[1] === 'drivers' && m[2] && m[3] === 'credit') { const d = db.users[m[2]]; const amt = +b.amount; if (!d || !(amt > 0 && amt <= 5000)) return send(res, 400, {}); const topped = (d.tx || []).some(x => x.amount > 0); if (!topped && amt < MIN_FIRST_TOPUP) return send(res, 400, { error: 'أول شحن للكابتن لازم يكون 100 جنيه على الأقل' }); d.wallet = r05((d.wallet || 0) + amt); (d.tx = d.tx || []).push({ t: Date.now(), amount: r05(amt), note: 'شحن من الإدارة (تجريبي)' }); (db.complaints || []).filter(c => c.userId === d.id && c.status === 'open' && String(c.text).startsWith('طلب شحن محفظة')).forEach(c => { c.status = 'resolved'; c.resolvedAt = Date.now(); }); save(); return send(res, 200, pub(d)); }
  }
  if ((m = url.match(/^\/api\/admin\/docs\/(\w+)$/)) && req.method === 'GET') {
    if (!keyOk(req)) return send(res, 401, {});
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    return send(res, 200, { ...(db.docs[m[1]] || {}), photo: (db.users[m[1]] && db.users[m[1]].photo) || '', carPhoto: (db.users[m[1]] && db.users[m[1]].carPhoto) || '' });
  }
  if ((m = url.match(/^\/api\/admin\/users\/(\w+)\/pass-link$/)) && req.method === 'POST') {
    if (!keyOk(req)) return send(res, 401, {});
    const d = db.users[m[1]]; if (!d) return send(res, 404, {});
    const bb = await body(req).catch(() => ({})); const mins = Math.min(1440, Math.max(5, +bb.minutes || 720));
    const t = id() + id(); db.loginLinks = db.loginLinks || {};
    db.loginLinks[sha(t)] = { uid: d.id, kind: 'userpass', exp: Date.now() + mins * 60000 }; save();
    const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    return send(res, 200, { url: proto + '://' + req.headers.host + '/pass-set?t=' + t, expiresMin: mins });
  }
  if ((m = url.match(/^\/api\/admin\/drivers\/(\w+)\/link$/)) && req.method === 'POST') {
    if (!keyOk(req)) return send(res, 401, {});
    const d = db.users[m[1]]; if (!d || d.role !== 'driver') return send(res, 404, {});
    const t = id() + id(); db.loginLinks = db.loginLinks || {};
    db.loginLinks[sha(t)] = { uid: d.id, kind: 'driver', exp: Date.now() + 30 * 60000 }; save();
    const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    return send(res, 200, { url: proto + '://' + req.headers.host + '/driver-login?t=' + t, expiresMin: 30 });
  }
  if ((m = url.match(/^\/api\/admin\/drivers\/(\w+)\/(approve|block|reject)$/)) && req.method === 'POST') {
    if (!keyOk(req)) return send(res, 401, {});
    const d = db.users[m[1]]; if (!d) return send(res, 404, {}); d.approved = m[2] === 'approve'; d.rejected = m[2] === 'reject'; if (!d.approved) d.online = false; save(); return send(res, 200, pub(d));
  }
  return false;
}

// one-time passcode setup link for a captain or rider: GET only shows the form (a WhatsApp preview must not burn it), the POST saves the passcode
async function userPassPage(req, res) {
  const t = new URL(req.url, 'http://x').searchParams.get('t') || '';
  const rec = t && db.loginLinks && db.loginLinks[sha(t)];
  const live = !!(rec && rec.exp > Date.now() && rec.kind === 'userpass' && db.users[rec.uid]);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  const head = '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="color-scheme" content="only light"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>رايدو - باسورد</title><link rel="icon" href="/favicon.png"><meta name="theme-color" content="#2b2f33"><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;800;900&display=swap" rel="stylesheet"><link rel="stylesheet" href="/shared.css?v=9"><header><span>رايدو</span></header><main style="max-width:460px;margin:0 auto">';
  if (!live) return res.end(head + '<h1>الرابط انتهى</h1><p class="sub">الرابط ده اتستخدم قبل كده أو خلص وقته. اطلب من الإدارة رابط جديد.</p></main></body></html>');
  res.end(head + '<h1 style="font-size:24px">اختار باسورد ليك</h1><p class="sub">بعد كده هتدخل برقم موبايلك والباسورد ده من أي موبايل، من غير كود ولا رسالة.</p><div id="form"><label>الباسورد الجديد</label><input id="p1" type="password" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="6 حروف على الأقل"><label>اكتبه تاني</label><input id="p2" type="password" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="نفس الباسورد"><button onclick="save()">احفظ الباسورد</button><div id="m" class="hint"></div></div><script>const T=' + JSON.stringify(t) + ';async function save(){const a=document.getElementById("p1").value.trim(),b=document.getElementById("p2").value.trim(),m=document.getElementById("m");if(a.length<6)return m.textContent="الباسورد لازم 6 حروف على الأقل";if(a!==b)return m.textContent="الباسوردين مش زي بعض";const r=await fetch("/pass-set",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({t:T,pass:a})});const j=await r.json().catch(()=>({}));if(!r.ok)return m.textContent=j.error||"حصلت مشكلة";try{localStorage.setItem("rydo_token_"+j.role,j.token);}catch(e){}m.textContent="تم ✓";location.replace(j.role==="driver"?"/driver.html":"/rider.html");}<\/script></main></body></html>');
}

// one-time captain login link: GET only shows a button (a WhatsApp preview must not burn it), the POST behind it signs the captain in
async function driverLoginPage(req, res) {
  const t = new URL(req.url, 'http://x').searchParams.get('t') || '';
  const rec = t && db.loginLinks && db.loginLinks[sha(t)];
  const live = !!(rec && rec.exp > Date.now() && rec.kind === 'driver' && db.users[rec.uid]);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  const head = '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="color-scheme" content="only light"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>رايدو - دخول</title><link rel="icon" href="/favicon.png"><meta name="theme-color" content="#2b2f33"><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;800;900&display=swap" rel="stylesheet"><link rel="stylesheet" href="/shared.css?v=9"><header><span>رايدو</span></header><main style="max-width:460px;margin:0 auto;text-align:center">';
  if (!live) return res.end(head + '<h1>الرابط انتهى</h1><p class="sub">الرابط ده اتستخدم قبل كده أو خلص وقته. اطلب من الإدارة رابط جديد.</p></main></body></html>');
  res.end(head + '<h1>دخول حساب الكابتن</h1><p class="sub">دوس دخول وهتفتح على حسابك على طول. الرابط ده بيتستخدم مرة واحدة.</p><button id="b" onclick="go()">دخول</button><p id="m" class="hint"></p><script>const T=' + JSON.stringify(t) + ';async function go(){const b=document.getElementById("b");b.disabled=true;const r=await fetch("/driver-login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({t:T})});if(r.ok){const j=await r.json();try{localStorage.setItem("rydo_token_driver",j.token);}catch(e){}return location.replace("/driver.html");}const j=await r.json().catch(()=>({}));document.getElementById("m").textContent=j.error||"الرابط انتهى أو اتستخدم قبل كده";b.disabled=false;}<\/script></main></body></html>');
}

const app = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (url === '/pass-set') {
      if (req.method === 'POST') {
        const b = await body(req); const tt = String(b.t || ''), pass = String(b.pass || '').trim();
        const rec = tt && db.loginLinks && db.loginLinks[sha(tt)];
        if (!rec || !(rec.exp > Date.now()) || rec.kind !== 'userpass') return send(res, 410, { error: 'الرابط انتهى أو اتستخدم قبل كده' });
        if (pass.length < 6) return send(res, 400, { error: 'الباسورد لازم 6 حروف على الأقل' });
        if (pass.length > 64) return send(res, 400, { error: 'الباسورد طويل أوي، خليه أقل من 64 حرف' });
        const u = db.users[rec.uid]; if (!u) { delete db.loginLinks[sha(tt)]; save(); return send(res, 404, { error: 'الحساب مش موجود' }); }
        const salt = crypto.randomBytes(16).toString('hex');
        u.pass = { set: true, salt, hash: pbk(pass, salt), at: Date.now() };
        delete db.loginLinks[sha(tt)]; save();
        return send(res, 200, { ok: true, token: u.token, role: u.role });
      }
      return userPassPage(req, res);
    }
    if (url === '/driver-login') {
      if (req.method === 'POST') {
        const b = await body(req); const tt = String(b.t || '');
        const rec = tt && db.loginLinks && db.loginLinks[sha(tt)];
        if (!rec || !(rec.exp > Date.now()) || rec.kind !== 'driver') return send(res, 410, { error: 'الرابط انتهى أو اتستخدم قبل كده' });
        const u = db.users[rec.uid]; if (!u || u.role !== 'driver') { delete db.loginLinks[sha(tt)]; save(); return send(res, 404, { error: 'الحساب مش موجود' }); }
        delete db.loginLinks[sha(tt)]; save();
        return send(res, 200, { ok: true, token: u.token, name: u.name });
      }
      return driverLoginPage(req, res);
    }
    if (url === '/admin-login') {
      if (req.method === 'POST') {
        const b = await body(req); const tt = String(b.t || '');
        const rec = tt && db.adminLinks && db.adminLinks[sha(tt)];
        if (!rec || !(rec.exp > Date.now()) || rec.kind === 'pass') return send(res, 410, { error: 'الرابط انتهى أو اتستخدم قبل كده' });
        delete db.adminLinks[sha(tt)]; save();
        const exp = Date.now() + 8 * 3600e3;
        const secure = (req.headers['x-forwarded-proto'] || 'https').split(',')[0] === 'https' ? '; Secure' : '';
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Set-Cookie': ACK + '=' + exp + '.' + ackSig(String(exp)) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800' + secure });
        return res.end(JSON.stringify({ ok: true }));
      }
      // GET only looks: opening the link, or a WhatsApp link preview fetching it, must never burn the token
      const t = new URL(req.url, 'http://x').searchParams.get('t') || '';
      const rec = t && db.adminLinks && db.adminLinks[sha(t)];
      const live = !!(rec && rec.exp > Date.now() && rec.kind !== 'pass');
      const inner = live
        ? '<h1>دخول لوحة الإدارة</h1><p class="sub">دوس دخول وهتفتح على الكباتن على طول. الرابط ده بيتستخدم مرة واحدة.</p><button id="b" onclick="go()">دخول</button><p id="m" class="hint"></p>'
        : '<h1>الرابط انتهى</h1><p class="sub">الرابط ده انتهى أو اتستخدم قبل كده. اطلب رابط جديد.</p><a class="hint" href="/admin.html">لوحة الإدارة</a>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="color-scheme" content="only light"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>رايدو - دخول</title><link rel="icon" href="/favicon.png"><meta name="theme-color" content="#2b2f33"><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;800;900&display=swap" rel="stylesheet"><link rel="stylesheet" href="shared.css?v=9"><header><span>رايدو</span></header><main style="max-width:460px;margin:0 auto">' + inner + '</main><script>const T=' + JSON.stringify(t) + ';async function go(){const b=document.getElementById("b");b.disabled=true;const r=await fetch("/admin-login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({t:T})});if(r.ok)return location.replace("/admin.html");const j=await r.json().catch(()=>({}));document.getElementById("m").textContent=j.error||"الرابط انتهى أو اتستخدم قبل كده";b.disabled=false;}<\/script></body></html>');
    }
    if (url.startsWith('/api/')) {
      const h = routes[req.method + ' ' + url];
      if (h) return await h(req, res);
      if ((await action(req, res, url)) !== false) return;
      return send(res, 404, { error: 'not found' });
    }
    let f = url === '/' ? '/index.html' : url; if (f.endsWith('/')) f += 'index.html';
    const p = path.join(__dirname, 'public', path.normalize(f).replace(/^(\.\.[/\\])+/, ''));
    if (!p.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream', 'Cache-Control': /\.(png|webmanifest)$/.test(p) ? 'public, max-age=3600' : 'no-cache, must-revalidate' }); fs.createReadStream(p).pipe(res);
  } catch (e) { console.error(e); send(res, 500, { error: 'server' }); }
});
async function shutdown() { clearTimeout(persistTimer); if (neonOn) { try { await persistLoop(); console.log('final persist done'); } catch (e) { console.error('final persist failed:', e.message); } } process.exit(0); }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
function applyCaptainTrial() {
  if (db.trialMigrated) return;
  Object.values(db.users).filter(u => u.role === 'driver').forEach(u => {
    u.wallet = r05((u.wallet || 0) + TRIAL_CREDIT);
    u.trialCredit = r05((u.trialCredit || 0) + TRIAL_CREDIT);
    if (u.freeRides === undefined) u.freeRides = TRIAL_FREE_RIDES;
    (u.tx = u.tx || []).push({ t: Date.now(), amount: TRIAL_CREDIT, note: 'رصيد تجريبي من رايدو' });
  });
  db.trialMigrated = true; save();
}
initDb().catch(e => {
  // Never serve stale local data to captains and riders when Neon is configured: a ride or wallet answer from an old copy is worse than a boot that fails.
  if (DBURL) { console.error('FATAL: neon unreachable after retries, refusing to start on local data.json:', e.message); process.exit(1); }
  console.error('persistence: local data.json only (no DATABASE_URL):', e.message); neonOn = false;
}).finally(() => {
  try { applyCaptainTrial(); } catch (e) { console.error('trial migration failed:', e.message); }
  try { Object.values(db.users).filter(u => u.role === 'driver' && u.online && !gateOk(u)).forEach(u => { u.online = false; }); save(); } catch (e) { console.error('online sweep failed:', e.message); }
  try { ensureVapid(); } catch (e) { console.error('push init failed:', e.message); }
  app.listen(PORT, () => console.log('Rydo running on http://localhost:' + PORT + ' (db: ' + (neonOn ? 'neon' : 'file') + ')'));
});
