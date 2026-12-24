import {supabase} from './supabase';
import type {Device,Relay,Settings,Command,Schedule,ScheduleKind,Log,Room} from './types';
import {parseSignal,type RefreshSection} from './liveModel';
function unwrap<T>(r:{data:T|null;error:{message:string}|null}):NonNullable<T> {if(r.error)throw Error(r.error.message);if(r.data==null)throw Error('No data returned');return r.data;}
export async function setup(){return unwrap(await supabase.rpc('setup_room')) as string;}
export async function discover(ownerId:string,isOwner:boolean){
 const room=isOwner
  ?{id:await setup()}
  :unwrap<{id:string}>(await supabase.from('rooms').select('id').eq('owner_id',ownerId).order('id').limit(1).single());
 const device=unwrap<Pick<Device,'id'>>(await supabase.from('devices').select('id').eq('room_id',room.id).order('id').limit(1).single());
 return {roomId:room.id,deviceId:device.id};
}
export type Snapshot={room:Room;device:Device;relays:Relay[];settings:Settings;logs:Log[];commands:Command[];schedules:Schedule[]};
export async function saveRoomNames(roomId:string,roomName:string|null,lightNames:Record<string,string>){
 const {error}=await supabase.rpc('save_room_names',{p_room:roomId,p_room_name:roomName,p_light_names:lightNames});
 if(error)throw Error(error.message);
}
const readRoom=async(id:string)=>unwrap(await supabase.from('rooms').select('id,name').eq('id',id).single()) as Room;
const readRelays=async(id:string)=>unwrap(await supabase.from('relays').select('*').eq('device_id',id).order('channel')) as Relay[];
const readSettings=async(id:string)=>{
 const row=unwrap(await supabase.from('device_settings').select('*').eq('device_id',id).single()) as Settings & Record<string,unknown>;
 return {
  ...row,
  clap_enabled:row.clap_enabled!==false,
  loud_enabled:row.loud_enabled!==false,
  temp_alerts_enabled:row.temp_alerts_enabled!==false,
  sensor_distance_cm:typeof row.sensor_distance_cm==='number'?row.sensor_distance_cm:15,
  high_temp_c:typeof row.high_temp_c==='number'?row.high_temp_c:35,
  settings_revision:typeof row.settings_revision==='number'?row.settings_revision:1,
 } as Settings;
};
const readLogs=async(id:string)=>unwrap(await supabase.from('activity_logs').select('*').eq('device_id',id).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(100)) as Log[];
export async function fetchOlderDeviceLogs(id:string,before:Pick<Log,'created_at'|'id'>,limit=100):Promise<Log[]>{
 const cursor=`created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`;
 return unwrap(await supabase.from('activity_logs').select('*').eq('device_id',id).or(cursor).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(limit)) as Log[];
}
export type ClearActivityResult={logs_deleted:number;commands_deleted:number};
export async function clearActivityHistory(id:string):Promise<ClearActivityResult>{
 return unwrap(await supabase.rpc('smartroom_clear_activity',{p_device:id})) as ClearActivityResult;
}
const readCommands=async(ids:string[])=>ids.length?unwrap(await supabase.from('device_commands').select('*').in('relay_id',ids).order('created_at',{ascending:false}).limit(100)) as Command[]:[];
const readSchedules=async(ids:string[])=>ids.length?unwrap(await supabase.from('schedules').select('*,last_command:device_commands!smartroom_schedule_last_command_fk(status,expires_at)').in('relay_id',ids).order('enabled',{ascending:false}).order('run_at',{ascending:false}).limit(200)) as Schedule[]:[];
export async function fetchRoom(roomId:string,deviceId:string):Promise<Snapshot>{
 const [room,device,relays,settings,logs]=await Promise.all([
  readRoom(roomId),
  supabase.from('devices').select('id,name,last_seen,temperature_c,humidity_pct,sensor_valid,sensor_protocol,sensor_updated_at,sensor_settings_revision').eq('id',deviceId).eq('room_id',roomId).single().then(r=>{
   const row=unwrap(r) as Device & Record<string,unknown>;
   return {
    ...row,
    temperature_c:(typeof row.temperature_c==='number'||typeof row.temperature_c==='string')&&Number.isFinite(Number(row.temperature_c))?Number(row.temperature_c):null,
    humidity_pct:(typeof row.humidity_pct==='number'||typeof row.humidity_pct==='string')&&Number.isFinite(Number(row.humidity_pct))?Number(row.humidity_pct):null,
    sensor_valid:row.sensor_valid===true,
    sensor_updated_at:typeof row.sensor_updated_at==='string'?row.sensor_updated_at:null,
    sensor_settings_revision:typeof row.sensor_settings_revision==='number'?row.sensor_settings_revision:0,
   } as Device;
  }),
  readRelays(deviceId),readSettings(deviceId),readLogs(deviceId)]);
 const ids=relays.map(r=>r.id);const [commands,schedules]=await Promise.all([readCommands(ids),readSchedules(ids)]);
 return {room,device,relays,settings,logs,commands,schedules};
}
export async function fetchLive(id:string){return parseSignal(unwrap(await supabase.from('smartroom_live').select('*').eq('device_id',id).single()));}
export async function fetchParts(current:Snapshot,sections:RefreshSection[]):Promise<Partial<Snapshot>>{
 const dirty=new Set(sections);const result:Partial<Snapshot>={};const id=current.device.id;
 const relays=dirty.has('relays')?await readRelays(id):current.relays;
 if(dirty.has('relays'))result.relays=relays;
 const ids=relays.map(r=>r.id);
 if(ids.join(',')!==current.relays.map(r=>r.id).join(',')){dirty.add('commands');dirty.add('schedules');}
 if(dirty.has('commands'))dirty.add('schedules');
 const jobs:Promise<void>[]=[];
 if(dirty.has('room'))jobs.push(readRoom(current.room.id).then(x=>{result.room=x;}));
 if(dirty.has('settings'))jobs.push(readSettings(id).then(x=>{result.settings=x;}));
 if(dirty.has('logs'))jobs.push(readLogs(id).then(x=>{result.logs=x;}));
 if(dirty.has('commands'))jobs.push(readCommands(ids).then(x=>{result.commands=x;}));
 if(dirty.has('schedules'))jobs.push(readSchedules(ids).then(x=>{result.schedules=x;}));
 await Promise.all(jobs);return result;
}
export async function requestLights(snapshot:Snapshot,channel:number,state:boolean){
 unwrap(await supabase.rpc('request_lights_from_report',{
  p_device:snapshot.device.id,p_channel:channel,p_state:state,p_last_seen:snapshot.device.last_seen,
  p_expected1:snapshot.relays.find(r=>r.channel===1)?.actual_state??null,
  p_expected2:snapshot.relays.find(r=>r.channel===2)?.actual_state??null,
 }));
}
export type SensorSettingsPatch = Partial<Pick<Settings,
 'clap_enabled'|'loud_enabled'|'gesture_enabled'|'temp_alerts_enabled'|'sensor_distance_cm'|'high_temp_c'>>;
export async function saveSettings(id:string,patch:SensorSettingsPatch){
 unwrap(await supabase.from('device_settings').update(patch).eq('device_id',id).select('settings_revision').single());
}
export type AutomationInput={device:string;channel:number;state:boolean;kind:ScheduleKind;runAt:string|null;time:string|null;minutes:number|null;label:string};
export async function createAutomation(a:AutomationInput){return unwrap(await supabase.rpc('smartroom_create_automation',{p_device:a.device,p_channel:a.channel,p_state:a.state,p_kind:a.kind,p_run_at:a.runAt,p_time:a.time,p_minutes:a.minutes,p_label:a.label}));}
export async function manageAutomation(batch:string,action:'enable'|'disable'|'delete'){return unwrap(await supabase.rpc('smartroom_manage_automation',{p_batch:batch,p_action:action}));}
