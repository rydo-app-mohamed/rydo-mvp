// Rydo MVP backend - zero dependencies. Run: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const DB = path.join(__dirname, 'data.json');
let db = { users: {}, rides: {}, docs: {}, complaints: [], coupons: { RAYDO10: { discount: 10, active: true, firstOnly: true } }, notices: [] };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
db.docs = db.docs || {}; db.complaints = db.complaints || []; db.notices = db.notices || []; db.coupons = db.coupons || { RAYDO10: { discount: 10, active: true, firstOnly: true } };
const save = () => fs.writeFileSync(DB, JSON.stringify(db));
const id = () => crypto.randomBytes(6).toString('hex');
// Demo data: when the data file is empty (free host restarted), recreate a small demo. Turn off with SEED_DEMO=0.
if (!Object.keys(db.users).length && process.env.SEED_DEMO !== '0') {
  const now = Date.now(), px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const rid = id(), did = id();
  db.users[rid] = { id: rid, phone: '01000000000', name: 'راكب ديمو', role: 'rider', token: id() + id(), approved: true, online: false, wallet: 0, tx: [] };
  db.users[did] = { id: did, phone: '01000000001', name: 'كابتن ديمو', role: 'driver', token: id() + id(), approved: true, online: false, car: 'لانسر', plate: 'ف ي م 123', color: 'أبيض', vehicleType: 'car', wallet: 170, tx: [{ t: now, amount: 200, note: 'رصيد تجريبي' }, { t: now, amount: -30, note: 'عمولة رايدو ١٠٪ (ديمو)' }], rejected: false, ratingSum: 9, ratingCount: 2 };
  db.docs[did] = { idFront: px, idBack: px, license: px };
  [['ديمو: وسط البلد', 4, 40], ['ديمو: قارون', 0, 120]].forEach(([t, km, fare], i) => { const r = id(); db.rides[r] = { id: r, riderId: rid, riderName: 'راكب ديمو', riderPhone: '01000000000', from: { lat: 29.3084, lng: 30.8428 }, to: { lat: 29.33, lng: 30.86 }, fromText: '', toText: t, km, vehicleType: 'car', fare, fareBefore: fare, discount: 0, payment: 'cash', status: 'completed', driverId: did, commission: fare * 0.1, rating: 5, created: now - 3600000 * (i + 2), done: now - 3600000 * (i + 2) }; });
  try { save(); } catch {}
}
try { const I = require('./icons.js'); for (const [k, v] of Object.entries(I)) { const p = path.join(__dirname, 'public', k); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(v, 'base64')); } } catch (e) { console.log('icons skipped', e.message); }
const PRICE = { car: { base: 12, perKm: 4, min: 22 }, moto: { base: 6, perKm: 2, min: 12 } }; // EGP, from the owner's spec; real road distance is ~1.3x straight line
const PLACES = { // fixed-price trips (car). Coordinates are approximate, check before launch.
  qarun: { name: 'قارون', label: 'قارون (ذهاب فقط)', lat: 29.4667, lng: 30.6167, fare: 150 },
  rayan: { name: 'وادي الريان', label: 'وادي الريان (ذهاب فقط)', lat: 29.2, lng: 30.4, fare: 350 },
  rayan_rt: { name: 'وادي الريان', label: 'وادي الريان (ذهاب وعودة مع انتظار ساعة)', lat: 29.2, lng: 30.4, fare: 450 } };
const COMMISSION = 0.10, MIN_WALLET = 20, START_WALLET = 200; // simulated bookkeeping only, no real money
const OTP_CODE = process.env.OTP_CODE || '1234'; // SIMULATED code for the free test. Real SMS needs a provider.
const VT = ['car', 'moto'];
const km = (a, b) => { const R = 6371, r = x => x * Math.PI / 180;
  const dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa/2)**2 + Math.cos(r(a.lat))*Math.cos(r(b.lat))*Math.sin(dLo/2)**2;
  return 2 * R * Math.asin(Math.sqrt(h)); };
const fare = (d, t) => { const p = PRICE[t] || PRICE.car; return Math.max(p.min, Math.round(p.base + p.perKm * d)); };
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
const keyOk = req => { let h = String(req.headers['x-admin-key'] || ''); try { h = decodeURIComponent(h); } catch { } return sha(h.trim()) === ADMIN_HASH; };
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const routes = {
  'POST /api/otp/send': async (req, res) => { if (limited(req, 'otp', 20, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' }); const b = await body(req); if (!/^01\d{9}$/.test(b.phone || '')) return send(res, 400, { error: 'رقم الموبايل غير صحيح' }); send(res, 200, { sent: true, demo: true, demo_code: OTP_CODE }); },
  'POST /api/register': async (req, res) => {
    if (limited(req, 'reg', 20, 60000)) return send(res, 429, { error: 'محاولات كتير، استنى دقيقة' });
    const b = await body(req);
    if (!b.phone || !b.name || !['rider', 'driver'].includes(b.role)) return send(res, 400, { error: 'بيانات ناقصة' });
    if (!/^01\d{9}$/.test(b.phone)) return send(res, 400, { error: 'رقم الموبايل غير صحيح' });
    if (String(b.otp || '') !== OTP_CODE && !b.resume) return send(res, 400, { error: 'كود التأكيد غلط' });
    let u = Object.values(db.users).find(x => x.phone === b.phone && x.role === b.role);
    if (b.resume && !u) return send(res, 401, {});
    if (!u) {
      if (b.role === 'driver') {
        if (!VT.includes(b.vehicleType) || !b.car || !b.plate) return send(res, 400, { error: 'اكمل بيانات العربية' });
        if (!b.docs || !b.docs.idFront || !b.docs.idBack || !b.docs.license) return send(res, 400, { error: 'لازم ترفع صورة البطاقة (وش وضهر) والرخصة' });
      }
      u = { id: id(), phone: b.phone, name: b.name, role: b.role, token: id() + id(), approved: b.role === 'rider' || process.env.AUTO_APPROVE === '1', online: false,
        car: b.car || '', plate: b.plate || '', color: b.color || '', vehicleType: b.role === 'driver' ? b.vehicleType : '', wallet: b.role === 'driver' ? START_WALLET : 0, tx: b.role === 'driver' ? [{ t: Date.now(), amount: START_WALLET, note: 'رصيد تجريبي' }] : [], rejected: false, ratingSum: 0, ratingCount: 0 };
      db.users[u.id] = u;
      if (b.role === 'driver' && !['idFront', 'idBack', 'license'].every(k => /^data:image\/(jpeg|png|webp);base64,/.test(String(b.docs[k])))) return send(res, 400, { error: 'الصور لازم تكون JPG أو PNG' });
      if (b.role === 'driver') db.docs[u.id] = { idFront: String(b.docs.idFront).slice(0, 2e6), idBack: String(b.docs.idBack).slice(0, 2e6), license: String(b.docs.license).slice(0, 2e6) };
    }
    save(); send(res, 200, { token: u.token, user: pub(u) });
  },
  'GET /api/me': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); send(res, 200, pub(u)); },
  'GET /api/config': async (req, res) => send(res, 200, { testMode: process.env.AUTO_APPROVE === '1', mapboxToken: process.env.MAPBOX_TOKEN || '' }),
  'POST /api/estimate': async (req, res) => { const b = await body(req); const rd = await roadKm(b.from, b.to), d = rd.km; send(res, 200, { km: +d.toFixed(1), road: rd.road, fares: { car: fare(d, 'car'), moto: fare(d, 'moto') }, places: Object.fromEntries(Object.entries(PLACES).map(([k, v]) => [k, { label: v.label, fare: v.fare, lat: v.lat, lng: v.lng }])) }); },
  'POST /api/rides': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'rider') return send(res, 401, {});
    const b = await body(req);
    if (u.blockedUntil > Date.now()) return send(res, 429, { error: 'كتر الإلغاء. جرب تاني بعد ساعة' });
    if (Object.values(db.rides).some(r => r.riderId === u.id && ['requested', 'accepted', 'arrived', 'started'].includes(r.status))) return send(res, 409, { error: 'عندك رحلة شغالة' });
    let vtype = b.vehicleType, to = b.to, fx = null;
    if (b.fixed) { fx = PLACES[b.fixed]; if (!fx) return send(res, 400, { error: 'وجهة غير معروفة' }); vtype = 'car'; to = { lat: fx.lat, lng: fx.lng }; }
    if (!VT.includes(vtype)) return send(res, 400, { error: 'اختار نوع المركبة' });
    const d = (await roadKm(b.from, to)).km;
    let f = fx ? fx.fare : fare(d, vtype), discount = 0, coupon = '';
    const code = String(b.coupon || '').trim().toUpperCase();
    if (code) {
      const c = db.coupons[code]; u.used = u.used || [];
      if (!c || !c.active) return send(res, 400, { error: 'الكوبون غير صحيح أو موقوف' });
      if (u.used.includes(code)) return send(res, 400, { error: 'استخدمت الكوبون ده قبل كده' });
      if (c.firstOnly && Object.values(db.rides).some(x => x.riderId === u.id && x.status !== 'cancelled')) return send(res, 400, { error: 'الكوبون ده لأول رحلة بس' });
      discount = Math.min(c.discount, f); coupon = code;
    }
    let schedAt = 0; if (b.schedAt) { schedAt = Number(b.schedAt); if (!(schedAt >= Date.now() + 14 * 60000 && schedAt <= Date.now() + 7 * 86400e3)) return send(res, 400, { error: 'ميعاد الرحلة لازم يكون بعد ربع ساعة على الأقل وفي خلال ٧ أيام' }); }
    const pm = b.payment === 'vodafone' ? 'vodafone' : 'cash';
    const r = { id: id(), riderId: u.id, riderName: u.name, riderPhone: u.phone, from: b.from, to, fromText: b.fromText || '', toText: fx ? fx.name : (b.toText || ''), km: +d.toFixed(1), vehicleType: vtype, fixed: b.fixed || '', fareBefore: f, discount, coupon, fare: f - discount, payment: pm, status: 'requested', schedAt, share: id() + id(), driverId: null, created: Date.now() };
    if (coupon) u.used.push(coupon);
    db.rides[r.id] = r; save(); send(res, 200, r);
  },
  'GET /api/rides/current': async (req, res) => {
    const u = auth(req); if (!u) return send(res, 401, {});
    const r = Object.values(db.rides).filter(x => (u.role === 'rider' ? x.riderId : x.driverId) === u.id && ['requested', 'accepted', 'arrived', 'started'].includes(x.status)).pop();
    send(res, 200, r ? withDriver(r) : null);
  },
  'GET /api/rides/open': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {});
    if (!u.approved) return send(res, 403, { error: 'حسابك مستني موافقة الإدارة' });
    if ((u.wallet || 0) < MIN_WALLET) return send(res, 403, { error: 'رصيد محفظتك أقل من ٢٠ جنيه. اشحن علشان تستقبل طلبات جديدة' });
    const url = new URL(req.url, 'http://x'); const near = u.loc;
    const list = Object.values(db.rides).filter(r => r.status === 'requested' && r.vehicleType === u.vehicleType && (r.schedAt ? (Date.now() >= r.schedAt - 30 * 60000 && Date.now() < r.schedAt + 15 * 60000) : Date.now() - r.created < 10 * 60000))
      .map(r => ({ ...r, away: near ? +km(near, r.from).toFixed(1) : null })).sort((a, b) => (a.away ?? 0) - (b.away ?? 0));
    send(res, 200, list);
  },
  'POST /api/driver/online': async (req, res) => { const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {}); const b = await body(req); u.online = !!b.online; save(); send(res, 200, pub(u)); },
  'POST /api/driver/location': async (req, res) => { const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {}); const b = await body(req); u.loc = { lat: b.lat, lng: b.lng, t: Date.now() }; send(res, 200, { ok: true }); },
  'GET /api/rides/history': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); send(res, 200, Object.values(db.rides).filter(x => (u.role === 'rider' ? x.riderId : x.driverId) === u.id && ['completed', 'cancelled'].includes(x.status)).slice(-30).reverse().map(withDriver)); },
  'GET /api/driver/summary': async (req, res) => {
    const u = auth(req); if (!u || u.role !== 'driver') return send(res, 401, {});
    const t0 = day0(), mine = Object.values(db.rides).filter(x => x.driverId === u.id && x.status === 'completed' && (x.done || 0) >= t0);
    send(res, 200, { wallet: u.wallet || 0, minWallet: MIN_WALLET, todayTrips: mine.length, todayGross: mine.reduce((s, x) => s + x.fare, 0), todayNet: mine.reduce((s, x) => s + x.fare - (x.commission || 0), 0), rating: u.ratingCount ? +(u.ratingSum / u.ratingCount).toFixed(1) : null, ratingCount: u.ratingCount || 0, tx: (u.tx || []).slice(-20).reverse() });
  },
  'GET /api/notices': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); send(res, 200, db.notices.filter(n => (n.to === 'all' || n.to === u.role) && Date.now() - n.t < 86400e3).slice(-3).reverse()); },
  'POST /api/complaints': async (req, res) => { const u = auth(req); if (!u) return send(res, 401, {}); const b = await body(req); if (!String(b.text || '').trim()) return send(res, 400, { error: 'اكتب الشكوى' }); db.complaints.push({ id: id(), userId: u.id, name: u.name, role: u.role, rideId: b.rideId || '', text: String(b.text).slice(0, 500), status: 'open', t: Date.now() }); save(); send(res, 200, { ok: true }); },
  'GET /api/admin/data': async (req, res) => {
    if (!keyOk(req)) return send(res, 401, {});
    const rides = Object.values(db.rides);
    const t0 = day0(), done = rides.filter(r => r.status === 'completed');
    send(res, 200, { drivers: Object.values(db.users).filter(u => u.role === 'driver').map(pub), riders: Object.values(db.users).filter(u => u.role === 'rider').length, complaints: db.complaints.slice(-30).reverse(), coupons: db.coupons, sos: rides.filter(r => r.sos && ['accepted', 'arrived', 'started'].includes(r.status)).map(r => ({ id: r.id, rider: r.riderName, phone: r.riderPhone })), today: { trips: done.filter(r => (r.done || 0) >= t0).length, revenue: done.filter(r => (r.done || 0) >= t0).reduce((s, r) => s + r.fare, 0), commission: done.reduce((s, r) => s + (r.commission || 0), 0) }, online: Object.values(db.users).filter(u => u.role === 'driver' && u.online).length, pending: Object.values(db.users).filter(u => u.role === 'driver' && !u.approved && !u.rejected).length,
      rides: rides.slice(-50).reverse(), stats: { total: rides.length, done: rides.filter(r => r.status === 'completed').length, revenue: rides.filter(r => r.status === 'completed').reduce((s, r) => s + r.fare, 0) } });
  },
};
const pub = u => ({ id: u.id, name: u.name, phone: u.phone, role: u.role, approved: u.approved, online: u.online, car: u.car, plate: u.plate, color: u.color, vehicleType: u.vehicleType, loc: u.loc, wallet: u.wallet, rejected: u.rejected, rating: u.ratingCount ? +(u.ratingSum / u.ratingCount).toFixed(1) : null, ratingCount: u.ratingCount || 0 });
const wd0 = r => { const d = r.driverId && db.users[r.driverId]; return { ...r, driver: d ? { name: d.name, phone: d.phone, car: d.car, plate: d.plate, color: d.color, vehicleType: d.vehicleType, loc: d.loc, rating: d.ratingCount ? +(d.ratingSum / d.ratingCount).toFixed(1) : null } : null }; };
const withDriver = r => { const o = wd0(r); if (o.driver && o.driver.loc && ['accepted', 'arrived', 'started'].includes(o.status)) { const d = km(o.driver.loc, o.status === 'started' ? o.to : o.from) * 1.3; o.awayKm = +d.toFixed(1); o.etaMin = Math.max(1, Math.round(d / 30 * 60)); } return o; }; // ETA is a rough estimate: straight line x1.3 at 30 km/h

async function action(req, res, url) {
  let m;
  if ((m = url.match(/^\/api\/track\/(\w+)$/)) && req.method === 'GET') { const r = Object.values(db.rides).find(x => x.share === m[1]); if (!r) return send(res, 404, { error: 'اللينك مش صحيح' }); const w = withDriver(r); return send(res, 200, { status: w.status, from: w.from, to: w.to, toText: w.toText, etaMin: w.etaMin, awayKm: w.awayKm, driver: w.driver ? { name: w.driver.name.split(' ')[0], car: w.driver.car, color: w.driver.color, plate: w.driver.plate, loc: w.driver.loc } : null }); }
  if ((m = url.match(/^\/api\/rides\/(\w+)\/(accept|arrived|start|complete|cancel)$/)) && req.method === 'POST') {
    const u = auth(req); const r = db.rides[m[1]]; if (!u || !r) return send(res, 404, {});
    const a = m[2];
    if (a === 'cancel') { if (u.id !== r.riderId && u.id !== r.driverId) return send(res, 403, {}); if (['completed', 'cancelled'].includes(r.status)) return send(res, 409, {}); if (u.id === r.riderId && r.status !== 'requested') { const b = await body(req); r.cancelReason = String(b.reason || '').slice(0, 100); const rc = Object.values(db.rides).filter(x => x.riderId === u.id && x.status === 'cancelled' && x.cancelledBy === 'rider' && Date.now() - (x.cancelAt || 0) < 36e5).length; if (rc >= 3) { u.blockedUntil = Date.now() + 36e5; } } else if (u.id === r.driverId) { const b = await body(req); r.cancelReason = String(b.reason || '').slice(0, 100); }
      r.cancelledBy = u.id === r.riderId ? 'rider' : 'driver'; r.cancelAt = Date.now(); r.status = 'cancelled'; if (u.id === r.driverId) r.driverId = r.driverId; }
    else {
      if (u.role !== 'driver' || !u.approved) return send(res, 403, { error: 'غير مسموح' });
      if (a === 'accept') { if (r.status !== 'requested') return send(res, 409, { error: 'الرحلة اتاخدت' }); if (r.vehicleType !== u.vehicleType) return send(res, 403, { error: 'نوع المركبة مختلف' }); r.status = 'accepted'; r.driverId = u.id; }
      else if (r.driverId !== u.id) return send(res, 403, {});
      else if (a === 'arrived' && r.status === 'accepted') r.status = 'arrived';
      else if (a === 'start' && r.status === 'arrived') r.status = 'started';
      else if (a === 'complete' && r.status === 'started') { r.status = 'completed'; r.done = Date.now(); r.commission = Math.round(r.fare * COMMISSION * 100) / 100; u.wallet = Math.round(((u.wallet || 0) - r.commission) * 100) / 100; (u.tx = u.tx || []).push({ t: Date.now(), amount: -r.commission, note: 'عمولة رايدو ١٠٪' }); }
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
  if ((m = url.match(/^\/api\/rides\/(\w+)\/rate-rider$/)) && req.method === 'POST') {
    const u = auth(req); const r = db.rides[m[1]]; if (!u || !r || u.id !== r.driverId) return send(res, 404, {});
    const b = await body(req), st = Math.round(+b.stars);
    if (r.status !== 'completed' || r.riderRating || !(st >= 1 && st <= 5)) return send(res, 409, { error: 'مش ممكن التقييم' });
    r.riderRating = st; const rd = db.users[r.riderId]; if (rd) { rd.ratingSum = (rd.ratingSum || 0) + st; rd.ratingCount = (rd.ratingCount || 0) + 1; } save(); return send(res, 200, { ok: true });
  }
  if ((m = url.match(/^\/api\/rides\/(\w+)\/messages$/))) {
    const u = auth(req); const r = db.rides[m[1]]; if (!u || !r || (u.id !== r.riderId && u.id !== r.driverId)) return send(res, 404, {});
    r.msgs = r.msgs || [];
    if (req.method === 'POST') { if (!['accepted', 'arrived', 'started'].includes(r.status)) return send(res, 409, { error: 'الشات متاح أثناء الرحلة بس' }); if (limited(req, 'msg' + u.id, 30, 60000)) return send(res, 429, { error: 'بالراحة شوية' }); const b = await body(req); const t = String(b.text || '').trim().slice(0, 300); if (!t) return send(res, 400, {}); r.msgs.push({ from: u.id === r.riderId ? 'rider' : 'driver', text: t, t: Date.now() }); if (r.msgs.length > 100) r.msgs.shift(); save(); return send(res, 200, r.msgs); }
    if (req.method === 'GET') return send(res, 200, r.msgs);
  }
  if (req.url.startsWith('/api/admin/') && req.method === 'POST' && keyOk(req) && (m = url.match(/^\/api\/admin\/(coupons|complaints|broadcast|drivers)(?:\/(\w+)(?:\/(\w+))?)?$/))) {
    const b = await body(req);
    if (m[1] === 'broadcast') { if (!String(b.text || '').trim()) return send(res, 400, { error: 'اكتب الرسالة' }); db.notices.push({ id: id(), to: ['driver', 'rider'].includes(b.to) ? b.to : 'all', text: String(b.text).slice(0, 300), t: Date.now() }); save(); return send(res, 200, { ok: true }); }
    if (m[1] === 'coupons') {
      if (!m[2]) { const c = String(b.code || '').trim().toUpperCase(), dsc = +b.discount; if (!/^[A-Z0-9]{3,12}$/.test(c) || !(dsc > 0 && dsc <= 500)) return send(res, 400, { error: 'بيانات الكوبون غلط' }); db.coupons[c] = { discount: dsc, active: true, firstOnly: !!b.firstOnly }; }
      else if (m[3] === 'toggle' && db.coupons[m[2]]) db.coupons[m[2]].active = !db.coupons[m[2]].active; else return send(res, 404, {});
      save(); return send(res, 200, db.coupons);
    }
    if (m[1] === 'complaints' && m[3] === 'resolve') { const c = db.complaints.find(x => x.id === m[2]); if (!c) return send(res, 404, {}); c.status = 'resolved'; save(); return send(res, 200, c); }
    if (m[1] === 'drivers' && m[2] && m[3] === 'credit') { const d = db.users[m[2]]; const amt = +b.amount; if (!d || !(amt > 0 && amt <= 5000)) return send(res, 400, {}); d.wallet = (d.wallet || 0) + amt; (d.tx = d.tx || []).push({ t: Date.now(), amount: amt, note: 'شحن من الإدارة (تجريبي)' }); save(); return send(res, 200, pub(d)); }
  }
  if ((m = url.match(/^\/api\/admin\/docs\/(\w+)$/)) && req.method === 'GET') {
    if (!keyOk(req)) return send(res, 401, {});
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    return send(res, 200, db.docs[m[1]] || {});
  }
  if ((m = url.match(/^\/api\/admin\/drivers\/(\w+)\/(approve|block|reject)$/)) && req.method === 'POST') {
    if (!keyOk(req)) return send(res, 401, {});
    const d = db.users[m[1]]; if (!d) return send(res, 404, {}); d.approved = m[2] === 'approve'; d.rejected = m[2] === 'reject'; if (!d.approved) d.online = false; save(); return send(res, 200, pub(d));
  }
  return false;
}

http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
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
}).listen(PORT, () => console.log('Rydo running on http://localhost:' + PORT));
