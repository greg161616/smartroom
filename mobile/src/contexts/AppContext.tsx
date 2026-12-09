import React,{useEffect,useState,useRef,useCallback,useMemo,createContext,useContext} from 'react';
import {View,Text,TextInput,Pressable,ScrollView,Switch,Alert,AppState,StatusBar,StyleSheet,RefreshControl,ActivityIndicator,KeyboardAvoidingView,Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {Session} from '@supabase/supabase-js';
import {supabase} from '../lib/supabase';
import {resolveTheme,type AppBackground,backgroundPresets} from '../lib/theme';
import {ThemeContext,err} from '../components/ui';
export type ClockMode='digital'|'analog';
type AuthState={session:Session|null;ready:boolean;isDark:boolean;theme:(v:boolean)=>void;background:AppBackground;setBackground:(value:AppBackground)=>void;clockMode:ClockMode;clockModeReady:boolean;setClockMode:(value:ClockMode)=>void};
const AuthContext=createContext<AuthState>({session:null,ready:false,isDark:true,theme:()=>{},background:null,setBackground:()=>{},clockMode:'digital',clockModeReady:false,setClockMode:()=>{}});
export const useAuth=()=>useContext(AuthContext);
function parseBackground(value:string):AppBackground {
 const parsed:unknown=JSON.parse(value);
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Invalid saved background preference');
 const preference=parsed as Record<string,unknown>;
 const themePreset=backgroundPresets.find(item=>item.id===preference.themePreset)?.id;
 if(preference.kind==='default'){
  return {kind:'default',...(themePreset?{themePreset}:{})};
 }
 if(preference.kind==='preset'&&typeof preference.preset==='string'){
  const preset=backgroundPresets.find(item=>item.id===preference.preset);
  if(preset)return {kind:'preset',preset:preset.id,...(themePreset?{themePreset}:{themePreset:preset.id})};
 }
 if(preference.kind==='hue'&&typeof preference.hue==='number'&&Number.isFinite(preference.hue)){
  return {kind:'hue',hue:((preference.hue%360)+360)%360,...(themePreset?{themePreset}:{})};
 }
 if(preference.kind==='image'&&typeof preference.uri==='string'&&preference.uri.length>0&&preference.uri.length<=4096){
  return {kind:'image',uri:preference.uri,...(themePreset?{themePreset}:{})};
 }
 throw Error('Invalid saved background preference');
}
export function AppProvider({children}:{children:React.ReactNode}){const [session,setSession]=useState<Session|null>(null),[ready,setReady]=useState(false),[isDark,setDark]=useState(true),[background,setBackgroundState]=useState<AppBackground>(null),[clockMode,setClockModeState]=useState<ClockMode>('digital'),[clockModeReady,setClockModeReady]=useState(false);const t=useMemo(()=>resolveTheme(isDark,background),[isDark,background]);
 useEffect(()=>{let live=true;AsyncStorage.getItem('smartroom-theme').then(v=>{if(live&&v)setDark(v==='dark')}).catch(()=>{});AsyncStorage.getItem('smartroom-background').then(v=>{if(live&&v)setBackgroundState(parseBackground(v))}).catch(e=>{if(live)Alert.alert('Background preference',err(e))});AsyncStorage.getItem('smartroom-clock-display').then(v=>{if(live&&(v==='digital'||v==='analog'))setClockModeState(v)}).catch(e=>{if(live)Alert.alert('Clock preference',err(e))}).finally(()=>{if(live)setClockModeReady(true)});supabase.auth.getSession().then(({data,error})=>{if(live){setSession(data.session);setReady(true);if(error)Alert.alert('Session',error.message)}}).catch(e=>{if(live){setReady(true);Alert.alert('Session',err(e))}});const {data:{subscription}}=supabase.auth.onAuthStateChange((_e,s)=>{setSession(s);setReady(true)});const sync=(s:string)=>s==='active'?supabase.auth.startAutoRefresh():supabase.auth.stopAutoRefresh();sync(AppState.currentState??'unknown');const a=AppState.addEventListener('change',sync);return()=>{live=false;subscription.unsubscribe();a.remove();supabase.auth.stopAutoRefresh()}},[]);
 function theme(v:boolean){setDark(v);AsyncStorage.setItem('smartroom-theme',v?'dark':'light').catch(()=>{})}
 function setBackground(value:AppBackground){setBackgroundState(value);const write=value?AsyncStorage.setItem('smartroom-background',JSON.stringify(value)):AsyncStorage.removeItem('smartroom-background');write.catch(e=>Alert.alert('Background preference',err(e)))}
 function setClockMode(value:ClockMode){if(!clockModeReady)return;AsyncStorage.setItem('smartroom-clock-display',value).then(()=>setClockModeState(value)).catch(e=>Alert.alert('Clock preference',err(e)))}
return <AuthContext.Provider value={{session,ready,isDark,theme,background,setBackground,clockMode,clockModeReady,setClockMode}}><ThemeContext.Provider value={t}>{children}</ThemeContext.Provider></AuthContext.Provider>;
}
