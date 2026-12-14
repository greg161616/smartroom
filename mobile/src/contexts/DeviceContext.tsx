import React,{useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,createContext} from 'react';
import {Alert,AppState} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../lib/api';
import type {Snapshot} from '../lib/api';
import {supabase} from '../lib/supabase';
import {createLiveSync,type LiveState} from '../lib/liveSync';
import {isDeviceOnline,nextDeadline,SECTIONS,type RefreshSection} from '../lib/liveModel';
import {err} from '../components/ui';
import {useAuth} from './AppContext';
import {useWorkspace} from './WorkspaceContext';
import {useAppUpdates} from '../components/AppUpdateProvider';
let channelSequence=0;
export type Mutate=(fn:()=>Promise<unknown>,sections?:readonly RefreshSection[])=>Promise<void>;

function isObject(value:unknown):value is Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value);
}
function isCachedSnapshot(value:unknown):value is Snapshot{
 if(!isObject(value)||!isObject(value.room)||!isObject(value.device)||!isObject(value.settings))return false;
 const hasRows=(rows:unknown)=>Array.isArray(rows)&&rows.every(row=>isObject(row)&&typeof row.id==='string');
 return typeof value.room.id==='string'&&typeof value.room.name==='string'
  &&typeof value.device.id==='string'&&typeof value.device.name==='string'
  &&typeof value.settings.device_id==='string'
  &&hasRows(value.relays)&&hasRows(value.logs)&&hasRows(value.commands)&&hasRows(value.schedules);
}

function useController(){
 const {setReloadBlocker}=useAppUpdates();
 const {session}=useAuth();
 const {workspaceOwnerId,isWorkspaceOwner,canAccess}=useWorkspace();
 const userId=session?.user.id;
 const iotAllowed=canAccess('iot');
 const workspaceAvailable=Boolean(userId&&workspaceOwnerId&&iotAllowed);
 const [data,setData]=useState<Snapshot|null>(null);
 const [live,setLive]=useState<LiveState>({connection:'connecting',error:'',loading:true});
 const [busy,setBusy]=useState(false),[now,setNow]=useState(Date.now);
 useEffect(()=>{
  setReloadBlocker('device-mutation',busy);
  return()=>setReloadBlocker('device-mutation',false);
 },[busy,setReloadBlocker]);
 const dataRef=useRef<Snapshot|null>(null),runtime=useRef<ReturnType<typeof createLiveSync>|null>(null),write=useRef(false);
 const cacheKey=userId&&workspaceOwnerId?`smartroom-device-snapshot-v1:${userId}:${workspaceOwnerId}`:null;
 useEffect(()=>{
  if(!workspaceAvailable||!userId||!workspaceOwnerId){
   dataRef.current=null;
   return;
  }
  let alive=true,appActive=(AppState.currentState??'active')==='active',hydrated=false,cacheErrorShown=false;
  let cacheWrites=Promise.resolve();
  const manager=createLiveSync({
   discover:()=>api.discover(workspaceOwnerId,isWorkspaceOwner),fetchLive:api.fetchLive,fetchRoom:api.fetchRoom,fetchParts:api.fetchParts,
   subscribe(id,onSignal,onStatus){
    // The filter restricts the device; RLS independently checks the signed-in owner.
    // Unique topic names prevent an old asynchronous channel removal affecting a new join.
    const channel=supabase.channel(`smartroom-live:${id}:${++channelSequence}`)
     .on('postgres_changes',{event:'UPDATE',schema:'public',table:'smartroom_live',filter:`device_id=eq.${id}`},payload=>onSignal(payload.new))
     .on('postgres_changes',{event:'INSERT',schema:'public',table:'smartroom_live',filter:`device_id=eq.${id}`},payload=>onSignal(payload.new))
     .subscribe(status=>onStatus(status));
    return ()=>{void supabase.removeChannel(channel).catch(()=>{});};
   },
   onSnapshot(snapshot){
    dataRef.current=snapshot;setData(snapshot);
    if(cacheKey){
     cacheWrites=cacheWrites.then(()=>snapshot
      ?AsyncStorage.setItem(cacheKey,JSON.stringify(snapshot))
      :AsyncStorage.removeItem(cacheKey)).catch(error=>{
       if(!cacheErrorShown){cacheErrorShown=true;Alert.alert('Offline data cache',err(error));}
      });
    }
   },
   onState:setLive,
  });
  runtime.current=manager;
  const onAppState=(state:string)=>{
   setNow(Date.now());
   appActive=state==='active';
   if(!hydrated)return;
   if(appActive)manager.start();else manager.pause();
  };
  const app=AppState.addEventListener('change',onAppState);
  void (async()=>{
   if(cacheKey){
    try{
     const raw=await AsyncStorage.getItem(cacheKey);
     if(raw){
      const cached:unknown=JSON.parse(raw);
      if(!isCachedSnapshot(cached))throw Error('The saved room snapshot is invalid.');
      if(alive){dataRef.current=cached;setData(cached);}
     }
    }catch(error){if(alive)Alert.alert('Offline data cache',err(error));}
   }
   if(!alive)return;
   hydrated=true;
   if(appActive)manager.start();else manager.pause();
  })();
  return()=>{alive=false;app.remove();runtime.current=null;manager.dispose();};
 },[cacheKey,userId,workspaceOwnerId,isWorkspaceOwner,workspaceAvailable]);
 // Deadline updates are local. No periodic REST request or global one-second clock.
 useEffect(()=>{
  if(live.connection==='paused')return;
  const deadline=nextDeadline(data,now);
  if(deadline===null)return;
  const current=Date.now();
  const timer=setTimeout(()=>setNow(Date.now()),Math.min(2147483647,Math.max(1,deadline-current+5)));
  return()=>clearTimeout(timer);
 },[data,now,live.connection]);
 const load=useCallback(async()=>{runtime.current?.manual();},[]);
 const mutate:Mutate=useCallback(async(fn,sections=SECTIONS)=>{
  const manager=runtime.current;
  if(!manager||!manager.canWrite()||write.current)return;
  write.current=true;setBusy(true);
  try{await fn();if(runtime.current===manager)manager.invalidate(sections);}
  catch(e){if(runtime.current===manager)Alert.alert('Operation failed',err(e));}
  finally{write.current=false;if(runtime.current===manager)setBusy(false);}
 },[]);
 const visibleData=workspaceAvailable?data:null;
 const visibleLive=useMemo<LiveState>(()=>workspaceAvailable?live:{
  connection:'paused',
  error:'',
  loading:false,
 },[workspaceAvailable,live]);
 const cloudReady=visibleLive.connection==='live'&&!visibleLive.error;
 const online=cloudReady&&isDeviceOnline(visibleData?.device.last_seen,now);
 const control=useCallback((channel:number,state:boolean)=>{
  const snapshot=dataRef.current;
  if(snapshot&&runtime.current?.canWrite()&&isDeviceOnline(snapshot.device.last_seen,Date.now()))void mutate(()=>api.requestLights(snapshot.device.id,channel,state),['commands','schedules']);
 },[mutate]);
 return useMemo(()=>({data:visibleData,error:visibleLive.error,loading:visibleLive.loading,busy,now,load,mutate,online,control,disabled:busy||!online,cloudReady,connection:visibleLive.connection}),[visibleData,visibleLive,busy,now,load,mutate,online,control,cloudReady]);
}
type DeviceState=ReturnType<typeof useController>;

function createDeviceStore(initial:DeviceState){
 let state=initial;
 const listeners=new Set<()=>void>();
 return {
  getSnapshot:()=>state,
  subscribe(listener:()=>void){
   listeners.add(listener);
   return ()=>{listeners.delete(listener);};
  },
  publish(next:DeviceState){
   if(state===next)return;
   state=next;
   listeners.forEach(listener=>listener());
  },
 };
}

const DeviceContext=createContext<ReturnType<typeof createDeviceStore>|null>(null);

export function DeviceProvider({children}:{children:React.ReactNode}){
 const state=useController();
 const [store]=useState(()=>createDeviceStore(state));
 useLayoutEffect(()=>store.publish(state),[store,state]);
 return <DeviceContext.Provider value={store}>{children}</DeviceContext.Provider>;
}

// Select a primitive or a stable snapshot reference so unrelated events skip rendering.
export function useDevice<T>(select:(state:DeviceState)=>T):T {
 const store=useContext(DeviceContext);
 if(!store)throw Error('DeviceProvider missing');
 const getSnapshot=()=>select(store.getSnapshot());
 return useSyncExternalStore(store.subscribe,getSnapshot,getSnapshot);
}
