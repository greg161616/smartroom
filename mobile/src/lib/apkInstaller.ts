import {requireOptionalNativeModule} from 'expo';

type ApkUpdaterNativeModule = {
  canInstallPackages: () => boolean;
};

const nativeModule = requireOptionalNativeModule<ApkUpdaterNativeModule>('SmartRoomApkUpdater');

export function canInstallApks() {
  if (!nativeModule) throw new Error('The native APK updater is unavailable in this app build.');
  return nativeModule.canInstallPackages();
}
