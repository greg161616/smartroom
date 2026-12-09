#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>
#include <ArduinoJson.h>
#include <time.h>
#include "config.h"
#include "trust_roots.h"

bool relayState[2] = {false,false};
const uint8_t relayPins[2] = {RELAY1_GPIO,RELAY2_GPIO};
#include "offline_store.h"
BearSSL::X509List* roots = nullptr;
char ack[2][37] = {};
bool synced = false, resetPending = true, clockStarted = false;
uint32_t lastSuccess = 0, lastAttempt = 0, lastWifi = 0;
uint32_t retryDelay = SYNC_INTERVAL_MS;
bool firstAttempt = true;
constexpr size_t REQUEST_BODY_CAPACITY = 2048;
constexpr int MAX_SYNC_RESPONSE_BYTES = 4096;

void setRelay(uint8_t ch,bool on) {
  if (ch>1) return;
  digitalWrite(relayPins[ch],on == RELAY_ACTIVE_LOW ? LOW : HIGH);
  if (relayState[ch]!=on) { relayState[ch]=on; Serial.printf("Relay %u -> %s\n",ch+1,on?"ON":"OFF"); if(!synced)bufferEvent(ch+1,on); }
}
void both(bool on) { setRelay(0,on); setRelay(1,on); }
void markOffline() { if(synced)bufferDiagnostic("Cloud offline; holding relay state until reconnect"); synced=false;resetPending=true; }
void syncFailed(const char* reason){bufferDiagnostic(reason);markOffline();retryDelay=retryDelay>=30000?60000:retryDelay*2;}
void serialTest() {
  if(!ENABLE_SERIAL_TEST) return;
  while(Serial.available()) {char c=Serial.read();if(c=='1')setRelay(0,!relayState[0]);else if(c=='2')setRelay(1,!relayState[1]);else if(c=='a')both(true);else if(c=='o')both(false);else if(c=='q')Serial.printf("Queue: %u/%u, storage: %s, cloud: %s\n",queueCount,QUEUE_CAPACITY,fsReady?"flash":"RAM",synced?"online":"offline");else if(c=='F')formatUninitializedStorage();}
}
void wifiTick() {
  uint32_t now=millis();
  if(WiFi.status()!=WL_CONNECTED) {
    if(synced)markOffline();
    if(now-lastWifi>=15000) {lastWifi=now;WiFi.reconnect();}
    return;
  }
  if(!clockStarted) {configTime(0,0,"pool.ntp.org","time.google.com");clockStarted=true;}
}
void syncHttpFailed(HTTPClient& http,int status) {
  // Only log known validation messages. Never echo arbitrary response data.
  if(status>0) Serial.printf("Sync error: HTTP %d\n",status);
  else Serial.printf("HTTPS transport error: %d\n",status);
  if(status==400 || status==401) {
    char detail[513]={};
    int n=http.getSize();
    if(n<0 || n>512) n=512;
    size_t got=http.getStream().readBytes(detail,(size_t)n);
    detail[got]=0;
    const char* known[]={"Invalid offline event batch","Invalid sync payload",
      "Invalid JSON","Missing body","Invalid sync","Device authentication failed"};
    for(const char* msg:known) {
      if(strstr(detail,msg)) {Serial.printf("Server detail: %s\n",msg);break;}
    }
  }
  http.end();
  syncFailed("Cloud sync failed; retry scheduled");
}
void syncCloud() {
  if(WiFi.status()!=WL_CONNECTED || time(nullptr)<1700000000 || !roots) return;
  uint32_t now=millis();
  if(!firstAttempt && now-lastAttempt<retryDelay) return;
  firstAttempt=false;lastAttempt=now;
  static char body[REQUEST_BODY_CAPACITY];
  size_t bodyLength=0;
  {
    JsonDocument request;
    request["device_id"]=DEVICE_ID;
    request["state1"]=relayState[0];
    request["state2"]=relayState[1];
    request["reset"]=resetPending;
    JsonArray a=request["ack"].to<JsonArray>();for(uint8_t i=0;i<2;i++)if(ack[i][0])a.add(ack[i]);
    addEvents(request);
    bodyLength=measureJson(request);
    if(request.overflowed()||bodyLength==0||bodyLength>=sizeof(body)||serializeJson(request,body,sizeof(body))!=bodyLength){syncFailed("Sync error: request exceeded memory-safe limit");return;}
  } // Release the JSON document before starting TLS.
  Serial.printf("Cloud sync memory: heap=%u bytes, request=%u bytes\n",ESP.getFreeHeap(),(unsigned)bodyLength);
  BearSSL::WiFiClientSecure client;client.setBufferSizes(4096,1024);client.setTrustAnchors(roots);client.setTimeout(3500);
  HTTPClient http;
  // getStream() exposes the raw response. Request unchunked JSON.
  http.useHTTP10(true);
  http.setTimeout(3500);http.setReuse(false);
  if(!http.begin(client,SYNC_URL)){syncFailed("Sync error: HTTPS request could not start");return;}
  http.addHeader("Accept-Encoding","identity");
  http.addHeader("Content-Type","application/json");http.addHeader("x-device-token",DEVICE_TOKEN);
  uint32_t started=millis();int status=http.POST(reinterpret_cast<uint8_t*>(body),bodyLength);
  if(status!=200) {syncHttpFailed(http,status);return;}
  const int responseLength=http.getSize();
  if(responseLength>MAX_SYNC_RESPONSE_BYTES){http.end();syncFailed("Sync error: response exceeded memory-safe limit");return;}
  Serial.printf("Cloud response: size=%d bytes, heap=%u bytes\n",responseLength,ESP.getFreeHeap());
  JsonDocument filter;
  filter["commands"][0]["id"]=true;filter["commands"][0]["channel"]=true;
  filter["commands"][0]["state"]=true;filter["commands"][0]["ttl_ms"]=true;
  filter["event_acks"][0]=true;
  JsonDocument doc;
  auto e=deserializeJson(doc,http.getStream(),DeserializationOption::Filter(filter),DeserializationOption::NestingLimit(4));
  http.end();
  uint32_t elapsed=millis()-started;
  if(e || doc.overflowed() || filter.overflowed() || elapsed>MAX_RESPONSE_MS || !doc["commands"].is<JsonArray>() || doc["commands"].size()>2) {syncFailed("Sync error: invalid or slow server response");return;}
  // Prior acknowledgements reached database. Store new acknowledgements until next successful sync.
  memset(ack,0,sizeof(ack));
  bool wasReset=resetPending;
  // A Phase 3 server has no event_acks; retain events until Phase 4 is deployed.
  if(doc["event_acks"].is<JsonArray>())acceptEventAcks(doc["event_acks"].as<JsonArrayConst>());
  saveStorage();retryDelay=SYNC_INTERVAL_MS;
  synced=true;resetPending=false;lastSuccess=millis();
  if(wasReset) Serial.println(F("Cloud ONLINE: HTTP 200, valid sync response"));
  for(JsonObject cmd:doc["commands"].as<JsonArray>()) {
    const char* id=cmd["id"]|"";int ch=cmd["channel"]|0;long ttl=cmd["ttl_ms"]|0L;
    // Deduct full request duration conservatively to avoid executing expired commands.
    if(ch<1||ch>2||strlen(id)!=36||!cmd["state"].is<bool>()||ttl<=(long)elapsed||wasReset)continue;
    char message[81];snprintf(message,sizeof(message),"Remote command: relay %d %s",ch,cmd["state"].as<bool>()?"ON":"OFF");bufferDiagnostic(message);
    setRelay(ch-1,cmd["state"].as<bool>());strncpy(ack[ch-1],id,36);ack[ch-1][36]='\0';
  }
}
void setup() {
  // Set OFF latch before enabling outputs. Hardware pull-ups / suitable driver still required for boot safety.
  for(uint8_t i=0;i<2;i++){digitalWrite(relayPins[i],RELAY_ACTIVE_LOW?HIGH:LOW);pinMode(relayPins[i],OUTPUT);}
  both(false);
  Serial.begin(115200);Serial.println("\nSmartRoom relay-only sync v2 starting (outputs OFF)");
  mountStorage();bufferDiagnostic("Controller started; relay outputs initialized OFF");
  Serial.printf("Free heap before trust anchors: %u bytes\n",ESP.getFreeHeap());
  roots=new BearSSL::X509List(TRUST_ROOTS);
  Serial.printf("Free heap after trust anchors: %u bytes\n",ESP.getFreeHeap());
  WiFi.persistent(false);WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.begin(WIFI_SSID,WIFI_PASSWORD);
}
void loop() {
  wifiTick();if(synced && millis()-lastSuccess>=OFFLINE_MS)markOffline();
  serialTest();storageTick();syncCloud();yield();
}
