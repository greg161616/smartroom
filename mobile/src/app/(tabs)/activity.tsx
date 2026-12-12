import React, {useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import {useLocalSearchParams} from 'expo-router';
import {useAuth} from '../../contexts/AppContext';
import {useDevice} from '../../contexts/DeviceContext';
import {Screen} from '../../components/Screen';
import {Activity} from '../../components/Activity';
import AutomationPage from './automation';
import {useTheme} from '../../components/ui';
import {commandExpiryCutoff} from '../../lib/liveModel';

type ActivitySection = 'device' | 'notifications';

function PageContent({initialSection}: {initialSection: ActivitySection}) {
 const t=useTheme();
 const {background}=useAuth();
 const relays=useDevice(s=>s.data?.relays);
 const commands=useDevice(s=>s.data?.commands);
 const logs=useDevice(s=>s.data?.logs);
 const connection=useDevice(s=>s.connection);
 const expiryCutoff=useDevice(s=>commandExpiryCutoff(s.data?.commands,s.now));
 const [section,setSection]=useState<ActivitySection>(initialSection);
 const header=(
  <View style={{padding:18,gap:12,borderBottomWidth:1,borderColor:t.line,backgroundColor:background?.kind==='image'?'transparent':t.bg}}>
   <View style={{gap:4}}>
    <Text style={{color:t.muted,fontSize:11,fontWeight:'700'}}>SMARTROOM · {connection==='live'?'LIVE':connection==='paused'?'PAUSED':'SYNCING'}</Text>
    <Text style={{color:t.text,fontSize:24,fontWeight:'800'}}>Activity</Text>
   </View>
   <View style={{flexDirection:'row',gap:8}}>
    {([
     ['device','Device activity'],
     ['notifications','Notifications & reminders'],
    ] as const).map(([id,label])=>{
     const active=section===id;
     return <Pressable key={id} accessibilityRole="tab" accessibilityState={{selected:active}} onPress={()=>setSection(id)}
      style={{flex:1,minHeight:42,paddingHorizontal:9,paddingVertical:9,borderRadius:11,alignItems:'center',justifyContent:'center',backgroundColor:active?`${t.accent}24`:t.soft,borderWidth:1,borderColor:active?`${t.accent}66`:t.line}}>
      <Text style={{color:active?t.accent:t.muted,fontWeight:'700',fontSize:13}}>{label}</Text>
     </Pressable>;
    })}
   </View>
  </View>
 );
 return <Screen title="Activity" header={header}>
  {section==='device'
   ? relays&&commands&&logs?<Activity data={{relays,commands,logs}} now={expiryCutoff}/>:null
   : <AutomationPage embedded/>}
 </Screen>;
}

export default function Page(){
 const {section:routeSection}=useLocalSearchParams<{section?:string}>();
 const initialSection:ActivitySection=routeSection==='device'?'device':'notifications';
 return <PageContent key={initialSection} initialSection={initialSection}/>;
}
