package errs

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// Error codes defined by detailed-design.md Section 7.2.
const (
	CodeUnauthorized          = "ERR_UNAUTHORIZED"
	CodeInvalidRequest        = "ERR_INVALID_REQUEST"
	CodeNotFound              = "ERR_NOT_FOUND"
	CodeInternal              = "ERR_INTERNAL"
	CodeAdbNotFound           = "ERR_ADB_NOT_FOUND"
	CodeAdbDaemonFailed       = "ERR_ADB_DAEMON_FAILED"
	CodeDeviceUnauthorized    = "ERR_DEVICE_UNAUTHORIZED"
	CodeDeviceOffline         = "ERR_DEVICE_OFFLINE"
	CodeAndroidUnsupported    = "ERR_ANDROID_UNSUPPORTED"
	CodeWirelessPairFailed    = "ERR_WIRELESS_PAIR_FAILED"
	CodeWirelessConnectFailed = "ERR_WIRELESS_CONNECT_FAILED"
	CodeScrcpyPushFailed      = "ERR_SCRCPY_PUSH_FAILED"
	CodeSessionStartTimeout   = "ERR_SESSION_START_TIMEOUT"
	CodeApkInstallFailed      = "ERR_APK_INSTALL_FAILED"
	CodeFilePushFailed        = "ERR_FILE_PUSH_FAILED"
	CodeFilePullFailed        = "ERR_FILE_PULL_FAILED"
	CodeFileListFailed        = "ERR_FILE_LIST_FAILED"
	CodeScreenshotFailed      = "ERR_SCREENSHOT_FAILED"
)

// Warning codes emitted during active sessions.
const (
	WarnInputPermissionDenied = "WARN_INPUT_PERMISSION_DENIED"
	WarnAudioUnavailable      = "WARN_AUDIO_UNAVAILABLE"
	WarnVideoFallbackH264     = "WARN_VIDEO_FALLBACK_H264"
	WarnStartAppFailed        = "WARN_START_APP_FAILED"
)

// AppError represents a structured domain error mapped to HTTP and WS responses.
type AppError struct {
	Code       string         `json:"code"`
	Message    string         `json:"message"`
	Details    map[string]any `json:"details,omitempty"`
	HTTPStatus int            `json:"-"`
	Cause      error          `json:"-"`
}

func (e *AppError) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %s (%v)", e.Code, e.Message, e.Cause)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func (e *AppError) Unwrap() error {
	return e.Cause
}

// New creates a new AppError with an explicit HTTP status.
func New(code string, status int, message string) *AppError {
	return &AppError{
		Code:       code,
		Message:    message,
		HTTPStatus: status,
	}
}

// Wrap creates a new AppError wrapping an underlying error.
func Wrap(code string, status int, message string, cause error) *AppError {
	return &AppError{
		Code:       code,
		Message:    message,
		HTTPStatus: status,
		Cause:      cause,
	}
}

// WithDetails attaches structured details to the error.
func (e *AppError) WithDetails(details map[string]any) *AppError {
	e.Details = details
	return e
}

// AsAppError converts any error into an *AppError.
func AsAppError(err error) *AppError {
	if err == nil {
		return nil
	}
	var ae *AppError
	if errors.As(err, &ae) {
		if ae.HTTPStatus == 0 {
			ae.HTTPStatus = http.StatusInternalServerError
		}
		return ae
	}
	return Wrap(CodeInternal, http.StatusInternalServerError, err.Error(), err)
}

// NormalizeVendor maps Android manufacturer/brand strings to canonical ROM guidance buckets.
func NormalizeVendor(manufacturer, brand string) string {
	combined := strings.ToLower(strings.TrimSpace(manufacturer + " " + brand))
	switch {
	case strings.Contains(combined, "xiaomi"), strings.Contains(combined, "redmi"), strings.Contains(combined, "poco"):
		return "xiaomi"
	case strings.Contains(combined, "oppo"), strings.Contains(combined, "oneplus"), strings.Contains(combined, "realme"):
		return "oppo"
	case strings.Contains(combined, "vivo"), strings.Contains(combined, "iqoo"):
		return "vivo"
	case strings.Contains(combined, "huawei"), strings.Contains(combined, "honor"):
		return "huawei"
	default:
		return "generic"
	}
}
