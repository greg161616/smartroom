const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const root=path.join(__dirname,'../mobile/src');
function load(file,imports={}){const r=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});const c={exports:{},require:n=>{if(n in imports)return imports[n];throw Error(n)},setTimeout,clearTimeout};vm.runInNewContext(r.outputText,c,{filename:file});return c.exports;}
const m=load('lib/liveModel.ts'),{createLiveSync}=load('lib/liveSync.ts',{'./liveModel':m});
const plain=x=>JSON.parse(JSON.stringify(x));
const start=Date.parse('2026-11-24T14:00:00Z');
const signal={device_id:'d',device_name:'ESP8266',last_seen:new Date(start).toISOString(),revision:0,relays_rev:0,settings_rev:0,commands_rev:0,schedules_rev:0,logs_rev:0};
const relay={id:'r',device_id:'d',name:'Light 1',channel:1,actual_state:false,updated_at:new Date(start).toISOString()};
const initial={room:{id:'room',name:'My Room'},device:{id:'d',name:'ESP8266',last_seen:signal.last_seen},relays:[relay],settings:{device_id:'d',gesture_enabled:true,mode:'wave',distance_cm:15,hold_ms:3000},commands:[],logs:[],schedules:[]};
assert.deepEqual(plain(m.changedSections(signal,{...signal,revision:1,last_seen:new Date(start+10000).toISOString()})),[]);
assert.deepEqual(plain(m.changedSections(signal,{...signal,revision:5,commands_rev:2})),['commands','schedules']);
assert.deepEqual(plain(m.changedSections(signal,{...signal,revision:8,relays_rev:2,logs_rev:2})),['relays','logs']);
assert.deepEqual(plain(m.changedSections({...signal,revision:3},{...signal,revision:2,relays_rev:1})),[]);
assert.equal(m.parseSignal({...signal,revision:'23'}).revision,23);
assert.throws(()=>m.parseSignal({...signal,revision:null}));
assert.equal(m.isDeviceOnline(signal.last_seen,start+24999),true);assert.equal(m.isDeviceOnline(signal.last_seen,start+25000),false);
assert.equal(m.nextDeadline(initial,start),start+25000);
const climate=m.parseSignal({...signal,sensor_protocol:1,sensor_valid:true,temperature_c:'29.5',
 humidity_pct:65,sensor_updated_at:signal.last_seen,sensor_settings_revision:3});
const reported=m.mergeDevice(initial.device,climate);
assert.equal(reported.temperature_c,29.5);
assert.equal(reported.sensor_settings_revision,3);
assert.equal(m.nextDeadline({...initial,device:reported},start+25000),start+m.CLIMATE_FRESH_MS);
const calls=[];
const api=load('lib/api.ts',{'./liveModel':m,'./supabase':{supabase:{rpc:async(name,args)=>{
 calls.push({name,args});return {data:1,error:null};
}}}});
const queuedCommands=[
 {status:'pending',expires_at:new Date(start+30000).toISOString()},
 {status:'applied',expires_at:new Date(start+31000).toISOString()},
 {status:'pending',expires_at:new Date(start+32000).toISOString()},
];
assert.equal(m.commandExpiryCutoff(queuedCommands,start+29999),-Infinity);
assert.equal(m.commandExpiryCutoff(queuedCommands,start+31000),start+30000);
assert.equal(m.commandExpiryCutoff(queuedCommands,start+32000),start+32000);

const secondRelay={...relay,id:'r2',channel:2};
const pendingOn={id:'c1',relay_id:relay.id,desired_state:true,status:'pending',expires_at:new Date(start+30000).toISOString()};
function checkButtons(states,commands,now,expectedLights,expectedGroup,turnAllOn){
 const relays=[relay,secondRelay].map((row,i)=>({...row,actual_state:states[i]}));
 const controls=m.getLightControls(relays,commands,m.commandExpiryCutoff(commands,now));
 assert.deepEqual(Array.from(controls.lights,light=>[light.isOn,light.pending]),expectedLights);
 assert.equal(controls.groupState,expectedGroup);
 assert.equal(controls.turnAllOn,turnAllOn);
}
checkButtons([false,false],[],start,[[false,false],[false,false]],'off',true);
checkButtons([true,false],[],start,[[true,false],[false,false]],'mixed',false);
checkButtons([false,true],[],start,[[false,false],[true,false]],'mixed',false);
checkButtons([true,true],[],start,[[true,false],[true,false]],'on',false);
checkButtons([null,false],[],start,[[null,false],[false,false]],'unknown',true);
checkButtons([false,false],[pendingOn],start,[[false,true],[false,false]],'off',true);
checkButtons([false,false],[pendingOn,{...pendingOn,id:'c2',relay_id:secondRelay.id}],start,[[false,true],[false,true]],'off',true);
checkButtons([false,false],[pendingOn],start+30000,[[false,false],[false,false]],'off',true);
checkButtons([true,false],[{...pendingOn,status:'applied'}],start,[[true,false],[false,false]],'mixed',false);
checkButtons([true,false],[{...pendingOn,desired_state:false}],start,[[true,true],[false,false]],'mixed',false);

const merged=m.mergeSnapshot(initial,{relays:[{...relay,updated_at:new Date(start+10000).toISOString()}]});assert.equal(merged,initial);
const changed=m.mergeSnapshot(initial,{relays:[{...relay,actual_state:true}]});assert.notEqual(changed.relays[0],relay);assert.equal(changed.settings,initial.settings);
assert.equal(m.commandText({desired_state:true,status:'pending',expires_at:new Date(start+30000).toISOString()},start+30000),'Request ON · expired (local estimate)');
assert.equal(m.mergeDevice(initial.device,{...signal,last_seen:null}).last_seen,null);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(pred,label){for(let i=0;i<100;i++){if(pred())return;await sleep(3);}throw Error('Timed out: '+label);}
(async()=>{
 await api.requestLights(initial,1,true);
 assert.deepEqual(plain(calls),[{name:'request_lights_from_report',args:{
  p_device:'d',p_channel:1,p_state:true,p_last_seen:signal.last_seen,p_expected1:false,p_expected2:null,
 }}]);
 let current=plain(initial),row=plain(signal),connections=[],reads=[],full=0,signals=0,last=null,state=null,hold=null,holdFull=null,closed=0,failNext=false;
 const mgr=createLiveSync({
  discover:async()=>({roomId:'room',deviceId:'d'}),fetchLive:async()=>plain(row),fetchRoom:async()=>{full++;if(holdFull)await holdFull;return plain(current);},
  fetchParts:async(_s,parts)=>{reads.push([...parts].sort());if(failNext){failNext=false;throw Error('network lost');}const patch={};for(const p of parts)patch[p]=plain(current[p]);if(hold)await hold.promise;return patch;},
  subscribe:(id,onSignal,onStatus)=>{const c={onSignal,onStatus};connections.push(c);setTimeout(()=>onStatus('SUBSCRIBED'),0);return()=>{closed++;onStatus('CLOSED');};},
  onSnapshot:(s,heartbeatOnly)=>{last=s;if(heartbeatOnly)signals++;},onState:s=>state=s,
 },{debounce:4,joinTimeout:100,retryMin:8,retryMax:16});
 try{
  mgr.start();await until(()=>state?.connection==='live','first connect');assert.equal(full,1);assert.equal(mgr.canWrite(),true);
  const emit=()=>connections.at(-1).onSignal(plain(row));
  row={...row,revision:1,last_seen:new Date(start+10000).toISOString()};emit();await sleep(20);assert.equal(reads.length,0);assert.equal(full,1);assert.equal(signals,1);assert.equal(last.device.last_seen,row.last_seen);
  // A jump in revisions (missed message) still discovers changed buckets.
  current.relays[0].actual_state=true;current.logs=[{id:'l',device_id:'d',message:'ON',created_at:row.last_seen}];
  row={...row,revision:4,relays_rev:1,logs_rev:1};emit();await until(()=>last.relays[0].actual_state&&last.logs.length===1,'relay/log update');assert.deepEqual(reads[0],['logs','relays']);assert.equal(full,1);
  // Burst coalescing and command -> schedule dependency.
  row={...row,revision:5,commands_rev:1};emit();row={...row,revision:6,schedules_rev:1};emit();await until(()=>reads.length===2,'burst');assert.deepEqual(reads[1],['commands','schedules']);
  // Mutation fallback reads only specified sections, even if no signal arrives.
  current.settings.distance_cm=22;mgr.invalidate(['settings']);await until(()=>last.settings.distance_cm===22,'local write');assert.deepEqual(reads.at(-1),['settings']);
  // Event arriving during in-flight read is queued rather than discarded.
  let release;hold={promise:new Promise(r=>release=r)};current.settings.distance_cm=23;row={...row,revision:7,settings_rev:1};emit();await until(()=>reads.length===4,'in-flight read');
  current.settings.distance_cm=24;row={...row,revision:8,settings_rev:2};emit();hold=null;release();await until(()=>last.settings.distance_cm===24,'second read');assert.equal(reads.length,5);
  // Old events cannot rewind state.
  connections.at(-1).onSignal({...row,revision:2,last_seen:signal.last_seen});await sleep(12);assert.equal(last.device.last_seen,row.last_seen);
  // Reconnect refreshes the full snapshot; stale channel callbacks are ignored.
  const old=connections.at(-1);old.onStatus('CHANNEL_ERROR');assert.equal(mgr.canWrite(),false);current.relays[0].actual_state=false;row={...row,revision:9,relays_rev:2};
  await until(()=>state.connection==='live'&&full===2,'reconnect');assert.equal(last.relays[0].actual_state,false);old.onSignal({...row,revision:99,last_seen:null});assert.equal(last.device.last_seen,row.last_seen);
  // Paused app holds no active subscription and does not read until resume.
  mgr.pause();assert.equal(state.connection,'paused');assert.equal(mgr.canWrite(),false);current.settings.distance_cm=29;row={...row,revision:10,settings_rev:3};await sleep(20);assert.equal(full,2);mgr.start();await until(()=>state.connection==='live'&&full===3,'resume');assert.equal(last.settings.distance_cm,29);
  // A failed targeted read forces a safe reconnection and catch-up.
  failNext=true;mgr.invalidate(['logs']);await until(()=>full===4&&state.connection==='live','failed read recovery');
  // A rename needs only the changed name data, even without a realtime signal.
  current.room.name='Studio';mgr.invalidate(['room']);
  await until(()=>last.room.name==='Studio','room rename');assert.deepEqual(reads.at(-1),['room']);assert.equal(full,4);
  // A targeted read finishing must not clear a queued manual refresh indicator.
  const beforeManual=reads.length;
  let releaseTarget,releaseFull;
  hold={promise:new Promise(r=>releaseTarget=r)};
  holdFull=new Promise(r=>releaseFull=r);
  mgr.invalidate(['settings']);await until(()=>reads.length===beforeManual+1,'targeted read before refresh');
  mgr.manual();assert.equal(state.loading,true);
  hold=null;releaseTarget();
  await until(()=>full===5,'manual refresh started');assert.equal(state.loading,true);
  holdFull=null;releaseFull();
  await until(()=>!state.loading,'manual refresh finished');assert.equal(mgr.canWrite(),true);
  const count=reads.length;await sleep(25);assert.equal(reads.length,count);assert.equal(full,5);
  // Ignore a late read response after disposal.
  let release2;hold={promise:new Promise(r=>release2=r)};mgr.invalidate(['settings']);await until(()=>reads.length>count,'late response');const lastBefore=last;mgr.dispose();hold=null;release2();await sleep(15);assert.equal(last,lastBefore);assert.ok(closed>=4);
  console.log('Live sync tests passed: heartbeat-only, skipped revisions, coalescing, targeted mutations, in-flight changes, stale callbacks, reconnection, pause/resume, failed reads, manual refresh and disposal.');
 }finally{mgr.dispose();}
})().catch(e=>{console.error(e);process.exitCode=1;});
