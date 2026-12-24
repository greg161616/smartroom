// Custom machine authentication. Deploy with verify_jwt=false ONLY for this function.
const SCHEDULER_BUILD = 'smartroom-latest-state-045';
const SCHEDULER_RPC = 'smartroom_device_sync_v6';
const PROCESSOR = 'v7';
// No service key is ever returned or installed on the ESP8266.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern = /^[0-9a-f]{64}$/;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: {'Content-Type':'application/json','Cache-Control':'no-store','X-SmartRoom-Processor':PROCESSOR},
});
const isRecord = (value:unknown):value is Record<string,unknown> =>
  typeof value==='object'&&value!==null&&!Array.isArray(value);
function validDeviceEvent(value:unknown):boolean {
  if(!isRecord(value)||typeof value.id!=='string'||!/^[0-9a-f]{32}$/.test(value.id)||
    typeof value.epoch!=='number'||!Number.isInteger(value.epoch)||value.epoch<0||value.epoch>4102444800)return false;
  if(value.kind==='diagnostic')return typeof value.message==='string'&&/^[\x20-\x7e]{1,80}$/.test(value.message);
  return value.kind===undefined&&(value.channel===1||value.channel===2)&&typeof value.state==='boolean';
}
function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}
function validSensor(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value) || typeof value.valid !== 'boolean') return false;
  const validMetric = (n: unknown, max: number) =>
    (!value.valid && n == null) || (typeof n === 'number' && n >= 0 && n <= max);
  return validMetric(value.temperature_c, 50) && validMetric(value.humidity_pct, 100)
    && ((!value.valid && value.age_ms == null) || isInteger(value.age_ms, 0, 86400000));
}
function sensorSettings(value: unknown) {
  if (!isRecord(value) || !isInteger(value.revision, 1, 2147483647)
    || typeof value.clap_enabled !== 'boolean' || typeof value.loud_enabled !== 'boolean'
    || typeof value.gesture_enabled !== 'boolean' || typeof value.temp_alerts_enabled !== 'boolean'
    || !isInteger(value.distance_cm, 5, 40) || !isInteger(value.high_temp_c, 20, 50)) return null;
  const {revision, clap_enabled, loud_enabled, gesture_enabled, temp_alerts_enabled, distance_cm, high_temp_c} = value;
  return {revision, clap_enabled, loud_enabled, gesture_enabled, temp_alerts_enabled, distance_cm, high_temp_c};
}
function commandList(value: unknown, reset: boolean) {
  if (!Array.isArray(value)) return null;
  const commands = [];
  const channels = new Set<number>();
  for (const item of value) {
    if (reset) break;
    if (!isRecord(item) || typeof item.id !== 'string' || !uuid.test(item.id)
      || (item.channel !== 1 && item.channel !== 2) || typeof item.state !== 'boolean'
      || !isInteger(item.ttl_ms, 1, 30000) || channels.has(item.channel)) continue;
    channels.add(item.channel);
    commands.push({id: item.id, channel: item.channel, state: item.state, ttl_ms: item.ttl_ms});
  }
  return commands;
}
function acknowledgements(value: unknown, submitted: {id: string}[]) {
  if (!Array.isArray(value)) return [];
  return submitted.map(item => item.id).filter(id => value.includes(id));
}
function validSensorAlerts(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 2) return false;
  const ids = new Set<string>();
  return value.every((item: unknown) => {
    if (!isRecord(item) || typeof item.id !== 'string' || !/^[0-9a-f]{32}$/.test(item.id)
      || (item.kind !== 'loud_sound' && item.kind !== 'high_temperature')
      || !isInteger(item.epoch, 0, 4102444800) || ids.has(item.id)) return false;
    ids.add(item.id);
    return true;
  });
}
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return reply(405,{error:'POST required',processor:PROCESSOR,build:SCHEDULER_BUILD});
  const token = req.headers.get('x-device-token') ?? '';
  if (!tokenPattern.test(token)) return reply(401,{error:'Device authentication failed'});
  try {
    const reader = req.body?.getReader();
    if (!reader) return reply(400,{error:'Missing body'});
    let size = 0; const chunks: Uint8Array[] = [];
    for (;;) {
      const {done,value} = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 2048) { await reader.cancel(); return reply(413,{error:'Body too large'}); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const c of chunks) { bytes.set(c,offset); offset += c.byteLength; }
    let b;
    try { b = JSON.parse(new TextDecoder().decode(bytes)); } catch { return reply(400,{error:'Invalid JSON'}); }
    if (!b || typeof b.device_id !== 'string' || !uuid.test(b.device_id) ||
      typeof b.state1 !== 'boolean' || typeof b.state2 !== 'boolean' ||
      typeof b.reset !== 'boolean' || !Array.isArray(b.ack) || b.ack.length > 2 ||
      !b.ack.every((x: unknown) => typeof x === 'string' && uuid.test(x))
      || new Set(b.ack).size !== b.ack.length) return reply(400,{error:'Invalid sync payload'});
    // Phase 3 firmware remains supported; absent events means an empty batch.
    const events = b.events === undefined ? [] : b.events;
    if (!Array.isArray(events) || events.length > 8 || !events.every(validDeviceEvent))
      return reply(400,{error:'Invalid device event batch'});
    if (b.sensor_protocol !== undefined && b.sensor_protocol !== 0 && b.sensor_protocol !== 1)
      return reply(400,{error:'Invalid sensor protocol'});
    if (b.sensor_settings_revision !== undefined
      && !isInteger(b.sensor_settings_revision, 0, 2147483647))
      return reply(400,{error:'Invalid sensor settings revision'});
    if (!validSensor(b.sensor)) return reply(400,{error:'Invalid sensor reading'});
    if (b.sensor_alerts !== undefined && !validSensorAlerts(b.sensor_alerts))
      return reply(400,{error:'Invalid sensor alerts'});
    const latest = b.sensor_protocol === 1;
    if (latest ? (events.length > 0 || b.sensor_settings_revision === undefined)
      : (b.sensor !== undefined || (b.sensor_settings_revision ?? 0) !== 0 || b.sensor_alerts?.length > 0))
      return reply(400,{error:'Fields do not match sensor protocol'});
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) return reply(503,{error:'Server configuration missing'});
    const res = await fetch(`${url}/rest/v1/rpc/${SCHEDULER_RPC}`, {
      method:'POST', headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
      body:JSON.stringify({
        p_device:b.device_id,p_token:token,p_state1:b.state1,p_state2:b.state2,
        p_ack:b.ack,p_reset:b.reset,p_events:events,
        p_sensor_protocol:b.sensor_protocol ?? 0,
        p_sensor_settings_revision:b.sensor_settings_revision ?? 0,
        p_sensor:b.sensor ?? null,
        p_sensor_alerts:b.sensor_alerts ?? [],
      }),
      signal:AbortSignal.timeout(5000),
    });
    const result = await res.json();
    if (!res.ok) {
      if (result?.code === '28000') return reply(401,{error:'Device authentication failed'});
      if (result?.code === '22023') return reply(400,{error:'Invalid sync'});
      console.error('SmartRoom processor failed', SCHEDULER_RPC, res.status, result?.code); // Never log credentials/body.
      return reply(502,{error:'Database sync failed'});
    }
    const commands = commandList(result?.commands, b.reset);
    const settings = sensorSettings(result?.sensor_settings);
    if (!commands || !settings) return reply(502,{error:'Invalid controller response from database'});
    const normalized = {
      commands,
      event_acks: acknowledgements(result.event_acks, events),
      sensor_alert_acks: acknowledgements(result.sensor_alert_acks, b.sensor_alerts ?? []),
      sensor_settings: settings,
      // Older controllers use the original gesture mode, range and hold time.
      ...(!latest && {settings: {
        gesture_enabled: result.settings.gesture_enabled, mode: result.settings.mode,
        distance_cm: result.settings.distance_cm, hold_ms: result.settings.hold_ms,
      }}),
    };
    const encoded = JSON.stringify(normalized);
    if (new TextEncoder().encode(encoded).byteLength >= 4096) return reply(502,{error:'Database response exceeded memory-safe limit'});
    return reply(200,normalized);
  } catch { return reply(503,{error:'Device sync temporarily unavailable'}); }
});
