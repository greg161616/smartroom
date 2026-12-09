import React,{createContext,useContext,useEffect} from 'react';
import {Text,TextInput,Pressable,StyleSheet,View} from 'react-native';
import type {DimensionValue,PressableProps,StyleProp,ViewStyle} from 'react-native';
import Animated,{cancelAnimation,ReduceMotion,useAnimatedStyle,useReducedMotion,useSharedValue,withRepeat,withTiming} from 'react-native-reanimated';
import {dark,Theme} from '../lib/theme';
export const ThemeContext=createContext<Theme>(dark);export const useTheme=()=>useContext(ThemeContext);
export const err=(e:unknown)=>e instanceof Error?e.message:String(e);
export const dateText=(s:string)=>new Date(s).toLocaleString();
export function Txt({children,muted=false,big=false,color}:{children:React.ReactNode;muted?:boolean;big?:boolean;color?:string}){const t=useTheme();return <Text style={{color:color??(muted?t.muted:t.text),fontSize:big?24:muted?13:15,fontWeight:big?'700':'400'}}>{children}</Text>}

function parseHex(color: string) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export function withAlpha(color: string, alpha: number) {
  const c = parseHex(color);
  return c ? `rgba(${c.r},${c.g},${c.b},${alpha})` : color;
}
export function contrastOn(bg: string) {
  const c = parseHex(bg);
  if (!c) return '#FFFFFF';
  const lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
  return lum > 0.55 ? '#111111' : '#FFFFFF';
}

export const CARD_ALPHA = 0.78;

export function cardSurfaceStyle(t:Theme,radius=18):ViewStyle{return {backgroundColor:withAlpha(t.card,CARD_ALPHA),borderColor:t.line,borderWidth:1,borderRadius:radius};}
export function cardShadowStyle(t:Theme):ViewStyle{return {shadowColor:'transparent',shadowOpacity:0,shadowRadius:0,elevation:0};}
export function Card({children}:{children:React.ReactNode}){const t=useTheme();return <View style={[styles.cardShadow,cardShadowStyle(t)]}><View style={[styles.card,cardSurfaceStyle(t)]}>{children}</View></View>}
export function Skeleton({width='100%',height=14,radius=8}:{width?:DimensionValue;height?:number;radius?:number}){
  const t=useTheme();
  const reduceMotion=useReducedMotion();
  const opacity=useSharedValue(0.45);
  useEffect(()=>{
    if(!reduceMotion)opacity.set(withRepeat(withTiming(0.8,{duration:850,reduceMotion:ReduceMotion.System}),-1,true));
    return()=>cancelAnimation(opacity);
  },[opacity,reduceMotion]);
  const pulse=useAnimatedStyle(()=>({opacity:reduceMotion?0.6:opacity.get()}));
  return <Animated.View style={[{width,height,borderRadius:radius,backgroundColor:t.soft},pulse]}/>;
}
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function MotionButton({style, disabled, ...props}: Pick<PressableProps, 'children' | 'accessibilityLabel' | 'onPress' | 'disabled'> & {style: StyleProp<ViewStyle>}) {
  const scale = useSharedValue(1);
  const reduceMotion = useReducedMotion();
  const motion = useAnimatedStyle(() => ({transform: [{scale: disabled ? 1 : scale.get()}]}));

  return (
    <AnimatedPressable
      {...props}
      accessibilityRole="button"
      accessibilityState={{disabled: !!disabled}}
      disabled={disabled}
      onPressIn={() => {
        if (!reduceMotion) scale.set(withTiming(0.96, {duration: 85}));
      }}
      onPressOut={() => scale.set(withTiming(1, {duration: 150}))}
      style={[style, motion]}
    />
  );
}

export function Button({label,onPress,disabled=false,secondary=false}:{label:string;onPress:()=>void;disabled?:boolean;secondary?:boolean}) {
  const t = useTheme();
  return (
    <MotionButton disabled={disabled} onPress={onPress} style={[styles.button,{backgroundColor:secondary?t.soft:t.primary,borderWidth:secondary?1:0,borderColor:t.line,opacity:disabled?0.45:1}]}>
      <Text style={{color:secondary?t.text:contrastOn(t.primary),fontWeight:'600',textAlign:'center'}}>{label}</Text>
    </MotionButton>
  );
}

export function Field({value,onChangeText,placeholder,secure=false,numeric=false,maxLength,editable=true}:{value:string;onChangeText:(s:string)=>void;placeholder:string;secure?:boolean;numeric?:boolean;maxLength?:number;editable?:boolean}){const t=useTheme();return <TextInput accessibilityLabel={placeholder} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={t.muted} selectionColor={t.accent} secureTextEntry={secure} autoCapitalize="none" autoCorrect={false} maxLength={maxLength} editable={editable} keyboardType={numeric?'number-pad':placeholder==='Email'?'email-address':'default'} style={[styles.field,{color:t.text,backgroundColor:t.soft,borderColor:t.line,opacity:editable?1:0.6}]}/>}
export const styles=StyleSheet.create({content:{padding:18,gap:14,paddingBottom:28},header:{paddingHorizontal:18,paddingVertical:12,borderBottomWidth:1,flexDirection:'row',alignItems:'center',gap:10},cardShadow:{borderRadius:18,shadowOpacity:0.18,shadowRadius:14,elevation:5},card:{padding:14,gap:12,overflow:'hidden'},row:{flexDirection:'row',alignItems:'center',gap:10},button:{paddingVertical:12,paddingHorizontal:9,borderRadius:11,minHeight:44,justifyContent:'center'},field:{borderRadius:11,borderWidth:1,padding:13,fontSize:15,minHeight:48},nav:{flexDirection:'row',borderTopWidth:1}});
