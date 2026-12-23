#pragma once
#include <Ticker.h>
#include <interrupts.h> // ESP8266 core: scoped interrupt lock for the DHT timing burst
#include "control_logic.h"
#include "live_alerts.h"

struct SensorSettings {
  uint32_t revision=0;
  bool clap=true, loud=true, gesture=true, tempAlerts=true;
  uint16_t distanceCm=15;
  int16_t highTempC=35;
};
SensorSettings sensorSettings;
bool settingsValid(JsonObjectConst o, SensorSettings& out) {
  if(!o["revision"].is<uint32_t>() || !o["clap_enabled"].is<bool>() ||
     !o["loud_enabled"].is<bool>() || !o["gesture_enabled"].is<bool>() ||
     !o["temp_alerts_enabled"].is<bool>() || !o["distance_cm"].is<int>() ||
     !o["high_temp_c"].is<int>()) return false;
  int d=o["distance_cm"].as<int>(), t=o["high_temp_c"].as<int>();
  if(d<5 || d>40 || t<20 || t>50) return false;
  out.revision=o["revision"].as<uint32_t>();
  out.clap=o["clap_enabled"].as<bool>(); out.loud=o["loud_enabled"].as<bool>();
  out.gesture=o["gesture_enabled"].as<bool>(); out.tempAlerts=o["temp_alerts_enabled"].as<bool>();
  out.distanceCm=d; out.highTempC=t; return true;
}
void writeSettings(JsonObject o, const SensorSettings& s) {
  o["revision"]=s.revision; o["clap_enabled"]=s.clap; o["loud_enabled"]=s.loud;
  o["gesture_enabled"]=s.gesture; o["temp_alerts_enabled"]=s.tempAlerts;
  o["distance_cm"]=s.distanceCm; o["high_temp_c"]=s.highTempC;
}
Ticker localTicker;
ClapLogic clapLogic;
GestureLogic gestureLogic;

// ISR producers write timestamps/echo width only. No relay, Serial, JSON or Wi-Fi in ISR.
constexpr uint8_t SOUND_RING_SIZE=16;
volatile uint32_t soundRing[SOUND_RING_SIZE]={};
volatile uint8_t soundHead=0,soundTail=0;
volatile bool soundOverrun=false;
void IRAM_ATTR soundInterrupt() {
  uint8_t next=(soundHead+1)%SOUND_RING_SIZE;
  if(next==soundTail){soundOverrun=true;return;}
  // Store native microseconds for wrap-safe subtraction.
  soundRing[soundHead]=micros();
  soundHead=next;
}
volatile bool echoWaiting=false,echoRiseSeen=false,echoReady=false;
volatile uint32_t echoRiseUs=0,echoWidthUs=0;
void IRAM_ATTR echoInterrupt() {
  if(!echoWaiting) return;
  uint32_t now=micros();
  if(digitalRead(ECHO_GPIO)==HIGH){echoRiseUs=now;echoRiseSeen=true;}
  else if(echoRiseSeen){echoWidthUs=now-echoRiseUs;echoReady=true;echoWaiting=false;}
}
// Convert timestamp age from micros to millis without discontinuity at micros wrap.
bool popSound(uint32_t nowMs,uint32_t& at) {
  noInterrupts();
  if(soundOverrun){soundTail=soundHead;soundOverrun=false;interrupts();clapLogic.reset();return false;}
  if(soundTail==soundHead){interrupts();return false;}
  uint32_t stamp=soundRing[soundTail];soundTail=(soundTail+1)%SOUND_RING_SIZE;
  interrupts();
  uint32_t ageUs=micros()-stamp;
  at=nowMs-ageUs/1000UL;
  return true;
}
volatile LiveAlerts liveAlerts;
void liveAlert(uint8_t bit,uint32_t eventAt,uint32_t now){
  if(!ENABLE_SENSOR_CLOUD)return;
  esp8266::InterruptLock lock;
  liveAlerts.raise(bit,eventAt,now);
}
bool loudEver=false;
uint32_t lastLoud=0, lastTrigger=0;
bool gestureEnabledLast=false;
void loudTick(uint32_t now,uint32_t eventAt) {
  if(sensorSettings.loud && (!loudEver || now-lastLoud>=LOUD_COOLDOWN_MS)) {
    loudEver=true;lastLoud=now;liveAlert(1,eventAt,now);
  }
}
void soundTick(uint32_t now) {
  bool enabled=sensorSettings.clap || sensorSettings.loud;
  uint32_t at;
  for(uint8_t i=0;i<SOUND_RING_SIZE && popSound(now,at);++i){
    if (!sensorSettings.clap) { if(enabled && now-at<=1000) loudTick(now,at); continue; }
    uint32_t previousPulse=clapLogic.first;
    ClapResult result=clapLogic.pulse(at,now,enabled,CLAP_MIN_MS,CLAP_MAX_MS,
                                      SOUND_DEBOUNCE_MS,CLAP_COOLDOWN_MS);
    if(result.toggle) toggleLocalFast(0);
    if(result.loud) loudTick(now,previousPulse);
  }
  if(!sensorSettings.clap) clapLogic.reset();
  else if(clapLogic.flush(now,CLAP_MAX_MS)) loudTick(now,clapLogic.first);
}
void gestureTick(uint32_t now) {
  if(!sensorSettings.gesture) {
    if(gestureEnabledLast){noInterrupts();echoWaiting=echoReady=echoRiseSeen=false;interrupts();gestureLogic.reset();}
    gestureEnabledLast=false;return;
  }
  gestureEnabledLast=true;
  bool ready,waiting;uint32_t width;
  noInterrupts();
  ready=echoReady;waiting=echoWaiting;width=echoWidthUs;
  if(ready) echoReady=false;
  bool expired=waiting && now-lastTrigger>=30;
  if(expired){echoWaiting=false;echoRiseSeen=false;waiting=false;}
  interrupts();
  if(ready || expired){
    bool valid=ready && width>=100 && width<=24000;
    uint16_t cm=valid ? (uint16_t)((width+29)/58) : 0;
    if(gestureLogic.sample(valid,cm,sensorSettings.distanceCm,now,GESTURE_COOLDOWN_MS)) toggleLocalFast(1);
  }
  if(!waiting && now-lastTrigger>=SENSOR_INTERVAL_MS){
    noInterrupts();echoReady=false;echoRiseSeen=false;echoWaiting=true;interrupts();
    lastTrigger=now;
    digitalWrite(TRIG_GPIO,HIGH);delayMicroseconds(10);digitalWrite(TRIG_GPIO,LOW);
  }
}
// Ticker SDK callback: only bounded GPIO/state operations. Never call network,
// flash, DHT, Serial, delay(), yield(), allocation or JSON here.
void localSensorTick() {
  uint32_t now=millis();
  soundTick(now);gestureTick(now);
}
bool tempValid=false, tempHigh=false;
float temperatureC=0,humidityPct=0;
uint32_t lastDht=0,lastGoodDht=0;
// Small DHT11-specific reader. GPIO16 does NOT support INPUT_PULLUP;
// explicitly release the pin to INPUT and use the module's external pull-up.
// All pulse waits are bounded; no unsupported GPIO16 interrupt is needed.
bool waitDhtLevel(uint8_t level,uint32_t timeoutUs) {
  uint32_t started=micros();
  while(digitalRead(DHT_GPIO)!=level){
    if(micros()-started>=timeoutUs)return false;
  }
  return true;
}
bool readDht11(float& t,float& h) {
  pinMode(DHT_GPIO,OUTPUT);digitalWrite(DHT_GPIO,LOW);
  delay(20); // Required DHT11 start pulse. SDK yields; local Ticker can run.
  uint8_t data[5]={};
  {
    esp8266::InterruptLock lock;
    pinMode(DHT_GPIO,INPUT); // External pull-up releases HIGH.
    if(!waitDhtLevel(LOW,120)||!waitDhtLevel(HIGH,120)||!waitDhtLevel(LOW,120))return false;
    for(uint8_t bit=0;bit<40;bit++){
      if(!waitDhtLevel(HIGH,120))return false;
      uint32_t start=micros();
      if(!waitDhtLevel(LOW,120))return false;
      uint32_t width=micros()-start;
      if(width<10||width>110)return false;
      data[bit/8]=(uint8_t)((data[bit/8]<<1)|(width>48?1:0));
    }
  }
  if((uint8_t)(data[0]+data[1]+data[2]+data[3])!=data[4])return false;
  h=data[0]+0.1f*data[1];
  t=data[2]+0.1f*(data[3]&0x0f);
  if(data[3]&0x80)t=-t;
  return h>=0&&h<=100&&t>=0&&t<=50;
}
void temperatureTick() {
  uint32_t now=millis();
  if(now-lastDht<DHT_INTERVAL_MS) return;
  lastDht=now;
  float h=0,t=0;
  if(!readDht11(t,h)){tempValid=false;return;}
  tempValid=true;lastGoodDht=millis();temperatureC=t;humidityPct=h;
  if(!sensorSettings.tempAlerts){tempHigh=false;return;}
  if(!tempHigh && t>=sensorSettings.highTempC){tempHigh=true;liveAlert(2,lastGoodDht,lastGoodDht);}
  else if(tempHigh && t<=sensorSettings.highTempC-2) tempHigh=false;
}
void beginSensors() {
  pinMode(SOUND_GPIO,INPUT);
  pinMode(TRIG_GPIO,OUTPUT);digitalWrite(TRIG_GPIO,LOW);pinMode(ECHO_GPIO,INPUT);
  pinMode(DHT_GPIO,INPUT); // D0 requires a module pull-up or 4.7–10k to 3.3 V.
  attachInterrupt(digitalPinToInterrupt(SOUND_GPIO),soundInterrupt,SOUND_ACTIVE_LOW?FALLING:RISING);
  attachInterrupt(digitalPinToInterrupt(ECHO_GPIO),echoInterrupt,CHANGE);
  localTicker.attach_ms(LOCAL_TICK_MS,localSensorTick);
}
