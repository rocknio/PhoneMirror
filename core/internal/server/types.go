package server

import (
	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/mdns"
	"github.com/phonemirror/core/internal/scrcpy"
	"github.com/phonemirror/core/internal/transfer"
)

// APIResponse is the uniform JSON envelope for all HTTP endpoints.
type APIResponse struct {
	OK    bool       `json:"ok"`
	Data  any        `json:"data,omitempty"`
	Error *ErrorBody `json:"error,omitempty"`
}

// ErrorBody matches detailed-design.md Section 3.
type ErrorBody struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details,omitempty"`
}

// HealthData is returned by GET /api/v1/health.
type HealthData struct {
	Version         string `json:"version"`
	ProtocolVersion int    `json:"protocolVersion"`
	AdbConnected    bool   `json:"adbConnected"`
	AdbSource       string `json:"adbSource"`
	AdbVersion      int    `json:"adbVersion"`
	AdbPort         int    `json:"adbPort"`
}

// DevicesData is returned by GET /api/v1/devices.
type DevicesData struct {
	Connected  []adb.Device            `json:"connected"`
	Discovered []mdns.DiscoveredDevice `json:"discovered"`
}

// AdbConfigRequest updates the optional custom ADB binary path.
type AdbConfigRequest struct {
	CustomPath string `json:"customPath"`
}

// WirelessAddressRequest is used for wireless connect/disconnect.
type WirelessAddressRequest struct {
	Address string `json:"address"`
}

// WirelessPairRequest is used for Android 11+ pairing code authentication.
type WirelessPairRequest struct {
	PairAddress    string `json:"pairAddress"`
	Code           string `json:"code"`
	ConnectAddress string `json:"connectAddress,omitempty"`
}

// CreateSessionResponse is returned by POST /api/v1/sessions.
type CreateSessionResponse struct {
	SessionID string                `json:"sessionId"`
	WSPath    string                `json:"wsPath"`
	Device    adb.Device            `json:"device"`
	Session   scrcpy.SessionSummary `json:"session"`
}

// PushFilesRequest triggers async file/folder upload to a device.
type PushFilesRequest struct {
	Paths     []string `json:"paths"`
	TargetDir string   `json:"targetDir"`
}

// PullFilesRequest triggers async download of remote device files/folders into a local directory.
type PullFilesRequest struct {
	RemotePaths    []string `json:"remotePaths"`
	LocalTargetDir string   `json:"localTargetDir"`
}

// DeviceFilesData is returned by GET /api/v1/devices/{serial}/files.
type DeviceFilesData struct {
	Path    string                `json:"path"`
	Entries []adb.RemoteFileEntry `json:"entries"`
}

// MakeDirRequest creates a folder on the remote device.
type MakeDirRequest struct {
	Path string `json:"path"`
}

// DeleteFilesRequest deletes one or more files/folders on the remote device.
type DeleteFilesRequest struct {
	Paths []string `json:"paths"`
}

// InstallAPKRequest triggers async `pm install -r -t` on a device.
type InstallAPKRequest struct {
	APKPath string `json:"apkPath"`
}

// HostClipboardUpdateRequest notifies Go Core that the host OS clipboard changed.
type HostClipboardUpdateRequest struct {
	Text            string `json:"text"`
	Hash            string `json:"hash,omitempty"`
	TargetSessionID string `json:"targetSessionId,omitempty"`
	Force           bool   `json:"force,omitempty"`
}

// ControlEvent is pushed as JSON over /ws/control to Electron Main.
type ControlEvent struct {
	Type       string                  `json:"type"`
	Connected  []adb.Device            `json:"connected,omitempty"`
	Discovered []mdns.DiscoveredDevice `json:"discovered,omitempty"`
	SessionID  string                  `json:"sessionId,omitempty"`
	Serial     string                  `json:"serial,omitempty"`
	State      scrcpy.SessionState     `json:"state,omitempty"`
	Reason     string                  `json:"reason,omitempty"`
	Task       *transfer.Task          `json:"task,omitempty"`
	Text       string                  `json:"text,omitempty"`
	Hash       string                  `json:"hash,omitempty"`
	Code       string                  `json:"code,omitempty"`
	Vendor     string                  `json:"vendor,omitempty"`
	Message    string                  `json:"message,omitempty"`
}
