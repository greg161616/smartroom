# Latest-State ESP8266 deployment

## Deploy to Supabase

The linked project already has migrations 043 and 044. Apply **045.sql** first, then deploy the existing Edge Function, then release the Expo app. Migration 045 reuses the current readings, command, settings and notification tables. It adds the reported protocol to the existing Realtime row, updates the default relay names, and replaces the sync and command routines in one transaction. Existing schedule rows and device tokens carry forward.

Run these commands from the repository root. The numbered SQL files in this repository are applied individually.

```powershell
npx --yes supabase@latest login
npx --yes supabase@latest link --project-ref YOUR_PROJECT_REF
npx --yes supabase@latest db query --remote --file supabase/045.sql
npx --yes supabase@latest functions deploy device-sync --no-verify-jwt
```

For a project still on 042, apply 043 and 044 in that order before 045 and before creating power-supply schedules. Migration 043 maps channel 2 to power. Migration 044 retargets the former Light 2 schedules to lights and prevents duplicate runs in old “both lights” batches. If a different project already created power schedules between 043 and 044, review their targets before running 044.

The controller authenticates with its existing private `x-device-token`. Supabase supplies the server credentials to the Edge Function. Expo uses the project URL and publishable key.

## Runtime behavior

Channel 1 reports lights and channel 2 reports power. The dashboard uses controller reports for both outputs. A tap is tied to the heartbeat and output shown when submitted. If the report changes while the request is in flight, refresh the state and tap again. The server also checks the 25-second heartbeat, and the firmware deducts request time from command TTL. An explicit reset or a heartbeat gap starts with a reconciliation-only sync.

The controller sends its latest valid DHT reading with its age, or marks the sample invalid. Omitting the sample preserves its value, validity and timestamp. The app labels retained values as last-known when disconnected or when a sample is older than the one-minute telemetry interval plus the heartbeat window. Settings under **Settings → IoT** can be edited while the controller is offline if the app can reach Supabase. Each changed setting is saved on interaction and stays Pending until the reported revision matches.

The latest firmware attempts alerts once. The database deduplicates each device/event ID, suppresses reconnect batches and stale clocked alerts, and checks the relevant sensor switch. Owners and members receive notifications according to their individual push preference. Members also need household sharing enabled and IoT access. The existing Expo pipeline handles delivery to registered sessions.

## Firmware

1. Rotate the ESP8266 device token in Supabase if `config.h` has ever been committed or shared.
2. Replace Wi-Fi, device ID and private token values in `firmware/SmartRoom/config.h`.
3. Keep `ENABLE_SENSOR_CLOUD = true` after the migration and function are deployed.
4. Flash and test with mains loads disconnected.
5. Verify the ESP8266 reports channel 1 for lights and channel 2 for power supply.

### Checking relay control and calibrating the microphone

Open Serial Monitor at **115200 baud**. Wait for `Cloud ONLINE (local state advertised first)`, then tap **Lights** or **Power supply** in the app. On its next successful poll the controller prints `Remote relay 1` or `Remote relay 2`. The following sync reports the physical output and acknowledges the command. A recent heartbeat alone can reach Supabase even when the board cannot read the reply. If syncing fails, the updated sketch prints the HTTP status, body-transfer details, JSON error or elapsed time associated with the failure.

Adjust the three-pin microphone module's potentiometer in small steps while watching its **sound-detection LED**. Aim for a quiet LED during ordinary room noise and a brief flash per deliberate clap. Try two claps about a quarter-second apart at the distance you plan to use. Under **Settings → IoT**, double-clap light control and loud-sound notifications can be disabled independently. Wait for the settings to show **Applied by the controller**. [Digital sound sensor calibration](https://ampere-electronics.com/product/sound-sensor-module/)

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

## Run the tests

Use a disposable Supabase project with migrations through 045 and at least three test users for the SQL checks. The SQL fixtures roll back. The following commands run the database checks on the **local** Supabase stack.

```powershell
npx --yes supabase@latest db query --file tests/test-scheduler.sql
npx --yes supabase@latest db query --file tests/test-latest-state.sql
```

Run the host GPIO and sensor simulation using a C++11 compiler, and compile for NodeMCU with the ESP8266 Arduino core and ArduinoJson installed.

```powershell
$testBinary = Join-Path $env:TEMP 'smartroom-test-local-controller.exe'
g++ -std=c++11 tests/test-local-controller.cpp -o $testBinary
& $testBinary
arduino-cli compile --fqbn esp8266:esp8266:nodemcuv2 firmware/SmartRoom
```

Run the Edge, Realtime and mobile checks with the existing Expo dependencies installed.

```powershell
$env:NODE_PATH=(Resolve-Path mobile/node_modules).Path
node tests/test-api.cjs
node tests/test-live.cjs
node tests/test-mobile.cjs
node tests/test-push-notifications.cjs
cd mobile
npx tsc --noEmit
npm run lint
npx expo export --platform android --output-dir (Join-Path $env:TEMP 'smartroom-android-export')
```
