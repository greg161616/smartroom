#pragma once
#include <stdint.h>

// IMPORTANT: NodeMCU ESP8266, not ESP32. Original relay/pin mapping retained.
volatile bool relayState[2]={false,false};
volatile uint32_t relayRevision[2]={0,0},localRevision[2]={0,0};
const uint8_t relayPins[2]={RELAY1_GPIO,RELAY2_GPIO};
// Called by the short Ticker callback or foreground code with interrupts locked.
// Switch physical GPIO BEFORE reporting anything. No I/O other than the GPIO.
void changeRelayFast(uint8_t ch,bool on,bool local) {
  if(ch>1||relayState[ch]==on)return;
  digitalWrite(relayPins[ch],on==RELAY_ACTIVE_LOW?LOW:HIGH);
  relayState[ch]=on;
  ++relayRevision[ch];
  if(local)++localRevision[ch];
}
void toggleLocalFast(uint8_t ch){
  if(ch>1)return;
  noInterrupts();changeRelayFast(ch,!relayState[ch],true);interrupts();
}
void setLocal(uint8_t ch,bool on){
  if(ch>1)return;
  noInterrupts();changeRelayFast(ch,on,true);interrupts();
}

// Compare and switch within one critical section so a local sensor action
// cannot slip between the revision check and the GPIO write.
bool applyRemoteIfCurrent(uint8_t ch,bool on,uint32_t sentLocal,bool unreportedLocal){
  noInterrupts();
  bool current=!unreportedLocal && localRevision[ch]==sentLocal;
  if(current)changeRelayFast(ch,on,false);
  interrupts();
  return current;
}
