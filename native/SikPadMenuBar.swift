import Cocoa
import CoreImage
import Foundation
import ApplicationServices

class QRPopupWindowController: NSWindowController {
    private let imageView = NSImageView()
    private let urlLabel = NSTextField(labelWithString: "Starting server…")
    private let statusLabel = NSTextField(labelWithString: "Scan with iPhone or iPad Camera")

    convenience init() {
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 390),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        win.title = "SikPad — Scan to Connect"
        win.isReleasedWhenClosed = false
        win.level = .floating
        win.center()
        self.init(window: win)
        setupUI()
    }

    private func setupUI() {
        guard let content = window?.contentView else { return }

        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 20),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -20),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -20),
        ])

        imageView.imageScaling = .scaleProportionallyUpOrDown
        imageView.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            imageView.widthAnchor.constraint(equalToConstant: 240),
            imageView.heightAnchor.constraint(equalToConstant: 240),
        ])

        statusLabel.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        statusLabel.alignment = .center

        urlLabel.font = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
        urlLabel.textColor = .secondaryLabelColor
        urlLabel.alignment = .center
        urlLabel.isSelectable = true

        stack.addArrangedSubview(statusLabel)
        stack.addArrangedSubview(imageView)
        stack.addArrangedSubview(urlLabel)
    }

    func update(connectUrl: String, playerCount: Int) {
        urlLabel.stringValue = connectUrl
        if playerCount > 0 {
            statusLabel.stringValue = "Connected (\(playerCount) controller\(playerCount == 1 ? "" : "s")) ✓"
        } else {
            statusLabel.stringValue = "Scan with iPhone or iPad Camera"
        }
        imageView.image = makeQRImage(from: connectUrl, size: 240)
    }

    private func makeQRImage(from string: String, size: CGFloat) -> NSImage? {
        guard let data = string.data(using: .utf8),
              let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let scale = size / output.extent.width
        let scaled = output.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let rep = NSCIImageRep(ciImage: scaled)
        let nsImage = NSImage(size: rep.size)
        nsImage.addRepresentation(rep)
        return nsImage
    }
}

class AppDelegate: NSObject, NSApplicationDelegate {
    var statusItem: NSStatusItem!
    var serverProcess: Process?
    var useHttps = false
    var statusMenuItem: NSMenuItem!
    var httpsMenuItem: NSMenuItem!
    var accessMenuItem: NSMenuItem!
    var qrWindow: QRPopupWindowController?
    var pollTimer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            if let img = NSImage(systemSymbolName: "gamecontroller.fill", accessibilityDescription: "SikPad") {
                img.isTemplate = true
                button.image = img
            } else {
                button.title = "🎮"
            }
        }

        let menu = NSMenu()
        statusMenuItem = NSMenuItem(title: "Starting SikPad...", action: nil, keyEquivalent: "")
        statusMenuItem.isEnabled = false
        menu.addItem(statusMenuItem)
        menu.addItem(NSMenuItem.separator())

        menu.addItem(NSMenuItem(title: "Show QR Code Popup", action: #selector(showQRPopup), keyEquivalent: "r"))
        menu.addItem(NSMenuItem(title: "Open SikPad Hub (All Links)", action: #selector(openHub), keyEquivalent: "l"))
        menu.addItem(NSMenuItem(title: "Open Hosted Admin Console", action: #selector(openHostedAdmin), keyEquivalent: "a"))
        menu.addItem(NSMenuItem(title: "Configure Mac Keys & Controls", action: #selector(openHost), keyEquivalent: "h"))
        menu.addItem(NSMenuItem(title: "Test in Demo Game", action: #selector(openDemo), keyEquivalent: "d"))
        menu.addItem(NSMenuItem.separator())

        httpsMenuItem = NSMenuItem(title: "Enable HTTPS (for iOS Gyroscope)", action: #selector(toggleHttps), keyEquivalent: "")
        menu.addItem(httpsMenuItem)

        accessMenuItem = NSMenuItem(title: "Accessibility Permission…", action: #selector(openAccessibility), keyEquivalent: "")
        menu.addItem(accessMenuItem)

        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Quit SikPad", action: #selector(quitApp), keyEquivalent: "q"))

        statusItem.menu = menu
        qrWindow = QRPopupWindowController()

        startServer()
        updateAccessibilityLabel()
        showQRPopup()

        pollTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            self?.refreshHostInfo()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        pollTimer?.invalidate()
        stopServer()
    }

    func findNodeBinary() -> String {
        let candidates = [
            "/Users/sam/.local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node"
        ]
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            return path
        }
        return "/usr/bin/env"
    }

    func startServer() {
        stopServer()

        guard let resourceDir = Bundle.main.resourcePath else { return }
        let appDir = (resourceDir as NSString).appendingPathComponent("app")
        let serverScript = (appDir as NSString).appendingPathComponent("server.mjs")

        let dataDir = (NSSearchPathForDirectoriesInDomains(.applicationSupportDirectory, .userDomainMask, true).first ?? NSTemporaryDirectory())
        let sikPadData = (dataDir as NSString).appendingPathComponent("SikPad")

        let nodePath = findNodeBinary()
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        var args = nodePath == "/usr/bin/env" ? ["node", serverScript] : [serverScript]
        if useHttps { args.append("--https") }
        proc.arguments = args
        proc.currentDirectoryURL = URL(fileURLWithPath: appDir)

        var env = ProcessInfo.processInfo.environment
        env["POCKETPAD_DATA_DIR"] = sikPadData
        proc.environment = env

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe

        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let str = String(data: data, encoding: .utf8) else { return }
            for line in str.components(separatedBy: .newlines) {
                if line.contains("iPhone/iPad URL :") {
                    let urlStr = line.replacingOccurrences(of: "iPhone/iPad URL :", with: "").trimmingCharacters(in: .whitespaces)
                    DispatchQueue.main.async {
                        self?.statusMenuItem.title = "Active: \(urlStr)"
                        self?.refreshHostInfo()
                    }
                }
            }
        }

        do {
            try proc.run()
            serverProcess = proc
            statusMenuItem.title = useHttps ? "Active (HTTPS) on :8765" : "Active on :8765"
            httpsMenuItem.state = useHttps ? .on : .off
        } catch {
            statusMenuItem.title = "Failed to start server"
        }
    }

    func stopServer() {
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
            proc.waitUntilExit()
        }
        serverProcess = nil
    }

    func refreshHostInfo() {
        let proto = useHttps ? "https" : "http"
        guard let url = URL(string: "\(proto)://127.0.0.1:8765/api/info") else { return }
        let task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data = data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let primaryUrl = json["primaryUrl"] as? String else { return }
            let players = (json["players"] as? [Any])?.count ?? 0
            DispatchQueue.main.async {
                self?.qrWindow?.update(connectUrl: primaryUrl, playerCount: players)
            }
        }
        task.resume()
    }

    func updateAccessibilityLabel() {
        let trusted = AXIsProcessTrusted()
        accessMenuItem.title = trusted
            ? "Accessibility: Granted ✓"
            : "Grant Accessibility Permission…"
    }

    @objc func showQRPopup() {
        refreshHostInfo()
        qrWindow?.showWindow(nil)
        qrWindow?.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func openHub() {
        let proto = useHttps ? "https" : "http"
        if let url = URL(string: "\(proto)://localhost:8765/hub") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func openHostedAdmin() {
        let proto = useHttps ? "https" : "http"
        guard let url = URL(string: "\(proto)://127.0.0.1:8765/api/info") else { return }
        let task = URLSession.shared.dataTask(with: url) { data, _, _ in
            guard let data = data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let adminStr = json["hostedAdminUrl"] as? String,
                  let adminUrl = URL(string: adminStr) else { return }
            DispatchQueue.main.async {
                NSWorkspace.shared.open(adminUrl)
            }
        }
        task.resume()
    }

    @objc func openHost() {
        let proto = useHttps ? "https" : "http"
        if let url = URL(string: "\(proto)://localhost:8765/host") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func openDemo() {
        let proto = useHttps ? "https" : "http"
        if let url = URL(string: "\(proto)://localhost:8765/demo") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func toggleHttps() {
        useHttps.toggle()
        startServer()
    }

    @objc func openAccessibility() {
        updateAccessibilityLabel()
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func quitApp() {
        stopServer()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
