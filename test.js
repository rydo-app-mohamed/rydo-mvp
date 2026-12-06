const {spawn}=require('child_process');const TESTDB=require('path').join(__dirname,'.test-data.json');try{require('fs').unlinkSync(TESTDB)}catch{}
const s=spawn('node',['server.js'],{env:{...process.env,PORT:3111,SEED_DEMO:'0',DB_FILE:TESTDB,ADMIN_HASH:require('crypto').createHash('sha256').update('rydo-admin').digest('hex')},cwd:__dirname});
const A='http://localhost:3111';const f=async(p,m='GET',b,t,h={})=>{const r=await fetch(A+p,{method:m,headers:{'Content-Type':'application/json',...(t?{Authorization:'Bearer '+t}:{}),...h},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>null)}};
const ok=(c,n)=>{console.log((c?'PASS ':'FAIL ')+n);if(!c)process.exitCode=1};const sub=async(t)=>{await f('/api/push/sub','POST',{subscription:{endpoint:'https://push.test/'+String(t).slice(0,10),keys:{p256dh:'BPtestkey',auth:'authkey'}}},t)};const goOnline=async(t)=>{await sub(t);return f('/api/driver/online','POST',{online:true},t)};const AK={'x-admin-key':'rydo-admin'};
const img='data:image/jpeg;base64,/9j/4AAQSkZJRg==';const docs={idFront:img,idBack:img,license:img};
setTimeout(async()=>{try{
ok((await f('/api/register','POST',{name:'x',phone:'01000000001',role:'rider'})).s===400,'signup without a password rejected');
ok((await f('/api/register','POST',{name:'x',phone:'01000000001',role:'rider',pass:'123'})).s===400,'short password rejected');
{const e=await f('/api/estimate','POST',{from:{lat:29.3084,lng:30.8428},to:{lat:29.3086,lng:30.8430}});ok(e.j.fares.car===30&&e.j.fares.moto===24,'starting meter: car 30, moto 24 on a very short hop ('+e.j.km+' km)')
{const cu=await f('/api/register','POST',{name:'كوبون',phone:'01000000095',role:'rider',pass:'pass1234'});const ct=cu.j.token;const est=await f('/api/estimate','POST',{from:{lat:29.3084,lng:30.8428},to:{lat:29.3086,lng:30.8430}});const rr=await f('/api/rides','POST',{from:{lat:29.3084,lng:30.8428},to:{lat:29.3086,lng:30.8430},vehicleType:'car',coupon:'RYDO10'},ct);ok(rr.s===200&&rr.j.fare===30,'RYDO10 never takes the ride below the starting meter: car ride still 30 (km '+est.j.km+')');if(rr.j&&rr.j.id)await f('/api/rides/'+rr.j.id+'/cancel','POST',{},ct);};}
{const raw=await fetch(A+'/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'x',phone:'01000000098',role:'rider',pass:'pass1234'})});ok(raw.status===200,'signup needs no code at all');
ok((await f('/api/register','POST',{name:'x2',phone:'01000000098',role:'rider',pass:'pass1234'})).s===409,'signing up again with the same number is refused (no takeover)');
ok((await f('/api/login','POST',{phone:'01000000098',role:'rider',pass:'pass1234'})).s===200,'sign in with phone and password');
ok((await f('/api/login','POST',{phone:'01000000098',role:'rider',pass:'wrong1234'})).s===401,'wrong password refused');
ok((await f('/api/login','POST',{phone:'01000000098',role:'rider'})).s===400,'sign in without a password refused');}
const r=await f('/api/register','POST',{name:'راكب',phone:'01000000001',role:'rider',pass:'pass1234'});
ok((await f('/api/register','POST',{name:'ك',phone:'01000000002',role:'driver',pass:'pass1234',car:'x',plate:'1',vehicleType:'car'})).s===400,'captain without docs rejected');
const d=await f('/api/register','POST',{name:'كابتن',phone:'01000000002',role:'driver',pass:'pass1234',car:'لانسر',plate:'123',color:'أبيض',vehicleType:'car',docs,photo:img,carPhoto:img});
const m=await f('/api/register','POST',{name:'موتو',phone:'01000000003',role:'driver',pass:'pass1234',car:'هوندا',plate:'9',color:'أسود',vehicleType:'moto',docs,photo:img,carPhoto:img});
ok((await f('/api/register','POST',{name:'ك',phone:'01000000009',role:'driver',pass:'pass1234',car:'x',plate:'1',vehicleType:'car',docs,carPhoto:img})).s===400,'captain without profile photo rejected');
ok((await f('/api/register','POST',{name:'ك',phone:'01000000009',role:'driver',pass:'pass1234',car:'x',plate:'1',vehicleType:'car',docs,photo:img})).s===400,'captain without car photo rejected');
const rt=r.j.token,dt=d.j.token,mt=m.j.token;ok(rt&&dt&&mt,'register rider+2 captains');
const from={lat:29.3084,lng:30.8428},to={lat:29.33,lng:30.86};
const e=await f('/api/estimate','POST',{from,to});ok(e.j.fares.moto<e.j.fares.car,'fares by type car='+e.j.fares.car+' moto='+e.j.fares.moto);
ok((await f('/api/rides','POST',{from,to},rt)).s===400,'ride needs vehicle type');
const ride=await f('/api/rides','POST',{from,to,vehicleType:'car'},rt);ok(ride.j.fare===e.j.fares.car,'car ride fare');
ok((await f('/api/rides/open','GET',null,dt)).s===403,'unapproved captain blocked');
const a=await f('/api/admin/data','GET',null,null,AK);ok(a.j.drivers.length===2,'admin sees captains');
const dd=await f('/api/admin/docs/'+d.j.user.id,'GET',null,null,AK);ok(dd.j.idFront&&dd.j.license,'admin sees documents');
ok((await f('/api/admin/docs/'+d.j.user.id)).s===401,'docs need admin key');
for(const u of[d,m])await f(`/api/admin/drivers/${u.j.user.id}/approve`,'POST',null,null,AK);
ok(d.j.user.wallet===100&&d.j.user.trialCredit===100&&d.j.user.freeRidesLeft===5,'new captain starts with 100 EGP trial credit and 5 commission-free rides');
for(const u of[d,m])await f(`/api/admin/drivers/${u.j.user.id}/credit`,'POST',{amount:200},null,AK);
ok((await f('/api/me','GET',null,dt)).j.wallet===300,'admin top-up reaches the wallet (100 trial + 200 paid)');
{const noDev=await f('/api/driver/online','POST',{online:true},dt);
 ok(noDev.s===403&&noDev.j.needPush===true,'a captain with no push device cannot go online');
 await sub(dt);
 ok((await f('/api/driver/online','POST',{online:true},dt)).s===200,'with a push device registered he can go online');
 await f('/api/push/off','POST',{},dt);
 ok((await f('/api/driver/online','POST',{online:false},dt)).s===200,'he can go offline');
 const after=await f('/api/me','GET',null,dt);ok(after.j.online===false,'he is offline after removing the device');}
for(const t of[dt,mt]){await goOnline(t);await f('/api/driver/location','POST',from,t);}
ok((await f('/api/rides/open','GET',null,mt)).j.length===0,'moto captain does not see car ride');
ok((await f('/api/rides/open','GET',null,dt)).j.length===1,'car captain sees car ride');
ok((await f(`/api/rides/${ride.j.id}/accept`,'POST',null,mt)).s===403,'moto captain cannot accept car ride');
ok((await f(`/api/rides/${ride.j.id}/accept`,'POST',null,dt)).j.status==='accepted','accept');
await f('/api/driver/location','POST',{lat:29.31,lng:30.84},dt);
const cur=await f('/api/rides/current','GET',null,rt);ok(cur.j.driver&&cur.j.driver.loc.lat===29.31&&cur.j.driver.vehicleType==='car','rider sees captain + location');
for(const x of['arrived','start','complete'])ok((await f(`/api/rides/${ride.j.id}/${x}`,'POST',null,dt)).s===200,x);
{const cc2=await f('/api/rides/current','GET',null,rt);const av=await fetch(A+'/api/avatar/'+d.j.user.id);ok(av.status===200&&(av.headers.get('content-type')||'').startsWith('image/'),'captain avatar served as image');ok((await fetch(A+'/api/avatar/nope')).status===404,'avatar 404 for unknown id');const cp=await fetch(A+'/api/carphoto/'+d.j.user.id);ok(cp.status===200&&(cp.headers.get('content-type')||'').startsWith('image/'),'car photo served as image');ok(cur.j.driver.hasCarPhoto===true,'rider sees hasCarPhoto');const dd=await f('/api/admin/docs/'+d.j.user.id,'GET',null,null,AK);ok(dd.j.photo===img,'admin docs include profile photo');}
const r2=await f('/api/rides','POST',{from,to,vehicleType:'moto'},rt);ok((await f('/api/rides/open','GET',null,mt)).j.length===1,'moto ride goes to moto captain');
await f(`/api/rides/${r2.j.id}/accept`,'POST',null,mt);await f(`/api/rides/${r2.j.id}/arrived`,'POST',null,mt);await f(`/api/rides/${r2.j.id}/start`,'POST',null,mt);await f(`/api/rides/${r2.j.id}/complete`,'POST',null,mt);
{const q=await f('/api/rides','POST',{from,to,vehicleType:'car'},rt);ok(q.j.share&&q.j.share.length>8,'ride has share token');const tr=await f('/api/track/'+q.j.share);ok(tr.s===200&&tr.j.status==='requested'&&!tr.j.driver,'public tracking works without login');ok((await f('/api/track/nope')).s===404,'bad track token 404');await goOnline(dt);await f('/api/driver/location','POST',{lat:29.31,lng:30.84},dt);await f(`/api/rides/${q.j.id}/accept`,'POST',null,dt);const cc=await f('/api/rides/current','GET',null,rt);ok(cc.j.etaMin>=1&&cc.j.awayKm>=0,'ETA and distance to captain');const dlog=await f('/api/admin/dispatch?since=0','GET',null,null,AK);
const drec=(dlog.j.records||[]).find(x=>x.rideId===q.j.id);
ok(!!drec,'dispatch record exists for the request');
ok(drec&&Array.isArray(drec.pushes)&&Array.isArray(drec.onlineMatching),'dispatch record carries matching captains and push results');
ok(drec&&drec.outcome==='accepted','dispatch record shows the request was accepted');
ok(Array.isArray(dlog.j.onlineNow)&&Array.isArray(dlog.j.gateBlockedNow),'dispatch feed lists online captains and gate-blocked ones');
await f(`/api/rides/${q.j.id}/cancel`,'POST',null,rt);}
const fin=await f('/api/admin/data','GET',null,null,AK);ok(fin.j.stats.done===2&&fin.j.stats.revenue===ride.j.fare+r2.j.fare,'admin stats');

// --- new features ---
const rr=await f('/api/register','POST',{name:'راكب٢',phone:'01000000004',role:'rider',pass:'pass1234'});const r2t=rr.j.token;
ok((await f('/api/estimate','POST',{from,to:{lat:29.39162,lng:30.49765}},r2t)).j.loyalty===false,'no loyalty discount before 5 completed rides');
const qe=await f('/api/estimate','POST',{from,to:{lat:29.39162,lng:30.49765}});const fx=await f('/api/rides','POST',{from,to:{lat:29.39162,lng:30.49765},vehicleType:'car'},r2t);ok(fx.j.fare===qe.j.fares.car&&!fx.j.fixed,'Qarun priced by distance, no fixed fare');{const k=qe.j.km;ok(Math.abs(qe.j.fares.car-(25+Math.round(10*k)))<=1&&Math.abs(qe.j.fares.moto-(20+Math.round(7*k)))<=1,'flat per-km pricing: car 10/km, moto 7/km ('+k+' km = '+qe.j.fares.car+' / '+qe.j.fares.moto+')');}
await f(`/api/rides/${fx.j.id}/cancel`,'POST',null,r2t);
ok((await f('/api/rides/'+ride.j.id+'/rate','POST',{stars:5,comment:'ممتاز'},rt)).s===200,'rating');
ok((await f('/api/rides/'+ride.j.id+'/rate','POST',{stars:4},rt)).s===409,'rating only once');
const sm=await f('/api/driver/summary','GET',null,dt);ok(sm.j.todayTrips===1&&sm.j.rating===5&&sm.j.wallet===300&&sm.j.freeRidesLeft===4,'captain summary: first ride is commission-free, 4 free rides left');
const r3=await f('/api/rides','POST',{from,to,vehicleType:'car'},rt);await f(`/api/rides/${r3.j.id}/accept`,'POST',null,dt);
ok((await f(`/api/rides/${r3.j.id}/sos`,'POST',null,rt)).s===200,'SOS');
ok((await f('/api/admin/data','GET',null,null,AK)).j.sos.length===1,'admin sees SOS');
await f(`/api/rides/${r3.j.id}/cancel`,'POST',null,rt);
ok((await f('/api/complaints','POST',{text:'تأخير'},rt)).s===200,'complaint');
ok((await f('/api/complaints','POST',{text:'طلب شحن محفظة الكابتن - الرصيد الحالي 0 جنيه'},dt)).s===200,'top-up request');
ok((await f('/api/complaints','POST',{text:'طلب شحن محفظة الكابتن - الرصيد الحالي 0 جنيه'},dt)).s===409,'one open top-up request per captain');
const ad=await f('/api/admin/data','GET',null,null,AK);ok(ad.j.complaints.length===2,'admin sees complaint');
{const wt=await f('/api/admin/watch-token','POST',{},null,AK);const tk=wt.j.token;ok(!!tk,'watch token minted');
 const w1=await fetch(A+'/api/watch/complaints',{headers:{'x-watch-key':tk}});const j1=await w1.json();ok(w1.status===200&&j1.count>=2,'watch feed returns complaints');
 const w2=await fetch(A+'/api/watch/complaints');ok(w2.status===401,'watch feed needs its token');
 const w3=await fetch(A+'/api/watch/complaints?since='+j1.next,{headers:{'x-watch-key':tk}});const j3=await w3.json();ok(j3.count===0,'since= pages forward without repeats');}
await f('/api/admin/complaints/'+ad.j.complaints[0].id+'/resolve','POST',{},null,AK);
await f('/api/admin/coupons','POST',{code:'EID20',discount:20},null,AK);ok((await f('/api/admin/data','GET',null,null,AK)).j.coupons.EID20.active,'admin creates coupon');
await f('/api/admin/broadcast','POST',{to:'driver',text:'اجتماع الكباتن'},null,AK);
ok((await f('/api/notices','GET',null,dt)).j.length===1&&(await f('/api/notices','GET',null,rt)).j.length===0,'broadcast reaches captains only');
// low wallet
const lw=await f('/api/register','POST',{name:'فقير',phone:'01000000005',role:'driver',pass:'pass1234',car:'x',plate:'2',vehicleType:'car',docs,photo:img,carPhoto:img});
await f(`/api/admin/drivers/${lw.j.user.id}/approve`,'POST',null,null,AK);
for(let i=0;i<0;i++);
const lwu=lw.j.token;
await f(`/api/admin/drivers/${lw.j.user.id}/credit`,'POST',{amount:100},null,AK);
ok((await f('/api/driver/summary','GET',null,lwu)).j.wallet===200,'admin credit (first top-up 100) adds to the trial credit');
await f(`/api/admin/drivers/${lw.j.user.id}/reject`,'POST',null,null,AK);
ok((await f('/api/me','GET',null,lwu)).j.rejected===true&&(await f('/api/rides/open','GET',null,lwu)).s===403,'rejected captain blocked');
{const q=await f('/api/rides','POST',{from,to,vehicleType:'car'},rt);await f(`/api/rides/${q.j.id}/accept`,'POST',null,dt);
ok((await f(`/api/rides/${q.j.id}/messages`,'POST',{text:'أنا قدام البيت'},rt)).j.length===1,'chat rider->captain');
ok((await f(`/api/rides/${q.j.id}/messages`,'POST',{text:'تمام'},dt)).j.length===2,'chat captain->rider');
ok((await f(`/api/rides/${q.j.id}/messages`,'GET',null,mt)).s===404,'stranger cannot read chat');
for(const x of['arrived','start','complete'])await f(`/api/rides/${q.j.id}/${x}`,'POST',null,dt);
ok((await f(`/api/rides/${q.j.id}/rate-rider`,'POST',{stars:5},dt)).s===404,'captain cannot rate the rider (removed)');
ok((await f(`/api/rides/${q.j.id}/rate`,'POST',{stars:4},rt)).s===200,'rider still rates the captain');
const bd=await f('/api/register','POST',{name:'x',phone:'01000000077',role:'driver',pass:'pass1234',car:'x',plate:'1',vehicleType:'car',docs:{idFront:'a',idBack:'b',license:'c'}});ok(bd.s===400,'non-image documents rejected');}
{const sr=await f('/api/register','POST',{name:'راكب٣',phone:'01000000055',role:'rider',pass:'pass1234'});const st=sr.j.token;
ok((await f('/api/rides','POST',{from,to,vehicleType:'car',schedAt:Date.now()+60000},st)).s===400,'scheduled ride too soon rejected');
ok((await f('/api/rides','POST',{from,to,vehicleType:'car',schedAt:Date.now()+9*86400e3},st)).s===400,'scheduled ride too far rejected');
const sc=await f('/api/rides','POST',{from,to,vehicleType:'car',schedAt:Date.now()+3*3600e3},st);ok(sc.s===200&&sc.j.schedAt>0,'scheduled ride created');
const ml=await f('/api/rides/open','GET',null,dt);ok(!ml.j.some(x=>x.id===sc.j.id),'scheduled ride hidden from captains until 30 min before');
const dd=await f('/api/admin/docs/'+'x','GET',null,null,AK);ok(dd.s===200,'admin docs endpoint ok with key');ok((await f('/api/admin/docs/x')).s===401,'docs need admin key');}
// captain cancel pause: more than 5 cancels in an hour pauses the captain for 1 hour
{const pc=await f('/api/register','POST',{name:'كنسل',phone:'01000000006',role:'driver',pass:'pass1234',car:'x',plate:'3',vehicleType:'car',docs,photo:img,carPhoto:img});
await f(`/api/admin/drivers/${pc.j.user.id}/approve`,'POST',null,null,AK);await f(`/api/admin/drivers/${pc.j.user.id}/credit`,'POST',{amount:200},null,AK);
const rr=await f('/api/register','POST',{name:'راكب٢',phone:'01000000007',role:'rider',pass:'pass1234'});const pt=pc.j.token,rt2=rr.j.token;let last;
for(let i=1;i<=6;i++){const q=await f('/api/rides','POST',{from,to,vehicleType:'car'},rt2);const a=await f(`/api/rides/${q.j.id}/accept`,'POST',null,pt);if(i<=5)ok(a.s===200,'captain accepts before pause #'+i);await f(`/api/rides/${q.j.id}/cancel`,'POST',{reason:'x'},pt);if(i===5)ok((await goOnline(pt)).s===200,'5 cancels do not pause');}
const me2=await f('/api/me','GET',null,pt);ok(me2.j.pausedUntil>Date.now()+3500000,'6th cancel pauses captain ~1h');
const q7=await f('/api/rides','POST',{from,to,vehicleType:'car'},rt2);const a7=await f(`/api/rides/${q7.j.id}/accept`,'POST',null,pt);ok(a7.s===403&&/5/.test(a7.j.error),'paused captain cannot accept');
const on=await goOnline(pt);ok(on.s===403,'paused captain cannot go online');}
{const r0=await fetch(A+'/api/admin/login-link',{method:'POST'});ok(r0.status===401,'login link needs the admin key');
const r1=await fetch(A+'/api/admin/login-link',{method:'POST',headers:AK});const j1=await r1.json();
ok(r1.status===200&&/\/admin-login\?t=[0-9a-f]{48}$/.test(j1.url),'admin can mint a one-time login link');
const p1=j1.url.replace(/^https?:\/\/[^/]+/,'');const tok1=j1.url.split('t=')[1];
const g1=await fetch(A+p1);const g1t=await g1.text();
ok(g1.status===200&&g1t.includes('دخول')&&!g1.headers.get('set-cookie'),'preview GET shows the login button and burns nothing');
const g2=await fetch(A+p1);ok(g2.status===200&&(await g2.text()).includes('دخول لوحة الإدارة'),'a second preview GET still does not burn it');
const r2=await fetch(A+p1,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:tok1})});const sc=r2.headers.get('set-cookie')||'';
ok(r2.status===200&&/rydo_adm=/.test(sc)&&/HttpOnly/.test(sc),'the button POST sets the admin cookie');
ok((await fetch(A+'/api/admin/data',{headers:{Cookie:sc.split(';')[0]}})).status===200,'cookie opens the admin data');
ok((await fetch(A+p1,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:tok1})})).status===410,'login link works once only');
ok((await (await fetch(A+p1)).text()).includes('<h1>الرابط انتهى</h1>'),'the GET says expired after the POST used it');
ok((await fetch(A+'/api/admin/data',{headers:{Cookie:'rydo_adm=999.bad'}})).status===401,'forged admin cookie rejected');
ok((await fetch(A+'/api/admin/data')).status===401,'no key and no cookie is still 401');}
{const r0=await fetch(A+'/api/admin/pass-link',{method:'POST'});ok(r0.status===401,'passcode setup link needs admin auth');
const r1=await fetch(A+'/api/admin/pass-link',{method:'POST',headers:AK});const j1=await r1.json();
ok(r1.status===200&&/\/admin-pass\.html\?t=[0-9a-f]{48}$/.test(j1.url),'admin can mint a passcode setup link');
const tok=j1.url.split('t=')[1];const P='رایدو2026';
ok((await fetch(A+'/api/admin/pass-set',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:tok,pass:'123'})})).status===400,'short passcode rejected');
ok((await fetch(A+'/api/admin/pass-set',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:'deadbeef',pass:'123456'})})).status===403,'bad setup token rejected');
const rs=await fetch(A+'/api/admin/pass-set',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:tok,pass:P})});
ok(rs.status===200,'passcode set through the setup link');
ok((await fetch(A+'/api/admin/data',{headers:{'x-admin-key':encodeURIComponent(P)}})).status===200,'his own passcode opens the admin data');
ok((await fetch(A+'/api/admin/data',{headers:{'x-admin-key':encodeURIComponent('غلط123456')}})).status===401,'wrong passcode rejected');
ok((await fetch(A+'/api/admin/data',{headers:AK})).status===200,'the shared key still works after a passcode is set');
ok((await fetch(A+'/api/admin/data',{headers:{'x-admin-key':encodeURIComponent(P)}})).status===200,'passcode still works');
ok((await fetch(A+'/api/admin/pass-set',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:tok,pass:'another123'})})).status===403,'setup link works once only');
ok((await fetch(A+'/admin-pass.html')).status===200,'passcode page is served');}
{// loyalty: 5 completed rides earn a 10% discount on the next one, automatically
 const lr=await f('/api/register','POST',{name:'ولاء',phone:'01000000096',role:'rider',pass:'pass1234'});const lt=lr.j.token;
 await goOnline(dt);await f('/api/driver/location','POST',{lat:29.31,lng:30.84},dt);
 for(let i=0;i<5;i++){const b=await f('/api/rides','POST',{from,to,vehicleType:'car'},lt);await f(`/api/rides/${b.j.id}/accept`,'POST',null,dt);await f(`/api/rides/${b.j.id}/arrived`,'POST',null,dt);await f(`/api/rides/${b.j.id}/start`,'POST',null,dt);await f(`/api/rides/${b.j.id}/complete`,'POST',null,dt);}
 const est=await f('/api/estimate','POST',{from,to:{lat:29.39162,lng:30.49765}},lt);ok(est.j.loyalty===true,'5 completed rides unlock the loyalty discount');
 const lb=await f('/api/rides','POST',{from,to:{lat:29.39162,lng:30.49765},vehicleType:'car'},lt);
 ok(lb.j.loyalty===true&&lb.j.fare===Math.max(25,Math.round(est.j.base.car*0.9*2)/2),'loyalty ride charged max(minimum, round(fare*0.9)) = '+lb.j.fare);
 await f(`/api/rides/${lb.j.id}/cancel`,'POST',null,lt);
 ok((await f('/api/estimate','POST',{from,to:{lat:29.39162,lng:30.49765}},lt)).j.loyalty===false,'the discount is used up after one ride');
 const b6=await f('/api/rides','POST',{from,to,vehicleType:'car'},lt);await f(`/api/rides/${b6.j.id}/accept`,'POST',null,dt);await f(`/api/rides/${b6.j.id}/arrived`,'POST',null,dt);await f(`/api/rides/${b6.j.id}/start`,'POST',null,dt);const c6=await f(`/api/rides/${b6.j.id}/complete`,'POST',null,dt);
 ok(c6.j.commission>0&&c6.j.freeRide===false,'the 6th completed ride carries the 15% commission ('+c6.j.commission+')');
}
{const ad=await f('/api/admin/data','GET',null,null,AK);const oneRide=Object.keys(ad.j.rides||{}).length?null:null;
 const hist=await f('/api/rides/history','GET',null,rt);const anyId=(hist.j||[]).map(x=>x.id)[0];
 ok((await f('/api/admin/rides/'+anyId+'/del','POST',null,null,AK)).s===200,'admin can delete a finished ride');
 ok((await f('/api/admin/rides/'+anyId+'/del','POST',null,null,AK)).s===404,'deleting it twice is a 404');
 ok((await f('/api/admin/rides/nope/del','POST')).s!==200,'ride delete needs admin auth (no key, nothing happens)');
}
{// trial credit stops counting toward the 20 EGP gate once the 5 free rides are used
 const gr=await f('/api/register','POST',{name:'بوابة',phone:'01000000097',role:'rider',pass:'pass1234'});const gt=gr.j.token;
 const gd=await f('/api/register','POST',{name:'كابتن بوابة',phone:'01000000004',role:'driver',pass:'pass1234',car:'هوندا',plate:'77',color:'أسود',vehicleType:'moto',docs,photo:img,carPhoto:img});
 const gid=gd.j.user.id,gtok=gd.j.token;
 await f('/api/admin/drivers/'+gid+'/approve','POST',null,null,AK);
 await goOnline(gtok);await f('/api/driver/location','POST',{lat:29.31,lng:30.84},gtok);
 let firstAcc=null;
 for(let i=0;i<5;i++){const b=await f('/api/rides','POST',{from,to,vehicleType:'moto'},gt);const acc=await f('/api/rides/'+b.j.id+'/accept','POST',null,gtok);if(i===0)firstAcc=acc;await f('/api/rides/'+b.j.id+'/arrived','POST',null,gtok);await f('/api/rides/'+b.j.id+'/start','POST',null,gtok);await f('/api/rides/'+b.j.id+'/complete','POST',null,gtok);}
 ok(firstAcc&&firstAcc.s===200,'trial credit satisfies the gate while free rides remain');
 const s1=await f('/api/driver/summary','GET',null,gtok);
 ok(s1.j.freeRidesLeft===0&&s1.j.wallet===100&&s1.j.paid===0,'after 5 free rides: wallet 100 all trial, paid 0 (got paid '+s1.j.paid+')');
 ok(s1.j.gateOk===false&&/خلصت رحلاتك المجانية/.test(s1.j.gateMsg||''),'summary tells him the free rides are done and to top up');
 const b6=await f('/api/rides','POST',{from,to,vehicleType:'moto'},gt);
 const a6=await f('/api/rides/'+b6.j.id+'/accept','POST',null,gtok);
 ok(a6.s===403&&/خلصت رحلاتك المجانية/.test(a6.j.error||''),'accept is refused once free rides are used and paid balance is under 20');
 await f('/api/rides/'+b6.j.id+'/cancel','POST',null,gt);
 const on1=await goOnline(gtok);
 ok(on1.s===403&&/خلصت رحلاتك المجانية/.test(on1.j.error||''),'go-online is refused with the same gate message once the free rides are used');
 await f('/api/complaints','POST',{text:'طلب شحن محفظة الكابتن - الرصيد الحالي 100 جنيه'},gtok);
 ok((await f('/api/driver/summary','GET',null,gtok)).j.topupPending===true,'top-up request shows as pending');
 await f('/api/admin/drivers/'+gid+'/credit','POST',{amount:100},null,AK);
 const s2=await f('/api/driver/summary','GET',null,gtok);
 ok(s2.j.paid===100&&s2.j.gateOk===true,'a real top-up puts paid money in and opens the gate');
 ok(s2.j.topupPending===false,'crediting the captain clears the top-up request without waiting for a manual resolve');
 const b7=await f('/api/rides','POST',{from,to,vehicleType:'moto'},gt);
 ok((await f('/api/rides/'+b7.j.id+'/accept','POST',null,gtok)).s===200,'captain can accept again after topping up');
 await f('/api/rides/'+b7.j.id+'/cancel','POST',null,gt);
}
for(const p of['/','rider.html','driver.html','admin.html','common.js'])ok((await fetch(A+'/'+p.replace(/^\//,''))).status===200,'static '+p);
}catch(e){console.log('ERR',e);process.exitCode=1}s.kill();require('fs').rmSync(__dirname+'/data.json',{force:true})},800);
