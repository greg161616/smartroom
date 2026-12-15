const {withAndroidManifest} = require('expo/config-plugins');

const HOME_WORKOUT_PACKAGE = 'homeworkout.homeworkouts.noequipment';

module.exports = function withWorkoutAppVisibility(config) {
  return withAndroidManifest(config, mod => {
    const manifest = mod.modResults.manifest;
    const queries = manifest.queries ?? [];
    const alreadyVisible = queries.some(query => (
      query.package?.some(item => item.$['android:name'] === HOME_WORKOUT_PACKAGE) ?? false
    ));
    if (!alreadyVisible) {
      queries.push({package: [{$: {'android:name': HOME_WORKOUT_PACKAGE}}]});
    }
    manifest.queries = queries;
    return mod;
  });
};
