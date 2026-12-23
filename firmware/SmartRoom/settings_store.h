#pragma once
#include <LittleFS.h>

// Only configuration and optionally ONE light state. No relay/alert history.
// Legacy snapshots are filtered during a one-time read: old event arrays are
// ignored and never allocated as JSON data or uploaded.
constexpr char SETTINGS_PATH[]="/smartroom-settings-v1.json";
constexpr char SETTINGS_TEMP[]="/smartroom-settings-v1.tmp";
constexpr char LEGACY_PATH[]="/smartroom-v4.json";
bool fsReady=false,savedLight=false,needsSave=false;
uint32_t savedSettingsRevision=0,lastStoreAttempt=0;

bool loadSnapshot(const char* path,bool legacy) {
  File f=LittleFS.open(path,"r");
  if(!f||f.size()>8192)return false;
  JsonDocument filter;
  filter["version"]=true;filter["device"]=true;
  filter["light_state"]=true;filter["persist_light"]=true;
  filter["sensor_settings"]["revision"]=true;
  filter["sensor_settings"]["clap_enabled"]=true;
  filter["sensor_settings"]["loud_enabled"]=true;
  filter["sensor_settings"]["gesture_enabled"]=true;
  filter["sensor_settings"]["temp_alerts_enabled"]=true;
  filter["sensor_settings"]["distance_cm"]=true;
  filter["sensor_settings"]["high_temp_c"]=true;
  JsonDocument doc;
  auto error=deserializeJson(doc,f,DeserializationOption::Filter(filter),DeserializationOption::NestingLimit(5));
  f.close();
  if(error||doc.overflowed()||filter.overflowed()||strcmp(doc["device"]|"",DEVICE_ID)!=0)return false;
  int version=doc["version"]|0;
  if((legacy&&(version<1||version>3))||(!legacy&&version!=1))return false;
  SensorSettings loaded;
  if(settingsValid(doc["sensor_settings"].as<JsonObjectConst>(),loaded))sensorSettings=loaded;
  savedSettingsRevision=sensorSettings.revision;
  bool wasPersisted=legacy?doc["light_state"].is<bool>(): (doc["persist_light"]|false);
  savedLight=RESTORE_LIGHTS&&wasPersisted&&(doc["light_state"]|false);
  needsSave=legacy||(wasPersisted!=RESTORE_LIGHTS);
  return true;
}
void mountStorage(){
  LittleFSConfig cfg;cfg.setAutoFormat(false);LittleFS.setConfig(cfg);
  fsReady=LittleFS.begin();
  if(!fsReady){Serial.println(F("LittleFS unavailable; local control still works, no reboot restoration"));return;}
  // If new file exists but is corrupt, use safe defaults rather than resurrecting a stale legacy light.
  if(LittleFS.exists(SETTINGS_PATH)){
    if(!loadSnapshot(SETTINGS_PATH,false)){needsSave=true;Serial.println(F("Settings invalid; defaults, both OFF"));}
  }else if(LittleFS.exists(LEGACY_PATH)){
    if(loadSnapshot(LEGACY_PATH,true))Serial.println(F("Migrated settings; old event history ignored"));
  }
}
void storageTick(){
  if(!fsReady||millis()-lastStoreAttempt<STORAGE_INTERVAL_MS)return;
  bool currentLight;
  {esp8266::InterruptLock lock;currentLight=RESTORE_LIGHTS&&(bool)relayState[0];}
  if(!needsSave&&currentLight==savedLight&&sensorSettings.revision==savedSettingsRevision)return;
  lastStoreAttempt=millis();
  JsonDocument doc;doc["version"]=1;doc["device"]=DEVICE_ID;doc["persist_light"]=RESTORE_LIGHTS;
  if(RESTORE_LIGHTS)doc["light_state"]=currentLight;
  writeSettings(doc["sensor_settings"].to<JsonObject>(),sensorSettings);
  if(doc.overflowed())return;
  File f=LittleFS.open(SETTINGS_TEMP,"w");
  if(!f){Serial.println(F("Settings write failed"));return;}
  size_t expected=measureJson(doc),written=serializeJson(doc,f);
  f.flush();f.close();
  if(written!=expected||!LittleFS.rename(SETTINGS_TEMP,SETTINGS_PATH)){Serial.println(F("Settings commit failed"));return;}
  savedLight=currentLight;savedSettingsRevision=sensorSettings.revision;needsSave=false;
}
void formatUninitializedStorage(){
  if(fsReady){Serial.println(F("Storage already mounted; refusing format"));return;}
  if(!LittleFS.format()||!LittleFS.begin()){Serial.println(F("LittleFS format/mount failed"));return;}
  fsReady=true;needsSave=true;
  Serial.println(F("LittleFS initialized; next settings save scheduled"));
}
