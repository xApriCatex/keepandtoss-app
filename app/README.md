# Keep & Toss

An iPhone app for sorting the camera roll one photo at a time: swipe right to keep, left to toss. Nothing is deleted
until you look over the bin and press Delete. No ads, no account, nothing leaves the phone. One in-app purchase
(`app.keepandtoss.unlimited`) lifts the free daily limit. The full spec is in [../SPEC.md](../SPEC.md).

Built with Expo (expo-router); screens are in `src/app`, logic in `src/lib`, tests in `src/lib/__tests__`.

## Run

```bash
npm install
npm start          # expo start; open in a development build (expo-iap needs native code, so not Expo Go)
```

## Check

```bash
npm test           # jest (jest-expo preset)
npm run typecheck  # tsc --noEmit
npm run lint       # expo lint
```

## Build and release

- Simulator build for the robot run: `../ci/build-sim.sh`, then `../e2e/run.sh <built .app>`.
- App Store: `eas build --platform ios --profile production`, then `eas submit --platform ios --profile production`
  (see `eas.json`).
- Before a release, go through [../PHONE-CHECKLIST.md](../PHONE-CHECKLIST.md) on a real iPhone.
