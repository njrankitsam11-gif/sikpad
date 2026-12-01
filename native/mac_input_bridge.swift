import Foundation
import CoreGraphics
import ApplicationServices

// Persistent stdin-driven macOS input bridge using CoreGraphics CGEvent.
// Protocol (one line per command):
//   STATUS
//   KEY <name> <1|0>
//   MOUSE_MOVE <dx> <dy>
//   MOUSE_BTN <left|right> <1|0>
//   RESET

let keyCodes: [String: CGKeyCode] = [
    "a": 0x00, "s": 0x01, "d": 0x02, "f": 0x03, "h": 0x04, "g": 0x05,
    "z": 0x06, "x": 0x07, "c": 0x08, "v": 0x09, "b": 0x0B, "q": 0x0C,
    "w": 0x0D, "e": 0x0E, "r": 0x0F, "y": 0x10, "t": 0x11,
    "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "6": 0x16, "5": 0x17,
    "9": 0x19, "7": 0x1A, "8": 0x1C, "0": 0x1D,
    "o": 0x1F, "u": 0x20, "i": 0x22, "p": 0x23,
    "enter": 0x24, "return": 0x24,
    "l": 0x25, "j": 0x26, "k": 0x28, "n": 0x2D, "m": 0x2E,
    "tab": 0x30, "space": 0x31, "backspace": 0x33, "esc": 0x35, "escape": 0x35,
    "shift": 0x38, "lshift": 0x38, "rshift": 0x3C,
    "ctrl": 0x3B, "lctrl": 0x3B, "alt": 0x3A, "option": 0x3A, "cmd": 0x37,
    "left": 0x7B, "right": 0x7C, "down": 0x7D, "up": 0x7E
]

var heldKeys = Set<CGKeyCode>()
var heldMouseButtons = Set<CGMouseButton>()
let eventSource = CGEventSource(stateID: .hidSystemState)

func emitStatus() {
    let trusted = AXIsProcessTrusted()
    print("{\"trusted\":\(trusted ? "true" : "false")}")
    fflush(stdout)
}

func sendKey(name: String, down: Bool) {
    guard let code = keyCodes[name.lowercased()] else { return }
    if down {
        if heldKeys.contains(code) { return }
        heldKeys.insert(code)
    } else {
        if !heldKeys.contains(code) { return }
        heldKeys.remove(code)
    }
    if let ev = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: down) {
        ev.post(tap: .cghidEventTap)
    }
}

func moveMouse(dx: Double, dy: Double) {
    let current = CGEvent(source: nil)?.location ?? CGPoint.zero
    let next = CGPoint(x: current.x + dx, y: current.y + dy)
    let moveType: CGEventType = heldMouseButtons.contains(.left) ? .leftMouseDragged : .mouseMoved
    if let ev = CGEvent(mouseEventSource: eventSource, mouseType: moveType, mouseCursorPosition: next, mouseButton: .left) {
        ev.setIntegerValueField(.mouseEventDeltaX, value: Int64(dx.rounded()))
        ev.setIntegerValueField(.mouseEventDeltaY, value: Int64(dy.rounded()))
        ev.post(tap: .cghidEventTap)
    }
}

func sendMouseButton(buttonName: String, down: Bool) {
    let btn: CGMouseButton = buttonName.lowercased() == "right" ? .right : .left
    if down {
        if heldMouseButtons.contains(btn) { return }
        heldMouseButtons.insert(btn)
    } else {
        if !heldMouseButtons.contains(btn) { return }
        heldMouseButtons.remove(btn)
    }
    let current = CGEvent(source: nil)?.location ?? CGPoint.zero
    let evType: CGEventType
    switch (btn, down) {
    case (.left, true): evType = .leftMouseDown
    case (.left, false): evType = .leftMouseUp
    case (.right, true): evType = .rightMouseDown
    case (.right, false): evType = .rightMouseUp
    default: return
    }
    if let ev = CGEvent(mouseEventSource: eventSource, mouseType: evType, mouseCursorPosition: current, mouseButton: btn) {
        ev.post(tap: .cghidEventTap)
    }
}

func resetAll() {
    for code in heldKeys {
        if let ev = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: false) {
            ev.post(tap: .cghidEventTap)
        }
    }
    heldKeys.removeAll()

    let current = CGEvent(source: nil)?.location ?? CGPoint.zero
    for btn in heldMouseButtons {
        let evType: CGEventType = btn == .right ? .rightMouseUp : .leftMouseUp
        if let ev = CGEvent(mouseEventSource: eventSource, mouseType: evType, mouseCursorPosition: current, mouseButton: btn) {
            ev.post(tap: .cghidEventTap)
        }
    }
    heldMouseButtons.removeAll()
}

emitStatus()

while let line = readLine() {
    let parts = line.split(separator: " ", omittingEmptySubsequences: true)
    guard let cmd = parts.first else { continue }
    switch cmd {
    case "STATUS":
        emitStatus()
    case "KEY":
        if parts.count >= 3 {
            sendKey(name: String(parts[1]), down: parts[2] == "1")
        }
    case "MOUSE_MOVE":
        if parts.count >= 3, let dx = Double(parts[1]), let dy = Double(parts[2]) {
            moveMouse(dx: dx, dy: dy)
        }
    case "MOUSE_BTN":
        if parts.count >= 3 {
            sendMouseButton(buttonName: String(parts[1]), down: parts[2] == "1")
        }
    case "RESET":
        resetAll()
    default:
        break
    }
}

resetAll()
