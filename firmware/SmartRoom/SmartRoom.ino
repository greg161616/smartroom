#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>
#include <ArduinoJson.h>
#include <time.h>
#include "config.h"
#include "trust_roots.h"

#include "relay_control.h"
#include "sensors.h"
#include "settings_store.h"
#include "sync_response.h"

BearSSL::X509List* roots=nullptr;
char ack[2][37]={}, rejectedId[2][37]={};
uint32_t confirmedRevision[2]={0,0},confirmedLocalRevision[2]={0,0};
bool synced=false,resetPending=true,clockStarted=false,cloudConfigured=false;
uint32_t lastSuccess=0,lastAttempt=0,lastWifi=0,lastTelemetry=0;
uint32_t retryDelay=SYNC_INTERVAL_MS;
bool firstAttempt=true,telemetrySent=false;
constexpr size_t REQUEST_BODY_CAPACITY=1024;
static uint8_t syncBuffer[SYNC_BUFFER_BYTES];
static_assert(REQUEST_BODY_CAPACITY <= sizeof(syncBuffer), "Request must fit in sync buffer");
// No relay events, alert histories or resend queues.
void markOffline(){
  if(synced)Serial.println(F("Cloud offline; physical relay states retained"));
  {esp8266::InterruptLock lock;liveAlerts.disconnect();}
  synced=false;resetPending=true;telemetrySent=false;
}
void syncFailed(const char* reason){
  Serial.println(reason);markOffline();
  retryDelay=retryDelay>=30000?60000:retryDelay*2;
}
void serialTest(){
  if(!ENABLE_SERIAL_TEST)return;
  // Limit serial work per pass. Relay actions remain local.
  for(uint8_t n=0;n<16&&Serial.available();n++){
    char c=Serial.read();
    if(c=='1')toggleLocalFast(0);else if(c=='2')toggleLocalFast(1);
    else if(c=='a'){setLocal(0,true);setLocal(1,true);}
    else if(c=='o'){setLocal(0,false);setLocal(1,false);}
    else if(c=='q')Serial.printf("No event queue; lights=%s power=%s; FS %s; cloud %s; heap %u\n",relayState[0]?"ON":"OFF",relayState[1]?"ON":"OFF",fsReady?"settings only":"RAM",synced?"online":"offline",ESP.getFreeHeap());
    else if(c=='s'){
      Serial.printf("Sound OUT=%d (idle should be %d); DHT valid=%d\n",digitalRead(SOUND_GPIO),SOUND_ACTIVE_LOW?HIGH:LOW,tempValid);
      if(tempValid)Serial.printf("Temperature %.1f C, humidity %.1f %%\n",temperatureC,humidityPct);
      Serial.printf("Settings revision=%lu; clap=%d gesture=%d loud=%d; threshold=%u cm\n",(unsigned long)sensorSettings.revision,sensorSettings.clap,sensorSettings.gesture,sensorSettings.loud,sensorSettings.distanceCm);
    }
    else if(c=='F')formatUninitializedStorage();
  }
}
void wifiTick(){
  if(!cloudConfigured)return;
  uint32_t now=millis();
  if(WiFi.status()!=WL_CONNECTED){
    if(synced)markOffline();
    if(now-lastWifi>=15000){lastWifi=now;WiFi.reconnect();}
    return;
  }
  if(!clockStarted){configTime(0,0,"pool.ntp.org","time.google.com");clockStarted=true;}
}
void syncHttpFailed(HTTPClient& http,int status){
  // Avoid printing arbitrary responses, secrets or extra blocking reads.
  if(status>0)Serial.printf("Sync error: HTTP %d\n",status);
  else Serial.printf("HTTPS transport error: %d\n",status);
  http.end();syncFailed("Cloud sync failed; retry scheduled");
}
bool exchangeSync(size_t requestBytes, size_t& responseBytes, uint32_t& started){
  BearSSL::WiFiClientSecure client;
  client.setBufferSizes(4096,1024);client.setTrustAnchors(roots);client.setTimeout(3500);
  HTTPClient http;http.useHTTP10(true);http.setTimeout(3500);http.setReuse(false);
  if(!http.begin(client,SYNC_URL)){syncFailed("HTTPS could not start");return false;}
  http.addHeader("Accept-Encoding","identity");
  http.addHeader("Content-Type","application/json");http.addHeader("x-device-token",DEVICE_TOKEN);
  started=millis();
  int status=http.POST(syncBuffer,requestBytes);
  if(status!=200){syncHttpFailed(http,status);return false;}
  int declared=http.getSize();
  if(declared >= (int)sizeof(syncBuffer)){http.end();syncFailed("Sync reply exceeds 4095 bytes");return false;}
  uint32_t headersAt=millis();
  SyncResponseBody body(syncBuffer,headersAt);
  // getStream() exposes raw transfer framing. Let HTTPClient decode it before JSON parsing.
  int transferred=http.writeToPrint(&body);
  responseBytes=body.size();
  bool bodyTimeout=body.timedOut();
  http.end();
  if(bodyTimeout || responseBytes >= sizeof(syncBuffer) || transferred <= 0
    || (size_t)transferred != responseBytes || (declared >= 0 && (size_t)declared != responseBytes)){
    Serial.printf("Sync reply: HTTP 200, declared=%d, received=%u, transfer=%d, headers=%lu ms, body timeout=%d\n",
      declared,(unsigned)responseBytes,transferred,(unsigned long)(headersAt-started),bodyTimeout);
    syncFailed("Incomplete, oversized or timed-out sync body");return false;
  }
  return true;
} // Release HTTP and TLS memory before allocating the JSON document.
void syncCloud(){
  if(!cloudConfigured)return;
  if(WiFi.status()!=WL_CONNECTED||time(nullptr)<1700000000||!roots){
    if(synced)markOffline();
    return;
  }
  uint32_t now=millis();
  noInterrupts();
  uint32_t sentRevision[2]={relayRevision[0],relayRevision[1]};
  uint32_t sentLocalRevision[2]={localRevision[0],localRevision[1]};
  bool sentState[2]={relayState[0],relayState[1]};
  interrupts();
  bool pendingLocal[2]={sentLocalRevision[0]!=confirmedLocalRevision[0],sentLocalRevision[1]!=confirmedLocalRevision[1]};
  bool stateChanged=sentRevision[0]!=confirmedRevision[0]||sentRevision[1]!=confirmedRevision[1];
  bool telemetryDue=ENABLE_SENSOR_CLOUD&&(!telemetrySent||now-lastTelemetry>=TELEMETRY_INTERVAL_MS);
  uint8_t waitingAlerts;
  {esp8266::InterruptLock lock;waitingAlerts=liveAlerts.mask;}
  bool urgent=stateChanged||ack[0][0]||ack[1][0]||telemetryDue||(ENABLE_SENSOR_CLOUD&&waitingAlerts!=0);
  if(!firstAttempt){
    // Respect exponential backoff when offline even if the relays change.
    uint32_t gap=(synced&&urgent)?MIN_SYNC_GAP_MS:retryDelay;
    if(now-lastAttempt<gap)return;
  }
  firstAttempt=false;lastAttempt=now;
  uint8_t alertMask=0;
  {esp8266::InterruptLock lock;alertMask=liveAlerts.take();}
  // Captured online notifications are attempted once only; failed requests do not replay them.
  size_t bodyLength=0;
  {
    JsonDocument request;
    request["device_id"]=DEVICE_ID;request["state1"]=sentState[0];request["state2"]=sentState[1];
    request["reset"]=resetPending;
    JsonArray a=request["ack"].to<JsonArray>();for(uint8_t i=0;i<2;i++)if(ack[i][0])a.add(ack[i]);
    request["events"].to<JsonArray>(); // legacy schema compatibility, always empty
    if(ENABLE_SENSOR_CLOUD){
      request["sensor_protocol"]=1;
      request["sensor_settings_revision"]=sensorSettings.revision;
      if(telemetryDue){
        JsonObject s=request["sensor"].to<JsonObject>();
        s["valid"]=tempValid;
        if(tempValid){
          s["temperature_c"]=temperatureC;s["humidity_pct"]=humidityPct;
          s["age_ms"]=now-lastGoodDht;
        }
      }
      JsonArray alerts=request["sensor_alerts"].to<JsonArray>();
      for(uint8_t bit=1;bit<=2;bit<<=1)if(alertMask&bit){
        char id[33];
        snprintf(id,sizeof(id),"%08lx%08lx%08lx%08lx",(unsigned long)ESP.random(),(unsigned long)ESP.random(),(unsigned long)ESP.random(),(unsigned long)ESP.random());
        JsonObject alert=alerts.add<JsonObject>();
        alert["id"]=String(id); // own the string: the stack buffer expires
        alert["kind"]=bit==1?"loud_sound":"high_temperature";
        time_t t=time(nullptr);
        alert["epoch"]=(t>=1700000000&&(uint64_t)t<=4102444800ULL)?(uint32_t)t:0;
      }
    }
    bodyLength=measureJson(request);
    if(request.overflowed()||bodyLength==0||bodyLength>=REQUEST_BODY_CAPACITY||
       serializeJson(request,syncBuffer,REQUEST_BODY_CAPACITY)!=bodyLength){
      syncFailed("Request exceeded memory-safe limit");return;
    }
  } // Free the JSON request document before allocating TLS buffers.
  Serial.printf("Cloud sync: heap=%u, bytes=%u\n",ESP.getFreeHeap(),(unsigned)bodyLength);
  uint32_t started;
  size_t responseBytes;
  if(!exchangeSync(bodyLength,responseBytes,started))return;
  JsonDocument doc;
  auto e=deserializeJson(doc,syncBuffer,responseBytes,DeserializationOption::NestingLimit(4));
  uint32_t elapsed=millis()-started;
  if(e||doc.overflowed()){
    Serial.printf("Sync JSON: %s, received=%u, elapsed=%lu ms, heap=%u\n",
      e.c_str(),(unsigned)responseBytes,(unsigned long)elapsed,ESP.getFreeHeap());
    syncFailed("Could not decode sync reply");return;
  }
  if(!doc["commands"].is<JsonArray>()||doc["commands"].size()>2){
    syncFailed("Sync reply needs a commands array with at most two entries");return;
  }
  if(elapsed>=OFFLINE_MS){
    Serial.printf("Sync took %lu ms\n",(unsigned long)elapsed);
    syncFailed("Sync reply arrived outside the online window");return;
  }
  // The accepted snapshot may be older than the current physical relay state.
  confirmedRevision[0]=sentRevision[0];confirmedRevision[1]=sentRevision[1];
  confirmedLocalRevision[0]=sentLocalRevision[0];confirmedLocalRevision[1]=sentLocalRevision[1];
  if(telemetryDue){telemetrySent=true;lastTelemetry=now;}
  // Keep received acknowledgements for the NEXT successful request.
  memset(ack,0,sizeof(ack));
  bool wasReset=resetPending;
  if(ENABLE_SENSOR_CLOUD){
    SensorSettings update;
    if(settingsValid(doc["sensor_settings"].as<JsonObjectConst>(),update)&&update.revision>sensorSettings.revision){
      noInterrupts();
      sensorSettings=update;
      if(!update.loud)liveAlerts.mask&=~1;
      if(!update.tempAlerts)liveAlerts.mask&=~2;
      // Discard partial patterns after a setting change.
      soundTail=soundHead;clapLogic.reset();gestureLogic.reset();
      echoReady=echoWaiting=echoRiseSeen=false;
      interrupts();
      needsSave=true;
      Serial.printf("Sensor settings applied: %lu\n",(unsigned long)update.revision);
    }
  }
  retryDelay=SYNC_INTERVAL_MS;synced=true;resetPending=false;lastSuccess=millis();
  if(ENABLE_SENSOR_CLOUD){esp8266::InterruptLock lock;liveAlerts.connect(lastSuccess);}
  if(wasReset)Serial.println(F("Cloud ONLINE (local state advertised first)"));
  for(JsonObject cmd:doc["commands"].as<JsonArray>()){
    const char* id=cmd["id"]|"";int ch=cmd["channel"]|0;long ttl=cmd["ttl_ms"]|0L;
    if(ch<1||ch>2||strlen(id)!=36||!cmd["state"].is<bool>()||ttl<=(long)(millis()-started))continue;
    uint8_t i=ch-1;bool on=cmd["state"].as<bool>();
    if(wasReset){strncpy(rejectedId[i],id,36);rejectedId[i][36]='\0';continue;}
    if(strcmp(rejectedId[i],id)==0)continue;
    // An unreported local action or one during the request wins; never ack it as executed.
    if(!applyRemoteIfCurrent(i,on,sentLocalRevision[i],pendingLocal[i])){
      strncpy(rejectedId[i],id,36);rejectedId[i][36]='\0';
      Serial.println(F("Remote command superseded by local action"));continue;
    }
    Serial.printf("Remote relay %u -> %s\n",ch,on?"ON":"OFF");
    strncpy(ack[i],id,36);ack[i][36]='\0';
  }
}
void setup(){
  for(uint8_t i=0;i<2;i++){digitalWrite(relayPins[i],RELAY_ACTIVE_LOW?HIGH:LOW);pinMode(relayPins[i],OUTPUT);}
  Serial.begin(115200);Serial.println(F("\nSmartRoom latest-state ESP8266 (no offline event queue)"));
  mountStorage();
  if(RESTORE_LIGHTS&&savedLight)setLocal(0,true);
  // Power relay ALWAYS starts OFF after a reboot. Wi-Fi disconnect does not turn it off.
  beginSensors(); // Start local hardware BEFORE Wi-Fi or certificate setup.
  cloudConfigured=strcmp(WIFI_SSID,"REPLACE_ME")!=0&&strcmp(WIFI_PASSWORD,"REPLACE_ME")!=0&&strcmp(DEVICE_TOKEN,"REPLACE_ME")!=0;
  WiFi.persistent(false);
  if(!cloudConfigured){
    WiFi.mode(WIFI_OFF);
    Serial.println(F("Configure Wi-Fi/device credentials; local-only mode enabled"));
  }else{
    roots=new BearSSL::X509List(TRUST_ROOTS);
    WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.begin(WIFI_SSID,WIFI_PASSWORD);
  }
}
void loop(){
  wifiTick();
  if(synced&&millis()-lastSuccess>=OFFLINE_MS)markOffline();
  temperatureTick();
  serialTest();
  storageTick();syncCloud();yield();
}
