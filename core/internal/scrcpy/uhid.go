package scrcpy

import "encoding/binary"

// UHIDKeyboardID is the device ID used for PhoneMirror's virtual USB HID keyboard.
const UHIDKeyboardID uint16 = 1

// Standard 8-byte USB Boot Keyboard HID Report Descriptor (matching scrcpy UHID keyboard spec).
var uhidKeyboardReportDesc = []byte{
	0x05, 0x01, // Usage Page (Generic Desktop)
	0x09, 0x06, // Usage (Keyboard)
	0xA1, 0x01, // Collection (Application)
	0x05, 0x07, //   Usage Page (Key Codes)
	0x19, 0xE0, //   Usage Minimum (224)
	0x29, 0xE7, //   Usage Maximum (231)
	0x15, 0x00, //   Logical Minimum (0)
	0x25, 0x01, //   Logical Maximum (1)
	0x75, 0x01, //   Report Size (1)
	0x95, 0x08, //   Report Count (8)
	0x81, 0x02, //   Input (Data, Variable, Absolute) ; Modifier byte
	0x95, 0x01, //   Report Count (1)
	0x75, 0x08, //   Report Size (8)
	0x81, 0x01, //   Input (Constant) ; Reserved byte
	0x95, 0x05, //   Report Count (5)
	0x75, 0x01, //   Report Size (1)
	0x05, 0x08, //   Usage Page (LEDs)
	0x19, 0x01, //   Usage Minimum (1)
	0x29, 0x05, //   Usage Maximum (5)
	0x91, 0x02, //   Output (Data, Variable, Absolute) ; LED report
	0x95, 0x01, //   Report Count (1)
	0x75, 0x03, //   Report Size (3)
	0x91, 0x01, //   Output (Constant) ; LED padding
	0x95, 0x06, //   Report Count (6)
	0x75, 0x08, //   Report Size (8)
	0x15, 0x00, //   Logical Minimum (0)
	0x25, 0x65, //   Logical Maximum (101)
	0x05, 0x07, //   Usage Page (Key Codes)
	0x19, 0x00, //   Usage Minimum (0)
	0x29, 0x65, //   Usage Maximum (101)
	0x81, 0x00, //   Input (Data, Array) ; 6 Key array
	0xC0, // End Collection
}

// EncodeUHIDCreate builds a scrcpy v3 UHID_CREATE message for a virtual keyboard.
// Wire layout (scrcpy 3.x): type(1B) | id(2B) | vendor_id(2B) | product_id(2B) | name_len(1B) | name | desc_len(2B) | desc.
func EncodeUHIDCreate(id uint16, name string) []byte {
	nameBytes := []byte(TruncateUTF8Bytes(name, 127))
	desc := uhidKeyboardReportDesc
	buf := make([]byte, 1+2+2+2+1+len(nameBytes)+2+len(desc))
	off := 0
	buf[off] = ControlMsgUHIDCreate
	off++
	binary.BigEndian.PutUint16(buf[off:off+2], id)
	off += 2
	binary.BigEndian.PutUint16(buf[off:off+2], 0x18d1) // Google vendor ID (standard scrcpy default)
	off += 2
	binary.BigEndian.PutUint16(buf[off:off+2], 0x4ee7) // generic HID keyboard product ID
	off += 2
	buf[off] = byte(len(nameBytes))
	off++
	copy(buf[off:off+len(nameBytes)], nameBytes)
	off += len(nameBytes)
	binary.BigEndian.PutUint16(buf[off:off+2], uint16(len(desc)))
	off += 2
	copy(buf[off:], desc)
	return buf
}

// EncodeUHIDInput builds a scrcpy UHID_INPUT message with an 8-byte boot keyboard HID report.
func EncodeUHIDInput(id uint16, report []byte) []byte {
	buf := make([]byte, 1+2+2+len(report))
	buf[0] = ControlMsgUHIDInput
	binary.BigEndian.PutUint16(buf[1:3], id)
	binary.BigEndian.PutUint16(buf[3:5], uint16(len(report)))
	copy(buf[5:], report)
	return buf
}

// EncodeUHIDDestroy builds a scrcpy UHID_DESTROY message.
func EncodeUHIDDestroy(id uint16) []byte {
	buf := make([]byte, 3)
	buf[0] = ControlMsgUHIDDestroy
	binary.BigEndian.PutUint16(buf[1:3], id)
	return buf
}
