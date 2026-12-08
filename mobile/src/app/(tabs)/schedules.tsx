import React from 'react';
import {useLocalSearchParams} from 'expo-router';
import {useDevice} from '../../contexts/DeviceContext';
import {Screen} from '../../components/Screen';
import {Schedules} from '../../components/Schedules';
export default function Page(){
 const id=useDevice(s=>s.data?.device.id);
 const relays=useDevice(s=>s.data?.relays);
 const schedules=useDevice(s=>s.data?.schedules);
 const gesture_enabled=useDevice(s=>s.data?.settings.gesture_enabled);
 const mode=useDevice(s=>s.data?.settings.mode);
 const busy=useDevice(s=>s.busy||!s.cloudReady);
 const mutate=useDevice(s=>s.mutate);
 const now=useDevice(s=>s.now);
 const {preset,seed}=useLocalSearchParams<{preset?:string;seed?:string}>();
 return <Screen title="Schedules">{id&&relays&&schedules&&gesture_enabled!==undefined&&mode?<Schedules key={JSON.stringify([preset,seed])} data={{device:{id},relays,schedules,settings:{gesture_enabled,mode}}} busy={busy} mutate={mutate} now={now} preset={preset}/>:null}</Screen>;
}
