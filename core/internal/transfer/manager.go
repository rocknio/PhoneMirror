package transfer

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/errs"
)

const maxRetainedTerminalTasks = 100

// TaskKind enumerates asynchronous device transfer tasks.
type TaskKind string

const (
	KindFilePush   TaskKind = "file_push"
	KindFilePull   TaskKind = "file_pull"
	KindAPKInstall TaskKind = "apk_install"
)

// TaskState enumerates transfer task states.
type TaskState string

const (
	StatePending   TaskState = "pending"
	StateRunning   TaskState = "running"
	StateCompleted TaskState = "completed"
	StateFailed    TaskState = "failed"
	StateCanceled  TaskState = "canceled"
)

// Task describes the status and progress of one push or APK installation job.
type Task struct {
	TaskID           string    `json:"taskId"`
	Kind             TaskKind  `json:"kind"`
	Serial           string    `json:"serial"`
	State            TaskState `json:"state"`
	Stage            string    `json:"stage,omitempty"`
	Progress         int       `json:"progress"` // 0..100
	BytesSent        int64     `json:"bytesSent,omitempty"`
	TotalBytes       int64     `json:"totalBytes,omitempty"`
	TargetDir        string    `json:"targetDir,omitempty"`
	FileName        string    `json:"fileName,omitempty"`
	UploadedPaths   []string  `json:"uploadedPaths,omitempty"`
	SavedPaths      []string  `json:"savedPaths,omitempty"`
	ErrorCode       string    `json:"errorCode,omitempty"`
	ErrorMessage     string    `json:"errorMessage,omitempty"`
	UpdatedAtUnixMs  int64     `json:"updatedAtUnixMs"`
}

// Manager orchestrates asynchronous file push and APK install tasks with cancellation and progress reporting.
type Manager struct {
	adbClient  *adb.Client
	onProgress func(Task)

	mu      sync.RWMutex
	tasks   map[string]*Task
	cancels map[string]context.CancelFunc
}

// NewManager creates a transfer manager backed by adbClient.
func NewManager(adbClient *adb.Client, onProgress func(Task)) *Manager {
	return &Manager{
		adbClient:  adbClient,
		onProgress: onProgress,
		tasks:      make(map[string]*Task),
		cancels:    make(map[string]context.CancelFunc),
	}
}

// StartFilePush queues an async file/directory push followed by Android media library scan.
func (m *Manager) StartFilePush(parentCtx context.Context, serial string, localPaths []string, targetDir string) (Task, error) {
	if strings.TrimSpace(serial) == "" || len(localPaths) == 0 {
		return Task{}, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "serial and non-empty paths are required")
	}
	if strings.TrimSpace(targetDir) == "" {
		targetDir = "/sdcard/Download"
	}

	taskID := newTaskID()
	label := filepath.Base(localPaths[0])
	if len(localPaths) > 1 {
		label = label + " +"
	}
	task := &Task{
		TaskID:          taskID,
		Kind:            KindFilePush,
		Serial:          serial,
		State:           StateRunning,
		Stage:           "uploading",
		Progress:        0,
		TargetDir:       targetDir,
		FileName:        label,
		UpdatedAtUnixMs: time.Now().UnixMilli(),
	}

	ctx, cancel := context.WithCancel(parentCtx)
	m.mu.Lock()
	m.tasks[taskID] = task
	m.cancels[taskID] = cancel
	snap := *task
	m.mu.Unlock()
	m.emit(snap)

	go func() {
		defer cancel()
		defer m.clearCancel(taskID)

		uploaded, err := m.adbClient.PushPaths(ctx, serial, localPaths, targetDir, func(sent, total int64) {
			pct := 0
			if total > 0 {
				pct = int((sent * 95) / total)
				if pct > 95 {
					pct = 95
				}
			}
			m.update(taskID, func(t *Task) {
				t.BytesSent = sent
				t.TotalBytes = total
				t.Progress = pct
				t.Stage = "uploading"
			})
		})
		if err != nil {
			m.failOrCancel(taskID, err)
			return
		}

		m.update(taskID, func(t *Task) {
			t.Stage = "scanning_media"
			t.Progress = 97
			t.UploadedPaths = uploaded
		})
		// Trigger Android media library refresh; failure here is non-fatal to file upload.
		_ = m.adbClient.ScanMediaFiles(ctx, serial, uploaded)

		m.update(taskID, func(t *Task) {
			t.State = StateCompleted
			t.Stage = "completed"
			t.Progress = 100
			t.UploadedPaths = uploaded
		})
	}()

	return snap, nil
}

// StartFilePull queues an async pull of remote files/directories from the Android phone into localTargetDir.
func (m *Manager) StartFilePull(parentCtx context.Context, serial string, remotePaths []string, localTargetDir string) (Task, error) {
	if strings.TrimSpace(serial) == "" || len(remotePaths) == 0 || strings.TrimSpace(localTargetDir) == "" {
		return Task{}, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "serial, remotePaths, and localTargetDir are required")
	}

	taskID := newTaskID()
	label := filepath.Base(remotePaths[0])
	if len(remotePaths) > 1 {
		label = label + " +"
	}
	task := &Task{
		TaskID:          taskID,
		Kind:            KindFilePull,
		Serial:          serial,
		State:           StateRunning,
		Stage:           "downloading",
		Progress:        0,
		TargetDir:       localTargetDir,
		FileName:        label,
		UpdatedAtUnixMs: time.Now().UnixMilli(),
	}

	ctx, cancel := context.WithCancel(parentCtx)
	m.mu.Lock()
	m.tasks[taskID] = task
	m.cancels[taskID] = cancel
	snap := *task
	m.mu.Unlock()
	m.emit(snap)

	go func() {
		defer cancel()
		defer m.clearCancel(taskID)

		saved, err := m.adbClient.PullPaths(ctx, serial, remotePaths, localTargetDir, func(recv, total int64) {
			pct := 0
			if total > 0 {
				pct = int((recv * 100) / total)
				if pct > 99 {
					pct = 99
				}
			}
			m.update(taskID, func(t *Task) {
				t.BytesSent = recv
				t.TotalBytes = total
				t.Progress = pct
				t.Stage = "downloading"
			})
		})
		if err != nil {
			m.failOrCancel(taskID, err)
			return
		}

		m.update(taskID, func(t *Task) {
			t.State = StateCompleted
			t.Stage = "completed"
			t.Progress = 100
			t.SavedPaths = saved
		})
	}()

	return snap, nil
}

// StartAPKInstall queues an async `pm install -r -t` APK installation job.
func (m *Manager) StartAPKInstall(parentCtx context.Context, serial, apkPath string) (Task, error) {
	if strings.TrimSpace(serial) == "" || strings.TrimSpace(apkPath) == "" {
		return Task{}, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "serial and apkPath are required")
	}
	if !strings.HasSuffix(strings.ToLower(strings.TrimSpace(apkPath)), ".apk") {
		return Task{}, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "apkPath must end with .apk")
	}

	taskID := newTaskID()
	task := &Task{
		TaskID:          taskID,
		Kind:            KindAPKInstall,
		Serial:          serial,
		State:           StateRunning,
		Stage:           "uploading",
		Progress:        0,
		FileName:        filepath.Base(apkPath),
		UpdatedAtUnixMs: time.Now().UnixMilli(),
	}

	ctx, cancel := context.WithCancel(parentCtx)
	m.mu.Lock()
	m.tasks[taskID] = task
	m.cancels[taskID] = cancel
	snap := *task
	m.mu.Unlock()
	m.emit(snap)

	go func() {
		defer cancel()
		defer m.clearCancel(taskID)

		err := m.adbClient.InstallAPK(ctx, serial, apkPath, func(percent int, stage string) {
			m.update(taskID, func(t *Task) {
				t.Progress = percent
				t.Stage = stage
			})
		})
		if err != nil {
			m.failOrCancel(taskID, err)
			return
		}
		m.update(taskID, func(t *Task) {
			t.State = StateCompleted
			t.Stage = "completed"
			t.Progress = 100
		})
	}()

	return snap, nil
}

// Cancel aborts an in-flight transfer or APK installation task.
func (m *Manager) Cancel(taskID string) error {
	m.mu.Lock()
	cancel, ok := m.cancels[taskID]
	_, exists := m.tasks[taskID]
	m.mu.Unlock()
	if !exists {
		return errs.New(errs.CodeNotFound, http.StatusNotFound, "transfer task not found")
	}
	if ok && cancel != nil {
		cancel()
	}
	return nil
}

// Get retrieves the latest snapshot of a task.
func (m *Manager) Get(taskID string) (Task, bool) {
	m.mu.RLock()
	t, ok := m.tasks[taskID]
	if !ok {
		m.mu.RUnlock()
		return Task{}, false
	}
	cp := *t
	m.mu.RUnlock()
	return cp, true
}

func (m *Manager) update(taskID string, fn func(*Task)) {
	m.mu.Lock()
	t, ok := m.tasks[taskID]
	if !ok {
		m.mu.Unlock()
		return
	}
	fn(t)
	t.UpdatedAtUnixMs = time.Now().UnixMilli()
	cp := *t
	m.mu.Unlock()
	m.emit(cp)
}

func (m *Manager) failOrCancel(taskID string, err error) {
	ae := errs.AsAppError(err)
	m.update(taskID, func(t *Task) {
		if errors.Is(err, context.Canceled) {
			t.State = StateCanceled
			t.Stage = "canceled"
		} else {
			t.State = StateFailed
			t.Stage = "failed"
			t.ErrorCode = ae.Code
			t.ErrorMessage = ae.Message
		}
	})
}

func (m *Manager) clearCancel(taskID string) {
	m.mu.Lock()
	delete(m.cancels, taskID)
	m.pruneTerminalTasksLocked()
	m.mu.Unlock()
}

func (m *Manager) pruneTerminalTasksLocked() {
	type item struct {
		id string
		ts int64
	}
	var terminal []item
	for id, t := range m.tasks {
		if t.State == StateCompleted || t.State == StateFailed || t.State == StateCanceled {
			terminal = append(terminal, item{id: id, ts: t.UpdatedAtUnixMs})
		}
	}
	if len(terminal) <= maxRetainedTerminalTasks {
		return
	}
	sort.Slice(terminal, func(i, j int) bool {
		return terminal[i].ts < terminal[j].ts
	})
	excess := len(terminal) - maxRetainedTerminalTasks
	for i := 0; i < excess; i++ {
		delete(m.tasks, terminal[i].id)
	}
}

func (m *Manager) emit(t Task) {
	if m.onProgress != nil {
		m.onProgress(t)
	}
}

func newTaskID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "tr_" + hex.EncodeToString(b[:])
}
