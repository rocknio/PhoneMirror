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
	"sort"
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

// RemoteFileEntry describes one file or directory returned by ADB sync LIST.
type RemoteFileEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	IsDir     bool   `json:"isDir"`
	Size      uint32 `json:"size"`
	Mode      uint32 `json:"mode"`
	MtimeUnix int64  `json:"mtimeUnix"`
}

const (
	posixModeTypeMask = 0o170000
	posixModeDir      = 0o040000
	posixModeSymlink  = 0o120000
)

func isModeDir(mode uint32) bool {
	return (mode & posixModeTypeMask) == posixModeDir
}

func isModeSymlink(mode uint32) bool {
	return (mode & posixModeTypeMask) == posixModeSymlink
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

// ListDir enumerates files and subdirectories under remoteDir via ADB sync v1 LIST.
func (c *Client) ListDir(ctx context.Context, serial, remoteDir string) ([]RemoteFileEntry, error) {
	dir := strings.TrimSpace(remoteDir)
	if dir == "" {
		dir = "/sdcard"
	}
	dir = path.Clean("/" + strings.TrimPrefix(dir, "/"))
	if len(dir) > syncMaxPathBytes {
		return nil, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "remote directory path exceeds 1024-byte limit")
	}

	conn, err := c.OpenService(ctx, serial, "sync:")
	if err != nil {
		return nil, errs.Wrap(errs.CodeFileListFailed, http.StatusBadGateway, "failed to open ADB sync service", err)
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

	if err := writeSyncHeader(conn, "LIST", uint32(len(dir))); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errs.Wrap(errs.CodeFileListFailed, http.StatusBadGateway, "failed to send sync LIST header", err)
	}
	if _, err := io.WriteString(conn, dir); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errs.Wrap(errs.CodeFileListFailed, http.StatusBadGateway, "failed to send sync LIST path", err)
	}

	var entries []RemoteFileEntry
	var idBuf [4]byte
	for {
		if _, err := io.ReadFull(conn, idBuf[:]); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errs.Wrap(errs.CodeFileListFailed, http.StatusBadGateway, "failed reading sync LIST entry", err)
		}
		id := string(idBuf[:])
		switch id {
		case "DENT":
			var meta [16]byte
			if _, err := io.ReadFull(conn, meta[:]); err != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return nil, errs.Wrap(errs.CodeFileListFailed, http.StatusBadGateway, "failed reading sync DENT header", err)
			}
			mode := binary.LittleEndian.Uint32(meta[0:4])
			size := binary.LittleEndian.Uint32(meta[4:8])
			mtime := binary.LittleEndian.Uint32(meta[8:12])
			nameLen := binary.LittleEndian.Uint32(meta[12:16])
			if nameLen > 4096 {
				return nil, errs.New(errs.CodeFileListFailed, http.StatusBadGateway, "invalid DENT name length")
			}
			nameBytes := make([]byte, nameLen)
			if nameLen > 0 {
				if _, err := io.ReadFull(conn, nameBytes); err != nil {
					if ctx.Err() != nil {
						return nil, ctx.Err()
					}
					return nil, errs.Wrap(errs.CodeFileListFailed, http.StatusBadGateway, "failed reading sync DENT name", err)
				}
			}
			name := string(nameBytes)
			if name == "." || name == ".." || name == "" {
				continue
			}
			isDir := isModeDir(mode)
			if isModeSymlink(mode) {
				// Best-effort check whether symlink points to a directory (common for /sdcard -> /storage/emulated/0).
				isDir = false
			}
			entries = append(entries, RemoteFileEntry{
				Name:      name,
				Path:      path.Join(dir, name),
				IsDir:     isDir,
				Size:      size,
				Mode:      mode,
				MtimeUnix: int64(mtime),
			})

		case "DONE":
			// ADB sync v1 LIST terminates with a 20-byte DONE record (4B "DONE" + 16B zeros).
			var trailing [16]byte
			_, _ = io.ReadFull(conn, trailing[:])
			sort.Slice(entries, func(i, j int) bool {
				if entries[i].IsDir != entries[j].IsDir {
					return entries[i].IsDir
				}
				if entries[i].MtimeUnix != entries[j].MtimeUnix {
					return entries[i].MtimeUnix > entries[j].MtimeUnix
				}
				return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
			})
			return entries, nil

		case "FAIL":
			var lenBuf [4]byte
			_, _ = io.ReadFull(conn, lenBuf[:])
			msgLen := binary.LittleEndian.Uint32(lenBuf[:])
			msg := make([]byte, msgLen)
			if msgLen > 0 {
				_, _ = io.ReadFull(conn, msg)
			}
			return nil, errs.New(errs.CodeFileListFailed, http.StatusBadGateway, fmt.Sprintf("adb list failed: %s", string(msg)))

		default:
			return nil, errs.New(errs.CodeFileListFailed, http.StatusBadGateway, fmt.Sprintf("unexpected adb sync LIST token %q", id))
		}
	}
}

// PullFile downloads a single remote file to localPath via ADB sync v1 RECV.
func (c *Client) PullFile(ctx context.Context, serial, remotePath, localPath string, expectedSize int64, progress ProgressFunc) error {
	if len(remotePath) > syncMaxPathBytes {
		return errs.New(errs.CodeFilePullFailed, http.StatusBadRequest, "remote file path exceeds 1024-byte limit")
	}
	if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
		return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadRequest, "failed to create local target directory", err)
	}

	conn, err := c.OpenService(ctx, serial, "sync:")
	if err != nil {
		return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadGateway, "failed to open ADB sync service", err)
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

	if err := writeSyncHeader(conn, "RECV", uint32(len(remotePath))); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadGateway, "failed to send sync RECV header", err)
	}
	if _, err := io.WriteString(conn, remotePath); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadGateway, "failed to send sync RECV path", err)
	}

	tmpPath := localPath + ".pmpart"
	outFile, err := os.Create(tmpPath)
	if err != nil {
		return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadRequest, "failed to create local output file", err)
	}
	success := false
	defer func() {
		_ = outFile.Close()
		if !success {
			_ = os.Remove(tmpPath)
		}
	}()

	buf := make([]byte, syncMaxChunkSize)
	var received int64
	lastReport := time.Now()

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		id, arg, err := readSyncHeader(conn)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadGateway, "failed reading sync RECV chunk header", err)
		}
		switch id {
		case "DATA":
			remaining := int(arg)
			for remaining > 0 {
				toRead := remaining
				if toRead > len(buf) {
					toRead = len(buf)
				}
				n, rErr := io.ReadFull(conn, buf[:toRead])
				if rErr != nil {
					if ctx.Err() != nil {
						return ctx.Err()
					}
					return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadGateway, "failed reading sync RECV payload", rErr)
				}
				if _, wErr := outFile.Write(buf[:n]); wErr != nil {
					return errs.Wrap(errs.CodeFilePullFailed, http.StatusInternalServerError, "failed writing local file", wErr)
				}
				remaining -= n
				received += int64(n)
			}
			if progress != nil && (time.Since(lastReport) >= 100*time.Millisecond || (expectedSize > 0 && received >= expectedSize)) {
				progress(received, expectedSize)
				lastReport = time.Now()
			}

		case "DONE":
			if err := outFile.Close(); err != nil {
				return errs.Wrap(errs.CodeFilePullFailed, http.StatusInternalServerError, "failed closing local file", err)
			}
			if err := os.Rename(tmpPath, localPath); err != nil {
				return errs.Wrap(errs.CodeFilePullFailed, http.StatusInternalServerError, "failed finalizing downloaded file", err)
			}
			success = true
			if progress != nil {
				progress(received, expectedSize)
			}
			return nil

		case "FAIL":
			msgBuf := make([]byte, arg)
			if arg > 0 {
				_, _ = io.ReadFull(conn, msgBuf)
			}
			return errs.New(errs.CodeFilePullFailed, http.StatusBadGateway, fmt.Sprintf("adb pull failed: %s", string(msgBuf)))

		default:
			return errs.New(errs.CodeFilePullFailed, http.StatusBadGateway, fmt.Sprintf("unexpected adb sync RECV status %q", id))
		}
	}
}

// PullPaths downloads one or more remote files/directories from the phone into localTargetDir with cumulative progress.
func (c *Client) PullPaths(ctx context.Context, serial string, remotePaths []string, localTargetDir string, progress ProgressFunc) ([]string, error) {
	if len(remotePaths) == 0 || strings.TrimSpace(localTargetDir) == "" {
		return nil, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "remotePaths and localTargetDir are required")
	}
	if err := os.MkdirAll(localTargetDir, 0o755); err != nil {
		return nil, errs.Wrap(errs.CodeFilePullFailed, http.StatusBadRequest, "failed to create local target directory", err)
	}

	type pullItem struct {
		remotePath string
		localPath  string
		size       int64
	}
	var items []pullItem
	var totalBytes int64
	var topSaved []string

	var walkRemote func(rPath, lPath string, depth int) error
	walkRemote = func(rPath, lPath string, depth int) error {
		if depth > 16 {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		st, err := c.StatFile(ctx, serial, rPath)
		if err != nil {
			return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadGateway, fmt.Sprintf("failed to stat remote path %s", rPath), err)
		}
		if st.Mode == 0 {
			return errs.New(errs.CodeFilePullFailed, http.StatusNotFound, fmt.Sprintf("remote path not found: %s", rPath))
		}
		if isModeDir(st.Mode) {
			if err := os.MkdirAll(lPath, 0o755); err != nil {
				return errs.Wrap(errs.CodeFilePullFailed, http.StatusBadRequest, "failed to create local subdirectory", err)
			}
			entries, err := c.ListDir(ctx, serial, rPath)
			if err != nil {
				return err
			}
			for _, entry := range entries {
				// Prevent path traversal via malicious entry names from remote device.
				safeName := filepath.Base(entry.Name)
				if safeName == "." || safeName == ".." || safeName == "" {
					continue
				}
				childLocal := filepath.Join(lPath, safeName)
				if entry.IsDir {
					if err := walkRemote(entry.Path, childLocal, depth+1); err != nil {
						return err
					}
				} else {
					items = append(items, pullItem{
						remotePath: entry.Path,
						localPath:  childLocal,
						size:       int64(entry.Size),
					})
					totalBytes += int64(entry.Size)
				}
			}
			return nil
		}
		items = append(items, pullItem{
			remotePath: rPath,
			localPath:  lPath,
			size:       int64(st.Size),
		})
		totalBytes += int64(st.Size)
		return nil
	}

	for _, rp := range remotePaths {
		cleanRemote := path.Clean("/" + strings.TrimPrefix(strings.TrimSpace(rp), "/"))
		base := filepath.Base(cleanRemote)
		if base == "." || base == ".." || base == "/" || base == "" {
			continue
		}
		dest := filepath.Join(localTargetDir, base)
		if err := walkRemote(cleanRemote, dest, 0); err != nil {
			return nil, err
		}
		topSaved = append(topSaved, dest)
	}

	var completedBytes int64
	for _, item := range items {
		if ctx.Err() != nil {
			return topSaved, ctx.Err()
		}
		err := c.PullFile(ctx, serial, item.remotePath, item.localPath, item.size, func(recv, _ int64) {
			if progress != nil {
				progress(completedBytes+recv, totalBytes)
			}
		})
		if err != nil {
			return topSaved, err
		}
		completedBytes += item.size
	}

	if progress != nil {
		progress(totalBytes, totalBytes)
	}
	return topSaved, nil
}

// isProtectedRemotePath guards against accidental deletion of root or top-level system directories.
func isProtectedRemotePath(p string) bool {
	clean := path.Clean("/" + strings.TrimPrefix(strings.TrimSpace(p), "/"))
	switch clean {
	case "/", "/sdcard", "/storage", "/storage/emulated", "/storage/emulated/0", "/data", "/system", "/vendor", "/etc", "/proc", "/dev":
		return true
	}
	return false
}

// MakeDir creates a directory on the Android device (mkdir -p) with strict POSIX quoting.
func (c *Client) MakeDir(ctx context.Context, serial, remoteDir string) error {
	trimmed := strings.TrimSpace(remoteDir)
	if trimmed == "" || len(trimmed) > syncMaxPathBytes {
		return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "invalid remote directory path")
	}
	clean := path.Clean("/" + strings.TrimPrefix(trimmed, "/"))
	if clean == "/" {
		return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "cannot create root directory")
	}
	out, err := c.Shell(ctx, serial, "mkdir -p -- "+POSIXQuote(clean)+" && echo __PM_OK__")
	if err != nil {
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to create remote folder", err)
	}
	if !strings.Contains(out, "__PM_OK__") {
		return errs.New(errs.CodeFilePushFailed, http.StatusBadGateway, fmt.Sprintf("mkdir failed: %s", strings.TrimSpace(out)))
	}
	return nil
}

// DeletePaths removes one or more remote files/directories on the Android device (rm -rf) with safety guards.
func (c *Client) DeletePaths(ctx context.Context, serial string, remotePaths []string) error {
	if len(remotePaths) == 0 {
		return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "no remote paths provided")
	}
	quoted := make([]string, 0, len(remotePaths))
	for _, rp := range remotePaths {
		trimmed := strings.TrimSpace(rp)
		if trimmed == "" || len(trimmed) > syncMaxPathBytes {
			return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "invalid remote path")
		}
		clean := path.Clean("/" + strings.TrimPrefix(trimmed, "/"))
		if isProtectedRemotePath(clean) {
			return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, fmt.Sprintf("refusing to delete protected path %s", clean))
		}
		quoted = append(quoted, POSIXQuote(clean))
	}
	out, err := c.Shell(ctx, serial, "rm -rf -- "+strings.Join(quoted, " ")+" && echo __PM_OK__")
	if err != nil {
		return errs.Wrap(errs.CodeFilePushFailed, http.StatusBadGateway, "failed to delete remote files", err)
	}
	if !strings.Contains(out, "__PM_OK__") {
		return errs.New(errs.CodeFilePushFailed, http.StatusBadGateway, fmt.Sprintf("rm failed: %s", strings.TrimSpace(out)))
	}
	return nil
}

// POSIXQuote safely single-quotes a string for POSIX sh execution on Android.
func POSIXQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
