const $ = s => document.querySelector(s);
const ST = { requested: 'بندور على سواق...', accepted: 'السواق في الطريق ليك', arrived: 'السواق وصل', started: 'الرحلة شغالة', completed: 'الرحلة خلصت', cancelled: 'اتلغت' };
let TOKEN = localStorage.getItem('rydo_token');
async function api(p, method = 'GET', data) {
  const r = await fetch(p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: data ? JSON.stringify(data) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'حصلت مشكلة'); return j;
}
const FAYOUM = [29.3084, 30.8428];
function mkMap(id) { const m = L.map(id).setView(FAYOUM, 13); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(m); return m; }
async function login(role, extra) {
  const name = $('#name').value.trim(), phone = $('#phone').value.trim();
  if (!name || !/^01\d{9}$/.test(phone)) return alert('اكتب الاسم ورقم موبايل صحيح (01xxxxxxxxx)');
  const body = { name, phone, role }; if (extra) Object.assign(body, extra());
  const r = await fetch('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  localStorage.setItem('rydo_token', r.token); location.reload();
}
