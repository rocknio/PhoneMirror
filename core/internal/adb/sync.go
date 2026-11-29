package adb

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/phonemirror/core/internal/errs"
)

const (
	syncMaxChunkSize = 64 * 1024
	syncMaxPathBytes = 1024
)

// RemoteStat holds metadata returned by ADB sync STAT.
type RemoteStat struct {
	Mode  uint32
	Size  uint32
	Mtime uint32
}

// ProgressFunc receives cumulative transferred bytes and total bytes.
type ProgressFunc func(sentBytes, totalBytes int64)

// StatFile queries remote file metadata via ADB sync v1 STAT with context cancellation support.
func (c *Client) StatFile(ctx context.Context, serial, remotePath string) (RemoteStat, error) {
	if len(remotePath) > syncMaxPathBytes {
		return RemoteStat{}, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "remote path exceeds ADB sync 1024-byte limit")
	}
	conn, err := c.OpenService(ctx, serial, "sync:")
	if err != nil {
		return RemoteStat{}, err
	}
	defer conn.Close()

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	if err := writeSyncHeader(conn, "STAT", uint32(len(remotePath))); err != nil {
		if ctx.Err() != nil {
			return RemoteStat{}, ctx.Err()
		}
		return RemoteStat{}, err
	}
	if _, err := io.WriteString(conn, remotePath); err != nil {
		if ctx.Err() != nil {
			return RemoteStat{}, ctx.Err()
		}
		return RemoteStat{}, err
	}

	var resp [16]byte
	if _, err := io.ReadFull(conn, resp[:]); err != nil {
		if ctx.Err() != nil {
			return RemoteStat{}, ctx.Err()
		}
		return RemoteStat{}, err
	}
	if string(resp[0:4]) != "STAT" {
		return RemoteStat{}, fmt.Errorf("unexpected sync STAT response %q", string(resp[0:4]))
	}
	return RemoteStat{
		Mode:  binary.LittleEndian.Uint32(resp[4:8]),
		Size:  binary.LittleEndian.Uint32(resp[8:12]),
		Mtime: binary.LittleEndian.Uint32(resp[12:16]),
	}, nil
}

// PushFile uploads a single local file to remotePath via ADB sync v1 SEND/DATA/DONE.
func (c *Client) PushFile(ctx context.Context, serial, localPath, remotePath string, mode uint32, progress ProgressFunc) error {
	f, err := os.Open(localPath)
	if err != nil {
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadRequest, "failed to open local file", err)
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadRequest, "failed to stat local file", err)
	}
	if mode == 0 {
		mode = 0o644
	}
	return c.PushReader(ctx, serial, f, info.Size(), remotePath, mode, info.ModTime(), progress)
}

// PushReader streams an io.Reader to remotePath via ADB sync v1 protocol.
func (c *Client) PushReader(ctx context.Context, serial string, src io.Reader, totalSize int64, remotePath string, mode uint32, mtime time.Time, progress ProgressFunc) error {
	if mode == 0 {
		mode = 0o644
	}
	if totalSize > math.MaxUint32 {
		return errs.New(errs.CodeFilePushFailed, http.StatusBadRequest, "file exceeds ADB sync v1 4GB single-file limit")
	}
	sendSpec := fmt.Sprintf("%s,%d", remotePath, mode)
	if len(sendSpec) > syncMaxPathBytes {
		return errs.New(errs.CodeFilePushFailed, http.StatusBadRequest, "remote file path exceeds ADB sync 1024-byte limit")
	}
	conn, err := c.OpenService(ctx, serial, "sync:")
	if err != nil {
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to open ADB sync service", err)
	}
	defer conn.Close()

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	if err := writeSyncHeader(conn, "SEND", uint32(len(sendSpec))); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to send sync SEND header", err)
	}
	if _, err := io.WriteString(conn, sendSpec); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to send sync path", err)
	}

	buf := make([]byte, syncMaxChunkSize)
	var sent int64
	lastReport := time.Now()
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		n, rErr := src.Read(buf)
		if n > 0 {
			if err := writeSyncHeader(conn, "DATA", uint32(n)); err != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to write sync DATA header", err)
			}
			if _, err := conn.Write(buf[:n]); err != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to write sync DATA chunk", err)
			}
			sent += int64(n)
			if progress != nil && (time.Since(lastReport) >= 100*time.Millisecond || sent == totalSize) {
				progress(sent, totalSize)
				lastReport = time.Now()
			}
		}
		if rErr == io.EOF {
			break
		}
		if rErr != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errs.Wrap(errs.CodeFilePushFailed, http.StatusInternalServerError, "failed reading local file", rErr)
		}
	}

	ts := uint32(mtime.Unix())
	if mtime.IsZero() {
		ts = uint32(time.Now().Unix())
	}
	if err := writeSyncHeader(conn, "DONE", ts); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to send sync DONE", err)
	}

	respID, respLen, err := readSyncHeader(conn)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to read sync status", err)
	}
	switch respID {
	case "OKAY":
		if progress != nil {
			progress(sent, totalSize)
		}
		return nil
	case "FAIL":
		msgBuf := make([]byte, respLen)
		if respLen > 0 {
			_, _ = io.ReadFull(conn, msgBuf)
		}
		return errs.New(errs.CodeFilePushFailed, http.StatusBadGateway, fmt.Sprintf("adb sync failed: %s", string(msgBuf)))
	default:
		return errs.New(errs.CodeFilePushFailed, http.StatusBadGateway, fmt.Sprintf("unexpected adb sync status %q", respID))
	}
}

// PushPaths recursively uploads local files and directories to remoteTargetDir and returns uploaded remote paths.
func (c *Client) PushPaths(ctx context.Context, serial string, localPaths []string, remoteTargetDir string, progress ProgressFunc) ([]string, error) {
	if len(localPaths) == 0 {
		return nil, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "no paths provided")
	}
	if strings.TrimSpace(remoteTargetDir) == "" {
		remoteTargetDir = "/sdcard/Download"
	}
	remoteTargetDir = path.Clean("/" + strings.TrimPrefix(remoteTargetDir, "/"))

	type fileEntry struct {
		localPath  string
		remotePath string
		size       int64
	}
	var entries []fileEntry
	var totalBytes int64
	dirsToEnsure := map[string]struct{}{remoteTargetDir: {}}

	for _, lp := range localPaths {
		info, err := os.Stat(lp)
		if err != nil {
			return nil, errs.Wrap(errs.CodeFilePushFailed, http.StatusBadRequest, fmt.Sprintf("cannot access %s", lp), err)
		}
		base := filepath.Base(lp)
		if !info.IsDir() {
			entries = append(entries, fileEntry{
				localPath:  lp,
				remotePath: path.Join(remoteTargetDir, base),
				size:       info.Size(),
			})
			totalBytes += info.Size()
			continue
		}

		walkErr := filepath.WalkDir(lp, func(curr string, d os.DirEntry, err error) error {
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(lp, curr)
			if err != nil {
				return err
			}
			remoteRel := filepath.ToSlash(rel)
			remoteFull := path.Join(remoteTargetDir, base)
			if remoteRel != "." {
				remoteFull = path.Join(remoteFull, remoteRel)
			}
			if d.IsDir() {
				dirsToEnsure[remoteFull] = struct{}{}
				return nil
			}
			fi, err := d.Info()
			if err != nil {
				return err
			}
			entries = append(entries, fileEntry{
				localPath:  curr,
				remotePath: remoteFull,
				size:       fi.Size(),
			})
			totalBytes += fi.Size()
			return nil
		})
		if walkErr != nil {
			return nil, errs.Wrap(errs.CodeFilePushFailed, http.StatusBadRequest, "failed walking directory", walkErr)
		}
	}

	// Ensure remote directories exist using single shell command with strict POSIX quoting.
	if len(dirsToEnsure) > 0 {
		quoted := make([]string, 0, len(dirsToEnsure))
		for dir := range dirsToEnsure {
			quoted = append(quoted, POSIXQuote(dir))
		}
		if _, err := c.Shell(ctx, serial, "mkdir -p "+strings.Join(quoted, " ")); err != nil {
			return nil, errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed creating remote directories", err)
		}
	}

	var uploaded []string
	var completedBytes int64
	for _, entry := range entries {
		if ctx.Err() != nil {
			return uploaded, ctx.Err()
		}
		err := c.PushFile(ctx, serial, entry.localPath, entry.remotePath, 0o644, func(sent, _ int64) {
			if progress != nil {
				progress(completedBytes+sent, totalBytes)
			}
		})
		if err != nil {
			return uploaded, err
		}
		completedBytes += entry.size
		uploaded = append(uploaded, entry.remotePath)
	}

	if progress != nil {
		progress(totalBytes, totalBytes)
	}
	return uploaded, nil
}

// POSIXQuote safely single-quotes a string for POSIX sh execution on Android.
func POSIXQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
