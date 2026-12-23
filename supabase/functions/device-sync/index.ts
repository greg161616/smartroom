// SmartRoom automation verification build — 2026-11-25.
// Custom machine authentication. Deploy with verify_jwt=false ONLY for this function.
// GET exposes only the processor version. Device synchronization requires POST + private device token.
const SCHEDULER_BUILD = 'smartroom-v7-20261223';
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
  if (!value.valid) return true;
  return typeof value.temperature_c === 'number' && Number.isFinite(value.temperature_c)
    && value.temperature_c >= 0 && value.temperature_c <= 50
    && typeof value.humidity_pct === 'number' && Number.isFinite(value.humidity_pct)
    && value.humidity_pct >= 0 && value.humidity_pct <= 100
    && isInteger(value.age_ms, 0, 86400000);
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
      !b.ack.every((x: unknown) => typeof x === 'string' && uuid.test(x))) return reply(400,{error:'Invalid sync payload'});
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
    const commands = Array.isArray(result?.commands) ? result.commands
      .filter((command: unknown) => isRecord(command)
        && typeof command.id === 'string' && uuid.test(command.id)
        && (command.channel === 1 || command.channel === 2)
        && typeof command.state === 'boolean'
        && isInteger(command.ttl_ms, 0, 30000))
      .slice(0, 2) : [];
    const sensorSettings = isRecord(result?.sensor_settings) ? result.sensor_settings : null;
    const normalized = {
      commands,
      event_acks: Array.isArray(result?.event_acks) ? result.event_acks.slice(0, 8) : [],
      sensor_alert_acks: Array.isArray(result?.sensor_alert_acks) ? result.sensor_alert_acks.slice(0, 2) : [],
      sensor_settings: sensorSettings ?? {
        revision: 1, clap_enabled: true, loud_enabled: true, gesture_enabled: true,
        temp_alerts_enabled: true, distance_cm: 15, high_temp_c: 35,
      },
    };
    const encoded = JSON.stringify(normalized);
    if (encoded.length >= 4096) return reply(502,{error:'Database response exceeded memory-safe limit'});
    return reply(200,normalized);
  } catch { return reply(503,{error:'Device sync temporarily unavailable'}); }
});
