import React,{useEffect,useState} from 'react';
import {AppState,StyleSheet,Text,View} from 'react-native';
import {useAuth} from '../contexts/AppContext';
import {useTheme,Txt,Card} from './ui';

const clockTime=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:true});
const clockDate=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',weekday:'long',month:'long',day:'numeric'});
const clockHands=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const part=(parts:Intl.DateTimeFormatPart[],type:string)=>parts.find(item=>item.type===type)?.value??'00';
const dialSize=220,dialCenter=dialSize/2;

function Hand({angle,length,width,color}:{angle:number;length:number;width:number;color:string}){
 return <View style={[local.handPivot,{left:dialCenter,top:dialCenter,transform:[{rotate:`${angle}deg`}]}]}>
  <View style={{position:'absolute',left:0,top:-width/2,width:length,height:width,borderRadius:width/2,backgroundColor:color}}/>
 </View>;
}

export function Clock(){
 const t=useTheme();
 const {clockMode:mode}=useAuth();
 const [now,setNow]=useState(Date.now);

 useEffect(()=>{
  let timer:ReturnType<typeof setInterval>|null=null;
  const syncClock=(state:string)=>{
   if(timer!==null){clearInterval(timer);timer=null;}
   setNow(Date.now());
   if(state==='active')timer=setInterval(()=>setNow(Date.now()),1000);
  };
  syncClock(AppState.currentState??'active');
  const subscription=AppState.addEventListener('change',syncClock);
  return()=>{if(timer!==null)clearInterval(timer);subscription.remove();};
 },[]);

 const date=new Date(now);
 const timeParts=clockTime.formatToParts(date);
 const handParts=clockHands.formatToParts(date);
 const hours=Number(part(handParts,'hour'))%12;
 const minutes=Number(part(handParts,'minute'));
 const seconds=Number(part(handParts,'second'));
 const hourAngle=(hours+minutes/60)*30-90;
 const minuteAngle=(minutes+seconds/60)*6-90;
 const secondAngle=seconds*6-90;
 const dateLabel=clockDate.format(date);

 return <Card>
  <View style={local.content}>
   <View style={{alignItems:'center',gap:4}}><Txt muted>PHILIPPINE TIME · PHT</Txt><Txt>{dateLabel}</Txt></View>
   {mode==='digital'?<View style={local.digital} accessibilityLabel={`Current time ${clockTime.format(date)} Philippine time`}>
    <View style={local.digitalTime}>
     <Text style={{color:t.text,fontSize:58,fontWeight:'700',letterSpacing:-2,lineHeight:68}}>{part(timeParts,'hour')}:{part(timeParts,'minute')}</Text>
     <Text style={{color:t.accent,fontSize:18,fontWeight:'700'}}>{part(timeParts,'dayPeriod').toUpperCase()}</Text>
    </View>
    <Text style={{color:t.muted,fontSize:13,letterSpacing:2}}>{part(timeParts,'second')} SECONDS</Text>
   </View>:<View style={local.analog} accessibilityLabel={`Analog clock showing ${clockTime.format(date)} Philippine time`}>
    <View style={[local.dial,{backgroundColor:t.soft,borderColor:t.line,shadowColor:t.accent}]}>
     {Array.from({length:12},(_,index)=>{
      const angle=(index*30-90)*Math.PI/180,radius=dialCenter-28;
      return <Text key={index} style={[local.number,{left:dialCenter+Math.cos(angle)*radius-11,top:dialCenter+Math.sin(angle)*radius-12,color:t.text}]}>{index===0?12:index}</Text>;
     })}
     <Hand angle={hourAngle} length={54} width={5} color={t.text}/>
     <Hand angle={minuteAngle} length={76} width={3} color={t.accent}/>
     <Hand angle={secondAngle} length={82} width={1} color={t.bad}/>
     <View style={[local.pin,{backgroundColor:t.accent}]}/>
    </View>
   </View>}
  </View>
 </Card>;
}

const local=StyleSheet.create({
 content:{gap:14},
 digital:{minHeight:142,alignItems:'center',justifyContent:'center',gap:4},
 digitalTime:{flexDirection:'row',alignItems:'baseline',gap:8},
 analog:{alignItems:'center',justifyContent:'center',paddingVertical:4},
 dial:{width:dialSize,height:dialSize,borderRadius:dialCenter,borderWidth:1,alignItems:'center',justifyContent:'center',shadowOpacity:0.25,shadowRadius:22,elevation:8},
 number:{position:'absolute',width:22,height:24,textAlign:'center',fontSize:13,fontWeight:'600'},
 handPivot:{position:'absolute',width:0,height:0},
 pin:{position:'absolute',width:9,height:9,borderRadius:5},
});
