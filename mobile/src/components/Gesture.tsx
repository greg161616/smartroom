import React, {useEffect, useState} from 'react';
import {Alert, Switch, View} from 'react-native';
import Slider from '@react-native-community/slider';
import * as api from '../lib/api';
import type {Settings} from '../lib/types';
import type {Mutate} from '../contexts/DeviceContext';
import {useDevice} from '../contexts/DeviceContext';
import {Txt, Card, Button, styles, useTheme} from './ui';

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
  const [distance, setDistance] = useState(settings.sensor_distance_cm);
  const [temperature, setTemperature] = useState(settings.high_temp_c);

  useEffect(() => setDistance(settings.sensor_distance_cm), [settings.sensor_distance_cm]);
  useEffect(() => setTemperature(settings.high_temp_c), [settings.high_temp_c]);

  const save = (patch: Partial<Omit<Settings, 'device_id'>>) => {
    void mutate(() => api.saveSettings(settings.device_id, patch), ['settings']);
  };
  const pending = settings.settings_revision > appliedRevision;

  return (
    <Card>
      <View style={styles.row}>
        <View style={{flex: 1, gap: 4}}>
          <Txt>Sensor settings</Txt>
          <Txt muted>{pending ? 'Pending · controller is using its previous saved settings' : 'Applied by the controller'}</Txt>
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
        <Txt>{distance} cm</Txt>
      </View>
      <Slider
        value={distance}
        minimumValue={5}
        maximumValue={40}
        step={1}
        disabled={busy || !settings.gesture_enabled}
        minimumTrackTintColor={t.accent}
        maximumTrackTintColor={t.soft}
        onValueChange={setDistance}
        onSlidingComplete={value => save({sensor_distance_cm: value})}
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
        <Txt>{temperature} °C</Txt>
      </View>
      <Slider
        value={temperature}
        minimumValue={20}
        maximumValue={50}
        step={1}
        disabled={busy || !settings.temp_alerts_enabled}
        minimumTrackTintColor={t.accent}
        maximumTrackTintColor={t.soft}
        onValueChange={setTemperature}
        onSlidingComplete={value => save({high_temp_c: value})}
      />
      <Button
        label="Save sensor settings"
        disabled={busy}
        onPress={() => {
          if (!Number.isInteger(distance) || distance < 5 || distance > 40
            || !Number.isInteger(temperature) || temperature < 20 || temperature > 50) {
            Alert.alert('Invalid sensor settings', 'Use the displayed sensor ranges.');
            return;
          }
          save({sensor_distance_cm: distance, high_temp_c: temperature});
        }}
      />
    </Card>
  );
});
