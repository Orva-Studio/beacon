// beacon-html <request.json>: an HTML page's frames, drawn by WebKit (the WKWebView Beacon's UI already uses), with
// its transparency kept: motion graphics are made this way. Reads {"page", "width", "height", "fps", "frames", "encode"};
// `encode` is a command (FFmpeg) given every frame on its stdin, raw BGRA with straight alpha, a PNG each being most of
// the time a clip took. Says "frame <n>" on stderr as it goes. Each frame seeks the page to its time: the page's
// `window.__seek(t)` when it has one, else every animation (CSS, Web Animations) paused there. The page is in an
// offscreen window (WebKit paints only a view in one) and snapshotted at 1x, whatever the screen's scale.
// Built by scripts/build-tools.ts.
import Accelerate
import AppKit
import WebKit

struct Request: Decodable {
  let page: String
  let width: Int
  let height: Int
  let fps: Double
  let frames: Int
  let encode: [String]
}

/// The encoder while it runs: stopped before a failure is told, or its own complaint (no frames) would come after and hide it.
var encoding: Process?

func fail(_ message: String) -> Never {
  if let encoding, encoding.isRunning {
    kill(encoding.processIdentifier, SIGKILL)
    encoding.waitUntilExit()
  }
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

guard CommandLine.arguments.count == 2 else { fail("usage: beacon-html <request.json>") }
guard let input = FileManager.default.contents(atPath: CommandLine.arguments[1]),
  let request = try? JSONDecoder().decode(Request.self, from: input)
else { fail("expected {\"page\", \"width\", \"height\", \"fps\", \"frames\", \"encode\"} in \(CommandLine.arguments[1])") }

let SEEK = """
  if (window.__beaconError) throw new Error(window.__beaconError);
  if (window.__seek) await window.__seek(t);
  else for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
  await document.fonts.ready;
  return true;
  """

/** The clip's encoder: its stdin takes the frames. It ends by itself when this process does, its stdin closed. */
final class Encoder {
  let process = Process()
  let stdin = Pipe()
  let width: Int
  let height: Int
  private var pixels: [UInt8]

  init(_ request: Request) {
    width = request.width
    height = request.height
    pixels = [UInt8](repeating: 0, count: width * height * 4)
    guard let program = request.encode.first else { fail("no encoder given") }
    // An encoder that stops early says why on stderr: writing to it then is an error to report, not a signal to die of.
    signal(SIGPIPE, SIG_IGN)
    process.executableURL = URL(fileURLWithPath: program)
    process.arguments = Array(request.encode.dropFirst())
    process.standardInput = stdin
    process.standardOutput = FileHandle.nullDevice
    do { try process.run(); encoding = process } catch { fail("the encoder couldn't start: \(error.localizedDescription)") }
  }

  /** False when the picture couldn't be read. */
  func write(_ image: CGImage) -> Bool {
    // Drawn in the picture's own colour space, so its values are kept as they are.
    let space = image.colorSpace.flatMap { $0.model == .rgb ? $0 : nil } ?? CGColorSpace(name: CGColorSpace.sRGB)!
    let drawn = pixels.withUnsafeMutableBytes { raw -> Bool in
      guard let context = CGContext(data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return false }
      context.setBlendMode(.copy)
      context.interpolationQuality = .none
      context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
      var buffer = vImage_Buffer(data: raw.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
      // RGBA's, for BGRA: only where the alpha is matters.
      return vImageUnpremultiplyData_RGBA8888(&buffer, &buffer, vImage_Flags(kvImageNoFlags)) == kvImageNoError
    }
    guard drawn else { return false }
    do { try stdin.fileHandleForWriting.write(contentsOf: pixels) } catch { finish() }
    return true
  }

  /** Waits for the clip to be whole, then ends with the encoder's own exit code. */
  func finish() -> Never {
    try? stdin.fileHandleForWriting.close()
    process.waitUntilExit()
    exit(process.terminationStatus)
  }
}

/// Keeps the first error the page's scripts throw by themselves (as it loads, say), for the next seek to report. WebKit
/// tells a page opened from a file only "Script error.", never which.
let CATCH = #"addEventListener("error", (e) => { if (e.message && !/^ResizeObserver loop/.test(e.message)) window.__beaconError ??= e.message === "Script error." ? "a script stopped as the page loaded" : e.message; });"#

final class Grabber: NSObject, WKNavigationDelegate {
  let request: Request
  let view: WKWebView
  let window: NSWindow
  let encoder: Encoder
  var frame = 0
  // A page that never finishes loading (one that navigates while it loads stops its own load) or whose seek never
  // returns would hold the job forever: past this, it fails instead.
  var watchdog: Timer?

  func arm(_ seconds: TimeInterval, _ message: String) {
    watchdog?.invalidate()
    watchdog = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { _ in fail(message) }
  }

  init(_ request: Request) {
    self.request = request
    encoder = Encoder(request)
    let size = NSRect(x: 0, y: 0, width: request.width, height: request.height)
    let configuration = WKWebViewConfiguration()
    configuration.userContentController.addUserScript(WKUserScript(source: CATCH, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    view = WKWebView(frame: size, configuration: configuration)
    view.setValue(false, forKey: "drawsBackground")
    window = NSWindow(contentRect: size.offsetBy(dx: -20000, dy: -20000), styleMask: [.borderless], backing: .buffered, defer: false)
    window.backgroundColor = .clear
    window.isOpaque = false
    window.contentView = view
    window.orderBack(nil)
    super.init()
    view.navigationDelegate = self
  }

  // The page's own scripts run (a composition may animate with them): it may load only itself, so it can't reach the network by navigating.
  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let own = URL(fileURLWithPath: request.page).resolvingSymlinksInPath().path
    let url = navigationAction.request.url
    decisionHandler(url?.isFileURL == true && url?.resolvingSymlinksInPath().path == own ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webView.evaluateJavaScript("window.__beaconError ?? ''") { broke, _ in
      if let broke = broke as? String, !broke.isEmpty { fail("the page's script failed as it loaded: \(broke)") }
      self.next()
    }
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail("the page didn't load: \(error.localizedDescription)") }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail("the page didn't load: \(error.localizedDescription)") }

  func next() {
    if frame >= request.frames { encoder.finish() }
    arm(30, "the page stopped answering at frame \(frame)")
    view.callAsyncJavaScript(SEEK, arguments: ["t": Double(frame) / request.fps], in: nil, in: .page) { result in
      if case .failure(let error) = result {
        let why = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
        fail("the page's script failed at frame \(self.frame): \(why)")
      }
      let config = WKSnapshotConfiguration()
      config.afterScreenUpdates = true
      // In points: on a Retina screen, a snapshot as wide as the page in pixels would be twice the size.
      config.snapshotWidth = NSNumber(value: Double(self.request.width) / Double(self.window.backingScaleFactor))
      self.view.takeSnapshot(with: config) { image, error in
        guard let picture = image?.cgImage(forProposedRect: nil, context: nil, hints: nil), self.encoder.write(picture) else {
          fail("frame \(self.frame) couldn't be drawn: \(error?.localizedDescription ?? "no picture")")
        }
        FileHandle.standardError.write(Data("frame \(self.frame + 1)\n".utf8))
        self.frame += 1
        self.next()
      }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let grabber = Grabber(request)
let page = URL(fileURLWithPath: request.page)
grabber.view.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
grabber.arm(20, "the page didn't finish loading")
app.run()
