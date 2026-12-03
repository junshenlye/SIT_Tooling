const SLOT_STATUS = Object.freeze({1:'available',2:'pending-approval',3:'confirmed',5:'pending-supporter',6:'reserved',7:'closed',8:'unavailable'});
const clean = s => String(s ?? '').trim();
const norm = s => clean(s).toUpperCase();
function fail(code,message) { const e = new Error(message); e.code=code; throw e; }
function minutes(value) {
  const s=clean(value), match=s.match(/^(\d{1,2}):?(\d{2})$/);
  if(!match) fail('INVALID_TIME','Use a time such as 09:00.');
  const h=Number(match[1]),m=Number(match[2]);
  if(m>59||h>24||(h===24&&m!==0))fail('INVALID_TIME','Invalid clock time.');
  return h*60+m;
}
const clock=n=>`${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
function validateQuery(input) {
  const q={date:input?.date,from:input?.from||'07:00',to:input?.to||'22:00',resourceType:input?.resourceType||'Discussion Room',scope:input?.scope||{kind:'campus'},minCapacity:input?.minCapacity??0,durationMinutes:input?.durationMinutes??30};
  const date=new Date(q.date+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(q.date||'')||Number.isNaN(date.getTime())||date.toISOString().slice(0,10)!==q.date)fail('INVALID_DATE','Use a real calendar date in YYYY-MM-DD format.');
  if(!q.scope||typeof q.scope!=='object'||Array.isArray(q.scope))fail('INVALID_SCOPE','Scope must be an object.');
  q.scope=Object.fromEntries(['kind','room','area','campus','buildings'].filter(k=>q.scope[k]!==undefined).map(k=>[k,q.scope[k]]));
  for(const field of ['room','area','campus'])if(q.scope[field]!==undefined&&(typeof q.scope[field]!=='string'||q.scope[field].length>100))fail('INVALID_SCOPE','Scope names must be strings of at most 100 characters.');
  if(q.scope.buildings!==undefined){
    if(!Array.isArray(q.scope.buildings)||!q.scope.buildings.length||q.scope.buildings.length>32||q.scope.buildings.some(b=>typeof b!=='string'||!b.trim()||b.length>100))fail('INVALID_SCOPE','Provide 1–32 building names.');
    q.scope={...q.scope,buildings:[...new Set(q.scope.buildings)]};
  }
  if(typeof q.resourceType!=='string'||!q.resourceType||q.resourceType.length>100)fail('INVALID_RESOURCE_TYPE','Resource type must be at most 100 characters.');
  const start=minutes(q.from),end=minutes(q.to);
  if(start>=end||start%30||end%30)fail('INVALID_RANGE','Use an increasing, same-day range on half-hour boundaries.');
  if(!['room','area','campus'].includes(q.scope.kind))fail('INVALID_SCOPE','Scope must be room, area or campus.');
  if(q.scope.kind==='room'&&!clean(q.scope.room))fail('INVALID_SCOPE','A room scope requires an exact room name.');
  if(q.scope.kind==='area'&&!clean(q.scope.area)&&!q.scope.buildings?.length)fail('INVALID_SCOPE','An area scope requires an area name or building list.');
  if(!Number.isInteger(q.minCapacity)||q.minCapacity<0||!Number.isInteger(q.durationMinutes)||q.durationMinutes<30||q.durationMinutes%30)fail('INVALID_REQUIREMENT','Capacity must be a nonnegative integer; duration must be a positive multiple of 30 minutes.');
  q.from=clock(start);q.to=clock(end);
  return q;
}
function displayDate(iso) {
  const [y,m,d]=iso.split('-');
  return `${Number(d)} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m)-1]} ${y}`;
}
function normalizeSlots(raw,from='00:00',to='24:00') {
  const seen=new Map(),lower=minutes(from),upper=minutes(to);
  for(const row of raw) {
    const start=minutes(row.start??row.SLT_Time??row.slot??row.slttime);
    const end=row.end?minutes(row.end):start+30;
    if(start<lower||end>upper)continue;
    if(start%30||end!==start+30)fail('INVALID_SLOT','Unexpected slot duration from RBS.');
    const status=Number(row.status??row.SLT_STATUS??row.slotstatus);
    const slot={start:clock(start),end:clock(end),status:SLOT_STATUS[status]||'unknown',statusCode:status};
    const old=seen.get(start);
    if(old&&old.statusCode!==status)fail('CONFLICTING_SLOT','RBS returned conflicting statuses for the same room and time.');
    seen.set(start,slot);
  }
  return [...seen.values()].sort((a,b)=>minutes(a.start)-minutes(b.start));
}
function availableWindows(slots,duration=30) {
  const windows=[];
  for(const s of slots) {
    if(s.status!=='available')continue;
    const last=windows[windows.length-1];
    if(last&&last.end===s.start) {last.end=s.end;last.minutes+=30;}
    else windows.push({start:s.start,end:s.end,minutes:30});
  }
  return windows.filter(w=>w.minutes>=duration);
}
function matchesScope(room,scope) {
  if(scope.kind==='room')return norm(room.name)===norm(scope.room);
  if(scope.kind!=='area')return true;
  const areas=scope.buildings?.length?scope.buildings:[scope.area];
  return areas.some(a=>norm(room.building)===norm(a)||norm(room.name).startsWith(norm(a)+'-'));
}
function batch(items,size=10) {const result=[];for(let i=0;i<items.length;i+=size)result.push(items.slice(i,i+size));return result;}
async function mapLimit(items,limit,fn) {
  const results=new Array(items.length);let next=0,aborted;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while(!aborted){const i=next++;if(i>=items.length)return;try{results[i]=await fn(items[i],i);}catch(e){aborted=e;}}
  }));
  if(aborted)throw aborted;
  return results;
}
module.exports={SLOT_STATUS,clean,norm,fail,minutes,clock,validateQuery,displayDate,normalizeSlots,availableWindows,matchesScope,batch,mapLimit};
