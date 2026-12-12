import React from 'react';
import {View,ScrollView,StyleSheet,RefreshControl} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useDevice} from '../contexts/DeviceContext';
import {useAuth} from '../contexts/AppContext';
import {useTheme,Txt,Card,Skeleton,cardShadowStyle,cardSurfaceStyle,styles} from './ui';

const local=StyleSheet.create({
 skeleton:{gap:10,width:'100%',maxWidth:564,alignSelf:'center'},
 skeletonGrid:{flexDirection:'row',gap:10},
 skeletonTile:{flex:1,minHeight:118,borderRadius:18,borderWidth:1,padding:14,justifyContent:'space-between'},
 startup:{flex:1,justifyContent:'center',alignItems:'center',padding:24},
 startupCard:{width:'100%',maxWidth:360,padding:24,borderRadius:24,borderWidth:1},
});

function LoadingSkeleton(){
 const t=useTheme();
 return <View style={local.skeleton} accessibilityLabel="Loading room">
  <Card><View style={styles.row}><Skeleton width={42} height={42} radius={21}/><View style={{flex:1,gap:8}}><Skeleton width="54%" height={15}/><Skeleton width="36%" height={12}/></View><Skeleton width={64} height={24} radius={12}/></View></Card>
  <View style={local.skeletonGrid}>{[0,1].map(key=><View key={key} style={[local.skeletonTile,cardSurfaceStyle(t),cardShadowStyle(t)]}><Skeleton width={28} height={28} radius={14}/><View style={{gap:8}}><Skeleton width="72%" height={15}/><Skeleton width="48%" height={12}/></View></View>)}</View>
  <Card><View style={{gap:10}}><Skeleton width="42%" height={12}/><Skeleton width="78%" height={16}/><Skeleton width="54%" height={12}/></View></Card>
  <Card><View style={{gap:10}}><Skeleton width="58%" height={12}/><Skeleton width="86%" height={16}/><Skeleton width="40%" height={12}/></View></Card>
 </View>;
}

export function StartupSkeleton(){
 const t=useTheme();
 return <View style={[local.startup,{backgroundColor:t.bg}]}><View style={[local.startupCard,cardSurfaceStyle(t),cardShadowStyle(t)]}>
  <View style={{alignItems:'center',gap:12}}><Skeleton width={72} height={72} radius={24}/><Skeleton width={144} height={22}/><Skeleton width={190} height={14}/></View>
  <View style={{gap:12,marginTop:16}}><Skeleton height={46} radius={12}/><Skeleton height={46} radius={12}/></View>
 </View></View>;
}

export function Screen({title,header,loadingSkeleton,hideUnavailable=false,children}:{title:string;header?:React.ReactNode;loadingSkeleton?:React.ReactNode;hideUnavailable?:boolean;children:React.ReactNode}){
 const t=useTheme();
 const {background}=useAuth();
 const hasData=useDevice(s=>s.data!==null);
 const error=useDevice(s=>s.error);
 const loading=useDevice(s=>s.loading);
 const busy=useDevice(s=>s.busy);
 const load=useDevice(s=>s.load);
 const connection=useDevice(s=>s.connection);
 return <SafeAreaView edges={['top','left','right']} style={{flex:1,backgroundColor:background?.kind==='image'?'transparent':t.bg}}>
  {header??<View style={[styles.header,{borderColor:t.line}]}>
   <View style={{flex:1,gap:4}}><Txt muted>SMARTROOM · {connection==='live'?'LIVE':connection==='paused'?'PAUSED':'SYNCING'}</Txt><Txt big>{title}</Txt></View>
  </View>}
  <ScrollView contentContainerStyle={[styles.content, {paddingBottom: 108}]} keyboardShouldPersistTaps="handled" alwaysBounceVertical
   refreshControl={<RefreshControl refreshing={loading} onRefresh={()=>void load()} enabled={!busy} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.card}/>}>
   {error?<Card><Txt color={t.bad}>{error}</Txt><Txt muted>Last reported data may be outdated. Reconnecting automatically; pull down to retry.</Txt></Card>:null}
   {hasData&&connection!=='live'&&!error?<Txt muted>Restoring live connection and checking missed changes…</Txt>:null}
   {!hasData&&!error?(loading?(loadingSkeleton??<LoadingSkeleton/>):hideUnavailable?null:<Txt muted>Room unavailable. Pull down to refresh.</Txt>):null}
   {children}
  </ScrollView>
 </SafeAreaView>;
}
