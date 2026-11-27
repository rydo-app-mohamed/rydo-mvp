const $ = s => document.querySelector(s);
const ST = { requested: 'بندور على سواق...', accepted: 'السواق في الطريق ليك', arrived: 'السواق وصل', started: 'الرحلة شغالة', completed: 'الرحلة خلصت', cancelled: 'اتلغت' };
const TK = 'rydo_token_' + ROLE, PK = 'rydo_profile_' + ROLE; // separate session per role
let TOKEN = localStorage.getItem(TK);
// The free test server forgets data when it sleeps/restarts. If our token is no longer known,
// silently register again with the saved profile and retry once.
async function reRegister() {
  const pr = JSON.parse(localStorage.getItem(PK) || 'null'); if (!pr) return false;
  const r = await fetch('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pr) });
  if (!r.ok) return false; const j = await r.json(); TOKEN = j.token; localStorage.setItem(TK, TOKEN); return true;
}
async function api(p, method = 'GET', data, retried) {
  let r;
  try { r = await fetch(p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: data ? JSON.stringify(data) : undefined }); }
  catch (e) { throw new Error('مفيش اتصال بالسيرفر، حاول تاني'); }
  if (r.status === 401 && !retried && await reRegister()) return api(p, method, data, true);
  const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || (r.status === 401 ? 'انتهت الجلسة، ادخل تاني' : 'حصلت مشكلة')); e.status = r.status; throw e; } return j;
}
const FAYOUM = [29.3084, 30.8428];
function mkMap(id) { const m = L.map(id).setView(FAYOUM, 13); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(m); return m; }
async function login(role, extra) {
  const name = $('#name').value.trim(), phone = $('#phone').value.trim();
  if (!name || !/^01\d{9}$/.test(phone)) return alert('اكتب الاسم ورقم موبايل صحيح (01xxxxxxxxx)');
  const body = { name, phone, role }; if (extra) Object.assign(body, extra());
  const r = await fetch('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  localStorage.setItem(TK, r.token); localStorage.setItem(PK, JSON.stringify(body)); location.reload();
}
