import React, {useRef} from 'react';
import {TextInput, View} from 'react-native';
import type {TextInputInstance} from 'react-native';
import {useTheme} from './ui';

const PIN_LENGTH = 6;

export function PinInput({
  value,
  onChange,
  label,
  editable = true,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  editable?: boolean;
}) {
  const t = useTheme();
  const inputs = useRef<(TextInputInstance | null)[]>([]);
  const redirectedFocus = useRef<number | null>(null);
  const focusedIndex = useRef<number | null>(null);

  function focusInput(index: number) {
    if (focusedIndex.current === index) return;
    redirectedFocus.current = index;
    TextInput.State.focusTextInput(inputs.current[index] ?? undefined);
  }

  function handleFocus(index: number) {
    focusedIndex.current = index;
    if (redirectedFocus.current === index) {
      redirectedFocus.current = null;
      return;
    }
    const firstEmpty = Math.min(value.length, PIN_LENGTH - 1);
    if (index > firstEmpty) focusInput(firstEmpty);
  }

  function updateDigit(index: number, input: string) {
    const digits = input.replace(/\D/g, '');
    if (digits.length > 1) {
      const next = value.slice(0, index) + digits + value.slice(index + digits.length);
      const limited = next.slice(0, PIN_LENGTH);
      onChange(limited);
      focusInput(Math.min(index + digits.length, PIN_LENGTH - 1));
      return;
    }

    if (!digits) {
      onChange(value.slice(0, index) + value.slice(index + 1));
      return;
    }

    const next = value.slice(0, index) + digits + value.slice(index + 1);
    onChange(next.slice(0, PIN_LENGTH));
    if (index < PIN_LENGTH - 1) focusInput(index + 1);
  }

  function handleKeyPress(index: number, key: string) {
    if (key !== 'Backspace' || value[index] || index === 0) return;
    onChange(value.slice(0, index - 1) + value.slice(index));
    focusInput(index - 1);
  }

  return (
    <View style={{flexDirection: 'row', justifyContent: 'center', gap: 8}}>
      {Array.from({length: PIN_LENGTH}, (_, index) => (
        <TextInput
          key={index}
          ref={input => { inputs.current[index] = input; }}
          accessibilityLabel={`${label}, digit ${index + 1} of ${PIN_LENGTH}`}
          value={value[index] ?? ''}
          onFocus={() => handleFocus(index)}
          onChangeText={input => updateDigit(index, input)}
          onKeyPress={({nativeEvent}) => handleKeyPress(index, nativeEvent.key)}
          keyboardType="number-pad"
          secureTextEntry
          maxLength={PIN_LENGTH}
          editable={editable}
          selectTextOnFocus
          style={{
            width: 42,
            height: 50,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: t.line,
            backgroundColor: t.soft,
            color: t.text,
            textAlign: 'center',
            fontSize: 20,
            fontWeight: '700',
          }}
        />
      ))}
    </View>
  );
}
