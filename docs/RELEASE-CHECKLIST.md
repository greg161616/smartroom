# SmartRoom v1.0 release acceptance checklist

Mark items only after completing them on your actual system. A passing mock test is not physical verification. Disconnect mains loads during testing; use relay LEDs or safe low-voltage test loads.

## Setup and security
- [ ] Existing database migrations installed, including `008.sql` and `010.sql` for owner-only activity-history deletion; `smartroom_live` publication verified.
- [ ] Cloud-only firmware and Phase 5 API operational; correct relay GPIO / 3.3 V compatibility verified without an ultrasonic sensor.
- [ ] All exposed Wi-Fi/device/server secrets rotated; private config and signing key excluded from Git.
- [ ] Two-account RLS and RPC isolation verified on staging; invalid device token rejected.
- [ ] Expo Doctor, full TypeScript check and Android JS bundle export pass.
- [ ] Generated Android app ID, version, permissions and backup config verified.

## App and controller
- [ ] Registration, email confirmation, login, persisted session, sign-out and themes work.
- [ ] Dashboard LIVE without periodic full reloads; manual refresh works.
- [ ] Each relay, both-light actions and pending/applied/expired states verified.
- [ ] Online relay commands, scheduled actions, device logs, network-loss state hold and reconnect verified.
- [ ] Offline event storage, relay outputs OFF after restart, and activity-log deduplication verified.
- [ ] Clear all activity confirms before deleting, clears completed commands and device logs, and preserves pending commands and schedules.
- [ ] App network loss, ESP8266 heartbeat expiry, background/foreground recovery verified.
- [ ] Native date/time pickers, AM/PM, countdown slider, daily, once, bedtime and morning presets verified.
- [ ] Pause/resume/delete schedules, missed occurrence and conflicts verified; timer executes with phone off.
- [ ] End-to-end behavior confirmed on a separate network from the controller.

## Release APK
- [ ] Launcher icon and both system-theme splash variants confirmed in actual standalone release.
- [ ] Signed release APK created, signer verified, release is not debuggable.
- [ ] Same signing identity used for future updates, secure keystore backup stored.
- [ ] App installed on physical phone without Expo Go or running Metro.
- [ ] Cold start, force-close/reopen and remote controls tested with computer off.
- [ ] No credentials or release keystore in repository; project documentation published if desired.
- [ ] Electrical enclosure and installation checked by qualified electrician before connecting mains.
