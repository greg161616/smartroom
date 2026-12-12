let audioContext: AudioContext | null = null;

function playTone(context: AudioContext) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.frequency.value = 880;
  gain.gain.setValueAtTime(0.08, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + 0.18);
}

export async function activateNotificationSound() {
  if (typeof window === 'undefined' || !window.AudioContext) {
    throw new Error('Audio notifications are not supported on this platform.');
  }
  if (!audioContext) audioContext = new window.AudioContext();
  await audioContext.resume();
  playTone(audioContext);
}

export function playNotificationSound() {
  if (!audioContext || audioContext.state !== 'running') return false;
  playTone(audioContext);
  return true;
}
