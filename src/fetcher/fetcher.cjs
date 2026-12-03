const {performance}=require('node:perf_hooks');
const {clean,norm,fail,validateQuery,displayDate,normalizeSlots,availableWindows,matchesScope,batch,mapLimit}=require('./model.cjs');
const ORIGIN='https://rbs.singaporetech.edu.sg';
const SEARCH_CAP=60;
const READ_PATHS=new Set([
  '/Common/GetCampusListExcludeOldCampus','/Common/GetBuildingListExcludeOldBuilding',
  '/SRB001/GetBuildingListFilter','/SRB001/GetResourceTypeNameListForBooking',
  '/SRB001/SearchSRB001List','/MRB001/CheckParentChildRelation','/MRB002/ResourceReload',
  '/SRB001/GetTimeSlotListByresidNdatetime'
]);
class RbsFetcher {
  constructor(page,{concurrency=1,catalogTtlMs=300000}={}) {
    if(!Number.isInteger(concurrency)||concurrency<1||concurrency>3)fail('INVALID_CONCURRENCY','Use 1–3 concurrent read requests.');
    this.page=page;this.concurrency=concurrency;this.catalogTtlMs=catalogTtlMs;this.calls=[];this.savedCatalog=null;this.running=false;
  }
  fetchRoom(room,options) {return this.snapshot({...options,scope:{kind:'room',room}});}
  fetchArea(area,options) {return this.snapshot({...options,scope:Array.isArray(area)?{kind:'area',buildings:area}:{kind:'area',area}});}
  fetchCampus(options) {return this.snapshot({...options,scope:{kind:'campus',campus:options?.campus}});}
  async post(endpoint,data={},format='json') {
    if(!READ_PATHS.has(endpoint))fail('READ_ONLY','This fetcher allows only known availability-read endpoints.');
    const started=performance.now();
    const response=await this.page.evaluate(async({endpoint,data,origin})=>{
      if(location.origin!==origin)return{error:'REAUTH_REQUIRED'};
      const token=document.querySelector('input[name="__RequestVerificationToken"]')?.value;
      if(!token)return{error:'REAUTH_REQUIRED'};
      const body=new URLSearchParams();
      body.set('__RequestVerificationToken',token);
      for(const[k,v]of Object.entries(data)) {
        if(Array.isArray(v))v.forEach(x=>body.append(k+'[]',String(x)));
        else body.set(k,v==null?'':String(v));
      }
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
      try {
        const r=await fetch(endpoint,{method:'POST',credentials:'same-origin',redirect:'manual',signal:controller.signal,
          headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest'},body:body.toString()});
        if(r.type==='opaqueredirect'||r.status===0||[401,403].includes(r.status))return{error:'REAUTH_OR_ACCESS_DENIED',status:r.status};
        if(!r.ok)return{error:r.status===429?'RATE_LIMITED':'HTTP_ERROR',status:r.status};
        const text=await r.text();return{text,status:r.status,bytes:new TextEncoder().encode(text).length};
      }catch(e){return{error:e.name==='AbortError'?'REQUEST_TIMEOUT':'TRANSPORT_ERROR'};}
      finally{clearTimeout(timer);}
    },{endpoint,data,origin:ORIGIN});
    this.calls.push({path:endpoint,milliseconds:Math.round(performance.now()-started),status:response.status||null,bytes:response.bytes||0});
    if(response.error)fail(response.error,'RBS read failed; reconnect if the session expired. No booking was attempted.');
    if(format==='text')return response.text;
    try{return JSON.parse(response.text);}catch{fail('UNEXPECTED_RESPONSE','RBS returned a non-JSON response; sign-in may be required or the site may have changed.');}
  }
  async catalog({refresh=false}={}) {
    if(!refresh&&this.savedCatalog&&Date.now()-this.savedCatalog.fetchedAt<this.catalogTtlMs)return this.savedCatalog.data;
    const[campuses,buildings,types]=await mapLimit([
      ['/Common/GetCampusListExcludeOldCampus',{}],['/Common/GetBuildingListExcludeOldBuilding',{}],
      ['/SRB001/GetResourceTypeNameListForBooking',{RSRC_CAT:1}]
    ],this.concurrency,([p,d])=>this.post(p,d));
    if(![campuses,buildings,types].every(Array.isArray))fail('SCHEMA_CHANGED','RBS catalog response shape changed.');
    const data={campuses:campuses.map(r=>({id:r.CMPS_ID,name:clean(r.NAME)})),
      buildings:buildings.map(r=>({id:r.BLDNG_ID,name:clean(r.NAME),campusId:r.CMPS_ID||null})),
      resourceTypes:types.map(r=>({id:r.RSRC_TYP_ID,name:clean(r.RSRC_TYP_NAME)}))};
    this.savedCatalog={fetchedAt:Date.now(),data};return data;
  }
  async search(q,partition={}) {
    const result=await this.post('/SRB001/SearchSRB001List',{
      CapacityOperator:'',SingleCapacity:'',MinCapacity:'',MaxCapacity:'',campusID:partition.campusId||'',buildingID:partition.buildingId||'',
      bookingstatus:'All',BookingStatus:'All',faciequip:'facilities',Search:q.scope.kind==='room'?q.scope.room:'',
      ResourceType:q.resourceType,Location:'',LocationID:'',SearchDate:displayDate(q.date),SearchStartTime:q.from,SearchEndTime:q.to
    });
    if(!Array.isArray(result))fail('SCHEMA_CHANGED','RBS resource-search response shape changed.');
    return result;
  }
  async discover(q,catalog) {
    const truncated=[],visited=[],rawById=new Map();
    let initial={};
    if(q.scope.campus) {
      const c=catalog.campuses.find(c=>norm(c.name)===norm(q.scope.campus)||c.id===q.scope.campus);
      if(!c)fail('UNKNOWN_CAMPUS','Campus name must match an entry from catalog().');
      initial.campusId=c.id;
    }
    const visit=async(partition,level)=>{
      const rows=await this.search(q,partition);
      visited.push({campusId:partition.campusId||null,buildingId:partition.buildingId||null,count:rows.length});
      for(const r of rows)if(r.RSRC_ID)rawById.set(r.RSRC_ID,r);
      if(rows.length<SEARCH_CAP)return;
      if(!partition.campusId&&catalog.campuses.length&&level<2) {
        for(const c of catalog.campuses)await visit({...partition,campusId:c.id},level+1);
        return;
      }
      if(!partition.buildingId&&level<3) {
        let buildings=catalog.buildings;
        if(partition.campusId) {
          const b=await this.post('/SRB001/GetBuildingListFilter',{campusID:partition.campusId});
          if(!Array.isArray(b))fail('SCHEMA_CHANGED','RBS building-filter response shape changed.');
          buildings=b.map(r=>({id:r.BLDNG_ID,name:clean(r.NAME)}));
        }
        if(buildings.length) {for(const b of buildings)await visit({...partition,buildingId:b.id},level+1);return;}
      }
      truncated.push({...partition,count:rows.length});
    };
    const requested=q.scope.kind==='area'?(q.scope.buildings?.length?q.scope.buildings:[q.scope.area]):[];
    const resolved=requested.map(name=>catalog.buildings.find(b=>norm(b.name)===norm(name)||b.id===name));
    if(requested.length&&resolved.some(b=>!b))fail('UNKNOWN_AREA','Area must match a building from catalog(); for a school area, supply its explicit building list.');
    if(requested.length&&resolved.every(Boolean))for(const b of resolved)await visit({...initial,buildingId:b.id},0);
    else await visit(initial,0);
    const rooms=[...rawById.values()].map(r=>({
      id:r.RSRC_ID,name:clean(r.RSRC_NAME),resourceType:r.RSRC_TYP_NAME,typeId:r.RSRC_TYP_ID,capacity:Number(r.CAPACITY)||0,
      campus:r.CMPS_NAME||r.CAMPUS_NAME||null,building:r.BLDNG_NAME||r.BUILDING_NAME||clean(r.RSRC_NAME).split('-')[0],
      permitted:r.IS_PERMITTED===true,bookable:r.IS_BOOKABLE===true,_raw:r
    })).filter(r=>matchesScope(r,requested.length?{kind:'area',buildings:resolved.map(b=>b.name)}:q.scope)&&r.capacity>=q.minCapacity).sort((a,b)=>a.name.localeCompare(b.name));
    if(q.scope.kind==='room'&&rooms.length>1)fail('AMBIGUOUS_ROOM','More than one resource has this exact room name.');
    return{rooms,coverage:{complete:truncated.length===0,searchStatus:'All',scope:'Resources visible to the signed-in user',searchCap:SEARCH_CAP,partitions:visited,truncatedPartitions:truncated}};
  }
  async parseBatch(html,expected) {
    // Parse detached HTML, never attach server responses or execute embedded scripts.
    return this.page.evaluate(({html,expected})=>{
      const doc=new DOMParser().parseFromString(html,'text/html'),rows=[];
      for(const e of doc.querySelectorAll('[data-slotstatus]')) {
        const d=e.dataset;
        const id=d.rsrcid||e.closest('[data-rsrcid]')?.dataset.rsrcid;
        const desc=d.sltdesc||e.textContent.trim();
        const slot=d.slot||d.slttime||desc.split('-')[0];
        if(id&&slot)rows.push({roomId:id,start:slot,status:Number(d.slotstatus)});
      }
      return{rows,expectedIds:expected,parsedRoomIds:[...new Set(rows.map(r=>r.roomId))],
        noSlotField:doc.querySelector('#noslotForRSRC')?.value||null};
    },{html,expected:expected.map(r=>r.id)});
  }
  async fetchBatch(rooms,q) {
    if(rooms.length===1) {
      const r=rooms[0],d=r._raw;
      const rows=await this.post('/SRB001/GetTimeSlotListByresidNdatetime',{
        rsrcID:r.id,rsrctypID:r.typeId,bookingstatus:'All',SearchDate:displayDate(q.date),SearchStartTime:q.from,SearchEndTime:q.to,
        BKG_RUL:d.IS_BKGRUL,IS_SLD_Resource:d.IS_SLD
      });
      if(!Array.isArray(rows))fail('SLOT_RESPONSE_ERROR','RBS refused the requested room schedule.');
      return { rows: rows.map(row => ({ roomId: r.id, start: row.SLT_Time, status: row.SLT_STATUS })),
        missing: rows.length ? [] : [r.id] };
    }
    await this.post('/MRB001/CheckParentChildRelation',{RSRC_ID:rooms.map(r=>r.id)});
    const parameter=[{MRB002Date:displayDate(q.date),MRB002StartTime:q.from,MRB002EndTime:q.to,
      ResourceList:rooms.map(r=>({RSRC_ID:r.id,IS_SLD:r._raw.IS_SLD,Event_Type:r._raw.Event_Type,Disclaimer:r._raw.DISCLAIMER}))}];
    const html=await this.post('/MRB002/ResourceReload',{parameter:JSON.stringify(parameter),bookingstatus:'All',_rsrcCat:'facilities'},'text');
    const parsed=await this.parseBatch(html,rooms);
    const missing=rooms.filter(r=>!parsed.parsedRoomIds.includes(r.id));
    // A missing room is explicitly marked unreadable; absence never means free.
    return{rows:parsed.rows,missing:missing.map(r=>r.id)};
  }
  async snapshot(input) {
    if(this.running)fail('BUSY','One snapshot can run at a time per session.');
    this.running=true;
    this.calls=[];
    const begin=performance.now(),callStart=this.calls.length,startedAt=new Date().toISOString();
    try {
      const q=validateQuery(input),catalog=await this.catalog();
      if(!catalog.resourceTypes.some(t=>norm(t.name)===norm(q.resourceType)))fail('UNKNOWN_RESOURCE_TYPE','Resource type must match catalog().');
      q.resourceType=catalog.resourceTypes.find(t=>norm(t.name)===norm(q.resourceType)).name;
      const discovery=await this.discover(q,catalog);
      const readable=discovery.rooms.filter(r=>r.permitted&&r.bookable);
      const batches=batch(readable,10);
      const results=await mapLimit(batches,this.concurrency,rooms=>this.fetchBatch(rooms,q));
      const rows=results.flatMap(r=>Array.isArray(r)?r:r.rows),missing=new Set(results.flatMap(r=>Array.isArray(r)?[]:r.missing));
      const rooms=discovery.rooms.map(r=>{
        const slots=normalizeSlots(rows.filter(s=>s.roomId===r.id),q.from,q.to);
        const result={id:r.id,name:r.name,resourceType:r.resourceType,capacity:r.capacity,campus:r.campus,building:r.building,permitted:r.permitted,bookable:r.bookable,
          readStatus:!r.permitted?'not-permitted':!r.bookable?'not-bookable':missing.has(r.id)?'unreadable':'ok',
          slots,availableWindows:availableWindows(slots,q.durationMinutes)};
        return result;
      });
      const calls=this.calls.slice(callStart),finishedAt=new Date().toISOString();
      const failed=rooms.filter(r=>r.readStatus==='unreadable').map(r=>r.name);
      return{schemaVersion:'1.0',timezone:'Asia/Singapore',consistency:'Rolling snapshot; schedules are captured over the reported start/end interval, not atomically.',query:q,startedAt,finishedAt,
        coverage:{...discovery.coverage,complete:discovery.coverage.complete&&!failed.length&&!rooms.some(r=>r.slots.some(s=>s.status==='unknown')),unreadableRooms:failed,
          unknownStatusCount:rooms.reduce((n,r)=>n+r.slots.filter(s=>s.status==='unknown').length,0)},
        summary:{rooms:rooms.length,schedulesRead:rooms.filter(r=>r.readStatus==='ok').length,roomsWithMatches:rooms.filter(r=>r.availableWindows.length).length},
        timing:{wallMilliseconds:Math.round(performance.now()-begin),requestCount:calls.length,scheduleBatches:batches.length,concurrency:this.concurrency,calls},rooms};
    }finally{this.running=false;}
  }
  async benchmark(query,runs=3) {
    if(!Number.isInteger(runs)||runs<1||runs>5)fail('INVALID_RUNS','Use 1–5 measured runs.');
    const snapshots=[];
    for(let i=0;i<runs;i++)snapshots.push(await this.snapshot(query));
    const sorted=snapshots.map(s=>s.timing.wallMilliseconds).sort((a,b)=>a-b);
    return{query:snapshots[0].query,timezone:'Asia/Singapore',authenticationExcluded:true,catalogCaching:'First run may fetch catalog; later runs reuse catalog for up to five minutes. Availability is always re-fetched.',
      runs:snapshots.map(s=>({startedAt:s.startedAt,finishedAt:s.finishedAt,...s.summary,coverageComplete:s.coverage.complete,...s.timing})),
      statistics:{minMilliseconds:sorted[0],medianMilliseconds:sorted[Math.floor(sorted.length/2)],maxMilliseconds:sorted[sorted.length-1]}};
  }
  async inspect(what) {
    if(what==='dom')return this.page.evaluate(()=>({pathname:location.pathname,tokenPresent:!!document.querySelector('input[name="__RequestVerificationToken"]'),
      filters:Array.from(document.querySelectorAll('select,input')).filter(e=>!['hidden','password'].includes(e.type)).map(e=>({id:e.id,name:e.name,type:e.type,value:e.value})).slice(0,30)}));
    if(what==='search-schema') {
      const tomorrowSingapore=new Date(Date.now()+32*60*60*1000).toISOString().slice(0,10);
      const rows=await this.search(validateQuery({date:tomorrowSingapore,scope:{kind:'campus'}}));
      return{count:rows.length,keys:rows[0]?Object.keys(rows[0]):[],sample:rows.slice(0,2).map(r=>({name:r.RSRC_NAME,capacity:r.CAPACITY,permitted:r.IS_PERMITTED,bookable:r.IS_BOOKABLE,building:r.BLDNG_NAME}))};
    }
    fail('INVALID_INSPECTION','Supported inspections: dom, search-schema.');
  }
}
module.exports={RbsFetcher,READ_PATHS,SEARCH_CAP};
