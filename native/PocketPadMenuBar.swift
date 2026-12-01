import Cocoa
import Foundation
import ApplicationServices

class AppDelegate: NSObject, NSApplicationDelegate {
    var statusItem: NSStatusItem!
    var serverProcess: Process?
    var useHttps = false
    var statusMenuItem: NSMenuItem!
    var httpsMenuItem: NSMenuItem!
    var accessMenuItem: NSMenuItem!

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            if let img = NSImage(systemSymbolName: "gamecontroller.fill", accessibilityDescription: "PocketPad") {
                img.isTemplate = true
                button.image = img
            } else {
                button.title = "🎮"
            }
        }

        let menu = NSMenu()
        statusMenuItem = NSMenuItem(title: "Starting PocketPad...", action: nil, keyEquivalent: "")
        statusMenuItem.isEnabled = false
        menu.addItem(statusMenuItem)
        menu.addItem(NSMenuItem.separator())

        menu.addItem(NSMenuItem(title: "Open Host Dashboard (QR Code)", action: #selector(openHost), keyEquivalent: "h"))
        menu.addItem(NSMenuItem(title: "Launch Playable Demo Game", action: #selector(openDemo), keyEquivalent: "d"))
        menu.addItem(NSMenuItem.separator())

        httpsMenuItem = NSMenuItem(title: "Enable HTTPS (for iOS Gyroscope)", action: #selector(toggleHttps), keyEquivalent: "")
        menu.addItem(httpsMenuItem)

        accessMenuItem = NSMenuItem(title: "Accessibility Permission…", action: #selector(openAccessibility), keyEquivalent: "")
        menu.addItem(accessMenuItem)

        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Quit PocketPad", action: #selector(quitApp), keyEquivalent: "q"))

        statusItem.menu = menu

        startServer()
        updateAccessibilityLabel()
    }

    func applicationWillTerminate(_ notification: Notification) {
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
        let pocketPadData = (dataDir as NSString).appendingPathComponent("PocketPad")

        let nodePath = findNodeBinary()
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        var args = nodePath == "/usr/bin/env" ? ["node", serverScript] : [serverScript]
        if useHttps { args.append("--https") }
        proc.arguments = args
        proc.currentDirectoryURL = URL(fileURLWithPath: appDir)

        var env = ProcessInfo.processInfo.environment
        env["POCKETPAD_DATA_DIR"] = pocketPadData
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

    func updateAccessibilityLabel() {
        let trusted = AXIsProcessTrusted()
        accessMenuItem.title = trusted
            ? "Accessibility: Granted ✓"
            : "Grant Accessibility Permission…"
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
