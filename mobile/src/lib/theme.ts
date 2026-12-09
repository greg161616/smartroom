export type Theme={scheme:'dark'|'light';bg:string;card:string;soft:string;text:string;muted:string;accent:string;primary:string;line:string;activeSurface:string;good:string;warn:string;bad:string};
export type BackgroundPreset='lavender'|'ocean'|'sage'|'rose'|'sand';
export type AppBackground=
 | {kind:'default';themePreset?:BackgroundPreset}
 | {kind:'preset';preset:BackgroundPreset;themePreset?:BackgroundPreset}
 | {kind:'hue';hue:number;themePreset?:BackgroundPreset}
 | {kind:'image';uri:string;themePreset?:BackgroundPreset}
 | null;
export const backgroundPresets=[
 {id:'lavender',name:'Lavender',light:'#F3ECFF',dark:'#21172F'},
 {id:'ocean',name:'Ocean',light:'#E8F4FF',dark:'#142638'},
 {id:'sage',name:'Sage',light:'#EAF6EC',dark:'#17291E'},
 {id:'rose',name:'Rose',light:'#FFF0F2',dark:'#321B23'},
 {id:'sand',name:'Sand',light:'#FFF5E5',dark:'#302719'},
] as const;
type CardPalette=Pick<Theme,'card'|'soft'|'accent'|'primary'|'line'|'activeSurface'>;
const presetPalettes:Record<BackgroundPreset,{light:CardPalette;dark:CardPalette}>={
 lavender:{
  light:{card:'rgba(255,255,255,0.58)',soft:'#E9DDFC',accent:'#7E22CE',primary:'#7E22CE',line:'rgba(126,34,206,0.22)',activeSurface:'rgba(126,34,206,0.12)'},
  dark:{card:'rgba(57,43,73,0.58)',soft:'#31213F',accent:'#D8B4FE',primary:'#7E22CE',line:'rgba(216,180,254,0.28)',activeSurface:'rgba(192,132,252,0.2)'},
 },
 ocean:{
  light:{card:'rgba(255,255,255,0.58)',soft:'#D8ECFA',accent:'#0369A1',primary:'#0369A1',line:'rgba(3,105,161,0.22)',activeSurface:'rgba(3,105,161,0.12)'},
  dark:{card:'rgba(36,62,80,0.58)',soft:'#20394C',accent:'#7DD3FC',primary:'#0369A1',line:'rgba(125,211,252,0.26)',activeSurface:'rgba(56,189,248,0.2)'},
 },
 sage:{
  light:{card:'rgba(255,255,255,0.58)',soft:'#DDEFE1',accent:'#15803D',primary:'#15803D',line:'rgba(21,128,61,0.22)',activeSurface:'rgba(21,128,61,0.12)'},
  dark:{card:'rgba(42,66,50,0.58)',soft:'#243B2B',accent:'#86EFAC',primary:'#15803D',line:'rgba(134,239,172,0.25)',activeSurface:'rgba(74,222,128,0.18)'},
 },
 rose:{
  light:{card:'rgba(255,255,255,0.58)',soft:'#FCE1E6',accent:'#BE123C',primary:'#BE123C',line:'rgba(190,18,60,0.22)',activeSurface:'rgba(190,18,60,0.12)'},
  dark:{card:'rgba(75,45,55,0.58)',soft:'#482933',accent:'#FDA4AF',primary:'#BE123C',line:'rgba(253,164,175,0.25)',activeSurface:'rgba(251,113,133,0.18)'},
 },
 sand:{
  light:{card:'rgba(255,255,255,0.58)',soft:'#F9EACC',accent:'#A16207',primary:'#A16207',line:'rgba(161,98,7,0.22)',activeSurface:'rgba(161,98,7,0.12)'},
  dark:{card:'rgba(73,58,36,0.58)',soft:'#453820',accent:'#FCD34D',primary:'#A16207',line:'rgba(252,211,77,0.25)',activeSurface:'rgba(245,158,11,0.18)'},
 },
};
export function hueToHex(hue:number,isDark:boolean):string{
 const h=((hue%360)+360)%360;
 const s=isDark?0.38:0.65;
 const l=isDark?0.14:0.93;
 const c=(1-Math.abs(2*l-1))*s;
 const x=c*(1-Math.abs(((h/60)%2)-1));
 const m=l-c/2;
 const [r1,g1,b1]=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];
 const hex=(v:number)=>Math.round((v+m)*255).toString(16).padStart(2,'0');
 return `#${hex(r1)}${hex(g1)}${hex(b1)}`;
}
export function backgroundColor(background:AppBackground,isDark:boolean):string|null{
 if(background?.kind==='preset'){
  const preset=backgroundPresets.find(item=>item.id===background.preset);
  return preset?(isDark?preset.dark:preset.light):null;
 }
 if(background?.kind==='hue')return hueToHex(background.hue,isDark);
 return null;
}
export const dark:Theme={scheme:'dark',bg:'#000000',card:'rgba(28,28,30,0.68)',soft:'#1C1C1E',text:'#FFFFFF',muted:'#A1A1AA',accent:'#FFFFFF',primary:'#FFFFFF',line:'rgba(255,255,255,0.18)',activeSurface:'rgba(255,255,255,0.14)',good:'#86EFAC',warn:'#FDE68A',bad:'#FDA4AF'};
export const light:Theme={scheme:'light',bg:'#FFFFFF',card:'rgba(244,244,245,0.72)',soft:'#E4E4E7',text:'#09090B',muted:'#52525B',accent:'#111111',primary:'#111111',line:'rgba(0,0,0,0.14)',activeSurface:'rgba(0,0,0,0.08)',good:'#15803D',warn:'#A16207',bad:'#BE123C'};
export function resolveTheme(isDark:boolean,background:AppBackground):Theme{
 const base=isDark?dark:light;
 const cardPreset=background?.themePreset;
 const cardColors=cardPreset?presetPalettes[cardPreset][isDark?'dark':'light']:undefined;
 const bg=backgroundColor(background,isDark)??base.bg;
 return {...base,...cardColors,bg};
}
