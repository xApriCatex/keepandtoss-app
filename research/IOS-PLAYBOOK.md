# iOS Playbook: Swipe Cleaner (Expo, Windows-only, EAS, TestFlight)

Researched 2026-11-03. Sources cited inline. "UNVERIFIED" = could not confirm on an official page today.

## 0. Decisions in one screen

| Topic | Decision |
|---|---|
| Framework | Expo SDK 58 (released 2026-10-15, latest; [changelog](https://expo.dev/changelog)), TypeScript, Expo Router template |
| Builds | EAS Build cloud (Xcode 26 / iOS 26 SDK is mandatory for uploads since 2026-04-28: [Apple](https://developer.apple.com/news/upcoming-requirements/), [Expo blog](https://expo.dev/blog/app-store-connect-minimum-sdk-26)) |
| Test loop | Expo Go for day 1 UI only, then an EAS **development build** on the owner's iPhone (ad hoc), TestFlight for release candidates |
| Photos | `expo-media-library` new API (`Query`, `Asset.delete`) |
| IAP | **expo-iap**, one non-consumable "Unlock" product; RevenueCat as fallback (section 4) |
| Signing | EAS-managed credentials + App Store Connect API key |
| Data | Nothing leaves the device; privacy label "Data Not Collected" |

## 1. Toolchain

```powershell
npm i -g eas-cli            # then: eas login
npx create-expo-app@latest swipe-cleaner --template default   # SDK 58, Expo Router, TS
cd swipe-cleaner
npx expo install expo-media-library expo-image react-native-gesture-handler react-native-reanimated expo-dev-client expo-haptics
npm i expo-iap               # then add to plugins (see expo-iap docs)
eas init                     # links project, writes extra.eas.projectId
eas build:configure          # writes eas.json
```

**eas.json** (internal distribution = ad hoc on iOS; [internal distribution](https://docs.expo.dev/build/internal-distribution/)):

```json
{
  "cli": { "version": ">= 16.0.0", "appVersionSource": "remote" },
  "build": {
    "development": { "developmentClient": true, "distribution": "internal" },
    "preview":     { "distribution": "internal" },
    "production":  { "autoIncrement": true }
  },
  "submit": { "production": { "ios": { "ascAppId": "1234567890" } } }
}
```

`appVersionSource: remote` + `autoIncrement` lets EAS own `buildNumber`, so a duplicate build number never blocks an upload.

**app.json (iOS part)** ([app config reference](https://docs.expo.dev/versions/v58.0.0/config/app/)):

```json
{
  "expo": {
    "name": "Swipe Cleaner", "slug": "swipe-cleaner", "version": "1.0.0",
    "ios": {
      "bundleIdentifier": "com.<owner>.swipecleaner",
      "supportsTablet": false,
      "config": { "usesNonExemptEncryption": false },
      "infoPlist": {
        "NSPhotoLibraryUsageDescription": "Swipe Cleaner shows your photos so you can choose which to delete. Photos never leave your iPhone.",
        "NSPhotoLibraryAddUsageDescription": "Swipe Cleaner does not save photos; iOS requires this text for the photo library."
      },
      "privacyManifests": {
        "NSPrivacyAccessedAPITypes": [
          { "NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryUserDefaults",
            "NSPrivacyAccessedAPITypeReasons": ["CA92.1"] }
        ]
      }
    },
    "plugins": [
      ["expo-media-library", { "photosPermission": "…same text as above…", "savePhotosPermission": false, "isAccessMediaLocationEnabled": false }],
      "expo-iap"
    ]
  }
}
```

Notes:
- `supportsTablet: false` avoids the mandatory 13" iPad screenshot set and iPad layout review. The app still runs on iPad in iPhone compatibility mode.
- `usesNonExemptEncryption: false` sets `ITSAppUsesNonExemptEncryption`, which skips the export-compliance question on every TestFlight build.
- Usage strings must say *why* in plain words; vague strings are a common 5.1.1 rejection.
- Privacy manifest: Expo writes `PrivacyInfo.xcprivacy` from `ios.privacyManifests`. Required-reason categories are UserDefaults, file timestamp, system boot time, disk space, active keyboard. Apple does not reliably read manifests inside static CocoaPods, so declare reasons used by RN core/your libs in app.json and fix anything Apple's post-upload email lists ([Expo privacy guide](https://docs.expo.dev/guides/apple-privacy/)). The exact reason codes React Native core needs (commonly CA92.1, C617.1, 35F9.1) are UNVERIFIED for SDK 58: take them from the first upload email.
- Media-library plugin option names come from older Expo docs; the SDK 58 page does not list them ([v51 docs](https://docs.expo.dev/versions/v51.0.0/sdk/media-library)). UNVERIFIED for 58: check the generated Info.plist in the build log.

### What can be tested without a Mac

| Method | Needs | Media delete | IAP | Rebuild per change |
|---|---|---|---|---|
| **Expo Go** (App Store) | nothing | read + delete work (library is "Included in Expo Go", [docs](https://docs.expo.dev/versions/latest/sdk/media-library/)); usage text is Expo Go's own | **no** ("Native code is not configurable when using Expo Go", [IAP guide](https://docs.expo.dev/guides/in-app-purchases/)) | no |
| **Development build** (internal/ad hoc) | paid Apple account, iPhone UDID registered, Developer Mode on (iOS 16+) | yes | yes (sandbox) | only when native deps/config change; JS hot-reloads from the PC |
| **TestFlight** | App Store Connect app record | yes | yes (sandbox, no charge) | yes, about 30-45 min build + 10-15 min processing |

**Fastest loop (recommended):**
1. Days 1-2: Expo Go (`npx expo start`, scan the QR with the iPhone camera, PC and phone on the same Wi-Fi; use `--tunnel` if the network blocks it). Build swipe UI and paging here.
2. Once the Apple account is active: `eas device:create` (owner opens the link on the iPhone, installs the profile), enable Settings > Privacy & Security > Developer Mode, then `eas build -p ios --profile development`. Install from the link/QR. After that, `npx expo start --dev-client` gives hot reload on the real native app with IAP. Rebuild only when a native module or app.json changes.
3. New memberships: a newly registered device may not install for 24-72 h ([internal distribution](https://docs.expo.dev/build/internal-distribution/)). Register the iPhone the day the membership activates.
4. Release candidates: `npx testflight` (builds, signs, creates the App Store Connect app if needed, submits; [docs](https://docs.expo.dev/build-reference/npx-testflight/)) or `eas build -p ios --profile production --auto-submit`.

EAS free plan iOS build quota and queue times: UNVERIFIED today (check https://expo.dev/pricing). A dev build is needed only a few times, so the free plan is likely enough.

## 2. Credentials without a Mac

- **EAS managed signing**: on the first `eas build` answer "yes" to log in to Apple; EAS creates the distribution certificate, provisioning profiles and stores them. No Keychain, no Mac.
- **Apple ID login vs App Store Connect API key**: Apple ID login is interactive and hits 2FA prompts. Create an **App Store Connect API key** (Users and Access > Integrations, role App Manager) once; `eas credentials -p ios` can store it so `eas submit` runs without 2FA ([submit docs](https://docs.expo.dev/submit/ios/)). The `.p8` file downloads once only: keep it out of git.
- **App record**: `eas submit` expects an existing app (needs `ascAppId`, "Apple ID" under App Information). `npx testflight` / the interactive EAS flow can create the record for you ([npx testflight](https://docs.expo.dev/build-reference/npx-testflight/)). Creating it by hand in App Store Connect (My Apps > + > New App, pick the bundle ID) is also 2 minutes.
- **Enrollment** ([Apple](https://developer.apple.com/help/account/membership/program-enrollment)): 99 USD/yr, Apple Account with 2FA, own credit card. **Individual**: owner's legal name is shown as seller; usually approved within a day or two (Apple gives no fixed time; contact them if no confirmation 24 h after purchase). **Organisation**: needs a legal entity, free D-U-N-S number, domain email, real website; takes days to weeks. Recommend **Individual** unless a company already exists (cannot easily switch later without a migration request, UNVERIFIED on current process).
- **For IAP**: in App Store Connect > Business, accept the **Paid Apps Agreement** and complete **tax and banking** forms. Products cannot be fetched (even in sandbox) until this is active ([agreements help](https://developer.apple.com/help/app-store-connect/manage-agreements/sign-and-update-agreements)). Also enroll in the **App Store Small Business Program** for a 15% commission instead of 30% (applied going forward from approval).

## 3. Photo library

**New API in SDK 58** ([docs](https://docs.expo.dev/versions/latest/sdk/media-library/)): `getAssetsAsync`/`deleteAssetsAsync` are deprecated and moved to `expo-media-library/legacy`. Use:

```ts
import { Query, Asset, AssetField, MediaType, requestPermissionsAsync } from 'expo-media-library';
const page = await new Query()
  .eq(AssetField.MEDIA_TYPE, MediaType.IMAGE)
  .orderBy(AssetField.CREATION_TIME)        // pass a SortDescriptor for newest-first
  .limit(50).offset(cursor)
  .exe();                                    // Asset[]; exeForMetadata() is lighter (no file paths)
await Asset.delete(markedAssets);            // one batch = one system prompt
```

- Asset getters are methods: `getUri()`, `getWidth()`, `getCreationTime()`, `getInfo()`. Paging is by `offset`, no cursor. Re-query after deletion, as offsets shift.
- **Permissions**: `requestPermissionsAsync()` returns `accessPrivileges: 'all' | 'limited' | 'none'`. With `limited`, only the photos the user picked are visible; show a banner "You gave access to N photos" with a button calling `presentPermissionsPicker()` (only works when access is limited). Never block the app on full access (5.1.1(ii)/5.1.2: paid functionality must not depend on granting data access).
- **Delete on iOS**: deletion goes through PhotoKit `PHAssetChangeRequest.deleteAssets`, which shows Apple's own "Allow Swipe Cleaner to delete N photos?" alert; deleted items move to **Recently Deleted** and are kept about 30 days. The alert cannot be skipped; there is no API to read Recently Deleted ([Apple forum](https://developer.apple.com/forums/thread/806349), [Apple PhotoKit ref](https://developer.apple.com/documentation/photos/phassetchangerequest)). Official Apple wording on the 30 days is UNVERIFIED (well-known user behaviour). Design: one batch delete at the end of review (one alert), tell users "goes to Recently Deleted for 30 days", handle the user pressing "Don't Allow" (promise rejects or returns false: keep the list).
- **Known iOS 26 bug**: deleting recently captured 48MP ProRAW/DNG can hang with no alert and no callback ([forum](https://developer.apple.com/forums/thread/840122)). Add a timeout and a "try again" path.
- **Shared/iCloud photos**: iCloud-only originals load slowly; display thumbnails, not originals.
- **Performance**: render only 3 cards (current + 2 behind). Use `expo-image` with `cachePolicy="memory-disk"`, size the image to the card, call `Image.prefetch` for the next 5 URIs. Fetch pages of 50 ahead of the user. Keep the "marked" list as asset IDs in state (persist with a small store so a crash doesn't lose a session). Use `exeForMetadata()` for counts and dates.
- **Gestures**: react-native-gesture-handler `Gesture.Pan()` + Reanimated shared values on the UI thread: `translateX` drives rotation and a "DELETE/KEEP" overlay opacity via `interpolate`; on `onEnd`, if `|translationX|` > ~30% screen width or velocity > ~800, `withSpring`/`withTiming` off-screen and `runOnJS(commit)(direction)`; else spring back. Wrap the app in `GestureHandlerRootView`. Add Undo (one step back) and buttons for accessibility (VoiceOver users cannot swipe cards). Add `expo-haptics` on commit.

## 4. In-app purchase (one non-consumable unlock)

| Option | For | Against |
|---|---|---|
| **expo-iap** ([GitHub](https://github.com/hyodotdev/openiap/tree/main/libraries/expo-iap), [docs](https://hyochan.github.io/expo-iap/)) | Expo module listed in Expo's IAP guide, StoreKit 2, no third party, no fee, nothing leaves device except to Apple | You write restore/entitlement logic; no server receipt check |
| RevenueCat `react-native-purchases` | Dashboard, paywalls, receipt validation, free under 2,500 USD monthly tracked revenue then 1% ([pricing](https://www.revenuecat.com/pricing/)) | Sends purchase data and an app user ID to a third party: privacy label must then declare "Purchases" (+ identifiers), weakens the "nothing leaves your phone" pitch |
| react-native-iap | — | Maintainers say it is being replaced by expo-iap; legacy |

**Recommend expo-iap**: a single non-consumable needs no backend, and keeping "Data Not Collected" is a selling point. StoreKit 2 transactions are signed by Apple and verified on device. Switch to RevenueCat only if Android or subscriptions are added later.

Implementation:
- App Store Connect > the app > Monetization > In-App Purchases > **Non-Consumable**, product ID `com.<owner>.swipecleaner.unlock`, price, display name, review screenshot of the paywall. **First IAP must be submitted together with an app version** (attach it on the version page).
- `fetchProducts({ skus: [UNLOCK], type: 'in-app' })`, `requestPurchase({ request: { apple: { sku: UNLOCK } } })`, then `finishTransaction({ purchase, isConsumable: false })`. On launch, check current entitlements/available purchases (expo-iap "Available Purchases" example) and cache `unlocked=true` locally.
- **Restore Purchases button** on the paywall and in Settings (3.1.1 "restore mechanism for any restorable in-app purchases"; reviewers check for it).
- **Free limit**: e.g. N deletions per day. Store the counter on device (Keychain survives reinstall better than AsyncStorage; UNVERIFIED which package suits SDK 58: `expo-secure-store` uses Keychain). Paywall must state exactly what the unlock gives and that it is a one-time payment.
- **Testing**: in a dev build or TestFlight, purchases use the sandbox and are free. TestFlight builds use the tester's normal Apple Account in sandbox mode; a dev (ad hoc) build needs a Sandbox Apple Account (App Store Connect > Users and Access > Sandbox; sign in on the iPhone under Settings > Developer / App Store > Sandbox Account). Clear purchase history for that sandbox account to retest. A local StoreKit Configuration file needs Xcode, so it is not available on Windows; skip it.

## 5. App Review risks

Quotes from the [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/).

- **4.3(b) saturated categories**: Apple names dating, flashlight, wallpaper, timers etc.; photo cleaners are not named but the category is crowded (dozens of "swipe to clean" apps). Reviewers reject with the 4.3 boilerplate "same feature set as other apps" ([forum examples](https://developer.apple.com/forums/thread/773200), [745066](https://developer.apple.com/forums/thread/745066)). No public rejection story specific to a swipe cleaner was found (UNVERIFIED either way). Differentiate with real features, not skins:
  - Month-by-month sessions ("Clean March 2024") with progress per month.
  - Groups of near-duplicates/bursts/screenshots done **on device** (Vision framework not available directly in Expo; a simple date+size+dimension grouping is possible in JS).
  - Space-freed counter, undo, review grid before delete.
  - Privacy-first: no account, no network calls, no ads.
  - Write these specifically in **App Review notes** (2.3.1(a): generic notes are rejected). If 4.3 hits, reply in Resolution Center with the list, then appeal to the App Review Board.
- **4.2 minimum functionality**: the above also covers this.
- **2.1 completeness**: no placeholders; the IAP must be visible and work in review. Note in review notes: "Unlock is a non-consumable; free limit is N deletions/day; to see the paywall, delete N photos or tap Settings > Unlock."
- **3.1.1**: unlock only through IAP; restore button required. No "free trial" wording unless using the formal 0-price "XX-day Trial" non-consumable.
- **3.1.2** applies only to subscriptions: n/a, but never present the one-time unlock with subscription-like wording.
- **2.3 metadata / 2.3.7**: name max 30 chars, no prices or "free" in name/subtitle/screenshots; no trademark terms (don't say "iPhone Storage Cleaner" claiming system-level cleaning; don't claim "boost speed"). Screenshots must show the real app. Description can say "Free to try; one-time purchase unlocks unlimited cleaning".
- **5.1.1 privacy**: privacy policy link required in App Store Connect **and inside the app**. Ask for photo access only when the user taps Start, after an explainer screen. **5.1.1(v) account deletion**: n/a, no accounts (say so in notes if asked).
- **Privacy nutrition label**: "Data processed only on device is not 'collected'" ([Apple](https://developer.apple.com/app-store/app-privacy-details/)). With expo-iap and no analytics/crash SDKs: answer **"No, we do not collect data from this app"** → "Data Not Collected". Adding Sentry/analytics/RevenueCat changes this.
- **Age rating**: complete the new questionnaire (ratings 4+/9+/13+/16+/18+; new questions added 2025-26, [Apple news](https://developer.apple.com/news/?id=ks775ehf)). All "None/No" → 4+.
- **URLs**: Support URL and Privacy Policy URL are required; a simple GitHub Pages or Notion page works. Support page needs a contact method.

## 6. Store listing assets

- **Screenshots** ([Apple spec](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)): 1-10 per size, PNG/JPEG, no alpha. iPhone **6.9"**: 1320×2868, 1290×2796 or 1260×2736 portrait. 6.5" (1284×2778 / 1242×2688) required only if no 6.9" set. Smaller sizes are scaled from the largest set. The spec page also mentions a required medium (6.1") Dynamic Island screenshot: UNVERIFIED whether it is scaled automatically from 6.9"; check in App Store Connect at upload. iPad 13" (2064×2752) only if `supportsTablet: true`.
- **Capturing without a Mac**: take screenshots on the owner's iPhone (Side + Volume Up) using the TestFlight build with a demo photo set. A Pro Max gives 1320×2868 or 1290×2796 natively; other iPhones need placing into a 6.9" canvas (e.g. framed with headline text using Figma or a script; keep text on canvas, never fake UI). Use a dedicated album of royalty-free sample photos, never personal photos.
- **App icon**: 1024×1024 PNG, no transparency, no rounded corners (Apple masks it). Set `"icon"` in app.json; Expo generates sizes.
- **Text limits**: Name 30, Subtitle 30, Keywords 100 (comma-separated, no spaces needed, don't repeat words from name), Promotional text 170 (editable without review), Description 4,000. Name/subtitle/keyword limits are from App Store Connect help; only the 30-char name limit was confirmed in the guidelines today.

## 7. Release flow

1. `npx testflight` (or `eas build -p ios --profile production --auto-submit`). Build appears in TestFlight after about 10-15 min processing ([submit docs](https://docs.expo.dev/submit/ios/)).
2. **Internal testing**: up to 100 App Store Connect users; no review needed (the [TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview) ties review only to external testers). Owner installs the TestFlight app on the iPhone and accepts the invite. Builds expire after 90 days.
3. **External testing** (optional, up to 10,000, public link): first build goes to App Review, typically about a day.
4. **Submit for review**: fill the version page (screenshots, description, keywords, support/privacy URLs, age rating, App Privacy, price = Free with IAP), attach the build and the IAP product, write review notes, Submit. Typical review 24-48 h (UNVERIFIED current average).
5. **Release**: choose manual release (to check the live page first) and **phased release** (7-day rollout of auto-updates; new downloads get it immediately; can pause). For a 1.0 phased release matters little; it protects later updates.
6. Updates: bump `version` in app.json for each store release; EAS bumps the build number. JS-only fixes could use EAS Update, but keep store review rules in mind (no new features via OTA).

## Gotchas

- Expo Go cannot run IAP; plan the dev build early, and register the iPhone the day the membership activates (24-72 h install delay on new memberships).
- Changing app.json, plugins or adding a native module needs a new dev build; JS changes don't.
- `getAssetsAsync`/`deleteAssetsAsync` are legacy in SDK 58: use `Query` and `Asset.delete`.
- Batch deletes: one call per review = one system alert. Calling delete per swipe spams alerts.
- Limited photo access is normal: handle it, don't nag.
- No IAP products load until the Paid Apps Agreement, tax and banking are all "Active".
- The first IAP must ride along with an app version submission.
- Missing Restore button or "free" in the name/screenshots are easy rejections.
- Any analytics or crash SDK breaks the "Data Not Collected" label; decide before launch.
- Privacy policy must be linked inside the app, not only in App Store Connect.
- Keep the `.p8` API key and Apple credentials out of git; EAS stores them.
- Uploads must be built with Xcode 26 / iOS 26 SDK: stay on a current SDK and default EAS image.
- `npx expo start` LAN mode may fail on Windows firewall / public network profile: allow Node through the firewall or use `--tunnel`.

## What the owner must personally do

1. Turn on 2FA on the Apple Account; enroll in the Apple Developer Program as **Individual** (99 USD/yr, own card, legal name).
2. Create an Expo account (free) and log in once with `eas login` when asked.
3. Approve the Apple login/2FA prompt during the first `eas build`, or create the App Store Connect API key (Users and Access > Integrations) and hand over the `.p8` file securely.
4. App Store Connect > Business: accept the **Paid Apps Agreement**, fill **tax** and **bank** details; apply to the **Small Business Program**.
5. On the iPhone: open the `eas device:create` link and install the profile; turn on **Developer Mode**; install **TestFlight**; set up a **Sandbox Apple Account** for purchase tests.
6. Decide the unlock price and the free limit; approve name, subtitle, icon and screenshots.
7. Provide (or approve) a support email and host the Privacy Policy and Support pages.
8. Press Submit for review (or let Claude do it) and choose manual vs automatic release.

## Outside check (Codex, 2026-11-03) - corrections that override the text above
- expo-iap: `requestPurchase({ request: { apple: { sku } }, type: 'in-app' })`; completion arrives in
  `purchaseUpdatedListener` / `useIAP({ onPurchaseSuccess })`: grant there, then `finishTransaction({ purchase, isConsumable: false })`.
- Restore: `await restorePurchases()` returns nothing; then `getAvailablePurchases({ onlyIncludeActiveItemsIOS: true })`
  and match the product (refunded ones drop out). Re-check the cached unlock after each successful query.
- `Asset.delete(assets)` resolves void; "Don't Allow" rejects. Rebuild Asset objects from saved IDs before deleting.
- `presentPermissionsPicker()` returns nothing: listen with `addListener()` and refresh on change.
- Space counter: say "about X selected" / "X moved to Recently Deleted", never "freed", until iOS empties it (1.1.6 accuracy).
- Screenshots: one 6.9" set is enough; Apple scales it for 6.1".
