import {Linking, Platform} from 'react-native';
import * as IntentLauncher from 'expo-intent-launcher';

export const HOME_WORKOUT_PACKAGE = 'homeworkout.homeworkouts.noequipment';
export const HOME_WORKOUT_STORE_URL = `https://play.google.com/store/apps/details?id=${HOME_WORKOUT_PACKAGE}`;

export async function inspectHomeWorkoutApp() {
  if (Platform.OS !== 'android') return {installed: false, iconUri: null};
  try {
    const iconUri = await IntentLauncher.getApplicationIconAsync(HOME_WORKOUT_PACKAGE);
    return {installed: Boolean(iconUri), iconUri: iconUri || null};
  } catch {
    return {installed: false, iconUri: null};
  }
}

export async function openHomeWorkoutStore() {
  if (Platform.OS === 'android') {
    try {
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: `market://details?id=${HOME_WORKOUT_PACKAGE}`,
      });
      return;
    } catch {
      await Linking.openURL(HOME_WORKOUT_STORE_URL);
      return;
    }
  }
  await Linking.openURL(HOME_WORKOUT_STORE_URL);
}

export async function launchHomeWorkoutApp() {
  if (Platform.OS !== 'android') {
    await openHomeWorkoutStore();
    return {launched: false, storeOpened: true};
  }
  try {
    IntentLauncher.openApplication(HOME_WORKOUT_PACKAGE);
    return {launched: true, storeOpened: false};
  } catch {
    await openHomeWorkoutStore();
    return {launched: false, storeOpened: true};
  }
}
