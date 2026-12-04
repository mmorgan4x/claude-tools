import fs from 'fs';
const SHOP={'7824ebfa':'Suction hooks','67eb4c86':'Keyboard','64950029':'Auger bit','c26b5adb':'Replacement net'};
const G=10*6e4,T=5*6e4;
const L=fs.readFileSync(process.argv[2],'utf8').split('\n').filter(Boolean).flatMap(l=>{try{return[JSON.parse(l)]}catch{return[]}});
const by={};for(const e of L)(by[e.session.slice(0,8)]??=[]).push(e);
const sessions=[];const blocks=[];
for(const [id,ev] of Object.entries(by)){
  ev.sort((a,b)=>new Date(a.t)-new Date(b.t));const ts=ev.map(e=>+new Date(e.t));
  let b0=ts[0],l=b0;for(const t of ts.slice(1)){if(t-l>G){blocks.push([b0,l+T,id]);b0=t}l=t}blocks.push([b0,l+T,id]);
  if(!SHOP[id])continue;
  const segs=[];const push=(a,b,s)=>{if(b<=a)return;const q=segs[segs.length-1];if(q&&q[2]===s&&q[1]===a)q[1]=b;else segs.push([a,b,s])};
  let inTurn=false;
  for(let i=0;i<ev.length;i++){const e=ev[i];if(e.event==='UserPromptSubmit')inTurn=true;if(['Stop','SessionEnd','SessionStart'].includes(e.event))inTurn=false;
    const a=ts[i],b=i+1<ev.length?ts[i+1]:null;
    if(b==null||b-a>G){push(a,a+T,'u');if(b!=null)push(a+T,b,'x')}else push(a,b,inTurn?'c':'u')}
  sessions.push({id,name:SHOP[id],f:(ev.find(e=>e.prompt)?.prompt||'').replace(/\s+/g,' ').slice(0,70),s:segs});
}
const name=id=>SHOP[id]||(by[id].at(-1).project+' '+id);
const cuts=[...new Set(blocks.flatMap(x=>[x[0],x[1]]))].sort((a,b)=>a-b);const conc=[];
for(let i=0;i+1<cuts.length;i++){const a=cuts[i],b=cuts[i+1];const act=[...new Set(blocks.filter(x=>x[0]<=a&&x[1]>=b).map(x=>x[2]))].sort();
  const shop=act.filter(x=>SHOP[x]).length;if(!shop)continue;const names=act.map(name);
  const q=conc[conc.length-1];if(q&&q[1]===a&&q[2].join()===names.join())q[1]=b;else conc.push([a,b,names,shop])}
sessions.sort((a,b)=>a.s[0][0]-b.s[0][0]);
fs.writeFileSync(process.argv[3],'const DATA='+JSON.stringify({sessions,conc})+';');
let share=0,raw=0;for(const [a,b,n,s] of conc){share+=(b-a)*s/n.length;raw+=(b-a)*s}
console.log('share',Math.round(share/6e4),'raw',Math.round(raw/6e4));
