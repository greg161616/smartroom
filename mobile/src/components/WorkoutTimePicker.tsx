import React, {useRef} from 'react';
import {ScrollView, Text, View} from 'react-native';
import * as Haptics from 'expo-haptics';
import {useTheme, withAlpha} from './ui';
import {timeFrom12Hour, timeTo12Hour} from '../lib/workoutScheduleModel';

const ROW_HEIGHT = 44;
const PICKER_HEIGHT = ROW_HEIGHT * 3;
const HOURS = Array.from({length: 12}, (_, index) => index + 1);
const MINUTES = Array.from({length: 60}, (_, index) => index);
const PERIODS = ['AM', 'PM'] as const;

type PickerColumnProps = {
  values: readonly (number | string)[];
  selectedIndex: number;
  width: number | `${number}%`;
  label: string;
  onSelect: (index: number) => void;
};

function PickerColumn({values, selectedIndex, width, label, onSelect}: PickerColumnProps) {
  const t = useTheme();
  const previousIndex = useRef(selectedIndex);

  const settle = (offset: number) => {
    const index = Math.max(0, Math.min(values.length - 1, Math.round(offset / ROW_HEIGHT)));
    if (index !== previousIndex.current) {
      previousIndex.current = index;
      void Haptics.selectionAsync().catch(error => {
        console.warn('Workout time picker haptic feedback is unavailable:', error);
      });
    }
    onSelect(index);
  };

  return (
    <View style={{width, height: PICKER_HEIGHT, overflow: 'hidden'}}>
      <ScrollView
        accessibilityLabel={label}
        accessibilityRole="adjustable"
        contentOffset={{x: 0, y: selectedIndex * ROW_HEIGHT}}
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        snapToInterval={ROW_HEIGHT}
        decelerationRate="fast"
        contentContainerStyle={{paddingVertical: ROW_HEIGHT}}
        onMomentumScrollEnd={event => settle(event.nativeEvent.contentOffset.y)}
      >
        {values.map((value, index) => {
          const selected = index === selectedIndex;
          return (
            <View
              key={String(value)}
              style={{height: ROW_HEIGHT, alignItems: 'center', justifyContent: 'center'}}
            >
              <Text style={{
                color: selected ? t.accent : t.muted,
                fontSize: selected ? 18 : 15,
                fontWeight: selected ? '800' : '500',
                fontVariant: typeof value === 'number' ? ['tabular-nums'] : undefined,
              }}>
                {typeof value === 'number' && label !== 'Hour' ? String(value).padStart(2, '0') : String(value).padStart(2, '0')}
              </Text>
            </View>
          );
        })}
      </ScrollView>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: ROW_HEIGHT,
          left: 3,
          right: 3,
          height: ROW_HEIGHT,
          borderRadius: 10,
          backgroundColor: withAlpha(t.accent, 0.1),
          borderWidth: 1,
          borderColor: withAlpha(t.accent, 0.3),
        }}
      />
    </View>
  );
}

export function WorkoutTimePicker({
  value,
  onChange,
  caption = 'Device local time',
}: {
  value: string;
  onChange: (value: string) => void;
  caption?: string;
}) {
  const t = useTheme();
  const selected = timeTo12Hour(value);
  const periodIndex = selected.period === 'AM' ? 0 : 1;

  return (
    <View style={{
      padding: 14,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: t.line,
      backgroundColor: t.soft,
      gap: 8,
    }}>
      <Text style={{color: t.accent, fontSize: 17, fontWeight: '800', textAlign: 'center'}}>
        {selected.hour}:{String(selected.minute).padStart(2, '0')} {selected.period}
      </Text>
      <View style={{height: PICKER_HEIGHT, flexDirection: 'row', justifyContent: 'center', gap: 8}}>
        <PickerColumn
          values={HOURS}
          selectedIndex={selected.hour - 1}
          width={76}
          label="Hour"
          onSelect={index => onChange(timeFrom12Hour(HOURS[index], selected.minute, selected.period))}
        />
        <Text style={{alignSelf: 'center', color: t.muted, fontSize: 20, fontWeight: '800'}}>:</Text>
        <PickerColumn
          values={MINUTES}
          selectedIndex={selected.minute}
          width={76}
          label="Minute"
          onSelect={index => onChange(timeFrom12Hour(selected.hour, MINUTES[index], selected.period))}
        />
        <PickerColumn
          values={PERIODS}
          selectedIndex={periodIndex}
          width={76}
          label="AM or PM"
          onSelect={index => onChange(timeFrom12Hour(selected.hour, selected.minute, PERIODS[index]))}
        />
      </View>
      <Text style={{color: t.muted, fontSize: 12, textAlign: 'center'}}>{caption}</Text>
    </View>
  );
}
