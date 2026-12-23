#pragma once
#include <stdint.h>

// Only a fixed two-bit, best-effort latch for notifications while cloud is live.
// Caller serializes accesses to this object (short interrupt lock).
// There is no history, queue, retry or persistent event storage.
struct LiveAlerts {
  bool online=false;
  uint8_t mask=0;
  uint32_t connectedAt=0;
  void connect(uint32_t now) volatile {
    if(!online){ mask=0; connectedAt=now; online=true; }
  }
  void disconnect() volatile {online=false;mask=0;}
  void raise(uint8_t bit,uint32_t eventAt,uint32_t now) volatile {
    // Don't turn a pre-connection detection into a notification on reconnect.
    if(online && now-eventAt<=now-connectedAt)mask|=(bit&3);
  }
  uint8_t take() volatile {uint8_t result=online?mask:0;mask=0;return result;}
};
