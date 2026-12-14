import React, {useEffect, useState} from 'react';
import {Alert, Linking, Modal, Platform, Pressable, StyleSheet, Switch, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useDevice} from '../../contexts/DeviceContext';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import {File,Paths} from 'expo-file-system';
import Slider from '@react-native-community/slider';
import {backgroundPresets, hueToHex, type BackgroundPreset} from '../../lib/theme';
import {useTheme, Txt, Card, Button, Field, styles, err} from '../../components/ui';
import {Screen} from '../../components/Screen';
import {HouseholdAccess} from '../../components/HouseholdAccess';
import {useAppUpdates} from '../../components/AppUpdateProvider';
import {supabase} from '../../lib/supabase';
import {saveRoomNames, type Snapshot} from '../../lib/api';
import {Gesture} from '../../components/Gesture';

function NameEditor({data, disabled, onSave}: {
  data: Pick<Snapshot, 'room' | 'relays'>;
  disabled: boolean;
  onSave: (roomName: string | null, lightNames: Record<string, string>) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const fields = [
    {...data.room, label: 'Room name'},
    ...data.relays.map(relay => ({...relay, label: `Light ${relay.channel} name`})),
  ].map(field => ({...field, value: drafts[field.id] ?? field.name}));
  const [room, ...lights] = fields;
  const roomName = room.value.trim() === room.name ? null : room.value.trim();
  const changedLights = lights.filter(light => light.value.trim() !== light.name);
  const canSave = !disabled && fields.every(field => field.value.trim())
    && (roomName !== null || changedLights.length > 0);

  return (
    <Card>
      <Txt>Room and light names</Txt>
      {fields.map(({id, label, value}) => (
        <View key={id} style={{gap: 8}}>
          <Txt muted>{label}</Txt>
          <Field
            value={value}
            onChangeText={text => setDrafts(current => ({...current, [id]: text}))}
            placeholder={label}
            maxLength={60}
            editable={!disabled}
          />
        </View>
      ))}
      <Button
        label="Save names"
        disabled={!canSave}
        onPress={() => onSave(roomName, Object.fromEntries(changedLights.map(light => [light.id, light.value.trim()])))}
      />
    </Card>
  );
}

type SettingsPage = 'iot' | 'theme' | 'account';

export default function Settings() {
  const t = useTheme();
  const room = useDevice(s => s.data?.room);
  const relays = useDevice(s => s.data?.relays);
  const settings = useDevice(s => s.data?.settings);
  const deviceId = useDevice(s => s.data?.device.id);
  const unavailable = useDevice(s => s.busy || !s.cloudReady);
  const loading = useDevice(s => s.loading);
  const mutate = useDevice(s => s.mutate);
  const {canAccess} = useWorkspace();
  const iotAllowed = canAccess('iot');
  const {session, isDark, theme, background, setBackground, clockMode, clockModeReady, setClockMode} = useAuth();
  const {
    installedVersion,
    installedBuild,
    otaStatus,
    otaError,
    nativeRelease,
    nativeReleaseError,
    checkingNativeRelease,
    checkForNativeRelease,
    nativeDownloadStatus,
    nativeDownloadProgress,
    nativeDownloadError,
    autoDownloadEnabled,
    setAutoDownloadEnabled,
    downloadNativeRelease,
    installNativeRelease,
  } = useAppUpdates();
  const [notifStatus, setNotifStatus] = useState<string>('unknown');
  const [photoStatus, setPhotoStatus] = useState<string>('unknown');
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('account');
  const [menuVisible, setMenuVisible] = useState(false);

  const pageTitle = settingsPage === 'iot'
    ? 'IoT'
    : settingsPage === 'theme' ? 'Theme and color' : 'Account';
  const pageOptions = [
    {key: 'account', title: 'Account', description: 'Access, account details and permissions', icon: 'person-outline'},
    {key: 'iot', title: 'IoT', description: 'Room, light and gesture settings', icon: 'hardware-chip-outline'},
    {key: 'theme', title: 'Theme and color', description: 'Card theme and background', icon: 'color-palette-outline'},
  ] as const;

  const header = (
    <View style={[styles.header, {borderColor: t.line}]}>
      <View style={{flex: 1, gap: 4}}>
        <Txt muted>SMARTROOM · SETTINGS</Txt>
        <Txt big>{pageTitle}</Txt>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open settings menu"
        onPress={() => setMenuVisible(true)}
        style={{width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
          backgroundColor: t.soft, borderWidth: 1, borderColor: t.line}}
      >
        <Ionicons name="menu" size={24} color={t.text} />
      </Pressable>
    </View>
  );

  useEffect(() => {
    void (async () => {
      try {
        if (Platform.OS !== 'web') {
          const n = await Notifications.getPermissionsAsync();
          setNotifStatus(n.status);
        }
      } catch {}
      try {
        const p = await ImagePicker.getMediaLibraryPermissionsAsync();
        setPhotoStatus(p.status);
      } catch {}
    })();
  }, []);

  async function requestNotificationAccess() {
    try {
      if (Platform.OS === 'web') {
        Alert.alert('Push notifications', 'Device push notifications are available on the mobile app.');
        return;
      }
      const result = await Notifications.requestPermissionsAsync();
      setNotifStatus(result.status);
      if (result.status !== 'granted') {
        Alert.alert('Notification access', 'Enable notifications in device settings to receive reminders.', [
          {text: 'Cancel', style: 'cancel'},
          {text: 'Open Settings', onPress: () => void Linking.openSettings()},
        ]);
      }
    } catch (error) {
      Alert.alert('Notification permission', err(error));
    }
  }

  async function requestPhotoAccess() {
    try {
      const result = await ImagePicker.requestMediaLibraryPermissionsAsync();
      setPhotoStatus(result.status);
      if (!result.granted) {
        Alert.alert('Photo access', 'Allow photo library access in device settings to pick photos from your device or Google Photos.', [
          {text: 'Cancel', style: 'cancel'},
          {text: 'Open Settings', onPress: () => void Linking.openSettings()},
        ]);
      }
    } catch (error) {
      Alert.alert('Photo permission', err(error));
    }
  }
  const activeThemePreset = background?.themePreset;
  const activeHue = background?.kind === 'hue' ? background.hue : 210;

  function setCardTheme(preset?: BackgroundPreset) {
    if (!background || background.kind === 'default') {
      setBackground(preset ? {kind: 'default', themePreset: preset} : null);
      return;
    }
    if (background.kind === 'preset') {
      setBackground({kind: 'preset', preset: background.preset, ...(preset ? {themePreset: preset} : {})});
      return;
    }
    if (background.kind === 'hue') {
      setBackground({kind: 'hue', hue: background.hue, ...(preset ? {themePreset: preset} : {})});
      return;
    }
    setBackground({kind: 'image', uri: background.uri, ...(preset ? {themePreset: preset} : {})});
  }

  function clearBackgroundToDefault() {
    setBackground(activeThemePreset ? {kind: 'default', themePreset: activeThemePreset} : null);
  }

  async function chooseBackgroundImage(){
    try{
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      setPhotoStatus(permission.status);
      if (!permission.granted) {
        Alert.alert('Photo access needed', 'Allow SmartRoom to access your photos to choose a background from your gallery or Google Photos.', [
          {text: 'Cancel', style: 'cancel'},
          {text: 'Open Settings', onPress: () => void Linking.openSettings()},
        ]);
        return;
      }
      const result=await ImagePicker.launchImageLibraryAsync({
        mediaTypes:['images'],
        allowsEditing:false,
        quality:0.9,
        legacy: Platform.OS === 'android',
      });
      if(!result.canceled&&result.assets[0]){
        const source=new File(result.assets[0].uri);
        const destination=new File(Paths.document,`smartroom-background-${Date.now()}${source.extension||'.jpg'}`);
        await source.copy(destination);
        setBackground({kind:'image',uri:destination.uri,...(activeThemePreset?{themePreset:activeThemePreset}:{})});
      }
    }catch(error){Alert.alert('Background image',err(error));}
  }

  return (
    <Screen title={pageTitle} header={header}>
      {settingsPage === 'account' ? (
        <>
      <Card>
        <Txt>Application updates</Txt>
        <Txt muted>Installed version {installedVersion} · build {installedBuild}</Txt>
        <Txt muted>
          OTA updates: {otaStatus === 'current'
            ? 'up to date'
            : otaStatus === 'checking'
              ? 'checking'
              : otaStatus === 'downloading'
                ? 'downloading; will apply when safe'
                : otaStatus === 'waiting'
                  ? 'downloaded; waiting for a safe time to restart'
                  : otaStatus === 'disabled'
                    ? 'unavailable in this build'
                    : 'temporarily unavailable; will retry automatically'}
        </Txt>
        <Txt muted>Compatible OTA updates download automatically and apply when it is safe to restart.</Txt>
        {otaError ? <Txt muted color={t.bad}>{otaError}</Txt> : null}
      </Card>
      {nativeRelease ? (
        <Card>
          <View style={{gap: 8}}>
            <Txt>{nativeRelease.is_mandatory ? 'Required Android update' : 'Android update available'}</Txt>
            <Txt muted>
              Version {nativeRelease.version_name} · build {nativeRelease.version_code}
            </Txt>
            <Txt muted>
              Released {new Date(nativeRelease.created_at).toLocaleDateString()} · {(nativeRelease.apk_size / (1024 * 1024)).toFixed(1)} MB
            </Txt>
            {nativeRelease.release_notes ? <Txt muted>{nativeRelease.release_notes}</Txt> : null}
            <View style={styles.row}>
              <Txt>Download automatically</Txt>
              <Switch
                value={autoDownloadEnabled}
                onValueChange={enabled => void setAutoDownloadEnabled(enabled)}
                trackColor={{false: t.line, true: t.accent}}
              />
            </View>
            {nativeDownloadStatus === 'downloading' ? (
              <>
                <Txt muted>Downloading APK… {Math.round(nativeDownloadProgress * 100)}%</Txt>
                <View style={{height: 6, backgroundColor: t.line, borderRadius: 3, overflow: 'hidden'}}>
                  <View style={{height: 6, width: `${Math.min(100, nativeDownloadProgress * 100)}%`, backgroundColor: t.accent}} />
                </View>
              </>
            ) : null}
            {nativeDownloadStatus === 'ready' ? (
              <Button label="Install update" onPress={() => void installNativeRelease()} />
            ) : nativeDownloadStatus === 'error' ? (
              <Button label="Retry download" onPress={() => void downloadNativeRelease()} />
            ) : nativeDownloadStatus === 'idle' ? (
              <Button label="Download update" onPress={() => void downloadNativeRelease()} />
            ) : null}
            {nativeReleaseError ? <Txt muted color={t.bad}>{nativeReleaseError}</Txt> : null}
            {nativeDownloadError ? <Txt muted color={t.bad}>{nativeDownloadError}</Txt> : null}
          </View>
        </Card>
      ) : null}
      {Platform.OS === 'android' && !nativeRelease && nativeReleaseError ? (
        <Card>
          <View style={{gap: 10}}>
            <Txt muted color={t.bad}>{nativeReleaseError}</Txt>
            <Button
              label={checkingNativeRelease ? 'Checking…' : 'Retry check'}
              disabled={checkingNativeRelease}
              secondary
              onPress={() => void checkForNativeRelease()}
            />
          </View>
        </Card>
      ) : null}
        </>
      ) : null}
      {settingsPage === 'iot' && !iotAllowed ? <Card>
        <Txt>IoT access is disabled</Txt>
        <Txt muted>Ask the workspace owner to enable IoT access for your account.</Txt>
      </Card> : null}
      {settingsPage === 'iot' && room && relays && settings ? (
        <>
          <NameEditor
            key={JSON.stringify([room, relays.map(({id, name}) => [id, name])])}
            data={{room, relays}}
            disabled={unavailable || loading}
            onSave={(roomName, lightNames) => {
              const sections: ('room' | 'relays')[] = [];
              if (roomName !== null) sections.push('room');
              if (Object.keys(lightNames).length) sections.push('relays');
              void mutate(() => saveRoomNames(room.id, roomName, lightNames), sections);
            }}
          />
          <Gesture settings={settings} busy={unavailable} mutate={mutate}/>
        </>
      ) : null}
      {settingsPage === 'iot' ? <Card>
        <Txt>Clock display</Txt>
        <Txt muted>Choose how the time appears on the home screen. Saved on this phone.</Txt>
        <View style={styles.row}>
          <View style={{flex: 1}}><Button label="Digital" secondary={clockMode !== 'digital'} disabled={!clockModeReady} onPress={() => setClockMode('digital')}/></View>
          <View style={{flex: 1}}><Button label="Analog" secondary={clockMode !== 'analog'} disabled={!clockModeReady} onPress={() => setClockMode('analog')}/></View>
        </View>
      </Card> : null}
      {settingsPage === 'theme' ? (
        <>
      <Card>
        <View style={styles.row}>
          <View style={{flex: 1}}>
            <Txt>Dark appearance</Txt>
            <Txt muted>Saved on this phone</Txt>
          </View>
          <Switch
            value={isDark}
            onValueChange={theme}
            trackColor={{false: t.soft, true: t.accent === '#FFFFFF' ? '#52525B' : t.accent}}
            thumbColor="#FFFFFF"
            ios_backgroundColor={t.soft}
          />
        </View>
      </Card>
      <Card>
        <Txt>Card theme</Txt>
        <Txt muted>Choose the card and button color theme. Stays active even when you change the background.</Txt>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:10}}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{selected: !activeThemePreset}}
            accessibilityLabel="Default black and white card theme"
            onPress={() => setCardTheme(undefined)}
            style={{alignItems:'center',gap:5,padding:7,borderWidth:1,borderRadius:12,borderColor:!activeThemePreset?t.accent:t.line}}
          >
            <View style={{width:34,height:34,borderRadius:17,backgroundColor:isDark?'#18181B':'#F4F4F5',borderWidth:1,borderColor:t.line}}/>
            <Txt muted>Default</Txt>
          </Pressable>
          {backgroundPresets.map(preset=>{
            const selected=activeThemePreset===preset.id;
            return <Pressable key={preset.id} accessibilityRole="button" accessibilityState={{selected}}
              accessibilityLabel={`${preset.name} card theme`} onPress={()=>setCardTheme(preset.id)}
              style={{alignItems:'center',gap:5,padding:7,borderWidth:1,borderRadius:12,borderColor:selected?t.accent:t.line}}>
              <View style={{width:34,height:34,borderRadius:17,backgroundColor:isDark?preset.dark:preset.light,borderWidth:1,borderColor:t.line}}/>
              <Txt muted>{preset.name}</Txt>
            </Pressable>;
          })}
        </View>
      </Card>
      <Card>
        <Txt>Background</Txt>
        <Txt muted>Pick a color hue or choose a photo. Your card theme color stays the same.</Txt>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:10}}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{selected: !background || background.kind==='default'}}
            accessibilityLabel="Default background"
            onPress={clearBackgroundToDefault}
            style={{alignItems:'center',gap:5,padding:7,borderWidth:1,borderRadius:12,borderColor:(!background||background.kind==='default')?t.accent:t.line}}
          >
            <View style={{width:34,height:34,borderRadius:17,backgroundColor:isDark?'#000000':'#FFFFFF',borderWidth:1,borderColor:t.line}}/>
            <Txt muted>Default</Txt>
          </Pressable>
          {backgroundPresets.map(preset=>{
            const selected=background?.kind==='preset'&&background.preset===preset.id;
            return <Pressable key={preset.id} accessibilityRole="button" accessibilityState={{selected}}
              accessibilityLabel={`${preset.name} background color`}
              onPress={()=>setBackground({kind:'preset',preset:preset.id,...(activeThemePreset?{themePreset:activeThemePreset}:{})})}
              style={{alignItems:'center',gap:5,padding:7,borderWidth:1,borderRadius:12,borderColor:selected?t.accent:t.line}}>
              <View style={{width:34,height:34,borderRadius:17,backgroundColor:isDark?preset.dark:preset.light,borderWidth:1,borderColor:t.line}}/>
              <Txt muted>{preset.name}</Txt>
            </Pressable>;
          })}
        </View>
        <View style={{gap:6}}>
          <View style={styles.row}>
            <Txt muted>Color hue</Txt>
            <View style={{width:20,height:20,borderRadius:10,backgroundColor:hueToHex(activeHue,isDark),borderWidth:1,borderColor:t.line}}/>
          </View>
          <Slider
            minimumValue={0}
            maximumValue={359}
            step={1}
            value={activeHue}
            minimumTrackTintColor={hueToHex(activeHue,isDark)}
            maximumTrackTintColor={t.soft}
            thumbTintColor={t.accent}
            onValueChange={hue=>setBackground({kind:'hue',hue,...(activeThemePreset?{themePreset:activeThemePreset}:{})})}
          />
        </View>
        <View style={styles.row}>
          <View style={{flex:1}}><Button label="Choose photo" secondary onPress={()=>void chooseBackgroundImage()}/></View>
          <View style={{flex:1}}><Button label="Use default" secondary onPress={clearBackgroundToDefault}/></View>
        </View>
        {background?.kind==='image'?<Txt muted>Photo background selected</Txt>:null}
      </Card>
        </>
      ) : null}
      {settingsPage === 'account' ? (
        <>
      <Card>
        <Txt>App permissions</Txt>
        <Txt muted>Allow notifications for reminders and photo library access (including Google Photos on Android).</Txt>
        <View style={styles.row}>
          <View style={{flex:1}}><Button label={notifStatus==='granted'?'Notifications: Allowed':'Allow notifications'} secondary={notifStatus==='granted'} onPress={()=>void requestNotificationAccess()}/></View>
          <View style={{flex:1}}><Button label={photoStatus==='granted'?'Photos: Allowed':'Allow photos'} secondary={photoStatus==='granted'} onPress={()=>void requestPhotoAccess()}/></View>
        </View>
      </Card>
      {session?.user.id ? <HouseholdAccess /> : null}
      <Card>
        <Txt>Account details</Txt>
        <Txt muted>{session?.user.email ?? ''}</Txt>
        <Txt muted>Controller ID (for future firmware setup)</Txt>
        <Text selectable style={{color: t.muted}}>{deviceId ?? 'Unavailable'}</Text>
        <Button label="Sign out" secondary onPress={() => void supabase.auth.signOut().then(({error}) => {
          if (error) Alert.alert('Sign out', error.message);
        })}/>
      </Card>
        </>
      ) : null}
      <Modal
        visible={menuVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuVisible(false)}
      >
        <View style={{flex: 1, flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.5)'}}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close settings menu"
            onPress={() => setMenuVisible(false)}
            style={StyleSheet.absoluteFill}
          />
          <View style={{width: 290, maxWidth: '84%', paddingTop: 48, paddingHorizontal: 16,
            paddingBottom: 24, gap: 12, backgroundColor: t.bg, borderRightWidth: 1, borderColor: t.line,
            zIndex: 1}}>
            <View style={[styles.row, {justifyContent: 'space-between', marginBottom: 8}]}>
              <View style={{gap: 4}}>
                <Txt muted>SMARTROOM</Txt>
                <Txt>Settings</Txt>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close settings menu"
                onPress={() => setMenuVisible(false)}
                style={{width: 40, height: 40, borderRadius: 20, alignItems: 'center',
                  justifyContent: 'center', backgroundColor: t.soft}}
              >
                <Ionicons name="close" size={22} color={t.text} />
              </Pressable>
            </View>
            {pageOptions.map(option => {
              const selected = settingsPage === option.key;
              return (
                <Pressable
                  key={option.key}
                  accessibilityRole="button"
                  accessibilityState={{selected}}
                  onPress={() => {
                    setSettingsPage(option.key);
                    setMenuVisible(false);
                  }}
                  style={{flexDirection: 'row', alignItems: 'center', gap: 12, padding: 13,
                    borderRadius: 14, borderWidth: 1, borderColor: selected ? t.accent : t.line,
                    backgroundColor: selected ? t.activeSurface : t.soft}}
                >
                  <Ionicons name={option.icon} size={22} color={selected ? t.accent : t.muted} />
                  <View style={{flex: 1, gap: 3}}>
                    <Txt>{option.title}</Txt>
                    <Txt muted>{option.description}</Txt>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal>
    </Screen>
  );
}
