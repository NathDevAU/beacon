# Building the Beacon APK

The Beacon PWA is packaged as a native Android app with **Capacitor**: the UI
(`daemon/public/*`) is bundled inside the APK and loaded locally; the app talks to your
daemon over HTTP at its Tailscale address (the connect screen's Base URL + token). No HTTPS,
no public domain, no relay — same model as the browser PWA.

> **Why Capacitor and not a TWA?** A Trusted Web Activity needs the PWA served over HTTPS on
> a public domain with Digital Asset Links. Beacon is plain HTTP on a private Tailscale IP,
> so a TWA would degrade to a browser Custom Tab. Capacitor bundles the assets locally and
> permits cleartext to the `100.x` daemon — the right fit. See `docs/DECISIONS.md` ADR-008.

## One-time setup

1. **Install Android Studio** (bundles the Android SDK, JDK 17, and Gradle):
   https://developer.android.com/studio — on first launch let it install the default SDK +
   an SDK Platform (API 34+) and Build-Tools.
2. **Install the JS deps** for this wrapper:
   ```powershell
   cd D:\Claude\beacon\app
   npm install
   ```
   The native project (`app/android/`) is already generated and committed.

## Build a debug APK

```powershell
cd D:\Claude\beacon\app
npm run sync                 # copies daemon/public -> www, then `cap sync android`
cd android
.\gradlew.bat assembleDebug
```

The APK lands at:

```
app/android/app/build/outputs/apk/debug/app-debug.apk
```

`npm run build:debug` does the sync + assemble in one step.

## Install on your phone

- **USB:** enable Developer Options + USB debugging, then
  `adb install -r app\build\outputs\apk\debug\app-debug.apk`
  (or just open `app/android` in Android Studio and press ▶ with the phone connected).
- **Sideload:** copy `app-debug.apk` to the phone (it's on your tailnet — e.g. serve it as a
  beacon job) and tap it; allow "install unknown apps".

On first launch, enter your daemon's Base URL (`http://<tailscale-ip>:8765`) and token —
the same values the browser PWA uses. The host is remembered (multi-host registry).

## After changing the PWA

The web assets are bundled at build time. After editing anything in `daemon/public/`, just
re-run `npm run sync` (or `build:debug`) — `scripts/sync-web.mjs` re-copies the current UI.

## Release (signed) APK — optional

```powershell
keytool -genkey -v -keystore beacon.jks -keyalg RSA -keysize 2048 -validity 10000 -alias beacon
```
Wire the keystore into `android/app/build.gradle` (`signingConfigs`) and run
`.\gradlew.bat assembleRelease`. For a personal sideloaded app the **debug** APK is enough.

## Notes

- **Cleartext HTTP** is enabled (`android:usesCleartextTraffic="true"` in the manifest) so the
  app can reach the daemon's `http://100.x` address. The token still gates every request and
  Tailscale still encrypts the transport.
- **App id:** `au.com.devicenzi.beacon` (change in `capacitor.config.json` + re-run
  `cap sync` if you fork).
- **Launcher icon** is the Capacitor default. To brand it, run
  `npx @capacitor/assets generate --android` after dropping a 1024×1024 PNG in
  `app/assets/` (optional).
- `app/android/` is committed so a fresh clone can build without re-running `cap add`.
  `www/`, `node_modules/`, and Gradle build outputs are gitignored.
