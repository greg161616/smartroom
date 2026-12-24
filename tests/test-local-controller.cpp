// Host test of the firmware's GPIO decisions, with the two output pins simulated.
#include <cassert>
#include <cstdint>
constexpr int LOW=0, HIGH=1, RELAY1_GPIO=0, RELAY2_GPIO=1;
constexpr bool RELAY_ACTIVE_LOW=true;
int pins[2]={HIGH,HIGH};
void digitalWrite(uint8_t pin,int level){pins[pin]=level;}
void noInterrupts(){}
void interrupts(){}
#include "../firmware/SmartRoom/relay_control.h"
#include "../firmware/SmartRoom/control_logic.h"
#include "../firmware/SmartRoom/live_alerts.h"

int main(){
  LiveAlerts alerts;
  ClapLogic clap;
  GestureLogic gesture;
  // Local inputs have no network dependency. Double clap affects lights only.
  assert(!clap.pulse(100,100,true,80,500,30,1000).toggle);
  if(clap.pulse(300,300,true,80,500,30,1000).toggle)toggleLocalFast(0);
  assert(pins[0]==LOW && pins[1]==HIGH);
  // One noisy burst used to count as two claps once it reached the minimum gap.
  ClapLogic noise;
  int loudEvents=0;
  for(uint32_t at=100;at<=460;at+=10){
    auto event=noise.pulse(at,at,true,150,600,50,2000);
    assert(!event.toggle);
    if(event.loud)++loudEvents;
  }
  assert(loudEvents==1 && !noise.flush(1200,600));
  // Two brief claps with ringing, separated by a quiet interval.
  assert(!noise.pulse(1500,1500,true,150,600,50,2000).toggle);
  assert(!noise.pulse(1520,1520,true,150,600,50,2000).toggle);
  assert(noise.pulse(1780,1780,true,150,600,50,2000).toggle);
  assert(!noise.pulse(1790,1790,true,150,600,50,2000).toggle);
  uint32_t beforeRequest=localRevision[1];
  for(int i=0;i<3;i++)gesture.sample(false,0,15,i*65,1000);
  assert(!gesture.sample(true,12,15,300,1000));
  if(gesture.sample(true,12,15,365,1000))toggleLocalFast(1);
  assert(pins[1]==LOW && relayState[1] && relayState[0]);
  // A power command in flight when the gesture occurred cannot undo the wave.
  assert(!applyRemoteIfCurrent(1,false,beforeRequest,false));
  assert(!applyRemoteIfCurrent(1,false,localRevision[1],true));
  assert(pins[1]==LOW);
  assert(applyRemoteIfCurrent(1,false,localRevision[1],false));
  assert(pins[0]==LOW && pins[1]==HIGH);

  alerts.raise(1,10,20);
  alerts.connect(100);
  alerts.raise(2,90,110);
  assert(alerts.take()==0);
  alerts.raise(1,120,120);
  alerts.raise(2,125,125);
  assert(alerts.take()==3);
  assert(alerts.take()==0); // failed upload gets no retry
  alerts.raise(2,130,130);
  alerts.disconnect();
  alerts.connect(500);
  assert(alerts.take()==0);
}
