using System;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using UnityEngine;

namespace PocketPad
{
    [Serializable]
    public class DPadState
    {
        public bool up, down, left, right;
    }

    [Serializable]
    public class ButtonState
    {
        public bool a, b, x, y, l1, r1, l2, r2, start, select;
    }

    [Serializable]
    public class GyroState
    {
        public float gx, gy, gz, alpha, beta, gamma;
    }

    [Serializable]
    public class ControllerState
    {
        public string type;
        public int player;
        public float lx, ly, rx, ry;
        public DPadState dpad = new DPadState();
        public ButtonState buttons = new ButtonState();
        public GyroState gyro = new GyroState();
    }

    /// <summary>
    /// Drop-in Unity MonoBehaviour for receiving PocketPad controller input over UDP (port 8766).
    /// </summary>
    public class PocketPadUnity : MonoBehaviour
    {
        public string host = "127.0.0.1";
        public int port = 8766;

        private UdpClient _client;
        private Thread _recvThread;
        private volatile bool _running;
        private float _heartbeatTimer;

        public readonly ConcurrentDictionary<int, ControllerState> Players = new ConcurrentDictionary<int, ControllerState>();

        public ControllerState GetPlayer(int player = 1)
        {
            Players.TryGetValue(player, out var state);
            return state;
        }

        private void OnEnable()
        {
            _client = new UdpClient();
            _client.Connect(host, port);
            _running = true;
            SendSubscribe();

            _recvThread = new Thread(ReceiveLoop) { IsBackground = true };
            _recvThread.Start();
        }

        private void Update()
        {
            _heartbeatTimer += Time.unscaledDeltaTime;
            if (_heartbeatTimer >= 10f)
            {
                _heartbeatTimer = 0f;
                SendSubscribe();
            }
        }

        private void OnDisable()
        {
            _running = false;
            _client?.Close();
            _client = null;
        }

        public void SetHud(int player, string text)
        {
            var payload = Encoding.UTF8.GetBytes($"{{\"type\":\"hud\",\"player\":{player},\"text\":\"{EscapeJson(text)}\"}}");
            _client?.Send(payload, payload.Length);
        }

        private void SendSubscribe()
        {
            var payload = Encoding.UTF8.GetBytes("{\"type\":\"subscribe\"}");
            _client?.Send(payload, payload.Length);
        }

        private void ReceiveLoop()
        {
            var remote = new IPEndPoint(IPAddress.Any, 0);
            while (_running && _client != null)
            {
                try
                {
                    var bytes = _client.Receive(ref remote);
                    var json = Encoding.UTF8.GetString(bytes);
                    var state = JsonUtility.FromJson<ControllerState>(json);
                    if (state != null && state.type == "state")
                    {
                        Players[state.player] = state;
                    }
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private static string EscapeJson(string s) =>
            (s ?? string.Empty).Replace("\\", "\\\\").Replace("\"", "\\\"");
    }
}
