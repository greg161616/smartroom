# Latest-State ESP8266 deployment

## Supabase migration

Back up the project, link the CLI if needed, and apply only the additive migration:

```powershell
cd C:\xampp\htdocs\smart-room
npx --yes supabase@latest link --project-ref YOUR_PROJECT_REF
npx --yes supabase@latest db push
```

The repository migration `supabase/043.sql` is also safe to run once in the Supabase SQL Editor for projects whose CLI migration history does not include this release. It does not delete existing rows. Keep migrations through `042.sql` applied before `043.sql`.

Before the migration, note that channel 2 is reused/created as the power-supply relay. Channel 1 remains the lights relay.

## Edge Function

Deploy the existing function after applying the migration:

```powershell
npx --yes supabase@latest functions deploy device-sync --project-ref YOUR_PROJECT_REF --no-verify-jwt
```

Keep `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` configured only in Supabase Edge Function secrets/environment. The mobile app receives only publishable credentials.

## Firmware

1. Rotate the ESP8266 device token in Supabase if `config.h` has ever been committed or shared.
2. Replace Wi-Fi, device ID and private token values in `firmware/SmartRoom/config.h`.
3. Keep `ENABLE_SENSOR_CLOUD = true` after the migration and function are deployed.
4. Flash and test with mains loads disconnected.
5. Verify the ESP8266 reports channel 1 for lights and channel 2 for power supply.

## Verification checklist

- [ ] Legacy firmware payloads without sensor fields still synchronize relay state and commands.
- [ ] Latest firmware reconnect reports `state1`, `state2`, `reset`, `ack`, empty `events`, sensor fields and alerts.
- [ ] Sensors continue to control relays with Wi-Fi disconnected.
- [ ] Relay GPIO changes before cloud success; no offline event queue is used.
- [ ] Offline app view shows last-known relay states and unavailable-live readings.
- [ ] Remote controls are disabled offline and no request is queued.
- [ ] App relay controls change only after a controller Realtime state update.
- [ ] Local sensor action wins a simultaneous remote command; stale command is not acknowledged.
- [ ] `reset=true` expires stale commands and skips first-reconnect scheduling.
- [ ] An absent sensor object retains the previous temperature, humidity and validity state.
- [ ] `sensor.valid=false` marks the reading invalid while retaining the last stored values.
- [ ] Invalid sensor numbers, ages, alert IDs, epochs and protocol values return HTTP 400.
- [ ] Loud sound and high-temperature alerts are deduplicated by event ID.
- [ ] A failed alert HTTP request is not retried and reconnect sends no replay.
- [ ] User browser/push notification permission and preferences are respected.
- [ ] Double-clap, gesture and temperature settings use 5–40 cm, 20–50 C and defaults 15 cm/35 C.
- [ ] Settings revision increments once per sensor settings change and the app shows Pending until the controller reports it.
- [ ] Controller settings continue locally while Supabase or Internet is unavailable.
- [ ] Response is valid JSON, has at most two commands, one per channel, and is below 4096 bytes.
- [ ] No token or service-role key is present in the mobile bundle.

Run focused mocks and type/lint checks:

```powershell
$env:NODE_PATH="C:\xampp\htdocs\smart-room\mobile\node_modules"
node tests/test-api.cjs
node tests/test-live.cjs
cd mobile
npx tsc --noEmit
npx eslint "src/app/(tabs)/index.tsx" "src/components/Gesture.tsx" "src/components/RelayCard.tsx" "src/lib/api.ts" "src/lib/liveModel.ts" "src/lib/types.ts"
npx expo export --platform android --output-dir dist-release
```
