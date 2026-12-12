module.exports = ({config}) => ({
  ...config,
  plugins: [...config.plugins, 'expo-asset'],
  android: {
    ...config.android,
    ...(process.env.GOOGLE_SERVICES_JSON ? {googleServicesFile: process.env.GOOGLE_SERVICES_JSON} : {}),
  },
});
