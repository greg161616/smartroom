import React from 'react';
import {useDevice} from '../../contexts/DeviceContext';
import {Screen} from '../../components/Screen';
import {Activity} from '../../components/Activity';
import {commandExpiryCutoff} from '../../lib/liveModel';

export default function Page(){
 const relays=useDevice(s=>s.data?.relays);
 const commands=useDevice(s=>s.data?.commands);
 const logs=useDevice(s=>s.data?.logs);
 const expiryCutoff=useDevice(s=>commandExpiryCutoff(s.data?.commands,s.now));
 return <Screen title="Activity">{relays&&commands&&logs?<Activity data={{relays,commands,logs}} now={expiryCutoff}/>:null}</Screen>;
}
