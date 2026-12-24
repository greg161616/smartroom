import type {Snapshot} from './api';
import type {Command,Device,Relay} from './types';
export const SECTIONS=['relays','settings','commands','schedules','logs'] as const;
export type Section=typeof SECTIONS[number];
export type RefreshSection=Section|'room';
export type LiveSignal={
 device_id:string;device_name:string;last_seen:string|null;
 temperature_c:number|null;humidity_pct:number|null;sensor_valid:boolean;
 sensor_updated_at:string|null;sensor_settings_revision:number;sensor_protocol:number;
 revision:number;relays_rev:number;settings_rev:number;commands_rev:number;schedules_rev:number;logs_rev:number;
};
export const HEARTBEAT_MS=25000;
// Firmware reports climate every minute. Allow one heartbeat window for delivery.
export const CLIMATE_FRESH_MS=60000+HEARTBEAT_MS;
export function parseSignal(value:unknown):LiveSignal {
 if(!value||typeof value!=='object')throw Error('Invalid live signal');
 const row=value as Record<string,unknown>;
 if(typeof row.device_id!=='string'||typeof row.device_name!=='string'||!(row.last_seen===null||(typeof row.last_seen==='string'&&Number.isFinite(Date.parse(row.last_seen)))))throw Error('Invalid live device');
 const out={
  device_id:row.device_id,
  device_name:row.device_name,
  last_seen:row.last_seen,
  temperature_c:(typeof row.temperature_c==='number'||typeof row.temperature_c==='string')&&Number.isFinite(Number(row.temperature_c))?Number(row.temperature_c):null,
  humidity_pct:(typeof row.humidity_pct==='number'||typeof row.humidity_pct==='string')&&Number.isFinite(Number(row.humidity_pct))?Number(row.humidity_pct):null,
  sensor_valid:row.sensor_valid===true,
  sensor_protocol:row.sensor_protocol===1?1:0,
  sensor_updated_at:typeof row.sensor_updated_at==='string'?row.sensor_updated_at:null,
  sensor_settings_revision:(typeof row.sensor_settings_revision==='number'||typeof row.sensor_settings_revision==='string')
   ?Number(row.sensor_settings_revision):0,
 } as LiveSignal;
 for(const key of ['revision',...SECTIONS.map(s=>`${s}_rev`)] as (keyof LiveSignal)[]){
  const raw=row[key];const n=typeof raw==='number'||typeof raw==='string'&&/^\d+$/.test(raw)?Number(raw):NaN;
  if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid live revision');
  (out as unknown as Record<string,unknown>)[key]=n;
 }
 return out;
}
export function changedSections(previous:LiveSignal|null,next:LiveSignal):Section[]{
 if(!previous)return [...SECTIONS];
 if(next.revision<=previous.revision)return [];
 const changed=SECTIONS.filter(s=>next[`${s}_rev`]!==previous[`${s}_rev`]);
 if(changed.includes('commands')&&!changed.includes('schedules'))changed.push('schedules'); // joined last_command status
 return changed;
}
export function mergeDevice(device:Device,signal:LiveSignal):Device {
 if(device.id!==signal.device_id)return device;
 const next={...device,name:signal.device_name,last_seen:signal.last_seen,
  temperature_c:signal.temperature_c,humidity_pct:signal.humidity_pct,
  sensor_valid:signal.sensor_valid,sensor_protocol:signal.sensor_protocol,sensor_updated_at:signal.sensor_updated_at,
  sensor_settings_revision:signal.sensor_settings_revision};
 return equal(device,next)?device:next;
}
export function isDeviceOnline(lastSeen:string|null|undefined,now:number){
 const stamp=lastSeen?Date.parse(lastSeen):NaN;
 return Number.isFinite(stamp)&&now-stamp<HEARTBEAT_MS;
}
const equal=(a:unknown,b:unknown)=>a===b||JSON.stringify(a)===JSON.stringify(b);
function shareRows<T extends {id:string}>(old:T[],next:T[],same:(a:T,b:T)=>boolean=equal):T[]{
 const map=new Map(old.map(x=>[x.id,x]));
 const shared=next.map(x=>{const prev=map.get(x.id);return prev&&same(prev,x)?prev:x;});
 return old.length===shared.length&&old.every((x,i)=>x===shared[i])?old:shared;
}
function sameRelay(a:Relay,b:Relay){return a.id===b.id&&a.device_id===b.device_id&&a.name===b.name&&a.channel===b.channel&&a.actual_state===b.actual_state;}
// Retain references when UI-relevant fields have not changed. Relay updated_at is a
// report timestamp, not a transition timestamp; it is intentionally not a UI dependency.
export function mergeSnapshot(old:Snapshot|null,patch:Partial<Snapshot>):Snapshot {
 if(!old)return patch as Snapshot;
 const result={...old,...patch};
 if(patch.room&&equal(old.room,patch.room))result.room=old.room;
 if(patch.device&&equal(old.device,patch.device))result.device=old.device;
 if(patch.settings&&equal(old.settings,patch.settings))result.settings=old.settings;
 if(patch.relays)result.relays=shareRows(old.relays,patch.relays,sameRelay);
 if(patch.commands)result.commands=shareRows(old.commands,patch.commands);
 if(patch.schedules)result.schedules=shareRows(old.schedules,patch.schedules);
 if(patch.logs)result.logs=shareRows(old.logs,patch.logs);
 return Object.keys(result).every(k=>result[k as keyof Snapshot]===old[k as keyof Snapshot])?old:result;
}
export function commandText(command:Command|undefined,now:number){
 if(!command)return '';
 return `Request ${command.desired_state?'ON':'OFF'} · ${command.status==='pending'&&Date.parse(command.expires_at)<=now?'expired (local estimate)':command.status}`;
}
export function commandExpiryCutoff(commands:readonly Command[]|undefined,now:number){
 let cutoff=-Infinity;
 for(const command of commands??[]){
  const expiry=Date.parse(command.expires_at);
  if(command.status==='pending'&&expiry<=now&&expiry>cutoff)cutoff=expiry;
 }
 return cutoff;
}
export type LightGroupState = 'on' | 'off' | 'mixed' | 'unknown';

export function getLightControls(relays: readonly Relay[], commands: readonly Command[], expiryCutoff: number) {
 const lights = relays.map(relay => {
  const latest = commands.find(command => command.relay_id === relay.id);
  const pending = latest?.status === 'pending' && Date.parse(latest.expires_at) > expiryCutoff;
  // Never optimistically show a requested relay state; the controller must confirm it.
  return {relay, pending, isOn: relay.actual_state};
 });
 const onCount = lights.filter(light => light.isOn === true).length;
 let groupState: LightGroupState = 'off';
 if (!lights.length || lights.some(light => light.isOn === null)) groupState = 'unknown';
 else if (onCount === lights.length) groupState = 'on';
 else if (onCount > 0) groupState = 'mixed';
 return {lights, groupState, turnAllOn: onCount === 0};
}
// No clock polling: a timeout is needed only at a visible deadline.
export function nextDeadline(snapshot:Snapshot|null,now:number):number|null{
 if(!snapshot)return null;
 const deadlines:number[]=[];
 if(snapshot.device.last_seen)deadlines.push(Date.parse(snapshot.device.last_seen)+HEARTBEAT_MS);
 if(snapshot.device.sensor_updated_at)deadlines.push(Date.parse(snapshot.device.sensor_updated_at)+CLIMATE_FRESH_MS);
 for(const c of snapshot.commands)if(c.status==='pending')deadlines.push(Date.parse(c.expires_at));
 for(const s of snapshot.schedules){
  if(s.enabled){const due=Date.parse(s.run_at);deadlines.push(due,due+60001);}
  if(s.last_command?.status==='pending')deadlines.push(Date.parse(s.last_command.expires_at));
 }
 const future=deadlines.filter(x=>Number.isFinite(x)&&x>now);
 return future.length?Math.min(...future):null;
}
