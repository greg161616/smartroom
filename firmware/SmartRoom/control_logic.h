#pragma once
#include <stdint.h>

// Pure state machines; no networking, storage, heap allocation or hardware.
struct ClapResult { bool toggle; bool loud; };
struct ClapLogic {
  bool pending = false, havePulse = false, haveToggle = false;
  uint32_t first = 0, lastPulse = 0, lastToggle = 0;
  void reset() { pending = false; havePulse = false; }
  ClapResult pulse(uint32_t at, uint32_t now, bool enabled,
                   uint16_t minGap, uint16_t maxGap, uint16_t maxBurst,
                   uint16_t cooldown) {
    // Never react to a long-delayed burst after a scheduler stall.
    if (!enabled || now - at > maxGap + 400UL) { reset(); return {false,false}; }
    // Measure silence from the most recent raw edge. A continuous train of
    // comparator pulses must not turn into a new clap every debounce interval.
    bool sameBurst = havePulse && at - lastPulse < minGap;
    havePulse = true; lastPulse = at;
    if (haveToggle && at - lastToggle < cooldown) { pending=false; return {false,false}; }
    if (sameBurst) {
      if (pending && at - first > maxBurst) {
        pending=false; return {false,true}; // one sustained sound
      }
      return {false,false};
    }
    if (!pending) { pending=true; first=at; return {false,false}; }
    uint32_t gap=at-first;
    if (gap <= maxGap) {
      pending=false; haveToggle=true; lastToggle=at;
      return {true,false}; // matched clap pair: suppress loud alert
    }
    first=at; return {false,true}; // previous unmatched sound; start another window
  }
  bool flush(uint32_t now, uint16_t maxGap) {
    if (pending && now-first>maxGap) { pending=false; return true; }
    return false;
  }
};
struct GestureLogic {
  uint8_t nearCount=0, clearCount=0;
  bool armed=false, haveToggle=false;
  uint32_t lastToggle=0;
  void reset() { nearCount=clearCount=0; armed=false; }
  bool sample(bool valid, uint16_t cm, uint16_t threshold,
              uint32_t now, uint16_t cooldown) {
    // Near requires two genuine consecutive echoes; invalid samples cannot toggle.
    bool near = valid && cm>=2 && cm<=threshold;
    // No echo is treated as clear only after repeated samples.
    bool clear = !valid || cm>=threshold+5;
    if (near) {
      clearCount=0;
      if (nearCount<2) ++nearCount;
      if (armed && nearCount>=2 && (!haveToggle || now-lastToggle>=cooldown)) {
        armed=false; haveToggle=true; lastToggle=now; return true;
      }
      // If a wave arrives during cooldown, consume it: don't toggle while held.
      if (armed && nearCount>=2 && haveToggle && now-lastToggle<cooldown) armed=false;
    } else {
      nearCount=0;
      if (clear) { if(clearCount<3) ++clearCount; if(clearCount>=3) armed=true; }
      else clearCount=0;
    }
    return false;
  }
};
