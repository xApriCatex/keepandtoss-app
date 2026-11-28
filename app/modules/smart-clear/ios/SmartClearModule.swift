// Keep & Toss Smart Clear: on-device scoring of the photo library. Nothing leaves the phone.
//
// Three passes, each resumable from the cache in Application Support/SmartClear (excluded from backup):
//   metadata  every photo and video: date, size, favourite, burst, kind (cheap, a second or two)
//   compare   every still that is on the phone: a 360 px thumbnail -> sharpness, brightness, 64-bit hash,
//             feature print (iOS 17+, revision 2) and Apple's aesthetics score (iOS 18+)
//   faces     only photos that ended up in a set or a burst: best face capture quality, and "edited"
// Pairs (similar neighbours in time, and likely copies anywhere) are recomputed from the cached prints each scan.
// JS owns every decision (src/lib/smartclear/piles.ts); this file only measures.

import Accelerate
import ExpoModulesCore
import Photos
import UIKit
import Vision

// Bump when any measurement below changes: every cached score is then measured again.
private let REV = 1
private let PRINT_FLOATS = 768
private let PRINT_BYTES = PRINT_FLOATS * MemoryLayout<Float>.size
private let THUMB: CGFloat = 360
// Same values as src/lib/smartclear/thresholds.ts. The scanner only uses them to decide which pairs to report.
private let SIMILAR: Float = 0.30
private let COPY: Float = 0.05
private let COPY_BITS = 2
private let SESSION_MS: Double = 10 * 60_000
private let NEIGHBOURS = 40
private let BIG_BUCKET = 300
private let SAVE_SECONDS: Double = 15
// A library that would produce more pairs than this stops adding them (and says so in the report), never runs out of memory.
private let PAIR_BUDGET = 200_000

/// A face pass that ran; quality is nil when there was no face.
private struct Face {
  let quality: Double?
}

private enum ScanStop: Error {
  case cancelled
  case hot
}

public class SmartClearModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SmartClear")
    Events("onProgress")

    OnCreate {
      SmartScanner.shared.emit = { [weak self] body in
        self?.sendEvent("onProgress", body)
      }
    }

    AsyncFunction("scan") { (force: Bool, promise: Promise) in
      SmartScanner.shared.scan(force: force) { status in
        promise.resolve(status)
      }
    }

    AsyncFunction("cancel") {
      SmartScanner.shared.cancel()
    }

    AsyncFunction("load") { () -> [String: Any] in
      return SmartScanner.shared.load()
    }

    AsyncFunction("check") { (ids: [String], deep: Bool, promise: Promise) in
      // Without access nothing can be seen, which must not read as "those photos are gone".
      if !Library.allowed() {
        promise.reject("E_ACCESS", "Photos cannot be read.")
        return
      }
      promise.resolve(Library.check(ids: ids, deep: deep))
    }

    AsyncFunction("remove") { (ids: [String], promise: Promise) in
      Library.remove(ids: ids) { status, gone in
        promise.resolve(["status": status, "ids": gone])
      }
    }

    AsyncFunction("frame") { (id: String, px: Int, fresh: Bool, promise: Promise) in
      FrameStore.shared.frame(id: id, px: px, fresh: fresh) { url in
        if let url = url {
          promise.resolve(url)
        } else {
          promise.reject("E_FRAME", "That photo could not be read.")
        }
      }
    }
  }
}

// ---- cache ----

private struct Entry: Codable {
  var mod: Double
  var rev: Int
  var sharp: Double?
  var luma: Double?
  var peak: Double?
  var aes: Double?
  var utility: Bool?
  var hash: String?
  var slot: Int?
  var faceDone: Bool?
  var face: Double?
  var edited: Bool?
  /// 0 = no prints, 1 = prints, 2 = prints and aesthetics (what the iOS that measured it could do).
  var caps: Int?
}

private struct CacheFile: Codable {
  var v: Int
  var rev: Int
  /// The prints file these slots point into. Compaction writes a new file under a new name, then this cache.
  var prints: String
  var entries: [String: Entry]
}

private struct Meta {
  let asset: PHAsset
  let id: String
  let time: Double
  let mod: Double
  let w: Int
  let h: Int
  let video: Bool
  let duration: Double
  let fav: Bool
  let burst: String?
  let burstPick: Bool
  let hidden: Bool
  let screenshot: Bool
  let screenRec: Bool
  let depth: Bool
  let live: Bool
  let slomo: Bool
  /// Videos only (stills read it when measured): an edited video is never suggested for the bin.
  let videoEdited: Bool?
}

private final class Box<T>: @unchecked Sendable {
  var value: T
  init(_ v: T) { value = v }
}

final class SmartScanner {
  static let shared = SmartScanner()

  var emit: (([String: Any]) -> Void)?

  private let queue = DispatchQueue(label: "app.keepandtoss.smartclear", qos: .utility)
  private let lock = NSLock()
  // Photos pictures in a row that got no answer in time; only the scan queue touches it. Three in a row means the
  // Photos service has stopped answering, and the scan ends as "Couldn't finish" instead of waiting on every photo.
  private var silent = 0
  private let SILENT_LIMIT = 3
  // Guarded by lock.
  private var running = false
  private var cancelled = false
  private var snapScored: [[String: Any]] = []
  private var snapPairs: [[Any]] = []
  private var snapReport: [String: Any] = [:]
  private var snapReady = false
  private var lastEmit = Date.distantPast

  // Scan queue only.
  private var entries: [String: Entry] = [:]
  private var cloud = Set<String>()
  private var printSlots = 0
  private var printHandle: FileHandle?

  private let dir: URL
  private var cacheURL: URL { dir.appendingPathComponent("cache.json") }
  private var printsName = "prints.bin"
  private var printsURL: URL { dir.appendingPathComponent(printsName) }

  private init() {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSTemporaryDirectory())
    dir = base.appendingPathComponent("SmartClear", isDirectory: true)
    NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil
    ) { [weak self] _ in
      self?.cancel()
    }
  }

  // ---- public ----

  func cancel() {
    lock.lock()
    cancelled = true
    lock.unlock()
  }

  func load() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    if !snapReady { return [:] }
    return ["scored": snapScored, "pairs": snapPairs, "report": snapReport]
  }

  func scan(force: Bool, done: @escaping (String) -> Void) {
    lock.lock()
    if running {
      lock.unlock()
      done("busy")
      return
    }
    running = true
    cancelled = false
    lock.unlock()
    queue.async {
      let status = self.run(force: force)
      self.closePrints()
      self.lock.lock()
      self.running = false
      self.lock.unlock()
      done(status)
    }
  }

  // ---- the scan ----

  private func isCancelled() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelled
  }

  private func run(force: Bool) -> String {
    let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    guard status == .authorized || status == .limited else { return "noaccess" }
    if ProcessInfo.processInfo.thermalState == .critical { return "hot" }
    silent = 0

    var report: [String: Any] = [
      "revision": REV,
      "ios": UIDevice.current.systemVersion,
      "prints": printsSupported(),
      "aesthetics": aestheticsSupported(),
      "limited": status == .limited,
    ]
    var ms: [String: Int] = [:]
    let started = Date()

    // Metadata.
    var t = Date()
    openCache(force: force)
    let metas = fetchAll()
    let live = Set(metas.map { $0.id })
    entries = entries.filter { live.contains($0.key) }
    cloud = []
    ms["metadata"] = Int(Date().timeIntervalSince(t) * 1000)
    var valid = Set<String>()
    for m in metas where isCurrent(entries[m.id], m) { valid.insert(m.id) }
    var pairs = previousPairs(valid: valid)
    publish(metas, pairs: pairs, report: report, ms: ms)
    progress("metadata", metas.count, metas.count, force: true, finished: true)

    // Compare.
    t = Date()
    let stills = metas.filter { !$0.video }
    var measured = 0
    var cached = 0
    var parity: [Float] = []
    var parityPrev: VNFeaturePrintObservation?
    var lastSave = Date()
    for (i, m) in stills.enumerated() {
      if isCancelled() { saveCache(); return "cancelled" }
      if let e = entries[m.id], isCurrent(e, m), e.sharp != nil, e.edited != nil, (e.caps ?? 0) >= capsLevel() {
        cached += 1
      } else {
        let obs = autoreleasepool { measure(m) }
        if silent >= SILENT_LIMIT { saveCache(); return "failed" }
        if let o = obs, parity.count < 20 {
          if let p = parityPrev, let manual = manualDistance(p, o) {
            var vn: Float = 0
            if (try? p.computeDistance(&vn, to: o)) != nil { parity.append(abs(vn - manual)) }
          }
          parityPrev = o
        }
        measured += 1
      }
      if Date().timeIntervalSince(lastSave) > SAVE_SECONDS {
        saveCache()
        lastSave = Date()
      }
      if let stop = pace() { saveCache(); return stop }
      progress("compare", i + 1, stills.count)
    }
    saveCache()
    ms["compare"] = Int(Date().timeIntervalSince(t) * 1000)

    // Pairs.
    t = Date()
    syncPrints()
    do {
      let found = try computePairs(stills)
      pairs = found.pairs
      if found.truncated { report["pairsTruncated"] = true }
      if found.bucketCapped { report["copySearchCapped"] = true }
    } catch ScanStop.hot {
      return "hot"
    } catch {
      return "cancelled"
    }
    ms["pairs"] = Int(Date().timeIntervalSince(t) * 1000)
    publish(metas, pairs: pairs, report: report, ms: ms)
    progress("compare", stills.count, stills.count, force: true, finished: true)

    // Faces and edits, for set and burst members only.
    t = Date()
    var members = Set<String>()
    for p in pairs {
      if let a = p[0] as? String { members.insert(a) }
      if let b = p[1] as? String { members.insert(b) }
    }
    for m in stills where m.burst != nil { members.insert(m.id) }
    let todo = stills.filter { members.contains($0.id) }
    for (i, m) in todo.enumerated() {
      if isCancelled() { saveCache(); return "cancelled" }
      if var e = entries[m.id], e.faceDone != true {
        autoreleasepool {
          if let cg = thumbnail(m.asset).image, let f = bestFace(cg) {
            e.face = f.quality
            e.faceDone = true
          }
        }
        if silent >= SILENT_LIMIT { saveCache(); return "failed" }
        entries[m.id] = e
      }
      if Date().timeIntervalSince(lastSave) > SAVE_SECONDS {
        saveCache()
        lastSave = Date()
      }
      if let stop = pace() { saveCache(); return stop }
      progress("faces", i + 1, todo.count)
    }
    ms["faces"] = Int(Date().timeIntervalSince(t) * 1000)
    compactIfWasteful()
    saveCache(pairs: pairs)
    ms["total"] = Int(Date().timeIntervalSince(started) * 1000)

    report["counts"] = [
      "assets": metas.count,
      "stills": stills.count,
      "measured": measured,
      "cached": cached,
      "cloud": cloud.count,
      "withPrint": entries.values.filter { $0.slot != nil }.count,
      "pairs": pairs.count,
      "faces": todo.count,
    ]
    report["parity"] = ["checked": parity.count, "maxDiff": Double(parity.max() ?? 0)]
    report["memoryMB"] = footprintMB()
    report["thermal"] = thermalName()
    publish(metas, pairs: pairs, report: report, ms: ms)
    progress("faces", todo.count, todo.count, force: true, finished: true)
    return "done"
  }

  /// Slows down on a warm phone or in Low Power Mode, and stops when the phone is too hot.
  private func pace() -> String? {
    let p = ProcessInfo.processInfo
    switch p.thermalState {
    case .critical: return "hot"
    case .serious: Thread.sleep(forTimeInterval: 0.25)
    default: if p.isLowPowerModeEnabled { Thread.sleep(forTimeInterval: 0.05) }
    }
    return nil
  }

  // ---- metadata ----

  private func fetchAll() -> [Meta] {
    let o = PHFetchOptions()
    o.includeAllBurstAssets = true
    o.includeHiddenAssets = false
    o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
    o.predicate = NSPredicate(
      format: "mediaType IN %@", [PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue])
    let result = PHAsset.fetchAssets(with: o)
    var out: [Meta] = []
    out.reserveCapacity(result.count)
    result.enumerateObjects { a, _, _ in
      let s = a.mediaSubtypes
      let video = a.mediaType == .video
      let pick = a.representsBurst
        || a.burstSelectionTypes.contains(.userPick)
        || a.burstSelectionTypes.contains(.autoPick)
      out.append(
        Meta(
          asset: a,
          id: a.localIdentifier,
          time: (a.creationDate?.timeIntervalSince1970 ?? 0) * 1000,
          mod: a.modificationDate?.timeIntervalSince1970 ?? 0,
          w: a.pixelWidth,
          h: a.pixelHeight,
          video: video,
          duration: video ? a.duration : 0,
          fav: a.isFavorite,
          burst: a.burstIdentifier,
          burstPick: a.burstIdentifier != nil && pick,
          hidden: a.burstIdentifier != nil && !a.representsBurst,
          screenshot: s.contains(.photoScreenshot),
          screenRec: s.contains(.videoScreenRecording),
          depth: s.contains(.photoDepthEffect),
          live: s.contains(.photoLive),
          slomo: s.contains(.videoHighFrameRate),
          videoEdited: video
            ? PHAssetResource.assetResources(for: a).contains { $0.type == .adjustmentData } : nil
        ))
    }
    return out
  }

  // ---- measuring one still ----

  /// Measures one photo and stores the result. Returns its feature print (for the parity check), if any.
  private func measure(_ m: Meta) -> VNFeaturePrintObservation? {
    let thumb = thumbnail(m.asset)
    guard let cg = thumb.image else {
      // Only in iCloud: not downloaded, never guessed from a blurry preview. Any other failure is just unmeasured.
      if thumb.inCloud { cloud.insert(m.id) }
      entries[m.id] = nil
      return nil
    }
    guard let g = gray(cg) else {
      entries[m.id] = nil
      return nil
    }
    var e = Entry(mod: m.mod, rev: REV)
    var printOK = false
    var aesOK = false
    e.edited = PHAssetResource.assetResources(for: m.asset).contains { $0.type == .adjustmentData }
    e.sharp = sharpness(g.buf, g.w, g.h)
    let (mean, peak) = brightness(g.buf)
    e.luma = mean
    e.peak = peak
    e.hash = dHash(g.buf, g.w, g.h)

    var obs: VNFeaturePrintObservation?
    if printsSupported() {
      let req = VNGenerateImageFeaturePrintRequest()
      if #available(iOS 17.0, *) { req.revision = VNGenerateImageFeaturePrintRequestRevision2 }
      let handler = VNImageRequestHandler(cgImage: cg, options: [:])
      if (try? handler.perform([req])) != nil, let o = req.results?.first,
        o.elementType == .float, o.elementCount == PRINT_FLOATS, o.data.count == PRINT_BYTES
      {
        if let slot = appendPrint(o.data) {
          e.slot = slot
          printOK = true
        }
        obs = o
      } else if let o = req.results?.first {
        // A print in a shape this build cannot store will come back the same way every time: not worth retrying.
        printOK = !(o.elementType == .float && o.elementCount == PRINT_FLOATS && o.data.count == PRINT_BYTES)
      }
    }
    if #available(iOS 18.0, *) {
      if let a = aesthetics(cg), a.0.isFinite {
        e.aes = (Double(a.0) * 10000).rounded() / 10000
        e.utility = a.1
        aesOK = true
      }
    }
    // The cache records only what really got measured, so a failed print or score is tried again next scan.
    e.caps = printsSupported() && !printOK ? 0 : aestheticsSupported() && !aesOK ? 1 : capsLevel()
    // JSON cannot hold NaN or infinity: an unmeasurable value is left out, never written as a number.
    if let v = e.sharp, !v.isFinite { e.sharp = nil }
    if let v = e.luma, !v.isFinite { e.luma = nil }
    if let v = e.peak, !v.isFinite { e.peak = nil }
    entries[m.id] = e
    return obs
  }

  private func thumbnail(_ a: PHAsset) -> (image: CGImage?, inCloud: Bool) {
    let (out, inCloud, late) = photosPicture(a, side: THUMB, network: false, resize: .exact, limit: 15)
    silent = late ? silent + 1 : 0
    guard let img = out else { return (nil, inCloud) }
    // Upright, at most 360 px on the long side, at scale 1, so every photo is measured on the same grid.
    let pw = img.size.width * img.scale
    let ph = img.size.height * img.scale
    guard pw >= 8, ph >= 8 else { return (nil, false) }
    let k = min(1, THUMB / max(pw, ph))
    let size = CGSize(width: max(8, (pw * k).rounded()), height: max(8, (ph * k).rounded()))
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = 1
    fmt.opaque = true
    let r = UIGraphicsImageRenderer(size: size, format: fmt)
    return (r.image { _ in img.draw(in: CGRect(origin: .zero, size: size)) }.cgImage, false)
  }

  private func gray(_ cg: CGImage) -> (buf: [UInt8], w: Int, h: Int)? {
    let w = cg.width
    let h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h)
    let ok = buf.withUnsafeMutableBytes { p -> Bool in
      guard
        let ctx = CGContext(
          data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
      else { return false }
      ctx.interpolationQuality = .none
      ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    return ok ? (buf, w, h) : nil
  }

  /// Variance of the 4-neighbour Laplacian in the sharpest of 9 tiles (a sharp subject on a soft background counts).
  private func sharpness(_ g: [UInt8], _ w: Int, _ h: Int) -> Double {
    guard w >= 9, h >= 9 else { return 0 }
    var best = 0.0
    for ty in 0..<3 {
      for tx in 0..<3 {
        let x0 = max(1, tx * w / 3)
        let x1 = min(w - 1, (tx + 1) * w / 3)
        let y0 = max(1, ty * h / 3)
        let y1 = min(h - 1, (ty + 1) * h / 3)
        var n = 0.0
        var sum = 0.0
        var sq = 0.0
        if x1 <= x0 || y1 <= y0 { continue }
        for y in y0..<y1 {
          let row = y * w
          for x in x0..<x1 {
            let i = row + x
            let l =
              4 * Double(g[i]) - Double(g[i - 1]) - Double(g[i + 1]) - Double(g[i - w]) - Double(g[i + w])
            sum += l
            sq += l * l
            n += 1
          }
        }
        if n > 0 {
          let mean = sum / n
          best = max(best, sq / n - mean * mean)
        }
      }
    }
    return (best * 100).rounded() / 100
  }

  /// Mean brightness and the 99th-percentile brightness, both 0..1.
  private func brightness(_ g: [UInt8]) -> (Double, Double) {
    var hist = [Int](repeating: 0, count: 256)
    var sum = 0
    for v in g {
      hist[Int(v)] += 1
      sum += Int(v)
    }
    let n = max(1, g.count)
    let target = Int((Double(n) * 0.99).rounded(.up))
    var acc = 0
    var p = 255
    for v in 0..<256 {
      acc += hist[v]
      if acc >= target {
        p = v
        break
      }
    }
    let mean = Double(sum) / Double(n) / 255
    return ((mean * 10000).rounded() / 10000, (Double(p) / 255 * 10000).rounded() / 10000)
  }

  /// 64-bit difference hash: 9x8 area averages, each cell brighter than its right neighbour = 1. 16 hex digits.
  private func dHash(_ g: [UInt8], _ w: Int, _ h: Int) -> String {
    var cell = [Double](repeating: 0, count: 72)
    for r in 0..<8 {
      let y0 = r * h / 8
      let y1 = max(y0 + 1, (r + 1) * h / 8)
      for c in 0..<9 {
        let x0 = c * w / 9
        let x1 = max(x0 + 1, (c + 1) * w / 9)
        var s = 0
        var n = 0
        for y in y0..<min(y1, h) {
          let row = y * w
          for x in x0..<min(x1, w) {
            s += Int(g[row + x])
            n += 1
          }
        }
        cell[r * 9 + c] = n > 0 ? Double(s) / Double(n) : 0
      }
    }
    var bits: UInt64 = 0
    for r in 0..<8 {
      for c in 0..<8 {
        bits <<= 1
        if cell[r * 9 + c] > cell[r * 9 + c + 1] { bits |= 1 }
      }
    }
    return String(format: "%016llx", bits)
  }

  private func bestFace(_ cg: CGImage) -> Face? {
    let req = VNDetectFaceCaptureQualityRequest()
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    guard (try? handler.perform([req])) != nil else { return nil }
    // Float? in Swift (NSNumber in Objective-C); going through the text form compiles against either.
    let q = (req.results ?? []).compactMap { $0.faceCaptureQuality.flatMap { Double("\($0)") } }.max()
    return Face(quality: q.flatMap { $0.isFinite ? ($0 * 10000).rounded() / 10000 : nil })
  }

  private func capsLevel() -> Int {
    aestheticsSupported() ? 2 : printsSupported() ? 1 : 0
  }

  /// Scores still belong to this photo: same measuring code, and the photo has not been edited since.
  private func isCurrent(_ e: Entry?, _ m: Meta) -> Bool {
    guard let e = e else { return false }
    return e.rev == REV && e.mod == m.mod
  }

  private func printsSupported() -> Bool {
    if #available(iOS 17.0, *) { return true }
    return false
  }

  private func aestheticsSupported() -> Bool {
    if #available(iOS 18.0, *) { return true }
    return false
  }

  @available(iOS 18.0, *)
  private func aesthetics(_ cg: CGImage) -> (Float, Bool)? {
    let box = Box<(Float, Bool)?>(nil)
    let image = Box(cg)
    let sem = DispatchSemaphore(value: 0)
    let task = Task.detached {
      defer { sem.signal() }
      let req = CalculateImageAestheticsScoresRequest()
      if let r = try? await req.perform(on: image.value) {
        box.value = (r.overallScore, r.isUtility)
      }
    }
    // The scan runs on its own queue, never on Swift's task pool, so waiting here cannot starve the task.
    if sem.wait(timeout: .now() + 10) == .timedOut {
      task.cancel()
      return nil
    }
    return box.value
  }

  private func manualDistance(_ a: VNFeaturePrintObservation, _ b: VNFeaturePrintObservation) -> Float? {
    guard a.data.count == PRINT_BYTES, b.data.count == PRINT_BYTES else { return nil }
    return a.data.withUnsafeBytes { ra in
      b.data.withUnsafeBytes { rb in
        let fa = ra.bindMemory(to: Float.self)
        let fb = rb.bindMemory(to: Float.self)
        var d: Float = 0
        vDSP_distancesq(fa.baseAddress!, 1, fb.baseAddress!, 1, &d, vDSP_Length(PRINT_FLOATS))
        return d.squareRoot()
      }
    }
  }

  // ---- pairs ----

  private func computePairs(_ stills: [Meta]) throws -> (pairs: [[Any]], truncated: Bool, bucketCapped: Bool) {
    guard let prints = try? Data(contentsOf: printsURL, options: .alwaysMapped) else { return ([], false, false) }
    let fileSlots = prints.count / PRINT_BYTES
    var ids: [String] = []
    var times: [Double] = []
    var slots: [Int] = []
    var hashes: [UInt64?] = []
    for m in stills {
      guard let e = entries[m.id], isCurrent(e, m), let s = e.slot, s < fileSlots else { continue }
      ids.append(m.id)
      times.append(m.time)
      slots.append(s)
      hashes.append(e.hash.flatMap { UInt64($0, radix: 16) })
    }
    let n = ids.count
    var seen = Set<Int64>()
    var out: [[Any]] = []
    var truncated = false
    var bucketCapped = false
    var steps = 0

    try prints.withUnsafeBytes { (raw: UnsafeRawBufferPointer) throws -> Void in
      let f = raw.bindMemory(to: Float.self)
      guard let base = f.baseAddress else { return }
      // Checked every few thousand comparisons: Stop, going to the background and a hot phone all end the pass.
      func check() throws {
        steps += 1
        if steps & 4095 != 0 { return }
        if isCancelled() { throw ScanStop.cancelled }
        if pace() == "hot" { throw ScanStop.hot }
      }
      func dist(_ i: Int, _ j: Int) -> Float {
        var d: Float = 0
        vDSP_distancesq(
          base + slots[i] * PRINT_FLOATS, 1, base + slots[j] * PRINT_FLOATS, 1, &d, vDSP_Length(PRINT_FLOATS))
        return d.squareRoot()
      }
      func add(_ i: Int, _ j: Int, _ d: Float) {
        let a = min(i, j)
        let b = max(i, j)
        if out.count >= PAIR_BUDGET {
          truncated = true
          return
        }
        if seen.insert(Int64(a) * Int64(n) + Int64(b)).inserted {
          out.append([ids[a], ids[b], (Double(d) * 10000).rounded() / 10000])
        }
      }

      // Similar: neighbours in time within one shooting session. Undated photos are never a session.
      for i in 0..<n where times[i] > 0 {
        var j = i + 1
        while j < n && j <= i + NEIGHBOURS && times[j] - times[i] <= SESSION_MS {
          try check()
          let d = dist(i, j)
          if d <= SIMILAR { add(i, j, d) }
          j += 1
        }
      }

      // Likely copies anywhere in the library: hashes within 2 bits share at least two of four 16-bit blocks,
      // so a match on any one block finds every candidate.
      var buckets: [Int: [Int]] = [:]
      for i in 0..<n {
        guard let h = hashes[i] else { continue }
        for b in 0..<4 {
          let key = b << 16 | Int((h >> UInt64(b * 16)) & 0xffff)
          buckets[key, default: []].append(i)
        }
      }
      for (_, list) in buckets where list.count > 1 {
        // A huge bucket (hundreds of all-black pocket shots) is only compared near each photo in time.
        let reach = list.count > BIG_BUCKET ? NEIGHBOURS : list.count
        if list.count > BIG_BUCKET { bucketCapped = true }
        for x in 0..<list.count {
          var y = x + 1
          while y < list.count && y <= x + reach {
            try check()
            let i = list[x]
            let j = list[y]
            if let hi = hashes[i], let hj = hashes[j], (hi ^ hj).nonzeroBitCount <= COPY_BITS {
              let d = dist(i, j)
              if d <= COPY { add(i, j, d) }
            }
            y += 1
          }
        }
      }
    }
    return (out, truncated, bucketCapped)
  }

  /// Pairs from the last finished scan, minus photos that changed or went: shown while the new scan runs.
  private var savedPairs: [[Any]] = []
  private func previousPairs(valid: Set<String>) -> [[Any]] {
    return savedPairs.filter { p in
      guard p.count == 3, let a = p[0] as? String, let b = p[1] as? String else { return false }
      return valid.contains(a) && valid.contains(b)
    }
  }

  // ---- the snapshot JS reads ----

  private func publish(_ metas: [Meta], pairs: [[Any]], report: [String: Any], ms: [String: Int]) {
    var scored: [[String: Any]] = []
    scored.reserveCapacity(metas.count)
    for m in metas {
      var s: [String: Any] = [
        "id": m.id, "time": m.time, "w": m.w, "h": m.h, "video": m.video, "duration": m.duration,
        "fav": m.fav, "screenshot": m.screenshot, "screenRec": m.screenRec, "depth": m.depth,
        "live": m.live, "slomo": m.slomo, "hidden": m.hidden, "cloud": cloud.contains(m.id),
      ]
      // "edited" is sent only once it has been read; until then JS treats the photo as not safe to suggest.
      if let b = m.burst {
        s["burst"] = b
        s["burstPick"] = m.burstPick
      }
      if m.video, let v = m.videoEdited { s["edited"] = v }
      if let e = entries[m.id], isCurrent(e, m) {
        if let v = e.sharp { s["sharp"] = v }
        if let v = e.luma { s["luma"] = v }
        if let v = e.peak { s["peak"] = v }
        if let v = e.aes { s["aes"] = v }
        if let v = e.utility { s["utility"] = v }
        if let v = e.hash { s["hash"] = v }
        if let v = e.face { s["face"] = v }
        if let v = e.edited { s["edited"] = v }
      }
      scored.append(s)
    }
    var r = report
    r["ms"] = ms
    lock.lock()
    snapScored = scored
    snapPairs = pairs
    snapReport = r
    snapReady = true
    lock.unlock()
  }

  private func progress(_ phase: String, _ done: Int, _ total: Int, force: Bool = false, finished: Bool = false) {
    let now = Date()
    lock.lock()
    let due = force || now.timeIntervalSince(lastEmit) >= 0.25
    if due { lastEmit = now }
    lock.unlock()
    guard due, let emit = emit else { return }
    emit(["phase": phase, "done": done, "total": total, "finished": finished])
  }

  // ---- cache files ----

  private func openCache(force: Bool) {
    let fm = FileManager.default
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var d = dir
    try? d.setResourceValues(values)

    entries = [:]
    savedPairs = []
    var loaded = false
    if !force, let data = try? Data(contentsOf: cacheURL),
      let c = try? JSONDecoder().decode(CacheFile.self, from: data), c.v == 1, c.rev == REV,
      fm.fileExists(atPath: dir.appendingPathComponent(c.prints).path)
    {
      entries = c.entries
      printsName = c.prints
      loaded = true
      if let p = try? Data(contentsOf: dir.appendingPathComponent("pairs.json")),
        let list = try? JSONSerialization.jsonObject(with: p) as? [[Any]]
      {
        savedPairs = list
      }
    }
    if !loaded {
      printsName = "prints-\(UUID().uuidString).bin"
      fm.createFile(atPath: printsURL.path, contents: nil)
      try? fm.removeItem(at: dir.appendingPathComponent("pairs.json"))
    }
    // Any other prints file is left over from a compaction or an old cache.
    for name in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? []
    where name.hasPrefix("prints") && name != printsName {
      try? fm.removeItem(at: dir.appendingPathComponent(name))
    }

    let size = ((try? fm.attributesOfItem(atPath: printsURL.path))?[.size] as? NSNumber)?.intValue ?? 0
    let fileSlots = size / PRINT_BYTES
    // A slot past the end of the prints file (a crash between the two writes) is measured again.
    for (id, e) in entries {
      if let s = e.slot, s >= fileSlots { entries[id] = nil }
    }
    printSlots = fileSlots
    printHandle = try? FileHandle(forWritingTo: printsURL)
    if let h = printHandle {
      // Drop any half-written slot at the end.
      try? h.truncate(atOffset: UInt64(printSlots * PRINT_BYTES))
      _ = try? h.seekToEnd()
    }
  }

  private func appendPrint(_ data: Data) -> Int? {
    guard let h = printHandle else { return nil }
    // A full phone: no print for this photo (it is left out of the sets), never a crash.
    do {
      try h.write(contentsOf: data)
    } catch {
      // Part of the slot may be on disk: stop appending; the next scan truncates the file to whole slots.
      closePrints()
      return nil
    }
    printSlots += 1
    return printSlots - 1
  }

  private func syncPrints() {
    try? printHandle?.synchronize()
  }

  private func closePrints() {
    try? printHandle?.synchronize()
    try? printHandle?.close()
    printHandle = nil
  }

  /// The prints are on disk before the cache that points at them, so a crash never leaves a slot pointing at nothing.
  private func saveCache(pairs: [[Any]]? = nil) {
    try? writeCache(pairs: pairs)
  }

  private func writeCache(pairs: [[Any]]? = nil) throws {
    syncPrints()
    let c = CacheFile(v: 1, rev: REV, prints: printsName, entries: entries)
    try JSONEncoder().encode(c).write(to: cacheURL, options: .atomic)
    if let p = pairs, let data = try? JSONSerialization.data(withJSONObject: p) {
      try? data.write(to: dir.appendingPathComponent("pairs.json"), options: .atomic)
      savedPairs = p
    }
  }

  /// Rewrites the prints file without the slots of photos that changed or went, once they are 30% of it. The new
  /// file gets a new name and the cache is saved pointing at it; the old file goes only after that, so a crash at
  /// any point leaves a cache whose slots match its own prints file.
  private func compactIfWasteful() {
    let live = entries.values.compactMap { $0.slot }.count
    guard printSlots > 1000, Double(printSlots - live) > 0.3 * Double(printSlots) else { return }
    syncPrints()
    guard let old = try? Data(contentsOf: printsURL, options: .alwaysMapped) else { return }
    var fresh = Data(capacity: live * PRINT_BYTES)
    var remapped = entries
    var next = 0
    for (id, e) in entries {
      guard let s = e.slot else { continue }
      guard (s + 1) * PRINT_BYTES <= old.count else {
        remapped[id] = nil
        continue
      }
      fresh.append(old.subdata(in: (s * PRINT_BYTES)..<((s + 1) * PRINT_BYTES)))
      var m = e
      m.slot = next
      remapped[id] = m
      next += 1
    }
    let newName = "prints-\(UUID().uuidString).bin"
    guard (try? fresh.write(to: dir.appendingPathComponent(newName), options: .atomic)) != nil else { return }
    closePrints()
    let oldURL = printsURL
    let oldName = printsName
    let oldEntries = entries
    let oldSlots = printSlots
    printsName = newName
    entries = remapped
    printSlots = next
    do {
      try writeCache()
      try? FileManager.default.removeItem(at: oldURL)
    } catch {
      // The cache on disk still points at the old file: keep using it and drop the new one.
      try? FileManager.default.removeItem(at: dir.appendingPathComponent(newName))
      printsName = oldName
      entries = oldEntries
      printSlots = oldSlots
    }
    printHandle = try? FileHandle(forWritingTo: printsURL)
    _ = try? printHandle?.seekToEnd()
  }

  // ---- the Scan report ----

  private func footprintMB() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    guard kr == KERN_SUCCESS else { return -1 }
    return (Double(info.phys_footprint) / 1_048_576 * 10).rounded() / 10
  }

  private func thermalName() -> String {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "unknown"
    }
  }
}

// ---- Photos, asked directly ----

/// The photo list's library looks a photo up the way the Photos app lists them: one photo per burst. Anything that
/// must also reach a burst's other frames (checking, deleting, drawing) asks Photos here instead.
private enum Library {
  static func bare(_ id: String) -> String {
    return id.hasPrefix("ph://") ? String(id.dropFirst(5)) : id
  }

  static func allowed() -> Bool {
    let s = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    return s == .authorized || s == .limited
  }

  /// The photos with these ids, burst frames included, keyed by bare id. A photo in the Hidden album may come back
  /// too (marked `isHidden`): callers treat it like one that is gone.
  static func find(_ ids: [String]) -> [String: PHAsset] {
    var out: [String: PHAsset] = [:]
    if ids.isEmpty || !allowed() { return out }
    let o = PHFetchOptions()
    o.includeAllBurstAssets = true
    o.includeHiddenAssets = true
    let result = PHAsset.fetchAssets(withLocalIdentifiers: ids.map { bare($0) }, options: o)
    result.enumerateObjects { a, _, _ in
      out[a.localIdentifier] = a
    }
    return out
  }

  /// How each photo stands in Photos right now. A photo that is gone has no row. `deep` also reads whether it has
  /// been edited (slower).
  static func check(ids: [String], deep: Bool) -> [[String: Any]] {
    let found = find(ids)
    var out: [[String: Any]] = []
    out.reserveCapacity(found.count)
    for id in ids {
      guard let a = found[bare(id)] else { continue }
      let inBurst = a.burstIdentifier != nil
      let pick = a.representsBurst
        || a.burstSelectionTypes.contains(.userPick)
        || a.burstSelectionTypes.contains(.autoPick)
      var row: [String: Any] = [
        "id": id,
        "fav": a.isFavorite,
        "away": a.isHidden,
        "pick": inBurst && pick,
        "frame": inBurst && !a.representsBurst,
      ]
      if deep {
        row["edited"] = PHAssetResource.assetResources(for: a).contains { $0.type == .adjustmentData }
      }
      out.append(row)
    }
    return out
  }

  /// Deletes these photos (iOS asks the person first) and reports the ids that really went. A photo that is not
  /// there any more, or sits in the Hidden album, is left out.
  static func remove(ids: [String], done: @escaping (String, [String]) -> Void) {
    if !allowed() {
      done("failed", [])
      return
    }
    let found = find(ids)
    var gone: [String] = []
    var assets: [PHAsset] = []
    var seen = Set<String>()
    for id in ids {
      guard let a = found[bare(id)], !a.isHidden, !seen.contains(a.localIdentifier) else { continue }
      seen.insert(a.localIdentifier)
      gone.append(id)
      assets.append(a)
    }
    if assets.isEmpty {
      done("deleted", [])
      return
    }
    PHPhotoLibrary.shared().performChanges({
      PHAssetChangeRequest.deleteAssets(assets as NSArray)
    }, completionHandler: { ok, error in
      if ok {
        done("deleted", gone)
        return
      }
      // "Don't Allow" on iOS's own question comes back as PHPhotosErrorUserCancelled (3072).
      let code = (error as NSError?)?.code ?? 0
      done(code == 3072 ? "cancelled" : "failed", [])
    })
  }
}

// ---- pictures of burst frames ----

/// One picture from Photos, given up on after `limit` seconds. Photos' own synchronous request waits for ever when
/// the Photos service stops answering, and the whole scan stood still on one photo (robot run 46123250037): this
/// asks without blocking Photos, waits on its own clock, and cancels the request when the time is up.
/// Called only from background queues; the answer may come on any thread.
private func photosPicture(_ a: PHAsset, side: CGFloat, network: Bool, resize: PHImageRequestOptionsResizeMode,
                           limit: Double) -> (image: UIImage?, inCloud: Bool, late: Bool) {
  let o = PHImageRequestOptions()
  o.isSynchronous = false
  o.deliveryMode = .highQualityFormat
  o.isNetworkAccessAllowed = network
  o.resizeMode = resize
  o.version = .current
  let lock = NSLock()
  var out: UIImage?
  var inCloud = false
  var finished = false
  let sem = DispatchSemaphore(value: 0)
  let req = PHImageManager.default().requestImage(
    for: a, targetSize: CGSize(width: side, height: side), contentMode: .aspectFit, options: o
  ) { img, info in
    lock.lock()
    defer { lock.unlock() }
    if finished { return }
    if (info?[PHImageResultIsInCloudKey] as? Bool) == true { inCloud = true }
    if let degraded = info?[PHImageResultIsDegradedKey] as? Bool, degraded { return }
    out = img
    finished = true
    sem.signal()
  }
  if sem.wait(timeout: .now() + limit) == .timedOut {
    PHImageManager.default().cancelImageRequest(req)
    lock.lock()
    finished = true
    let cloud = inCloud
    lock.unlock()
    return (nil, cloud, true)
  }
  lock.lock()
  defer { lock.unlock() }
  return (out, inCloud, false)
}

/// The app's picture loader cannot find a burst's other frames, so they are drawn here instead, into small files in
/// the cache folder (iOS may clear it; they are remade).
private final class FrameStore {
  static let shared = FrameStore()

  private let queue: OperationQueue = {
    let q = OperationQueue()
    q.maxConcurrentOperationCount = 3
    q.qualityOfService = .userInitiated
    return q
  }()
  private let dir: URL

  private init() {
    let fm = FileManager.default
    let folder = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("SmartClearFrames", isDirectory: true)
    dir = folder
    try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
    // Files not used for a week go, so binned bursts do not leave pictures behind.
    DispatchQueue.global(qos: .utility).async {
      let old = Date().addingTimeInterval(-7 * 86_400)
      let keys: [URLResourceKey] = [.contentModificationDateKey]
      let files = (try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys)) ?? []
      for f in files {
        let d = (try? f.resourceValues(forKeys: Set(keys)))?.contentModificationDate
        if let d = d, d < old { try? fm.removeItem(at: f) }
      }
    }
  }

  /// `fresh` draws the picture again even when a file for it is already there ("Try again").
  func frame(id: String, px: Int, fresh: Bool, done: @escaping (String?) -> Void) {
    let side = min(4096, max(64, px))
    let folder = dir
    queue.addOperation {
      // Photos is asked every time, before any saved picture is handed out: access may have been taken away, or
      // the photo deleted or hidden, since it was drawn.
      guard let asset = Library.find([id]).values.first, !asset.isHidden else {
        done(nil)
        return
      }
      let localId = asset.localIdentifier
      let name = String(localId.map { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "-" ? $0 : "_" })
      // The photo's last-changed time is part of the name, so an edited photo is drawn again.
      let stamp = Int(asset.modificationDate?.timeIntervalSince1970 ?? 0)
      let file = folder.appendingPathComponent("\(name)-\(stamp)-\(side).jpg")
      let fm = FileManager.default
      if fresh {
        try? fm.removeItem(at: file)
      } else if fm.fileExists(atPath: file.path) {
        try? fm.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
        done(file.absoluteString)
        return
      }
      // iCloud may need to send the photo first, so this one waits longer (a stuck one says "Try again").
      let (out, _, _) = photosPicture(asset, side: CGFloat(side), network: true, resize: .fast, limit: 60)
      guard let img = out, let data = img.jpegData(compressionQuality: 0.85) else {
        done(nil)
        return
      }
      try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
      do {
        try data.write(to: file, options: .atomic)
        done(file.absoluteString)
      } catch {
        done(nil)
      }
    }
  }
}
