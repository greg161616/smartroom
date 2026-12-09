import React,{useMemo,useState} from 'react';
import {Alert,View} from 'react-native';
import * as api from '../lib/api';
import type {Snapshot} from '../lib/api';
import type {Log} from '../lib/types';
import {useDevice} from '../contexts/DeviceContext';
import {Txt,Card,Button,styles,dateText,err} from './ui';
function ActivityContent({data,now}:{data:Pick<Snapshot,'commands'|'logs'|'relays'>;now:number}){
 const [filter,F]=useState<'all'|'commands'|'device'>('all');
 const [olderLogs,setOlderLogs]=useState<Log[]>([]);
 const [loadingMore,setLoadingMore]=useState(false);
 const [hasMore,setHasMore]=useState(data.logs.length===100);
 const deviceId=useDevice(s=>s.data?.device.id),mutate=useDevice(s=>s.mutate),busy=useDevice(s=>s.busy),cloudReady=useDevice(s=>s.cloudReady);
 const allDeviceLogs=useMemo(()=>{
  const unique=new Map([...data.logs,...olderLogs].map(log=>[log.id,log]));
  return [...unique.values()].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)||b.id.localeCompare(a.id));
 },[data.logs,olderLogs]);
 async function loadOlder(){
  if(!deviceId||loadingMore||!hasMore||allDeviceLogs.length===0)return;
  setLoadingMore(true);
  try{
   const page=await api.fetchOlderDeviceLogs(deviceId,allDeviceLogs[allDeviceLogs.length-1]);
   setOlderLogs(previous=>[...previous,...page]);
   setHasMore(page.length===100);
  }catch(error){Alert.alert('Could not load older ESP logs',err(error));}
  finally{setLoadingMore(false);}
 }
 const rows=[...data.commands.map(c=>({id:c.id,kind:'commands',date:c.created_at,title:`${data.relays.find(r=>r.id===c.relay_id)?.name??'Light'} → ${c.desired_state?'ON':'OFF'}`,detail:c.status==='pending'&&Date.parse(c.expires_at)<=now?'Expired (local estimate)':c.status})),...allDeviceLogs.map(l=>({id:l.id,kind:'device',date:l.created_at,title:l.message,detail:'ESP / device log'}))].filter(r=>filter==='all'||r.kind===filter).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 const clearHistory=()=>{if(!deviceId)return;Alert.alert('Delete activity history?','This permanently deletes ESP/device logs and completed command history. Pending relay commands and saved schedules will be kept.',[{text:'Cancel',style:'cancel'},{text:'Delete',style:'destructive',onPress:()=>void mutate(async()=>{await api.clearActivityHistory(deviceId);setOlderLogs([]);setHasMore(false);},['logs','commands'])}]);};
 return <><View style={styles.row}>{(['all','commands','device'] as const).map(f=><View key={f} style={{flex:1}}><Button label={f==='all'?'All':f==='commands'?'Commands':'ESP logs'} secondary={filter!==f} onPress={()=>F(f)}/></View>)}</View><Txt muted>Latest 100 commands · {allDeviceLogs.length} ESP/device logs loaded (older logs load in pages)</Txt>{allDeviceLogs.length>0||data.commands.length>0?<Button label="Delete all activity" secondary disabled={busy||!cloudReady} onPress={clearHistory}/>:null}{rows.length===0?<Card><Txt>No activity yet</Txt><Txt muted>Events will appear once the controller reports them.</Txt></Card>:null}{rows.map(r=><Card key={r.kind+r.id}><Txt>{r.title}</Txt><Txt muted>{r.detail} · {dateText(r.date)}</Txt></Card>)}{filter!=='commands'&&hasMore?<Button label={loadingMore?'Loading older logs…':'Load older ESP logs'} secondary disabled={loadingMore||!deviceId} onPress={()=>void loadOlder()}/>:null}</>
}

export const Activity=React.memo(ActivityContent,(a,b)=>a.data.commands===b.data.commands&&a.data.logs===b.data.logs&&a.data.relays===b.data.relays&&a.now===b.now);
