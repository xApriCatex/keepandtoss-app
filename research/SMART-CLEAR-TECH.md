# Smart Clear: technical research (2026-11-06)

Scope: on-device detection for Keep & Toss (Expo SDK 58, RN 0.88, iOS 17+, no Mac, EAS builds, TestFlight on a real
iPhone). Nothing leaves the phone.

Confidence key: **[Apple]** = Apple docs read on 2026-11-06. **[Expo]** = Expo v58 docs read on 2026-11-06.
**[Field]** = one developer's published practice, not official. **[Unconfirmed]** = my understanding, not verified
against a primary source this session; check before relying on it. Numbers marked [Field] must be re-tuned on our own
labelled set before they ship.

---

## 0. Recommended architecture (one paragraph)

One local Expo module, `modules/smart-clear` (Swift, classic Module DSL), does everything native: a PhotoKit metadata
pass (subtypes, bursts, favourites, hidden, sizes, in-cloud) that is near-instant, then a Vision pass over small
local thumbnails that computes per asset a feature print (768 floats), a tiny pixel hash, a sharpness score and a
darkness score, stored in a SQLite/flat-file cache keyed by `localIdentifier + modificationDate + revision`. Grouping
(time window, then feature distance with complete-linkage, size cap) runs in Swift on the cached vectors and returns
compact groups to JS. JS only receives progress events and final group lists (ids + scores), never vectors. The scan
runs in the foreground with a progress bar and resumes incrementally; on iOS 26+ it is wrapped in a
`BGContinuedProcessingTask` so it survives the user leaving the app. All deletion goes through PhotoKit, which shows
Apple's own confirmation and moves items to Recently Deleted (30 days).

---

## 1. Vision

### 1a. Feature prints (similar / near-duplicate)

- **API, iOS 17-compatible path (use this, since min target is 17):** `VNGenerateImageFeaturePrintRequest`, run with
  `VNImageRequestHandler(cgImage:orientation:options:)`, result `VNFeaturePrintObservation`, compare with
  `computeDistance(_:to:) throws` (writes the distance into an `inout Float`). Lower = more similar.
  https://developer.apple.com/documentation/vision/vnfeatureprintobservation/computedistance(_:to:)
- **Revisions:** `VNGenerateImageFeaturePrintRequestRevision2` exists from iOS 17 [Apple]
  (https://developer.apple.com/documentation/vision/vngenerateimagefeatureprintrequestrevision2). Revision 2 output is
  a normalised 768-float vector with distances in 0.0-2.0 (max seen 1.4); revision 1 was 2048 floats with distances up
  to ~40 [Field: MWM Medium post, https://medium.com/@MWM.io/apples-vision-framework-exploring-advanced-image-similarity-techniques-f7bb7d008763 ;
  verny-tran/PhotoClustering used threshold 10.0 on rev 1]. Distance is plain Euclidean [Field, same post].
  **Pin `request.revision = VNGenerateImageFeaturePrintRequestRevision2` explicitly** and store the revision with
  every cached vector: comparing prints from different revisions throws error 12 "The revision of the observations do
  not match" (https://developer.apple.com/forums/thread/732876). Thresholds tuned on iOS 16 (rev 1) do not carry over.
- **Swift Vision API (iOS 18+):** `GenerateImageFeaturePrintRequest` (struct, `init(_ revision: Revision?)`,
  `cropAndScaleAction`, `perform(on: CGImage | CVPixelBuffer | URL | Data | CIImage, orientation:) async throws`),
  result `FeaturePrintObservation` with `data: Data`, `elementCount: Int`, `elementType`, and
  `distance(to:) throws -> Double` [Apple]
  (https://developer.apple.com/documentation/vision/generateimagefeatureprintrequest ,
  https://developer.apple.com/documentation/vision/featureprintobservation). It can wrap a VN observation
  (`init(VNFeaturePrintObservation)`). **Recommendation:** use the VN* classes for everything that must work on
  iOS 17; use the Swift structs only for the iOS 18-only aesthetics request behind `#available(iOS 18, *)`. Do not
  mix the two for feature prints (one code path, one cache format).
- **Thresholds people use (rev 2, iOS 17+):**
  - 0.30 merged via union-find, "best balance between same moment and similar but different" [Field: dev.to,
    https://dev.to/zoomapps/finding-duplicate-photos-on-iphone-without-uploading-a-single-one-1okg].
  - 0.35 default; 0.2 missed real duplicates; 0.5 grouped unrelated photos of the same scene. Tuned on a few hundred
    hand-labelled pairs, 35k-photo library [Field: ShutterSlim,
    https://shutterslim.com/blog/2026/01/18/vision-framework-image-similarity/].
  - 0.5 used by one author as the near-duplicate cut-off [Field: Better Programming Medium].
  - **Our plan:** start "similar" at 0.30-0.35 and calibrate on ~300 labelled pairs from the owner's library;
    expose "stricter / looser" in settings rather than a raw number. "Near-identical" (re-saved, resized copies) is
    expected far lower (< ~0.1) [Unconfirmed: no source gives a number; measure].
- **Input size:** feed small thumbnails. dev.to fed 160x160 and reports ~30% faster loading, since Vision resamples to
  its own input size anyway [Field]. The model's internal input size is not documented [Unconfirmed]; 299-360 px on
  the long side is a safe default (also good enough for blur/dark scores). Leave `imageCropAndScaleOption` at default
  and keep it constant: changing it changes the vectors [Unconfirmed, but follows from how the request works].
- **Speed / memory:** Apple publishes no per-image time. No credible benchmark was found for this request
  [searched; none]. One forum poster: all-pairs `computeDistance` over 5,000 images took ~10 s (O(n^2))
  (https://developer.apple.com/forums/thread/774536). Memory: batch 50 images inside `autoreleasepool`, otherwise
  large libraries ran out of memory; Vision on the **simulator returns identical vectors** (all distances 0), so
  detect collapsed embeddings and only trust device results [Field: dev.to]. **Action:** time the pilot build on the
  owner's iPhone (log ms per image for thumbnail fetch, print, sharpness) before promising scan times.

### 1b. Aesthetics (best-shot ranking, "utility" photos), iOS 18+

- VN class `VNCalculateImageAestheticsScoresRequest` / Swift `CalculateImageAestheticsScoresRequest`, result
  `ImageAestheticsScoresObservation` with `overallScore: Float` and `isUtility: Bool`; iOS 18.0+ [Apple]
  (https://developer.apple.com/documentation/vision/imageaestheticsscoresobservation). `overallScore` "incorporates
  aesthetic score, failure score, and utility labels", range -1 (not desirable) to 1 (most desirable) [Apple header,
  via https://createwithswift.com/scoring-the-aesthetics-of-an-image-with-the-vision-framework]. `isUtility` marks
  images that are "not necessarily of poor image quality, but may not have memorable or exciting content"
  (receipts, whiteboards, documents, screenshots-like shots) [Apple].
- Does not run on the simulator [Field: apple_vision_aesthetics plugin]. Irrelevant for us (device only anyway).
- **Use:** primary "best in group" signal on iOS 18+; `isUtility` feeds a "Documents & receipts" bucket together with
  classification. On iOS 17 fall back to sharpness + face quality + resolution.

### 1c. Documents / receipts

- `VNClassifyImageRequest` (on-device taxonomy; rev 1 has 1,303 identifiers [Field: objc2-vision docs]). Get the exact
  label strings at runtime with `supportedIdentifiers()` (instance method, iOS 15+) and filter for document-like
  labels [Apple: https://developer.apple.com/documentation/vision/vnclassifyimagerequest/supportedidentifiers()].
  **Whether labels named "document" / "receipt" exist is [Unconfirmed]**: no source listed them. First build: log
  `supportedIdentifiers()` once on the device, pick the labels, then hard-code that list.
- Combine with `isUtility` (iOS 18+). Optional cross-check: `VNRecognizeTextRequest` with `.fast` level and count
  characters (lots of text = document). Treat this bucket as "review", never auto-select.

### 1d. Faces (best portrait in a group)

- `VNDetectFaceCaptureQualityRequest` sets `VNFaceObservation.faceCaptureQuality` 0-1; closer to 1 = "better lit,
  sharper, and more centrally positioned"; revisions 1 and 2 (iOS 13+) [Apple]
  (https://developer.apple.com/documentation/vision/vndetectfacecapturequalityrequest). Apple's WWDC19 guidance is
  that the score is meant for comparing captures of the **same person/scene**, not as an absolute quality bar
  [Unconfirmed: from memory of WWDC19 "Understanding Images in Vision Framework"; matches how we use it].
- Run it only on members of similar groups (not the whole library) to save time. Score per photo = max (or mean) over
  faces; photos without faces get a neutral score.

### 1e. Best-in-group score (what others ship)

- dev.to: face capture quality 0.35, Laplacian sharpness 0.30, log resolution 0.15, eyes open/smile 0.15, newer 0.05.
- ShutterSlim: sharpness 0.25, face 0.30, composition 0.15, resolution 0.20, recency 0.10; "sometimes wrong but right
  often enough that review becomes quick confirmation".
- **Ours:** iOS 18+: aesthetics overallScore 0.40, face quality 0.25, sharpness 0.20, resolution 0.10, edited/favourite
  bonus 0.05. iOS 17: drop aesthetics and re-normalise. A favourite or edited photo is always the pick (user signal
  beats any model).

---

## 2. Blur and dark detection

- **Method:** variance of the Laplacian on a grayscale thumbnail (the standard measure, Pech-Pacheco et al. 2000;
  popularised by PyImageSearch with threshold 100 on 8-bit OpenCV values,
  https://pyimagesearch.com/2015/09/07/blur-detection-with-opencv/). On iOS, two proven routes:
  - Accelerate: `vImageConvolve_PlanarF` (or `_Planar8`) with a 3x3 Laplacian kernel on a Planar8/PlanarF luminance
    buffer from the thumbnail, then `vDSP_meanv` / `vDSP_measqv` (or `vDSP_normalize`) for mean and variance. CPU,
    cheap at 300 px. [Unconfirmed exact function choice; all are standard Accelerate APIs.]
  - Metal Performance Shaders: `MPSImageLaplacian` then `MPSImageStatisticsMeanAndVariance` (Stack Overflow recipe).
    One commenter got values ~1-5 instead of OpenCV's 0-500 scale because of the texture format: normalise
    consistently. Not needed for 300 px images; Accelerate is simpler and has no GPU background limits.
- **Reliability and pitfalls:**
  - Bokeh portraits, night shots, fog, minimalist sky/wall shots score "blurry" on a global variance. Fix proven in
    kirz_blurry_image_detector: split into a 3x3 tile grid and score by the **sharpest tile**
    (https://pub.dev/documentation/kirz_blurry_image_detector/latest/). Its threshold (0.02) is on its own normalised
    scale; do not copy it.
  - Score depends on thumbnail size and resampling: fix one size (e.g. 360 px long side) for all photos.
  - No universal threshold; calibrate on 100-500 labelled photos (blur_check docs). Low-texture scenes are misread.
  - Skip `depthEffect` (Portrait mode) photos from the blur bucket, or use the sharpest-tile rule; never flag
    favourites.
  - Best used **relatively** inside a similar group (pick the sharpest) and only conservatively library-wide
    ("very blurry" bucket, review only).
- **Dark / accidental shots:** mean luminance of the thumbnail (`vDSP_meanv` on the luminance plane) below ~0.08-0.10
  of full scale AND low variance = pocket/black shot [Unconfirmed thresholds: my starting point, calibrate]. Exclude
  night-mode shots that have a bright point source by also requiring the 99th percentile to be low. Also cheap
  accident signals: very short duration video (< 1-2 s), photo taken within the same second as another of a near-black
  frame.
- `VNCalculateImageAestheticsScoresRequest` already folds a "failure score" into `overallScore` (iOS 18+); a very low
  overallScore is a second vote for blur/dark/accidental [Apple wording; the cut-off is Unconfirmed].

---

## 3. PhotoKit facts

- **Bursts:** `PHAsset.burstIdentifier: String?` shared by a burst sequence [Apple,
  https://developer.apple.com/documentation/photos/phasset/burstidentifier]. Default fetches return only the
  representative; `PHAsset.representsBurst`, `burstSelectionTypes` (`.autoPick`, `.userPick`) tell you which were
  picked. Members: `PHAsset.fetchAssets(withBurstIdentifier:options:)`, or set `PHFetchOptions.includeAllBurstAssets
  = true` [Apple See-Also; option names from PhotoKit headers, Unconfirmed this session]. Burst cleanup = keep the
  user/auto pick(s), suggest the rest.
- **Subtypes:** `PHAsset.mediaSubtypes` (`PHAssetMediaSubtype` option set): `.photoScreenshot`, `.photoLive`,
  `.photoHDR`, `.photoPanorama`, `.photoDepthEffect`, `.videoScreenRecording` (iOS 15+ [Unconfirmed version]),
  `.videoHighFrameRate`, `.videoTimelapse`, `.videoCinematic`, `.spatialMedia` (newer). Expo v58's `MediaSubtype` string
  list mirrors these: animation, depthEffect, hdr, highFrameRate, livePhoto, panorama, screenRecording, screenshot,
  spatialMedia, stream, timelapse, videoCinematic [Expo].
  Screenshots: predicate fetch is fastest: `PHFetchOptions.predicate = NSPredicate(format: "(mediaSubtypes & %d) != 0",
  PHAssetMediaSubtype.photoScreenshot.rawValue)` [Unconfirmed that PhotoKit accepts bitwise predicates on
  mediaSubtypes; widely used in practice; fall back to filtering in a loop].
- **Favourites / hidden:** `PHAsset.isFavorite`, `PHAsset.isHidden`; hidden assets are excluded unless
  `PHFetchOptions.includeHiddenAssets = true`. Rule: never suggest favourites; leave hidden out entirely.
- **File size:** `PHAssetResource.assetResources(for:)` lists resources (`.photo`, `.video`, `.pairedVideo` for the
  Live Photo movie, `.fullSizePhoto` / `.fullSizeVideo` for edits, `.adjustmentData`, `.photoProxy`).
  - `value(forKey: "fileSize")` (KVC): Apple DTS (Quinn) says `value(forKey:)` is public so review is unlikely to
    flag it, but **"Don't use key-value-coding (KVC) APIs to access implementation details of Apple's public
    classes"**; it may be caught at ingestion and can vanish in any OS release
    (https://developer.apple.com/forums/thread/771861). Many cleaners ship it anyway [Field].
  - **Public API now exists:** `PHAssetResource.dataSize: Int?`, **iOS 27.0+**; `nil` = unknown, not zero [Apple,
    https://developer.apple.com/documentation/photos/phassetresource/datasize-5lxva].
  - **Recommendation:** `if #available(iOS 27, *) { dataSize }` else KVC `fileSize` guarded with
    `responds(to:)`-style checks and a type check (`as? Int64`), and if both fail, estimate (photos: pixels x
    ~0.3-0.5 bytes for HEIC [Unconfirmed]; videos: duration x typical bitrate). Always label totals "about" /
    "estimated". Do **not** use `PHAssetResourceManager.requestData` to measure (it reads/downloads the whole file).
  - Live Photo extra cost = size of the `.pairedVideo` resource (typically a 2-3 s HEVC clip, a few MB
    [Unconfirmed typical size]).
- **iCloud-only ("Optimise iPhone Storage") assets:** request with `PHImageRequestOptions.isNetworkAccessAllowed =
  false` (default). If the image is nil and `info[PHImageResultIsInCloudKey] == true`, the data is not local; asking
  again with network allowed downloads it [Apple: isNetworkAccessAllowed / PHImageResultIsInCloudKey docs;
  https://swiftjectivec.com/iCloud-Photo-Handling/]. Even optimised assets usually keep a small local thumbnail
  (a ~342x256 local derivative reported on old iOS [Field, 2016 OpenRadar 25181601]), and `deliveryMode =
  .opportunistic` may deliver a degraded result first (`PHImageResultIsDegradedKey == true`) [Apple key; behaviour
  details Unconfirmed]. Expo v58 exposes `Asset.getIsInCloud()` which "does not trigger a download" [Expo].
  - **Policy:** never download for scanning (privacy, data, battery). Scan whatever local thumbnail exists with
    `deliveryMode = .fastFormat` or `.highQualityFormat` + `isNetworkAccessAllowed = false`; if nothing local, skip
    and count as "N photos in iCloud not scanned". Apple's own Duplicates detection also skips optimised photos
    [Field: secondhand report of Apple's note]. Storage freed by deleting iCloud-only items is mostly iCloud space,
    not phone space: say so in the UI.
- **Thumbnails at scale:** use one `PHImageManager.default()` (or `PHCachingImageManager` only for the on-screen grid
  with `startCachingImages`) and `requestImage(for:targetSize:contentMode:options:)` with
  `isSynchronous = true` inside a background worker queue, `deliveryMode = .highQualityFormat` (one callback),
  `resizeMode = .fast`, targetSize ~360x360 px (pixels, not points), `contentMode = .aspectFit`. Synchronous requests
  on a background queue give one predictable callback per asset and simple batching [Unconfirmed as "the" best
  pattern; it is the common one]. `PHCachingImageManager` pre-caching is for scrolling UIs and wastes memory in a
  scan.
- **Change observer:** `PHPhotoLibrary.shared().register(_:)` with `PHPhotoLibraryChangeObserver.photoLibraryDidChange(_:)`
  and `changeDetails(for: fetchResult)` (inserted/removed/changed) to update cache and groups live. Expo's listener
  reports `hasIncrementalChanges == false` when the user changed limited-access selection [Expo].
- **Limited access:** with `.limited` authorization the fetch returns only the user-picked assets; duplicates of a
  picked photo that were not picked are invisible. Show a banner "Smart Clear can only see the N photos you shared"
  with a button calling `presentLimitedLibraryPicker` (Expo: `MediaLibrary.presentPermissionsPicker()`) [Expo]. Never
  nag (5.1.1(iv)).
- **Deleting:** `PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.deleteAssets(ids) }` shows Apple's
  system confirmation sheet and moves items to Recently Deleted for 30 days [well-established PhotoKit behaviour;
  Expo docs for `Asset.delete(assets)` do not mention it]. Batch deletes into one call so the user confirms once.

---

## 4. Exact duplicates

- **Apple's definition:** Photos' Duplicates collection lists "identical image files and similar photos" (e.g. same
  photo resized/re-saved, different metadata); merging keeps one, combines "the highest quality version and all of the
  relevant data" (metadata, albums) and sends the rest to Recently Deleted. Detection runs only when the iPhone is
  locked and charging, and optimised iCloud photos are not indexed [Field: secondhand reports of Apple's support text,
  MacRumors https://www.macrumors.com/2022/09/28/apple-explains-why-photos-duplicates-no-show/ ; official page
  https://support.apple.com/guide/iphone/merge-duplicate-photos-and-videos-iph1978d9c23/ios could not be read by the
  fetcher]. Apple's exact algorithm is not public. Rotated copies reportedly are not matched [Field].
- **Our method (two tiers):**
  1. Cheap pre-filter: same `pixelWidth x pixelHeight` (or same aspect ratio) and creation dates within a few seconds,
     or identical creation date (re-imported copies).
  2. **Pixel hash** of a fixed small thumbnail: 64-bit dHash (9x8 grayscale, compare adjacent pixels) plus an exact
     hash (e.g. SHA-256 of a 32x32 8-bit grayscale render). Exact-hash match = "identical"; dHash Hamming <= 2-4 AND
     feature-print distance very small = "same photo, different file". Never hash the original file: metadata/EXIF
     edits change file bytes but not pixels [Unconfirmed thresholds; dHash is the standard approach
     (https://www.hackerfactor.com/blog/index.php?/archives/529-Kind-of-Like-That.html)].
- **Pitfalls:** pHash/dHash threshold too loose turns burst/similar shots into "duplicates" (Osprey issue #26,
  https://github.com/TomasGC/Osprey/issues/26); edited vs unedited versions are one asset in PhotoKit (no duplicate);
  RAW+JPEG pairs are one asset with two resources, not duplicates; Live Photo still vs saved still from a Live Photo
  are true duplicates but differ in size; thumbnails of HDR/edited photos may differ slightly by render, so always
  render with identical options. "Exact duplicate" groups may be pre-selected (keep the oldest or the one in more
  albums/favourite); everything else is review-first.

---

## 5. Grouping similar photos

- **Proven pattern:** sort by `creationDate`; cut into time sessions where the gap between consecutive photos exceeds
  a window (ShutterSlim: 10 minutes; 35k photos -> ~5,300 clusters, median 2-3, largest 379; pairs dropped from ~600M
  to a few hundred thousand) [Field]. dev.to buckets by month instead (coarser, more pairs) [Field]. Then compute
  feature distances only inside each session.
- **Avoid chaining:** union-find on "distance <= t" (dev.to) chains A~B~C~D into one group where A and D differ.
  Use **complete-linkage** (a photo joins a group only if within t of every member, or of the group's medoid with a
  tighter t), or build groups greedily around the best-ranked seed. Cap group size (e.g. 20-30) and split large
  sessions (weddings) into sub-windows of ~2-5 minutes before comparing [design recommendation; Gemini Photos'
  internals are not published: Unconfirmed how they do it].
- **Compute cost:** inside a 379-photo session, all pairs is ~71k distances, trivial. Do distances on raw `[Float]`
  with vDSP (`vDSP_distancesq` or dot products using ||a-b||^2 = ||a||^2 + ||b||^2 - 2a.b) instead of 71k
  `computeDistance` calls [Unconfirmed speed gain; mathematically identical for Euclidean distance, verify parity on
  device on 100 pairs]. Feature-print `data` is extractable from `VNFeaturePrintObservation.data` (`elementCount`,
  `elementType` float) for caching.
- **Also group:** bursts (by `burstIdentifier`, no ML needed); screenshots taken within seconds of each other
  (feature distance on screenshots is high-variance; use pixel hash).

---

## 6. Scanning: foreground, background, incremental

- **Foreground scan with progress (primary).** Native worker on a serial background `DispatchQueue` /
  `OperationQueue` (QoS `.utility`), batches of 50 in `autoreleasepool`, progress event every ~100 assets or 250 ms
  (throttled so the RN bridge and UI stay smooth). Keep the screen awake only while the Smart Clear screen is shown.
- **iOS 26+: `BGContinuedProcessingTask`** [Apple, https://developer.apple.com/documentation/backgroundtasks/performing-long-running-tasks-on-ios-and-ipados]:
  submitted from the foreground in response to a tap; system shows a Live Activity with `title`/`subtitle`; the app
  must update `task.progress` (`ProgressReporting`) or the system may terminate it as stuck; `expirationHandler` fires
  when the user cancels; `strategy = .queue` (default) or `.fail`; Vision/Core Image/Accelerate CPU work allowed in
  background; GPU needs the `com.apple.developer.background-tasks.continued-processing.gpu` entitlement plus
  `BGTaskScheduler.supportedResources.contains(.gpu)` (not needed: our work is CPU/ANE-light). Identifier must be
  prefixed with the bundle ID. Swiping the app away cancels it silently. Info.plist: identifiers must be listed in
  `BGTaskSchedulerPermittedIdentifiers` (wildcard suffix allowed for continued tasks) [Unconfirmed detail; set via
  `app.json` `ios.infoPlist`]. `register(forTaskWithIdentifier:using:launchHandler:)` must happen before `submit`.
- **`BGProcessingTask` (iOS 13+)** for "finish indexing overnight": runs only when the system decides (typically
  charging + idle), `requiresExternalPower = true`; good for incremental top-ups, not for a scan the user is waiting
  on. Same Info.plist key, plus `UIBackgroundModes: processing` [well-established; Unconfirmed in this session].
- **Incremental cache:** key = `localIdentifier`; invalidate when `modificationDate` changes or Vision revision
  changes. Store: feature print (768 x Float32 = 3 KB; 50k photos = ~150 MB if kept as raw floats; store as Float16
  to halve it [Unconfirmed accuracy impact: test]), pixel hash, sharpness, luminance, face score, aesthetics, size.
  Use SQLite (single file in Application Support, excluded from iCloud backup with `isExcludedFromBackup`) [design
  recommendation]. ShutterSlim reports rescans of a mostly unchanged library under a minute [Field].
- **Thermal and battery:** read `ProcessInfo.processInfo.thermalState` (`.nominal`, `.fair`, `.serious`, `.critical`
  [Apple]) and observe `ProcessInfo.thermalStateDidChangeNotification`; at `.serious` slow down (sleep between
  batches), at `.critical` pause and tell the user. Also pause on `isLowPowerModeEnabled` unless the user taps
  "Scan anyway" [Unconfirmed: notification names from memory, standard Foundation].
- **Time for 10k-50k photos:** no published figure for this pipeline. Rough estimate to verify on the pilot:
  thumbnail ~2-5 ms + feature print ~5-15 ms + blur/dark ~1 ms per photo on an A15-A18 phone = ~10-20 ms/photo, so
  10k ~2-4 min, 50k ~8-17 min, first scan only [Unconfirmed estimate]. Metadata-only buckets (screenshots, screen
  recordings, large videos, bursts, Live Photo sizes) are seconds even for 50k and should be shown first, while
  the Vision pass fills in similar/blurry.

---

## 7. Expo Modules API (no Mac)

- **Create:** `npx create-expo-module@latest --local` in `app/` creates `modules/<name>/` with `ios/`, `android/`,
  `src/`, `expo-module.config.json`, `index.ts` [Expo, https://docs.expo.dev/modules/get-started/]. The template also
  generates an `ios/<Name>.podspec` [Unconfirmed listing; check after generating]. Delete `android/` and set
  `"platforms": ["apple"]` in `expo-module.config.json` if iOS only [Unconfirmed key value; check the generated
  file].
- **How EAS picks it up:** the project uses CNG (no `ios/` folder committed), so EAS runs prebuild, and Expo
  autolinking includes local modules from `modules/` by default [Unconfirmed default dir name; verify on Windows with
  `npx expo-modules-autolinking resolve --platform ios` which should list the module]. No `pod install` locally needed.
  Any Swift change = a new EAS build; JS changes ship via the dev client / Metro, so build a **development client**
  (`expo-dev-client`, `eas build --profile development --platform ios`) once per native change and iterate JS live.
- **Swift API (classic DSL, stable; use this):** `public class SmartClearModule: Module { public func definition() ->
  ModuleDefinition { Name("SmartClear"); Events("onScanProgress"); AsyncFunction("scanLibrary") { (opts: ScanOptions,
  promise: Promise) in ... } } }`. AsyncFunction native code runs off the JS thread by default; `.runOnQueue(.main)`
  only for UI [Expo, https://docs.expo.dev/modules/module-api/]. Events: `sendEvent("onScanProgress", ["done": n,
  "total": t])` with `[String: Any?]` payload [Expo]. Arguments: primitives, arrays, dictionaries, `Record` structs
  with `@Field`, `Enumerable` enums; Swift `Data` maps to `Uint8Array` [Expo].
  - Do the heavy loop on our own serial `DispatchQueue`, resolve the promise when done, and make the scan cancellable
    (`AsyncFunction("cancelScan")` sets a flag).
  - **Expo Modules 2.0** (`@JS` methods, Swift `async`, typed `@Event`) is beta in SDK 58; classic DSL keeps working
    and both can coexist [Expo blog, https://expo.dev/blog/an-early-look-at-expo-modules-2-0]. Stay on the classic
    DSL until 2.0 is stable.
  - **Returning data efficiently:** never send vectors to JS. Return group lists as arrays of small records
    `{ kind, ids: string[], bestId, bytes, scores }`, paged (e.g. `getGroups(kind, offset, limit)`), since every value
    crosses the bridge as a JS object. Large numeric blobs, if ever needed, as `Data` -> `Uint8Array`.
  - Swift concurrency inside AsyncFunction: the classic docs only document closure + `Promise`; Swift `async`
    closures in the classic DSL are [Unconfirmed] - use Promise to be safe.
- **No Mac pitfalls:** Swift compile errors only appear in the EAS build log ("Run fastlane" / Xcode step): keep the
  Swift small, compile often, and read the log. Guard iOS 18/26/27 APIs with `#available` (min target 17; deployment
  target set via `expo-build-properties` `ios.deploymentTarget` [Unconfirmed whether already set in this app]).
  Write pure-Swift logic (grouping, hashing, thresholds) so it could later be unit-tested, but realistically test it
  via the JS side plus on-device debug screens.
- **Jest:** put `mocks/SmartClear.ts` in the module folder, exporting mock implementations; `jest-expo` uses them when
  code calls `requireNativeModule` [Expo, https://docs.expo.dev/modules/mocking/]. Or `jest.mock('../modules/smart-clear',
  () => ({ scanLibrary: jest.fn().mockResolvedValue(...) }))`. `npx expo-modules-test-core generate-ts-mocks` needs
  SourceKitten (`brew`, Mac only) - write mocks by hand. Keep grouping/ranking logic testable by also running a TS
  twin of the threshold/ranking rules on fixture data (scores in, groups out) - or keep that logic in TS entirely and
  have Swift return per-asset scores plus pairwise candidate edges.
- **What expo-media-library v58 already gives (no native code needed)** [Expo,
  https://docs.expo.dev/versions/latest/sdk/media-library/]: new `Asset` class with `getMediaSubtypes()`,
  `getIsInCloud()` (no download), `getLivePhotoVideoUri()`, `getFavorite()`/`setFavorite()`, `getExif()`,
  `getOrientation()`, `getDuration()`, `getWidth()/getHeight()`, `getCreationTime()`, static `Asset.delete(assets)`;
  `Query` builder (`eq`, `within`, `gt/lt`, `orderBy`, `limit`, `offset`, `exe()`, `exeForMetadata()`) on fields
  `CREATION_TIME, DURATION, HEIGHT, IS_FAVORITE, MEDIA_TYPE, MODIFICATION_TIME, WIDTH`; old `getAssetsAsync` only via
  `expo-media-library/legacy`. **Not exposed:** burst id/members, file size, hidden flag, subtype filtering in queries
  (subtypes are per-asset calls: slow for 50k), any Vision. So: screenshots/Live Photos/screen recordings could be done
  in JS for small libraries, but per-asset async calls over 50k assets are too slow; do the metadata pass natively.

---

## 8. App Review risks (cleaner apps)

Guidelines text read 2026-11-06, https://developer.apple.com/app-store/review/guidelines/ :
- **1.1.6 False information and features** ("inaccurate device data or trick/joke functionality"): never show fake
  "junk", "virus", "system storage" or "battery" readings. Only report what we measured.
- **2.3.1(a) Accurate metadata:** misleading marketing "such as iOS-based virus and malware scanners" is removal
  grounds. Do not claim "boost", "speed up", "clean junk", "optimise iPhone". Describe exactly: finds duplicates,
  similar shots, blurry photos, screenshots, large videos; deletion moves them to Recently Deleted.
- **4.3(b) Spam:** cleaner apps are a saturated category; 2026 update says low-effort apps in saturated categories
  may be refused or pulled (https://macrumors.com/2026/06/09/app-store-guidelines-low-quality-apps/). Our
  differentiation for review notes: swipe-review core, fully on-device, no account, Recently Deleted safety, honest
  estimates. Put it in Notes for Review with specificity (2.3.1(a) requires it).
- **5.1.1:** privacy policy in-app and in ASC; purpose string (`NSPhotoLibraryUsageDescription`) must "clearly and
  completely describe" use, e.g. "Keep & Toss scans your photos on this iPhone to find duplicates, similar and blurry
  shots. Photos never leave your device."; paid features must not depend on granting access (5.1.1(ii)) - with limited
  access the app must still work; no manipulating users into full access (5.1.1(iv)). Privacy label: "Data Not
  Collected" only if truly nothing (including analytics/crash SDKs) leaves the device.
- **2.5.4 / 2.4.2:** background processing only for its real purpose; `BGContinuedProcessingTask` only after a user
  tap, with honest progress.
- **Storage-claim wording (house rules, from the above):** say "about 3.2 GB" / "up to 3.2 GB", computed from actual
  resource sizes; say "freed after you empty Recently Deleted" (space is not freed for 30 days otherwise) and "iCloud
  storage" vs "iPhone storage" for iCloud-only items; never fake urgency ("Your iPhone is full!") or system-alert
  styling; no "free up X GB" in screenshots unless the screenshot shows a real scan. [Wording rules are my
  recommendation derived from 1.1.6 / 2.3.1; Apple publishes no cleaner-specific wording rule.]
- Paywall: Smart Clear may be a paid feature, but the scan results must not be fake teasers (e.g. "1,240 duplicates
  found" before scanning).

---

## Open items to verify on the first TestFlight build

1. Log `VNClassifyImageRequest().supportedIdentifiers()` and pick document/receipt labels.
2. Time per stage per photo on the owner's iPhone; memory peak over 5k photos.
3. Label 300 pairs to set the similar threshold; 200 photos for blur/dark thresholds.
4. Check KVC `fileSize` returns sane values on iOS 17/18/26 and matches `dataSize` on iOS 27.
5. Confirm `includeAllBurstAssets` and the mediaSubtypes predicate behave as described.
6. Confirm local-module autolinking with `npx expo-modules-autolinking resolve --platform ios` before the first EAS
   build.
