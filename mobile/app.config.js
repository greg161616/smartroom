module.exports = ({config}) => ({
  ...config,
  plugins: [...config.plugins, 'expo-asset'],
  android: {
    ...config.android,
    permissions: [
      ...(config.android?.permissions ?? []).filter(permission => permission !== 'android.permission.REQUEST_INSTALL_PACKAGES'),
      ...(process.env.SMARTROOM_ENABLE_APK_INSTALLER === '1' ? ['android.permission.REQUEST_INSTALL_PACKAGES'] : []),
    ],
    ...(process.env.GOOGLE_SERVICES_JSON ? {googleServicesFile: process.env.GOOGLE_SERVICES_JSON} : {}),
  },
});
