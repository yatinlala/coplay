// Pairs both windows (A on the left, B on the right), logs their state to store.log
// and adds helpers. With two browsers, run two.js first. store.localOnly = false
// uses STUN. Chrome replaces local addresses on websites with .local names, which
// cannot be resolved across the virtual machine's NAT. store.addressB replaces
// them in B's answer.
store.run=false;store.token=null;
const panels=store.panels??[store.panel,store.panel];
const list=p=>p.evaluate(async()=>{const r=[];for(const t of await chrome.tabs.query({})){try{const s=await chrome.tabs.sendMessage(t.id,'status');if(s?.state){const w=await chrome.windows.get(t.windowId);r.push({id:t.id,left:w.left})}}catch{}}return r.sort((a,b)=>a.left-b.left)});
const found=store.panels?(await Promise.all(panels.map(list))).map((r,i)=>{if(r.length!==1) throw new Error('AB'[i]+' tabs '+r.length);return r[0]}):await list(store.panel); if(found.length!==2) throw new Error('tabs '+JSON.stringify(found));
store.tabs=found.map(f=>f.id);
store.ask=(i,req)=>panels[i].evaluate(([t,r])=>chrome.tabs.sendMessage(t,r),[store.tabs[i],req]);
store.stat=async()=>{const s=await Promise.all([0,1].map(i=>store.ask(i,{action:'inspect'})));return s.map(x=>({phase:x.phase,sync:x.sync,ad:x.ad,err:x.syncError||x.error,rtt:x.rtt,pos:x.position}))};
const until=async(i,ph)=>{for(let k=0;k<200;k++){const s=await store.ask(i,{action:'inspect'});if(s.phase===ph)return s.code;await wait(100)}throw new Error('no '+ph)};
for(const i of [0,1]) await store.ask(i,{action:'disconnect'});
await store.ask(0,{action:'create',text:'',localOnly:store.localOnly??true}); const o=await until(0,'offer');
await store.ask(1,{action:'join',text:o,localOnly:store.localOnly??true}); let a=await until(1,'answer');
if(store.addressB){
  const z=await import('node:zlib'),x=JSON.parse(z.inflateSync(Buffer.from(a.slice(8),'base64url')));
  x.sdp=x.sdp.replace(/[0-9a-f-]{36}\.local/g,store.addressB);
  a='COPLAY1:'+z.deflateSync(JSON.stringify(x)).toString('base64url');
}
await store.ask(0,{action:'accept',text:a});await until(0,'connected');
store.read=p=>p.evaluate(()=>{const v=document.querySelector('video'),s=document.querySelector('input[data-testid=scrubber-bar]');return{t:Date.now()/1e3,raw:v?.currentTime,ui:s?s.valueAsNumber:null,ad:!!document.querySelector('[data-testid=countdown]')?.checkVisibility(),paused:v?.paused,seeking:v?.seeking,ready:v?.readyState}});
const log=store.log=[];const token=store.token={};(async()=>{while(store.token===token){try{const[x,y,s]=await Promise.all([store.read(store.A),store.read(store.B),store.stat()]);log.push([x,y,s]);if(log.length>60000)log.shift()}catch(e){log.push(String(e).slice(0,80))}await wait(150)}})();
store.btn=async(p,id)=>{await p.mouse.move(400,200);await p.mouse.move(420,220);await wait(350);const b=await p.locator(`[data-testid="${id}"]`).first().boundingBox({timeout:3000});await p.mouse.click(b.x+b.width/2,b.y+b.height/2);await p.mouse.move(400,200)};
store.click=async(p,sec)=>{ await p.mouse.move(400,300); await p.mouse.move(420,320); await wait(400); const b=await p.locator('input[data-testid=scrubber-bar]').boundingBox(); const max=await p.evaluate(()=>+document.querySelector('input[data-testid=scrubber-bar]').max); const x=b.x+b.width*sec/max,y=b.y+b.height/2; await p.mouse.move(x-2,y); await p.mouse.click(x,y); await wait(50); await p.mouse.move(400,300); return [b,x,y]};
return JSON.stringify(await store.stat());
