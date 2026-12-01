"""
Zero-dependency PocketPad UDP Client for Python games (Pygame, Ursina, etc.).

Usage:
    from pocketpad import PocketPadUDP
    pad = PocketPadUDP()
    pad.start()
    state = pad.get_player(1)  # {'lx': 0.0, 'ly': 0.0, 'buttons': {...}, ...}
"""

import json
import socket
import threading
import time


class PocketPadUDP:
    def __init__(self, host="127.0.0.1", port=8766):
        self.addr = (host, port)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.settimeout(0.5)
        self.players = {}
        self._running = False

    def start(self):
        self._running = True
        self._subscribe()
        threading.Thread(target=self._recv_loop, daemon=True).start()
        threading.Thread(target=self._heartbeat_loop, daemon=True).start()

    def stop(self):
        self._running = False
        self.sock.close()

    def get_player(self, player=1):
        return self.players.get(player)

    def set_hud(self, player, text):
        self.sock.sendto(
            json.dumps({"type": "hud", "player": player, "text": text}).encode("utf-8"),
            self.addr,
        )

    def _subscribe(self):
        self.sock.sendto(json.dumps({"type": "subscribe"}).encode("utf-8"), self.addr)

    def _heartbeat_loop(self):
        while self._running:
            time.sleep(10)
            try:
                self._subscribe()
            except OSError:
                break

    def _recv_loop(self):
        while self._running:
            try:
                data, _ = self.sock.recvfrom(4096)
                msg = json.loads(data.decode("utf-8"))
                if msg.get("type") == "state":
                    self.players[msg.get("player", 1)] = msg
            except socket.timeout:
                continue
            except OSError:
                break
