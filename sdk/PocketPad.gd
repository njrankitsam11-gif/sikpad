# Drop-in Godot 4 Node for receiving PocketPad controller input over UDP (port 8766).
extends Node

@export var host: String = "127.0.0.1"
@export var port: int = 8766

var _udp := PacketPeerUDP.new()
var _heartbeat := 0.0
var players: Dictionary = {}

func _ready() -> void:
	_udp.connect_to_host(host, port)
	_send_subscribe()

func _process(delta: float) -> void:
	_heartbeat += delta
	if _heartbeat >= 10.0:
		_heartbeat = 0.0
		_send_subscribe()

	while _udp.get_available_packet_count() > 0:
		var raw := _udp.get_packet().get_string_from_utf8()
		var parsed = JSON.parse_string(raw)
		if typeof(parsed) == TYPE_DICTIONARY and parsed.get("type") == "state":
			players[int(parsed.get("player", 1))] = parsed

func get_player(player: int = 1) -> Dictionary:
	return players.get(player, {})

func set_hud(player: int, text: String) -> void:
	var msg := JSON.stringify({"type": "hud", "player": player, "text": text})
	_udp.put_packet(msg.to_utf8_buffer())

func _send_subscribe() -> void:
	_udp.put_packet('{"type":"subscribe"}'.to_utf8_buffer())
