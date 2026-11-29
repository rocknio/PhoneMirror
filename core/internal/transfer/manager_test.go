package transfer

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/phonemirror/core/internal/adb"
)

func startMockTransferADB(t *testing.T) (port int, scanned *[]string, mu *sync.Mutex) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	var m sync.Mutex
	var scans []string

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				cmd, err := adb.ReadLengthPrefixed(c)
				if err != nil || !strings.HasPrefix(cmd, "host:transport:") {
					return
				}
				_, _ = io.WriteString(c, "OKAY")
				svc, err := adb.ReadLengthPrefixed(c)
				if err != nil {
					return
				}
				switch {
				case svc == "sync:":
					_, _ = io.WriteString(c, "OKAY")
					var hdr [8]byte
					if _, err := io.ReadFull(c, hdr[:]); err != nil {
						return
					}
					specLen := binary.LittleEndian.Uint32(hdr[4:8])
					_, _ = io.CopyN(io.Discard, c, int64(specLen))
					for {
						if _, err := io.ReadFull(c, hdr[:]); err != nil {
							return
						}
						id := string(hdr[0:4])
						arg := binary.LittleEndian.Uint32(hdr[4:8])
						if id == "DATA" {
							_, _ = io.CopyN(io.Discard, c, int64(arg))
						} else if id == "DONE" {
							var ok [8]byte
							copy(ok[0:4], "OKAY")
							_, _ = c.Write(ok[:])
							return
						}
					}
				case strings.HasPrefix(svc, "shell:am broadcast"):
					m.Lock()
					scans = append(scans, svc)
					m.Unlock()
					_, _ = io.WriteString(c, "OKAY")
				default:
					_, _ = io.WriteString(c, "OKAY")
				}
			}(conn)
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port, &scans, &m
}

func TestManagerFilePushCompletesAndScansMedia(t *testing.T) {
	port, scans, mu := startMockTransferADB(t)
	client := adb.NewClientWithAddr("127.0.0.1", port)

	doneCh := make(chan Task, 1)
	mgr := NewManager(client, func(task Task) {
		if task.State == StateCompleted || task.State == StateFailed {
			select {
			case doneCh <- task:
			default:
			}
		}
	})

	tmp := t.TempDir()
	f1 := filepath.Join(tmp, "photo.jpg")
	if err := os.WriteFile(f1, []byte("fakejpegbytes"), 0o644); err != nil {
		t.Fatal(err)
	}

	task, err := mgr.StartFilePush(context.Background(), "SER1", []string{f1}, "/sdcard/Download")
	if err != nil {
		t.Fatalf("StartFilePush failed: %v", err)
	}

	select {
	case final := <-doneCh:
		if final.State != StateCompleted || final.Progress != 100 || len(final.UploadedPaths) != 1 {
			t.Fatalf("unexpected final task: %+v", final)
		}
		if final.TaskID != task.TaskID {
			t.Fatalf("task ID mismatch")
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for push task completion")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(*scans) == 0 || !strings.Contains((*scans)[0], "MEDIA_SCANNER_SCAN_FILE") {
		t.Fatalf("expected MEDIA_SCANNER_SCAN_FILE broadcast, got %v", *scans)
	}
	_ = fmt.Sprint()
}

func TestFailOrCancelRecognizesWrappedContextCanceled(t *testing.T) {
	mgr := NewManager(nil, nil)
	mgr.mu.Lock()
	mgr.tasks["tr_cancel"] = &Task{TaskID: "tr_cancel", State: StateRunning}
	mgr.mu.Unlock()

	// Wrapped context.Canceled (as produced by errs.Wrap in InstallAPK) must transition to StateCanceled (R1C-020).
	mgr.failOrCancel("tr_cancel", fmt.Errorf("wrapped: %w", context.Canceled))
	got, ok := mgr.Get("tr_cancel")
	if !ok || got.State != StateCanceled {
		t.Fatalf("expected StateCanceled for wrapped context.Canceled, got %+v", got)
	}
}

func TestCancelInFlightFilePushTransitionsToCanceled(t *testing.T) {
	// Mock ADB sync server that accepts SEND and stalls during DATA read so Cancel() closes socket mid-transfer (R2C-003).
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	enteredSync := make(chan struct{}, 1)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				cmd, err := adb.ReadLengthPrefixed(c)
				if err != nil || !strings.HasPrefix(cmd, "host:transport:") {
					return
				}
				_, _ = io.WriteString(c, "OKAY")
				svc, err := adb.ReadLengthPrefixed(c)
				if err != nil {
					return
				}
				_, _ = io.WriteString(c, "OKAY")
				if svc == "sync:" {
					// Read SEND header then stall before sending DONE OKAY so Cancel() interrupts readSyncHeader/Write.
					var hdr [8]byte
					if _, err := io.ReadFull(c, hdr[:]); err != nil {
						return
					}
					specLen := binary.LittleEndian.Uint32(hdr[4:8])
					_, _ = io.CopyN(io.Discard, c, int64(specLen))
					select {
					case enteredSync <- struct{}{}:
					default:
					}
					// Stall while client waits for DONE/OKAY or writes DATA.
					time.Sleep(5 * time.Second)
				}
			}(conn)
		}
	}()

	client := adb.NewClientWithAddr("127.0.0.1", ln.Addr().(*net.TCPAddr).Port)
	terminalCh := make(chan Task, 1)
	mgr := NewManager(client, func(task Task) {
		if task.State == StateCanceled || task.State == StateFailed || task.State == StateCompleted {
			select {
			case terminalCh <- task:
			default:
			}
		}
	})

	tmp := t.TempDir()
	f := filepath.Join(tmp, "large.bin")
	if err := os.WriteFile(f, make([]byte, 128*1024), 0o644); err != nil {
		t.Fatal(err)
	}

	task, err := mgr.StartFilePush(context.Background(), "SER_CANCEL", []string{f}, "/sdcard/Download")
	if err != nil {
		t.Fatal(err)
	}

	select {
	case <-enteredSync:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for sync transfer to start")
	}

	if err := mgr.Cancel(task.TaskID); err != nil {
		t.Fatalf("Cancel failed: %v", err)
	}

	select {
	case final := <-terminalCh:
		if final.State != StateCanceled {
			t.Fatalf("expected canceled in-flight push to end in StateCanceled, got %+v", final)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for canceled transfer terminal state")
	}
}
