import fs from 'fs';
const G=10*6e4,T=5*6e4;
const L=fs.readFileSync(process.argv[2],'utf8').split('\n').filter(Boolean).flatMap(l=>{try{return[JSON.parse(l)]}catch{return[]}});
const by={};for(const e of L)(by[e.session]??=[]).push(e);
const day=t=>{const d=new Date(t);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const sessions=[];const blocks=[];
for(const [id,ev] of Object.entries(by)){
  ev.sort((a,b)=>new Date(a.t)-new Date(b.t));
  const ts=ev.map(e=>+new Date(e.t));const segs=[];
  const push=(a,b,s)=>{if(b<=a)return;const l=segs[segs.length-1];if(l&&l[2]===s&&l[1]===a)l[1]=b;else segs.push([a,b,s])};
  let inTurn=false;
  for(let i=0;i<ev.length;i++){
    const e=ev[i];if(e.event==='UserPromptSubmit')inTurn=true;if(e.event==='Stop'||e.event==='SessionEnd'||e.event==='SessionStart')inTurn=false;
    const a=ts[i],b=i+1<ev.length?ts[i+1]:null;const st=inTurn?'c':'u';
    if(b==null||b-a>G){push(a,a+T,'u');if(b!=null)push(a+T,b,'x');}
    else push(a,b,st);
  }
  const first=(ev.find(e=>e.prompt)?.prompt||'').replace(/\s+/g,' ').slice(0,70);
  sessions.push({id:id.slice(0,8),p:ev[ev.length-1].project,d:day(ts[0]),f:first,s:segs});
  // project blocks for overlap
}
const byP={};for(const e of L)(byP[e.project]??=[]).push(+new Date(e.t));
for(const [p,ts] of Object.entries(byP)){ts.sort((a,b)=>a-b);let b=ts[0],l=b;for(const t of ts.slice(1)){if(t-l>G){blocks.push([b,l+T,p]);b=t}l=t}blocks.push([b,l+T,p])}
// concurrency segments: number of projects active
const cuts=[...new Set(blocks.flatMap(x=>[x[0],x[1]]))].sort((a,b)=>a-b);const conc=[];
for(let i=0;i+1<cuts.length;i++){const a=cuts[i],b=cuts[i+1];const ps=[...new Set(blocks.filter(x=>x[0]<=a&&x[1]>=b).map(x=>x[2]))];if(!ps.length)continue;const l=conc[conc.length-1];if(l&&l[1]===a&&l[2].join()===ps.sort().join())l[1]=b;else conc.push([a,b,ps.sort()])}
sessions.sort((a,b)=>a.p.localeCompare(b.p)||a.s[0][0]-b.s[0][0]);
fs.writeFileSync(process.argv[3],'const DATA='+JSON.stringify({sessions,conc,gap:10,tail:5})+';');
console.log(sessions.length,'sessions',conc.length,'conc', fs.statSync(process.argv[3]).size,'bytes');
