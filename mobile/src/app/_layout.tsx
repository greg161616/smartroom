import React from 'react';
import {Image,StyleSheet,View} from 'react-native';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {Stack} from 'expo-router';
import {StatusBar} from 'expo-status-bar';
import {AppProvider,useAuth} from '../contexts/AppContext';
import {WorkspaceProvider} from '../contexts/WorkspaceContext';
import {AppUpdateProvider} from '../components/AppUpdateProvider';
import {HouseholdInviteHandler} from '../components/HouseholdInviteHandler';
import MomentsWidgetSync from '../components/MomentsWidgetSync';
import {NetworkStatusBanner,NetworkStatusProvider} from '../components/NetworkStatusBanner';
import {OfflineCreateSync} from '../components/OfflineCreateSync';
import {WorkoutNotificationService} from '../components/WorkoutNotificationService';
import {useTheme} from '../components/ui';
function Root(){
 const {isDark,background}=useAuth();
 const t=useTheme();
 const stack=<Stack screenOptions={{headerShown:false,contentStyle:{backgroundColor:background?.kind==='image'?'transparent':t.bg}}}/>;
 return <NetworkStatusProvider>
  <StatusBar style={isDark?'light':'dark'}/>
  <NetworkStatusBanner/>
  <OfflineCreateSync/>
  <WorkoutNotificationService/>
  <HouseholdInviteHandler/>
  <MomentsWidgetSync/>
  {background?.kind==='image'
   ?<View style={{flex:1}}>
    <Image source={{uri:background.uri}} resizeMode="cover" style={StyleSheet.absoluteFill}/>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill,{backgroundColor:isDark?'rgba(0,0,0,0.32)':'rgba(255,255,255,0.28)'}]}/>
    {stack}
   </View>
   :stack}
 </NetworkStatusProvider>;
}
export default function Layout(){return <GestureHandlerRootView style={{flex:1}}><AppProvider><WorkspaceProvider><AppUpdateProvider><Root/></AppUpdateProvider></WorkspaceProvider></AppProvider></GestureHandlerRootView>}
