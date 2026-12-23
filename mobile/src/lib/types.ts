export type Device = {
 id:string;
 name:string;
 last_seen:string|null;
 temperature_c:number|null;
 humidity_pct:number|null;
 sensor_valid:boolean;
 sensor_updated_at:string|null;
 sensor_settings_revision:number;
};
export type Relay = {id:string;device_id:string;channel:number;name:string;actual_state:boolean|null;updated_at:string|null};
export type Settings = {
 device_id:string;
 gesture_enabled:boolean;
 mode:'wave'|'presence'|'toggle';
 distance_cm:number;
 hold_ms:number;
 clap_enabled:boolean;
 loud_enabled:boolean;
 temp_alerts_enabled:boolean;
 sensor_distance_cm:number;
 high_temp_c:number;
 settings_revision:number;
};
export type Command = {id:string;relay_id:string;desired_state:boolean;status:'pending'|'applied'|'failed'|'expired';created_at:string;expires_at:string};
export type ScheduleKind = 'once'|'daily'|'countdown';
export type Schedule = {id:string;relay_id:string;desired_state:boolean;run_at:string;enabled:boolean;kind:ScheduleKind;label:string;batch_id:string;last_outcome:'queued'|'missed'|'busy'|'presence'|null;last_run_at:string|null;last_command_id:string|null;last_command:Pick<Command,'status'|'expires_at'>|null};
export type Log = {id:string;device_id:string;message:string;created_at:string};
export type Room = {id:string;name:string};
