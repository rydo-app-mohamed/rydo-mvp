// client error capture: last few errors go to the server so a real failure leaves a stack behind
(function () { try { let n = 0; const send = o => { if (n++ > 12) return; try { fetch('/api/clientlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ u: location.pathname, e: o }) }).catch(() => { }); } catch (e) { } }; window.addEventListener('error', ev => send({ m: ev.message || '', f: String(ev.filename || '').split('/').pop(), l: ev.lineno || 0, c: ev.colno || 0, s: ev.error && ev.error.stack ? String(ev.error.stack).slice(0, 600) : '' })); window.addEventListener('unhandledrejection', ev => send({ m: 'unhandledrejection', s: String((ev.reason && ev.reason.stack) || ev.reason || '').slice(0, 600) })); } catch (e) { } })();
// Long-press on Android pops Google Lens / the search sheet over the buttons. Swallow it on the UI, leave form fields alone.
document.addEventListener('contextmenu', e => { const t = e.target; if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return; e.preventDefault(); }, { passive: false });
const $ = s => document.querySelector(s);
// The app re-renders its panel every 3 seconds. Replacing innerHTML each time re-created the photos (they flashed as
// broken boxes) and wiped anything being typed. Only write to the DOM when the markup really changed.
function diffPanel(el) { if (!el || el.__diffed) return el; el.__diffed = true; const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'); let cur = null;
  Object.defineProperty(el, 'innerHTML', { configurable: true, get() { return d.get.call(el); }, set(h) { if (h === cur) return; cur = h; d.set.call(el, h); } }); return el; }

const ST = { requested: 'بندور على كابتن...', accepted: 'الكابتن في الطريق ليك', arrived: 'الكابتن وصل', started: 'الرحلة شغالة', completed: 'الرحلة خلصت', cancelled: 'اتلغت' };
const VTN = { car: 'ملاكي', moto: 'موتوسيكل' };
const TK = 'rydo_token_' + ROLE, PK = 'rydo_profile_' + ROLE; // separate session per role
let TOKEN = localStorage.getItem(TK);
// The free test server forgets data when it sleeps/restarts. If our token is unknown, register again with the saved profile and retry once.
async function reRegister() {
  const pr = JSON.parse(localStorage.getItem(PK) || 'null'); if (!pr) return false;
  const r = await fetch('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pr) });
  if (r.status === 409) { localStorage.removeItem(TK); localStorage.removeItem(PK); return false; }
  if (!r.ok) return false; const j = await r.json(); TOKEN = j.token; localStorage.setItem(TK, TOKEN); return true;
}
async function api(p, method = 'GET', data, retried) {
  let r;
  try { r = await fetch(p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: data ? JSON.stringify(data) : undefined }); }
  catch (e) { throw new Error('مفيش اتصال بالسيرفر، حاول تاني'); }
  if (r.status === 401 && !retried && await reRegister()) return api(p, method, data, true);
  const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || (r.status === 401 ? 'انتهت الجلسة، ادخل تاني' : 'حصلت مشكلة')); e.status = r.status; e.body = j; throw e; } return j;
}
const FAYOUM = [29.3084, 30.8428];
let MBX = ''; const cfgP = fetch('/api/config').then(r => r.json()).then(j => { MBX = j.mapboxToken || ''; return j; }).catch(() => ({}));
// Arabic place labels from the bundled places.json, drawn as text on the map (no pins).
function placeLabels(m) {
  if (!document.getElementById('plblcss')) { const st = document.createElement('style'); st.id = 'plblcss'; st.textContent = '.plbl{background:none;border:0}.plbl span{font-family:Cairo,sans-serif;font-weight:700;color:#2b2f33;text-shadow:0 0 3px #fff,0 0 3px #fff,0 0 4px #fff;white-space:nowrap;display:inline-block;transform-origin:center center;pointer-events:none}.plbl-city span{font-size:15px;font-weight:900}.plbl-town span,.plbl-markaz span{font-size:13px;font-weight:800}.plbl-village span,.plbl-hamlet span{font-size:11px}.plbl-neighbourhood span,.plbl-place span{font-size:11px;color:#4a5056}.plbl-street span{font-size:10px;color:#5a6169;font-weight:600}'; document.head.appendChild(st); }
  const g = L.layerGroup().addTo(m); let data = null, timer = null;
  const Z = { city: 8, town: 10, markaz: 10, village: 11, hamlet: 13, neighbourhood: 13, place: 13, street: 16 };
  const PRI = { city: 0, markaz: 1, town: 1, village: 2, hamlet: 3, neighbourhood: 3, place: 3, street: 4 };
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const AR = /[\u0600-\u06FF]/; // a label with no Arabic letters is not shown: the map must not read English
  const mc = {}; let pdiv = null, pspan = null;
  function size(t, k) { const key = k + '|' + t; if (mc[key]) return mc[key]; if (!pdiv) { pdiv = document.createElement('div'); pdiv.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;z-index:-1'; pspan = document.createElement('span'); pdiv.appendChild(pspan); document.body.appendChild(pdiv); } pdiv.className = 'plbl plbl-' + k; pspan.textContent = t; const v = [pspan.offsetWidth, pspan.offsetHeight]; mc[key] = v; return v; }
  function box(cx, cy, w, h, a) { const c = Math.cos(a), s = Math.sin(a), hw = w / 2, hh = h / 2; return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(p => [cx + p[0] * c - p[1] * s, cy + p[0] * s + p[1] * c]); }
  function sep(A, B) { for (let i = 0; i < 2; i++) { const P = i ? B : A; for (let j = 0; j < 4; j++) { const p = P[j], q = P[(j + 1) % 4], ex = q[0] - p[0], ey = q[1] - p[1], l = Math.hypot(ex, ey) || 1, ax = [-ey / l, ex / l]; let a1 = 1e9, a2 = -1e9, b1 = 1e9, b2 = -1e9; for (const v of A) { const d = v[0] * ax[0] + v[1] * ax[1]; if (d < a1) a1 = d; if (d > a2) a2 = d; } for (const v of B) { const d = v[0] * ax[0] + v[1] * ax[1]; if (d < b1) b1 = d; if (d > b2) b2 = d; } if (a2 < b1 || b2 < a1) return true; } } return false; }
  function draw() {
    if (!data) return;
    const z = m.getZoom(); let b = m.getBounds();
    if (Math.abs(b.getNorth() - b.getSouth()) < 1e-6) { const c = m.getCenter(); b = L.latLngBounds([c.lat - 0.12, c.lng - 0.12], [c.lat + 0.12, c.lng + 0.12]); } else { b = b.pad(0.12); }
    const cand = [];
    for (let i = 0; i < data.length; i++) { const p = data[i], need = Z[p.k] == null ? 14 : Z[p.k]; if (z < need || !AR.test(p.n) || !b.contains(L.latLng(p.lat, p.lng))) continue; cand.push(p); }
    cand.sort((x, y) => (PRI[x.k] == null ? 5 : PRI[x.k]) - (PRI[y.k] == null ? 5 : PRI[y.k]));
    g.clearLayers(); const placed = []; const sz = m.getSize(); let n = 0;
    for (let i = 0; i < cand.length && n < 110; i++) {
      const p = cand[i], st = p.k === 'street';
      const pt = m.latLngToContainerPoint([p.lat, p.lng]);
      if (pt.x < 4 || pt.y < 4 || pt.x > sz.x - 4 || pt.y > sz.y - 4) continue;
      const dim = size(p.n, p.k);
      const r = box(pt.x, pt.y, dim[0] + 6, dim[1] + 2, st ? (p.b || 0) * Math.PI / 180 : 0);
      let clash = false;
      for (let k = 0; k < placed.length; k++) if (!sep(r, placed[k])) { clash = true; break; }
      if (clash) continue;
      placed.push(r);
      const rot = st ? ' translate(-50%,-50%) rotate(' + (p.b || 0) + 'deg)' : ' translate(-50%,-50%)';
      L.marker([p.lat, p.lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'plbl plbl-' + p.k, html: '<span style="position:absolute;left:0;top:0;transform:' + rot + '">' + esc(p.n) + '</span>', iconSize: [1, 1], iconAnchor: [0, 0] }) }).addTo(g);
      n++;
    }
  }
  fetch('places.json').then(r => r.json()).then(a => { data = a; draw(); }).catch(() => { });
  m.on('moveend zoomend resize', () => { clearTimeout(timer); timer = setTimeout(draw, 140); });
}
let glP = null;
function glReady() {
  if (glP) return glP;
  const ld = s => new Promise((res, rej) => { const e = document.createElement('script'); e.src = s; e.async = true; e.crossOrigin = 'anonymous'; e.onload = res; e.onerror = () => rej(new Error('cdn')); document.head.appendChild(e); });
  glP = ld('https://unpkg.com/mapbox-gl@3.7.0/dist/mapbox-gl.js')
    .then(() => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://unpkg.com/mapbox-gl@3.7.0/dist/mapbox-gl.css'; document.head.appendChild(l); return ld('https://unpkg.com/mapbox-gl-leaflet@0.0.16/leaflet-mapbox-gl.js'); })
    .then(() => { try { mapboxgl.accessToken = MBX; mapboxgl.setRTLTextPlugin('/api/rtl-text.js'); } catch (e) { } return true; });
  glP.catch(() => { glP = null; });
  return glP;
}
// OSM roads the Mapbox basemap does not draw: trunk/primary/secondary/tertiary across the governorate,
// loaded once when the map is at city zoom, drawn under the settlement labels. Town streets are a later tier.
let osmP = null, townP = null;
function osmStreets(gm) {
  if (!gm || gm.getSource('osm-streets')) return;
  const put = data => {
    try {
      if (gm.getSource('osm-streets')) return;
      const feats = [];
      for (const w of data) {
        if (!/[\u0600-\u06FF]/.test(String(w.n || ''))) continue;
        const c = []; for (let i = 0; i < w.p.length; i += 2) c.push([w.p[i + 1], w.p[i]]);
        if (c.length > 1) feats.push({ type: 'Feature', properties: { n: w.n, k: w.k }, geometry: { type: 'LineString', coordinates: c } });
      }
      gm.addSource('osm-streets', { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
      const layers = (gm.getStyle() || {}).layers || [];
      const firstSym = layers.find(l => l.type === 'symbol');
      const before = firstSym ? firstSym.id : undefined;
      gm.addLayer({ id: 'osm-streets-line', type: 'line', source: 'osm-streets', minzoom: 8.5, layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#7d848d', 'line-width': ['interpolate', ['linear'], ['zoom'], 8.5, 0.5, 11, 0.9, 14, 1.6, 17, 3] } }, before);
      gm.addLayer({ id: 'osm-streets-label', type: 'symbol', source: 'osm-streets', minzoom: 9.5,
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': ['Arial Unicode MS Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 9.5, 8.5, 13, 9.5, 17, 12], 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 9.5, 620, 13, 320], 'text-max-angle': 45, 'text-padding': 2 },
        paint: { 'text-color': '#5b6169', 'text-halo-color': '#ffffff', 'text-halo-width': 1.3 } }, before);
    } catch (e) { }
  };
  const go = () => { try { if (gm.getZoom() < 8.5 || gm.getSource('osm-streets')) return; if (!osmP) osmP = fetch('/osm-streets.json').then(r => r.json()); osmP.then(put).catch(() => { }); } catch (e) { } };
  go(); try { gm.on('moveend', go); } catch (e) { }
  // town streets (residential and the like): one 137 KB file for the six markaz towns, fetched only at street zoom
  const goTown = () => {
    try {
      if (gm.getZoom() < 15 || gm.getSource('osm-town')) return;
      if (!townP) townP = fetch('/streets-town.json').then(r => r.json());
      townP.then(data => {
        try {
          if (gm.getSource('osm-town')) return;
          const feats = [];
          for (const w of data) {
            if (!/[\u0600-\u06FF]/.test(String(w.n || ''))) continue;
            const c = []; for (let i = 0; i < w.p.length; i += 2) c.push([w.p[i + 1], w.p[i]]);
            if (c.length > 1) feats.push({ type: 'Feature', properties: { n: w.n }, geometry: { type: 'LineString', coordinates: c } });
          }
          gm.addSource('osm-town', { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
          const layers = (gm.getStyle() || {}).layers || [];
          const firstSym = layers.find(l => l.type === 'symbol');
          const before = firstSym ? firstSym.id : undefined;
          gm.addLayer({ id: 'osm-town-line', type: 'line', source: 'osm-town', minzoom: 15, layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#8d939b', 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 1, 18, 2.6] } }, before);
          gm.addLayer({ id: 'osm-town-label', type: 'symbol', source: 'osm-town', minzoom: 16,
            layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': ['Arial Unicode MS Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 16, 9.5, 19, 12], 'symbol-spacing': 260, 'text-max-angle': 45, 'text-padding': 2 },
            paint: { 'text-color': '#5b6169', 'text-halo-color': '#ffffff', 'text-halo-width': 1.3 } }, before);
        } catch (e) { }
      }).catch(() => { });
    } catch (e) { }
  };
  goTown(); try { gm.on('moveend', goTown); } catch (e) { }
}
// satellite view: a Mapbox satellite raster over the basemap, toggled from the map corner and remembered on the device
function satButton(m) {
  try {
    const box = m.getContainer();
    const b = document.createElement('button');
    b.type = 'button'; b.title = 'صور الأقمار الصناعية'; b.textContent = '🛰️';
    b.style.cssText = 'position:absolute;z-index:900;right:10px;bottom:28px;width:44px;height:44px;border-radius:12px;border:2px solid #2f7d5f;background:rgba(20,24,28,.82);color:#f4efe3;font-size:19px;line-height:1;display:flex;align-items:center;justify-content:center;padding:0';
    let layer = null;
    const pane = m.createPane('satpane'); pane.style.zIndex = 250; pane.style.pointerEvents = 'none';
    const paint = on => { b.style.background = on ? '#2f7d5f' : 'rgba(20,24,28,.82)'; };
    const show = () => {
      if (!MBX) return;
      if (!layer) layer = L.tileLayer('https://api.mapbox.com/styles/v1/mapbox/satellite-v9/tiles/256/{z}/{x}/{y}@2x?access_token=' + MBX, { maxZoom: 19, tileSize: 256, pane: 'satpane', attribution: '© Mapbox © OpenStreetMap' });
      layer.addTo(m); paint(true);
    };
    const hide = () => { try { if (layer) m.removeLayer(layer); } catch (e) { } paint(false); };
    let on = false; try { on = localStorage.getItem('rydo_sat') === '1'; } catch (e) { }
    if (on) show();
    b.onclick = () => { on = !on; try { localStorage.setItem('rydo_sat', on ? '1' : '0'); } catch (e) { } on ? show() : hide(); };
    box.appendChild(b);
  } catch (e) { }
}
// the app's old name must never appear on the map: drop any basemap label that still carries it (the source is an OSM POI that Mapbox inherits)
function hideOldBrand(gm) {
  try {
    const bad = ['sawaky', 'sawaki', 'sawak', 'سواكي', 'سواكى'];
    const keep = ['all'];
    bad.forEach(b => {
      keep.push(['!', ['in', b, ['downcase', ['coalesce', ['get', 'name'], '']]]]);
      keep.push(['!', ['in', b, ['downcase', ['coalesce', ['get', 'name_en'], '']]]]);
    });
    const st = gm.getStyle(); if (!st || !st.layers) return;
    st.layers.forEach(l => {
      if (!l.layout || !l.layout['text-field']) return;
      try {
        const cur = gm.getFilter(l.id);
        gm.setFilter(l.id, cur ? ['all', cur].concat(keep.slice(1)) : keep);
      } catch (e) { }
    });
  } catch (e) { }
}
function mkMap(id) {
  const m = L.map(id).setView(FAYOUM, 13);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(m);
  // the vector basemap needs a moment before it can be panned; until then a pan becomes a jump so nothing throws
  let glOn = false;
  const set0 = m.setView.bind(m), pan0 = m.panBy.bind(m);
  m.setView = function (c, z, o) { try { return set0(c, z, o); } catch (e) { try { return set0(c, z, { animate: false }); } catch (e2) { return m; } } };
  m.panBy = function (xy, o) { if (!glOn) { try { return pan0(xy, { animate: false }); } catch (e) { try { return set0(m.getCenter(), m.getZoom(), { animate: false }); } catch (e2) { return m; } } } try { return pan0(xy, o); } catch (e) { try { return set0(m.getCenter(), m.getZoom(), { animate: false }); } catch (e2) { return m; } } };
  const release = () => { glOn = true; };
  cfgP.then(() => {
    if (!MBX) return release();
    glReady().then(() => {
      try {
        let glLoaded = false;
        const layer = L.mapboxGL({ accessToken: MBX, style: 'mapbox://styles/mapbox/streets-v12', language: 'ar' }).addTo(m);
        try { layer.getMapboxMap().on('load', () => { glLoaded = true; release(); try { hideOldBrand(layer.getMapboxMap()); } catch (e) { } try { osmStreets(layer.getMapboxMap()); } catch (e) { } }); } catch (e) { }
        setTimeout(() => { if (!glLoaded) { try { fetch('/api/clientlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ u: location.pathname, e: { m: 'glload timeout 4s', f: 'common.js', l: 0, s: '' } }) }).catch(() => { }); } catch (e) { } release(); } }, 4000);
        m.removeLayer(osm);
        if (m.attributionControl) m.attributionControl.addAttribution('© Mapbox © OpenStreetMap');
      } catch (e) { release(); }
    }).catch(() => release());
  }).catch(() => release());
  placeLabels(m);
  satButton(m);
  return m;
}
async function signup(extra) {
  const name = $('#name').value.trim(), phone = $('#phone').value.trim();
  const pass = ($('#pass') || {}).value || '', pass2 = ($('#pass2') || {}).value || '';
  if (!name || !/^01\d{9}$/.test(phone)) return alert('اكتب الاسم ورقم موبايل صحيح (01xxxxxxxxx)');
  if (pass.trim().length < 6) return alert('الباسورد لازم 6 حروف على الأقل');
  if (pass !== pass2) return alert('الباسوردين مش زي بعض');
  const body = { name, phone, role: ROLE, pass: pass.trim() }; if (extra) Object.assign(body, extra);
  const r = await fetch('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({})); if (!r.ok) return alert(j.error || 'حصلت مشكلة');
  localStorage.setItem(TK, j.token);
  try { localStorage.setItem(PK, JSON.stringify(body)); } catch { }
  if (j.hasPass === false) localStorage.setItem('rydo_needpass_' + ROLE, '1');
  location.reload();
}
// image -> compressed JPEG data URL (max 900px)
function pickImage(inputId, key, store, sq) {
  const f = $('#' + inputId).files[0]; if (!f) return;
  const img = new Image(); img.onload = () => {
    const c = document.createElement('canvas');
    if (sq) { const s = Math.min(img.width, img.height), o = 320; c.width = o; c.height = o; c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, o, o); }
    else { const k = Math.min(1, (key === 'carPhoto' ? 800 : 900) / Math.max(img.width, img.height)); c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); }
    store[key] = c.toDataURL('image/jpeg', sq ? 0.78 : key === 'carPhoto' ? 0.7 : 0.6); $('#pv_' + key).innerHTML = `<img src="${store[key]}"> <span class="ok">تم</span>`;
  }; img.src = URL.createObjectURL(f);
}

// round avatar: the captain's photo, or a green circle with the first letter for captains who have no photo
function avatarHtml(d, size) { size = size || 64; const st = `width:${size}px;height:${size}px;border-radius:50%;flex:none;`;
  const ch = ((d && d.name) || '؟').trim().charAt(0), fs = Math.round(size / 2.2);
  const ph = `<span style="${st}display:inline-flex;align-items:center;justify-content:center;background:#2f7d5f;color:#f6f0e1;font-weight:800;font-size:${fs}px">${ch}</span>`;
  if (d && d.hasPhoto && d.id) return `<span style="position:relative;${st}display:inline-flex">${ph}<img src="/api/avatar/${d.id}" alt="" onerror="this.remove()" style="position:absolute;inset:0;width:100%;height:100%;border-radius:50%;object-fit:cover;border:2px solid #2f7d5f"></span>`;
  return ph; }

// small tappable car photo (opens full size); fallback is a car icon box for captains without one
function carThumbHtml(d, size) { size = size || 56; const st = `width:${size}px;height:${size}px;border-radius:12px;flex:none;`;
  const ph = `<span style="${st}display:inline-flex;align-items:center;justify-content:center;background:#363b40;border:2px dashed #2f7d5f;font-size:${Math.round(size / 2)}px">🚗</span>`;
  if (d && d.hasCarPhoto && d.id) return `<span style="position:relative;${st}display:inline-flex">${ph}<img src="/api/carphoto/${d.id}" alt="صورة العربية" onclick="zoomImg(this.src)" onerror="this.remove()" style="position:absolute;inset:0;width:100%;height:100%;border-radius:12px;object-fit:cover;border:2px solid #2f7d5f;cursor:pointer"></span>`;
  return ph; }
function zoomImg(src) { const o = document.createElement('div'); o.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.88);z-index:99999;display:flex;align-items:center;justify-content:center;padding:14px'; o.onclick = () => o.remove(); o.innerHTML = `<img src="${src}" style="max-width:100%;max-height:100%;border-radius:14px">`; document.body.appendChild(o); }

// in-app chat (simple): shows last messages, send via prompt so polling never wipes a half-typed text
let chatDraft = '';
function chatCard(r, me) { const ms = (r.msgs || []).slice(-6);
  return `<div class="card"><b>رسائل</b><div class="chatlist">${ms.length ? ms.map(m => `<div class="bubble ${m.from === me ? 'mine' : ''}">${String(m.text).replace(/</g, '&lt;')}</div>`).join('') : '<div class="hint">مفيش رسائل لسه. لو محتاج حاجة ابعت للراكب/الكابتن من هنا.</div>'}</div>
  <div class="chatrow"><input id="cmin" placeholder="اكتب رسالة" value="${String(chatDraft).replace(/"/g, '&quot;')}" oninput="chatDraft=this.value" onkeydown="if(event.key==='Enter')sendChat('${r.id}')"><button onclick="sendChat('${r.id}')">إرسال</button></div></div>`; }
async function sendChat(id) { const i = $('#cmin'); const t = i ? i.value.trim() : ''; if (!t) return; try { await api(`/api/rides/${id}/messages`, 'POST', { text: t }); chatDraft = ''; if (i) i.value = ''; } catch (e) { alert(e.message); } }
const REASONS = ['غيرت رأيي', 'الانتظار طويل', 'طلبت بالغلط', 'سبب تاني'];
const DREASONS = ['الراكب مش موجود', 'الراكب مش بيرد', 'المشوار بعيد', 'عطل في العربية أو الموتوسيكل', 'سبب تاني'];
function askReason(list) { const R = (list && list.length) ? list : REASONS; return new Promise(res => { const d = document.createElement('div'); d.className = 'sheet'; d.innerHTML = '<div class="sbox"><b>سبب الإلغاء؟</b>' + R.map((x, k) => '<button class="light" data-k="' + k + '">' + x + '</button>').join('') + '<button class="sec" data-k="-1">رجوع</button></div>'; d.onclick = e => { const b = e.target.closest('button'); if (!b && e.target !== d) return; document.body.removeChild(d); res(b && +b.dataset.k >= 0 ? R[+b.dataset.k] : null); }; document.body.appendChild(d); }); }
function beep() { try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(); o.connect(a.destination); o.frequency.value = 880; o.start(); setTimeout(() => o.stop(), 350); navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch { } }

// sign in to an existing account. Passcode (phone + password) is the default; the demo code stays as a fallback.
function M(x) { const n = Math.round((+x || 0) * 2) / 2; return Number.isInteger(n) ? String(n) : n.toFixed(1); }
function showLogin() { const s = $('#signin'), b = $('#signupBox'); if (b) b.hidden = true; if (s) s.hidden = false; }
function showSignup() { const s = $('#signin'), b = $('#signupBox'); if (s) s.hidden = true; if (b) { b.hidden = false; const n = $('#name'); if (n) n.focus(); } }
function forgotPass() { alert('لو نسيت الباسورد، اطلب من الإدارة رابط جديد يخليك تحط باسورد تاني. الدعم على فيسبوك: Rydo.Official'); }
async function loginWithPass() {
  const phone = $('#lphone').value.trim(), pass = $('#lpass').value;
  if (!/^01\d{9}$/.test(phone)) return alert('اكتب رقم موبايل صحيح (01xxxxxxxxx)');
  if (!pass) return alert('اكتب الباسورد');
  let r, j;
  try { r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pass, role: ROLE }) }); j = await r.json().catch(() => ({})); }
  catch { return alert('مفيش اتصال بالسيرفر، حاول تاني'); }
  if (r.status === 409) { if (j.needsPass) return showFirstPass(phone); return alert(j.error || 'محتاج باسورد من الإدارة'); }
  if (r.status === 404) { if ($('#phone')) $('#phone').value = phone; return showSignup(); }
  if (!r.ok) return alert(j.error || 'الباسورد غلط');
  localStorage.setItem(TK, j.token); location.reload();
}
// a rider account from before passwords: set the first password right here
function showFirstPass(phone) { const s = $('#signin'), f = $('#firstpass'); if (s) s.hidden = true; if (f) { f.hidden = false; f.dataset.phone = phone; const i = $('#fp1'); if (i) i.focus(); } }
async function saveFirstPass() {
  const f = $('#firstpass'), phone = (f && f.dataset.phone) || ($('#lphone') || {}).value || '';
  const a = ($('#fp1') || {}).value || '', b = ($('#fp2') || {}).value || '', m = $('#fpm');
  if (a.trim().length < 6) return m.textContent = 'الباسورد لازم 6 حروف على الأقل';
  if (a !== b) return m.textContent = 'الباسوردين مش زي بعض';
  let r, j;
  try { r = await fetch('/api/pass/set-first', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pass: a.trim() }) }); j = await r.json().catch(() => ({})); }
  catch { return m.textContent = 'مفيش اتصال بالسيرفر'; }
  if (!r.ok) return m.textContent = j.error || 'حصلت مشكلة';
  localStorage.setItem(TK, j.token); location.reload();
}
async function saveMyPass() {
  const a = $('#np1').value.trim(), b = $('#np2').value.trim(), m = $('#npm');
  if (a.length < 6) return m.textContent = 'الباسورد لازم 6 حروف على الأقل';
  if (a !== b) return m.textContent = 'الباسوردين مش زي بعض';
  let r, j;
  try { r = await fetch('/api/pass/set-self', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify({ pass: a }) }); j = await r.json().catch(() => ({})); }
  catch { return m.textContent = 'مفيش اتصال بالسيرفر'; }
  if (!r.ok) return m.textContent = j.error || 'حصلت مشكلة';
  localStorage.removeItem('rydo_needpass_' + ROLE); location.reload();
}
function openSetPass() {
  const sp = $('#setpass'); if (!sp) return;
  $('#app').hidden = true; $('#login').hidden = false; showSetPass();
  if (!$('#spback')) { const b = document.createElement('button'); b.id = 'spback'; b.className = 'light'; b.textContent = 'رجوع';
    b.onclick = () => { $('#login').hidden = true; $('#app').hidden = false; sp.hidden = true; const s = $('#signin'); if (s) s.hidden = false; try { map && map.invalidateSize && map.invalidateSize(); } catch { } };
    sp.appendChild(b); }
}
function needPass() { return !!localStorage.getItem('rydo_needpass_' + ROLE); }
function showSetPass() { $('#login').hidden = false; const s = $('#signin'), b = $('#signupBox'), sp = $('#setpass'); if (s) s.hidden = true; if (b) b.hidden = true; if (sp) sp.hidden = false; }
