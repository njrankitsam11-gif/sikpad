# PocketPad

Turn any **iPhone or iPad** into a low-latency Wi-Fi game controller for playing Mac games and developing your own games.

## Quick Start

```bash
npm start
```

Then:
1. Open `http://localhost:8765/host` on your Mac to see the **QR code** and live controller telemetry.
2. Scan the QR code with your iPhone/iPad Camera to open the Safari controller (no app install required).
3. Try the built-in playable demo at `http://localhost:8765/demo`.

> **Tip for Gyroscope on iPhone/iPad:** iOS Safari requires HTTPS for `DeviceMotionEvent` / `DeviceOrientationEvent`. Run `npm run start:https` to auto-generate a local self-signed certificate and enable Gyro aim.

## Playing Existing Mac Games

PocketPad includes a native Swift `CoreGraphics` input bridge (`native/mac_input_bridge`) that maps your iPhone/iPad controls to macOS keyboard & mouse events (`WASD`, `Arrow Keys`, `Twin-Stick / Gyro Aim`, or `API Only`).

- Grant **Accessibility** permission to your terminal app in **System Settings → Privacy & Security → Accessibility** so macOS allows synthetic key/mouse events in other apps.

## Using PocketPad in Your Own Games

### Web / HTML5 / Electron (`sdk/pocketpad.js`)
```js
import { PocketPadClient } from '/sdk/pocketpad.js';

const pad = new PocketPadClient('ws://localhost:8765/?role=game');
pad.onState((player, state) => {
  // state.lx, state.ly, state.rx, state.ry (-1..1)
  // state.dpad.{up,down,left,right}
  // state.buttons.{a,b,x,y,l1,r1,l2,r2,start,select}
  // state.gyro.{gx,gy,gz,alpha,beta,gamma}
});
pad.setHud(1, 'Score: 100');
```

### Python / Pygame (`sdk/pocketpad.py`)
```python
from pocketpad import PocketPadUDP

pad = PocketPadUDP()
pad.start()
state = pad.get_player(1)
```

### Unity / Godot / Unreal / C++
Connect to either:
- **WebSocket**: `ws://localhost:8765/?role=game`
- **UDP**: Send `{"type":"subscribe"}` to `127.0.0.1:8766` and receive 60Hz JSON state packets.
