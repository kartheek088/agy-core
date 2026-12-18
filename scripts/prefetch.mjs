// Run only in the native hook process after restricting PATH.
import { basename } from 'node:path';
import { buildIndex } from './index.mjs';
import { graph } from './graph.mjs';
import { budget, canonicalRoot, fingerprint, freshInventoryBudget, hasSensitiveContent,
  safePath, withRepository, withinBudget } from './repository.mjs';

const source=/\.(?:[cm]?[jt]sx?|py|sql|rs|go|java)$/i;
const ignored=/^(?:the|and|with|from|this|that|file|files|across|modules|trace|fix|debug|code|only|your|find|callers|check|project|repo|function|return|data|what|does|when|into|which|where|why|how|use|read|include|test|tests|should|user|implement|update|changes|called|entry|point|work|flow)$/;
const matches=(line,terms)=>new Set((line.toLowerCase().match(/[a-z_$][\w$]{2,}/g)??[]).filter(word=>terms.has(word))).size;

export function evidence(root,input,kind) {
  if (!root || canonicalRoot(root)!==root || root.split('/').length<3 ||
      !safePath(root.slice(1)) || hasSensitiveContent(root) || /^\/(?:proc|sys|dev|etc)\//.test(root)) return null;
  const lower=input.toLowerCase();
  const terms=new Set((lower.match(/[a-z_$][\w$]{2,63}/g)??[]).filter(t=>!ignored.test(t)).slice(0,32));
  const identifiers=new Set((input.match(/[a-zA-Z_$][\w$]{4,63}/g)??[])
    .filter(t=>t.includes('_') || /[a-z][A-Z]/.test(t)).map(t=>t.toLowerCase()).filter(t=>terms.has(t)));
  // Match ordinary workflow words to identifiers such as processCheckout and sendOtp.
  const flows=new Set([...terms].filter(t=>/^(checkout|payments?|refunds?|login|register|registration|otp|email|cleanup|timetable|scheduling|authentication|webhook)$/.test(t)));
  if (flows.has('cleanup')) flows.add('clean');
  if (!terms.size) return null;
  return freshInventoryBudget(()=>withinBudget(1200,()=>withRepository(root,repo=>{
    const paths=repo.paths.filter(([p])=>source.test(p) && !p.split('/').some(part=>part.startsWith('.')) &&
      !/(?:^|[./_-])(?:config|generated|min|lock|fixtures?|mocks?|settings|dumps?)(?:[./_-]|$)/i.test(p));
    if (!paths.length) return null;
    const index=buildIndex({...repo,paths},null,{readOnly:true,priorities:[...terms]});
    const ranked=[];
    for (const [path,entry] of index.entries) {
      if (!budget()) return null;
      const body=index.bodies.get(path);
      if (!body || entry.changed || /[\u202a-\u202e\u2066-\u2069]/.test(body)) continue;
      const lines=body.split(/\r?\n/);
      const named=lower.includes(basename(path).toLowerCase());
      let best=0,at=0;
      lines.forEach((line,i)=>{
        const n=matches(line,terms);
        const declaration=line.match(/\b(?:function|class|def|const|func)\s+([\w$]+)/i);
        const workflow=flows.size && line.length<=2048 &&
          line.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z]+/).some(w=>flows.has(w));
        const value=(workflow?5:0)+(declaration && identifiers.has(declaration[1].toLowerCase())?15:0)+n*2+(n?10*matches(line,identifiers):0)+(n && /\b(?:def|class|function|const|export|func)\b/.test(line)?1:0);
        if (value>best) { best=value; at=i; }
      });
      const defined=entry.definitions.some(row=>terms.has(row[1].toLowerCase()));
      ranked.push({path,lines,at,score:best+Number(named)*40+Number(defined)*8});
    }
    ranked.sort((a,b)=>b.score-a.score);
    if (!ranked.length || ranked[0].score<5) return null;
    const {outgoing,incoming}=graph(index.entries);
    const queue=[ranked[0],...ranked.slice(1).filter(item=>item.score>=10).slice(0,2)],seen=new Set(), rows=[];
    const edges=kind==='trace'?incoming:outgoing;
    const byPath=new Map(ranked.map(row=>[row.path,row]));
    const limit=kind==='trace'?2400:3200;
    while (budget() && rows.length<7) {
      const item=queue.shift()??ranked.find(row=>row.score>=5 && !seen.has(row.path));
      if (!item) break;
      const {path,lines,at}=item;
      if (seen.has(path)) continue;
      seen.add(path);
      for (const edge of edges.get(path)??[]) {
        const neighbor=byPath.get(kind==='trace'?edge.from:edge.to);
        if (neighbor && !seen.has(neighbor.path)) queue.push(neighbor);
      }
      if (fingerprint(repo.root,path,repo.device)!==index.entries.get(path).fingerprint) return null;
      const full=Buffer.byteLength(lines.join('\n'))<=850;
      const sql=/^\s*create (?:or replace )?function /i.test(lines[at]);
      let start=full?0:Math.max(0,at-(sql?0:2));
      let end=full?lines.length:Math.min(lines.length,at+(sql?10:9));
      let text=lines.slice(start,end).join('\n');
      const available=Math.min(1750,limit-Buffer.byteLength(JSON.stringify(rows))-Buffer.byteLength(path)-64);
      while (Buffer.byteLength(text)>available && (start<at || end>at+1)) {
        if (start<at) start++;
        else end--;
        text=lines.slice(start,end).join('\n');
      }
      if (Buffer.byteLength(text)>available) continue;
      const row={path,line:start+1,text};
      if (Buffer.byteLength(JSON.stringify([...rows,row]))<=limit) rows.push(row);
    }
    return budget() && rows.length && rows[0].path===ranked[0].path ? rows : null;
  })));
}
