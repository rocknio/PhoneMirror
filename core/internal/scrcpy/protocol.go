package scrcpy

import (
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"strings"
	"unicode/utf8"
)

// Scrcpy v3.1 ControlMessageReader wire limits.
const (
	MaxClipboardTextBytes = (1 << 18) - 14 // 262130 bytes
	MaxInjectTextBytes    = 300
)

// Scrcpy v3.x codec fourcc constants (big-endian uint32).
const (
	CodecIDH264 uint32 = 0x68323634 // "h264"
	CodecIDH265 uint32 = 0x68323635 // "h265"
	CodecIDAV1  uint32 = 0x00617631 // "av1"
	CodecIDOpus uint32 = 0x6f707573 // "opus"
	CodecIDNone uint32 = 0x00000000 // audio disabled
	CodecIDErr  uint32 = 0x00000001 // audio capture error on device
)

// Frame packet flags in bit 63 and bit 62 of ptsAndFlags.
const (
	PacketFlagConfig uint64 = 1 << 63
	PacketFlagKey    uint64 = 1 << 62
	PacketPTSMask    uint64 = ^(PacketFlagConfig | PacketFlagKey)
)

// Scrcpy v3.x control message types (client -> device).
const (
	ControlMsgInjectKeycode        byte = 0
	ControlMsgInjectText           byte = 1
	ControlMsgInjectTouchEvent     byte = 2
	ControlMsgInjectScrollEvent    byte = 3
	ControlMsgBackOrScreenOn       byte = 4
	ControlMsgExpandNotifPanel     byte = 5
	ControlMsgExpandSettingsPanel  byte = 6
	ControlMsgCollapsePanels       byte = 7
	ControlMsgGetClipboard         byte = 8
	ControlMsgSetClipboard         byte = 9
	ControlMsgSetDisplayPower      byte = 10
	ControlMsgRotateDevice         byte = 11
	ControlMsgUHIDCreate           byte = 12
	ControlMsgUHIDInput            byte = 13
	ControlMsgUHIDDestroy          byte = 14
	ControlMsgOpenHardKeyboardMenu byte = 15
	ControlMsgStartApp             byte = 16
	ControlMsgResetVideo           byte = 17
)

// Scrcpy v3.x device message types (device -> client).
const (
	DeviceMsgClipboard    byte = 0
	DeviceMsgAckClipboard byte = 1
	DeviceMsgUHIDOutput   byte = 2
)

// Android keycode constants used by toolbar actions.
const (
	AndroidKeyHome       uint32 = 3
	AndroidKeyBack       uint32 = 4
	AndroidKeyVolumeUp   uint32 = 24
	AndroidKeyVolumeDown uint32 = 25
	AndroidKeyPower      uint32 = 26
	AndroidKeyAppSwitch  uint32 = 187
)

// MediaPacket represents a single scrcpy video or audio packet with metadata.
type MediaPacket struct {
	PTS      uint64
	IsConfig bool
	IsKey    bool
	Data     []byte
}

// ReadVideoCodecMeta reads the 12-byte video codec header (codec_id, width, height).
func ReadVideoCodecMeta(r io.Reader) (codecID, width, height uint32, err error) {
	var buf [12]byte
	if _, err = io.ReadFull(r, buf[:]); err != nil {
		return 0, 0, 0, err
	}
	return binary.BigEndian.Uint32(buf[0:4]),
		binary.BigEndian.Uint32(buf[4:8]),
		binary.BigEndian.Uint32(buf[8:12]),
		nil
}

// ReadAudioCodecMeta reads the 4-byte audio codec ID header.
func ReadAudioCodecMeta(r io.Reader) (uint32, error) {
	var buf [4]byte
	if _, err := io.ReadFull(r, buf[:]); err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint32(buf[:]), nil
}

// ReadMediaPacket reads the 12-byte scrcpy frame header followed by the packet payload.
func ReadMediaPacket(r io.Reader) (MediaPacket, error) {
	var hdr [12]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return MediaPacket{}, err
	}
	ptsAndFlags := binary.BigEndian.Uint64(hdr[0:8])
	size := binary.BigEndian.Uint32(hdr[8:12])
	if size > 32*1024*1024 {
		return MediaPacket{}, fmt.Errorf("scrcpy packet size %d exceeds 32MB safety cap", size)
	}
	payload := make([]byte, size)
	if size > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return MediaPacket{}, err
		}
	}
	return MediaPacket{
		PTS:      ptsAndFlags & PacketPTSMask,
		IsConfig: (ptsAndFlags & PacketFlagConfig) != 0,
		IsKey:    (ptsAndFlags & PacketFlagKey) != 0,
		Data:     payload,
	}, nil
}

// EncodeInjectKeycode encodes ControlMsgInjectKeycode (14 bytes).
func EncodeInjectKeycode(action byte, keycode, repeat, metaState uint32) []byte {
	buf := make([]byte, 14)
	buf[0] = ControlMsgInjectKeycode
	buf[1] = action
	binary.BigEndian.PutUint32(buf[2:6], keycode)
	binary.BigEndian.PutUint32(buf[6:10], repeat)
	binary.BigEndian.PutUint32(buf[10:14], metaState)
	return buf
}

// TruncateUTF8Bytes safely truncates s to at most maxBytes bytes without splitting multi-byte UTF-8 runes.
func TruncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		if maxBytes <= 0 {
			return ""
		}
		return s
	}
	// Walk backwards from maxBytes to the nearest UTF-8 rune start boundary.
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

// EncodeInjectText encodes ControlMsgInjectText (1 + 4 + len(text) bytes), safely bounded to MaxInjectTextBytes.
func EncodeInjectText(text string) []byte {
	safe := TruncateUTF8Bytes(text, MaxInjectTextBytes)
	b := []byte(safe)
	buf := make([]byte, 5+len(b))
	buf[0] = ControlMsgInjectText
	binary.BigEndian.PutUint32(buf[1:5], uint32(len(b)))
	copy(buf[5:], b)
	return buf
}

// EncodeInjectTouchEvent encodes ControlMsgInjectTouchEvent (32 bytes, scrcpy v3 wire format).
func EncodeInjectTouchEvent(action byte, pointerID int64, x, y int32, screenW, screenH uint16, pressure uint16, actionButton, buttons uint32) []byte {
	buf := make([]byte, 32)
	buf[0] = ControlMsgInjectTouchEvent
	buf[1] = action
	binary.BigEndian.PutUint64(buf[2:10], uint64(pointerID))
	binary.BigEndian.PutUint32(buf[10:14], uint32(x))
	binary.BigEndian.PutUint32(buf[14:18], uint32(y))
	binary.BigEndian.PutUint16(buf[18:20], screenW)
	binary.BigEndian.PutUint16(buf[20:22], screenH)
	binary.BigEndian.PutUint16(buf[22:24], pressure)
	binary.BigEndian.PutUint32(buf[24:28], actionButton)
	binary.BigEndian.PutUint32(buf[28:32], buttons)
	return buf
}

// floatToI16Fixed converts a normalized scroll delta in [-1, 1] to scrcpy's signed 16-bit fixed-point value.
func floatToI16Fixed(v float32) int16 {
	if math.IsNaN(float64(v)) {
		return 0
	}
	if v > 1.0 {
		v = 1.0
	} else if v < -1.0 {
		v = -1.0
	}
	scaled := int32(math.Round(float64(v) * 32768.0))
	if scaled > 32767 {
		return 32767
	}
	if scaled < -32768 {
		return -32768
	}
	return int16(scaled)
}

// EncodeInjectScrollEvent encodes ControlMsgInjectScrollEvent (21 bytes, scrcpy v3 wire format).
func EncodeInjectScrollEvent(x, y int32, screenW, screenH uint16, hScroll, vScroll float32, buttons uint32) []byte {
	buf := make([]byte, 21)
	buf[0] = ControlMsgInjectScrollEvent
	binary.BigEndian.PutUint32(buf[1:5], uint32(x))
	binary.BigEndian.PutUint32(buf[5:9], uint32(y))
	binary.BigEndian.PutUint16(buf[9:11], screenW)
	binary.BigEndian.PutUint16(buf[11:13], screenH)
	binary.BigEndian.PutUint16(buf[13:15], uint16(floatToI16Fixed(hScroll)))
	binary.BigEndian.PutUint16(buf[15:17], uint16(floatToI16Fixed(vScroll)))
	binary.BigEndian.PutUint32(buf[17:21], buttons)
	return buf
}

// EncodeSetClipboard encodes ControlMsgSetClipboard (1 + 8 + 1 + 4 + len(text) bytes), safely bounded to MaxClipboardTextBytes.
func EncodeSetClipboard(sequence uint64, paste bool, text string) []byte {
	safe := TruncateUTF8Bytes(text, MaxClipboardTextBytes)
	b := []byte(safe)
	buf := make([]byte, 14+len(b))
	buf[0] = ControlMsgSetClipboard
	binary.BigEndian.PutUint64(buf[1:9], sequence)
	if paste {
		buf[9] = 1
	}
	binary.BigEndian.PutUint32(buf[10:14], uint32(len(b)))
	copy(buf[14:], b)
	return buf
}

// EncodeResetVideo encodes ControlMsgResetVideo (1 byte), asking scrcpy-server to reset the encoder and emit a fresh IDR keyframe.
func EncodeResetVideo() []byte {
	return []byte{ControlMsgResetVideo}
}

// EncodeStartApp encodes ControlMsgStartApp (2 + len(package) bytes), asking scrcpy-server to
// launch the given app on the mirrored (virtual) display. scrcpy v3.x has no start_app server
// command-line option, so this control message is the only way to start an app. A leading "+"
// legacy prefix is stripped; names are capped to the 1-byte length field limit (255).
func EncodeStartApp(packageName string) []byte {
	name := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(packageName), "+"))
	if len(name) > 255 {
		name = name[:255]
	}
	buf := make([]byte, 2+len(name))
	buf[0] = ControlMsgStartApp
	buf[1] = byte(len(name))
	copy(buf[2:], name)
	return buf
}

// EncodeSetDisplayPower encodes ControlMsgSetDisplayPower (2 bytes).
func EncodeSetDisplayPower(on bool) []byte {
	var flag byte
	if on {
		flag = 1
	}
	return []byte{ControlMsgSetDisplayPower, flag}
}

// EncodeRotateDevice encodes ControlMsgRotateDevice (1 byte).
func EncodeRotateDevice() []byte {
	return []byte{ControlMsgRotateDevice}
}

// EncodeExpandNotifPanel encodes ControlMsgExpandNotifPanel (1 byte).
func EncodeExpandNotifPanel() []byte {
	return []byte{ControlMsgExpandNotifPanel}
}

// EncodeBackOrScreenOn encodes ControlMsgBackOrScreenOn (2 bytes).
func EncodeBackOrScreenOn(action byte) []byte {
	return []byte{ControlMsgBackOrScreenOn, action}
}

// DeviceMessage represents a decoded control message sent by scrcpy-server to the client.
type DeviceMessage struct {
	Type     byte
	Text     string
	Sequence uint64
	UHIDID   uint16
	UHIDData []byte
}

// ReadDeviceMessage reads and decodes one device-to-client control message from the scrcpy control socket.
func ReadDeviceMessage(r io.Reader) (DeviceMessage, error) {
	var t [1]byte
	if _, err := io.ReadFull(r, t[:]); err != nil {
		return DeviceMessage{}, err
	}
	switch t[0] {
	case DeviceMsgClipboard:
		var lenBuf [4]byte
		if _, err := io.ReadFull(r, lenBuf[:]); err != nil {
			return DeviceMessage{}, err
		}
		n := binary.BigEndian.Uint32(lenBuf[:])
		if n > 2*1024*1024 {
			return DeviceMessage{}, fmt.Errorf("clipboard message length %d exceeds 2MB cap", n)
		}
		data := make([]byte, n)
		if n > 0 {
			if _, err := io.ReadFull(r, data); err != nil {
				return DeviceMessage{}, err
			}
		}
		return DeviceMessage{
			Type: DeviceMsgClipboard,
			Text: string(data),
		}, nil

	case DeviceMsgAckClipboard:
		var seqBuf [8]byte
		if _, err := io.ReadFull(r, seqBuf[:]); err != nil {
			return DeviceMessage{}, err
		}
		return DeviceMessage{
			Type:     DeviceMsgAckClipboard,
			Sequence: binary.BigEndian.Uint64(seqBuf[:]),
		}, nil

	case DeviceMsgUHIDOutput:
		var hdr [4]byte
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			return DeviceMessage{}, err
		}
		id := binary.BigEndian.Uint16(hdr[0:2])
		n := binary.BigEndian.Uint16(hdr[2:4])
		data := make([]byte, n)
		if n > 0 {
			if _, err := io.ReadFull(r, data); err != nil {
				return DeviceMessage{}, err
			}
		}
		return DeviceMessage{
			Type:     DeviceMsgUHIDOutput,
			UHIDID:   id,
			UHIDData: data,
		}, nil

	default:
		return DeviceMessage{}, fmt.Errorf("unknown scrcpy device message type %d", t[0])
	}
}
