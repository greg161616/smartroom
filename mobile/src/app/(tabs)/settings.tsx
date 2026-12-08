import React, {useState} from 'react';
import {Alert, Switch, Text, View} from 'react-native';
import {useDevice} from '../../contexts/DeviceContext';
import {useAuth} from '../../contexts/AppContext';
import {useTheme, Txt, Card, Button, Field, styles} from '../../components/ui';
import {Screen} from '../../components/Screen';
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

export default function Settings() {
  const t = useTheme();
  const room = useDevice(s => s.data?.room);
  const relays = useDevice(s => s.data?.relays);
  const settings = useDevice(s => s.data?.settings);
  const deviceId = useDevice(s => s.data?.device.id);
  const unavailable = useDevice(s => s.busy || !s.cloudReady);
  const loading = useDevice(s => s.loading);
  const mutate = useDevice(s => s.mutate);
  const {session, isDark, theme} = useAuth();

  return (
    <Screen title="Settings">
      {room && relays && settings ? (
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
      <Card>
        <View style={styles.row}>
          <View style={{flex: 1}}>
            <Txt>Dark appearance</Txt>
            <Txt muted>Saved on this phone</Txt>
          </View>
          <Switch value={isDark} onValueChange={theme}/>
        </View>
      </Card>
      <Card>
        <Txt>Account</Txt>
        <Txt muted>{session?.user.email ?? ''}</Txt>
        <Txt muted>Controller ID (for future firmware setup)</Txt>
        <Text selectable style={{color: t.muted}}>{deviceId ?? 'Unavailable'}</Text>
        <Button label="Sign out" secondary onPress={() => void supabase.auth.signOut().then(({error}) => {
          if (error) Alert.alert('Sign out', error.message);
        })}/>
      </Card>
    </Screen>
  );
}
