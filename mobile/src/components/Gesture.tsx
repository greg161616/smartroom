import React, {useState} from 'react';
import {Switch, View} from 'react-native';
import Slider from '@react-native-community/slider';
import * as api from '../lib/api';
import type {Settings} from '../lib/types';
import type {Mutate} from '../contexts/DeviceContext';
import {useDevice} from '../contexts/DeviceContext';
import {Txt, Card, styles, useTheme} from './ui';

export const Gesture = React.memo(function Gesture({
  settings,
  busy,
  mutate,
}: {
  settings: Settings;
  busy: boolean;
  mutate: Mutate;
}) {
  const t = useTheme();
  const appliedRevision = useDevice(s => s.data?.device.sensor_settings_revision ?? 0);
  const [distance, setDistance] = useState<number | null>(null);
  const [temperature, setTemperature] = useState<number | null>(null);

  const save = (patch: api.SensorSettingsPatch) => {
    void mutate(() => api.saveSettings(settings.device_id, patch), ['settings']);
  };
  const pending = settings.settings_revision !== appliedRevision;

  return (
    <Card>
      <View style={styles.row}>
        <View style={{flex: 1, gap: 4}}>
          <Txt>Sensor settings</Txt>
          <Txt muted>{pending ? 'Waiting for the controller to apply these settings' : 'Applied by the controller'}</Txt>
        </View>
        {pending ? <Txt color={t.warn}>Pending</Txt> : null}
      </View>

      <Txt>Sound sensor</Txt>
      <View style={styles.row}>
        <View style={{flex: 1}}><Txt muted>Double-clap light control</Txt></View>
        <Switch disabled={busy} value={settings.clap_enabled} onValueChange={clap_enabled => save({clap_enabled})}
          trackColor={{false: t.soft, true: t.accent}} thumbColor="#FFFFFF"/>
      </View>
      <View style={styles.row}>
        <View style={{flex: 1}}><Txt muted>Loud sound notifications</Txt></View>
        <Switch disabled={busy} value={settings.loud_enabled} onValueChange={loud_enabled => save({loud_enabled})}
          trackColor={{false: t.soft, true: t.accent}} thumbColor="#FFFFFF"/>
      </View>

      <Txt>Gesture sensor</Txt>
      <View style={styles.row}>
        <View style={{flex: 1}}><Txt muted>Gesture controls power supply</Txt></View>
        <Switch disabled={busy} value={settings.gesture_enabled} onValueChange={gesture_enabled => save({gesture_enabled})}
          trackColor={{false: t.soft, true: t.accent}} thumbColor="#FFFFFF"/>
      </View>
      <View style={styles.row}>
        <Txt muted>Detection distance</Txt>
        <Txt>{distance ?? settings.sensor_distance_cm} cm</Txt>
      </View>
      <Slider
        value={settings.sensor_distance_cm}
        minimumValue={5}
        maximumValue={40}
        step={1}
        disabled={busy || !settings.gesture_enabled}
        minimumTrackTintColor={t.accent}
        maximumTrackTintColor={t.soft}
        onValueChange={setDistance}
        onSlidingComplete={value => {setDistance(null); save({sensor_distance_cm: value});}}
      />

      <Txt>Temperature sensor</Txt>
      <View style={styles.row}>
        <View style={{flex: 1}}><Txt muted>High-temperature notifications</Txt></View>
        <Switch disabled={busy} value={settings.temp_alerts_enabled}
          onValueChange={temp_alerts_enabled => save({temp_alerts_enabled})}
          trackColor={{false: t.soft, true: t.accent}} thumbColor="#FFFFFF"/>
      </View>
      <View style={styles.row}>
        <Txt muted>Warning threshold</Txt>
        <Txt>{temperature ?? settings.high_temp_c} °C</Txt>
      </View>
      <Slider
        value={settings.high_temp_c}
        minimumValue={20}
        maximumValue={50}
        step={1}
        disabled={busy || !settings.temp_alerts_enabled}
        minimumTrackTintColor={t.accent}
        maximumTrackTintColor={t.soft}
        onValueChange={setTemperature}
        onSlidingComplete={value => {setTemperature(null); save({high_temp_c: value});}}
      />
    </Card>
  );
});
