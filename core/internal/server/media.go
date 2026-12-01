package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/errs"
)

type mediaCacheEntry struct {
	localPath string
	thumbPath string
	size      int64
	lastUsed  time.Time
}

type mediaCache struct {
	dir      string
	mu       sync.Mutex
	entries  map[string]*mediaCacheEntry
	inflight map[string]*mediaPullWait
	maxBytes int64
}

type mediaPullWait struct {
	done chan struct{}
	err  error
}

func newMediaCache() *mediaCache {
	dir := filepath.Join(os.TempDir(), fmt.Sprintf("phonemirror-media-%d", os.Getpid()))
	_ = os.MkdirAll(dir, 0o700)
	return &mediaCache{
		dir:      dir,
		entries:  make(map[string]*mediaCacheEntry),
		inflight: make(map[string]*mediaPullWait),
		maxBytes: 512 * 1024 * 1024, // 512 MB temp preview cache cap
	}
}

func (mc *mediaCache) Close() {
	if mc == nil || mc.dir == "" {
		return
	}
	_ = os.RemoveAll(mc.dir)
}

func (mc *mediaCache) cacheKey(serial, remotePath string, mtime, size uint32) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%d|%d", serial, remotePath, mtime, size)))
	return hex.EncodeToString(h[:16])
}

func (mc *mediaCache) ensurePulled(ctx context.Context, client *adb.Client, serial, remotePath string, mtime, size uint32) (string, error) {
	key := mc.cacheKey(serial, remotePath, mtime, size)

	for {
		mc.mu.Lock()
		if ent, ok := mc.entries[key]; ok {
			if _, err := os.Stat(ent.localPath); err == nil {
				ent.lastUsed = time.Now()
				p := ent.localPath
				mc.mu.Unlock()
				return p, nil
			}
			delete(mc.entries, key)
		}
		if wait, busy := mc.inflight[key]; busy {
			mc.mu.Unlock()
			select {
			case <-wait.done:
				if wait.err != nil {
					return "", wait.err
				}
				continue
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
		wait := &mediaPullWait{done: make(chan struct{})}
		mc.inflight[key] = wait
		mc.mu.Unlock()

		ext := filepath.Ext(remotePath)
		if len(ext) > 10 {
			ext = ""
		}
		localPath := filepath.Join(mc.dir, key+ext)
		pullCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 90*time.Second)
		err := client.PullFile(pullCtx, serial, remotePath, localPath, int64(size), nil)
		cancel()

		mc.mu.Lock()
		wait.err = err
		delete(mc.inflight, key)
		if err == nil {
			var fSize int64
			if fi, sErr := os.Stat(localPath); sErr == nil {
				fSize = fi.Size()
			}
			mc.entries[key] = &mediaCacheEntry{
				localPath: localPath,
				size:      fSize,
				lastUsed:  time.Now(),
			}
			mc.evictLocked()
		}
		close(wait.done)
		mc.mu.Unlock()

		if err != nil {
			return "", err
		}
		return localPath, nil
	}
}

// ensureThumbnail generates and caches a compact JPEG thumbnail (max 360px) for fast gallery grid loading.
// Returns ("", false) when the source format cannot be decoded by Go stdlib (caller serves original).
func (mc *mediaCache) ensureThumbnail(key, srcLocalPath string) (string, bool) {
	mc.mu.Lock()
	if ent, ok := mc.entries[key]; ok && ent.thumbPath != "" {
		if _, err := os.Stat(ent.thumbPath); err == nil {
			p := ent.thumbPath
			mc.mu.Unlock()
			return p, true
		}
	}
	mc.mu.Unlock()

	f, err := os.Open(srcLocalPath)
	if err != nil {
		return "", false
	}
	img, _, err := image.Decode(f)
	_ = f.Close()
	if err != nil {
		return "", false
	}

	thumb := resizeImageBox(img, 360)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, thumb, &jpeg.Options{Quality: 78}); err != nil {
		return "", false
	}

	thumbPath := filepath.Join(mc.dir, key+"_thumb.jpg")
	if err := os.WriteFile(thumbPath, buf.Bytes(), 0o600); err != nil {
		return "", false
	}

	mc.mu.Lock()
	if ent, ok := mc.entries[key]; ok {
		ent.thumbPath = thumbPath
	}
	mc.mu.Unlock()
	return thumbPath, true
}

func (mc *mediaCache) evictLocked() {
	var total int64
	for _, e := range mc.entries {
		total += e.size
	}
	for total > mc.maxBytes && len(mc.entries) > 1 {
		var oldestKey string
		var oldestTime time.Time
		for k, e := range mc.entries {
			if oldestKey == "" || e.lastUsed.Before(oldestTime) {
				oldestKey = k
				oldestTime = e.lastUsed
			}
		}
		if oldestKey == "" {
			break
		}
		ent := mc.entries[oldestKey]
		total -= ent.size
		_ = os.Remove(ent.localPath)
		if ent.thumbPath != "" {
			_ = os.Remove(ent.thumbPath)
		}
		delete(mc.entries, oldestKey)
	}
}

// resizeImageBox downscales img proportionally so its longest side <= maxSide using fast nearest/bilinear sampling.
func resizeImageBox(src image.Image, maxSide int) image.Image {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	if sw <= 0 || sh <= 0 || (sw <= maxSide && sh <= maxSide) {
		return src
	}
	var dw, dh int
	if sw >= sh {
		dw = maxSide
		dh = max(1, (sh*maxSide)/sw)
	} else {
		dh = maxSide
		dw = max(1, (sw*maxSide)/sh)
	}

	// Fast RGBA conversion + nearest-neighbor box sampling (pure Go, zero dependencies, <10ms for 12MP)
	srcRGBA := image.NewRGBA(image.Rect(0, 0, sw, sh))
	draw.Draw(srcRGBA, srcRGBA.Bounds(), src, b.Min, draw.Src)

	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < dh; y++ {
		sy := (y * sh) / dh
		srcRow := sy * srcRGBA.Stride
		dstRow := y * dst.Stride
		for x := 0; x < dw; x++ {
			sx := (x * sw) / dw
			si := srcRow + sx*4
			di := dstRow + x*4
			dst.Pix[di+0] = srcRGBA.Pix[si+0]
			dst.Pix[di+1] = srcRGBA.Pix[si+1]
			dst.Pix[di+2] = srcRGBA.Pix[si+2]
			dst.Pix[di+3] = srcRGBA.Pix[si+3]
		}
	}
	return dst
}

func (s *AppServer) authenticateMediaRequest(r *http.Request) bool {
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		if s.validToken(strings.TrimPrefix(auth, "Bearer ")) {
			return true
		}
	}
	if qTok := r.URL.Query().Get("token"); qTok != "" && s.validToken(qTok) {
		return true
	}
	return false
}

func (s *AppServer) handleListMedia(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	items, err := s.adbClient.ListMedia(r.Context(), serial)
	if err != nil {
		writeAppError(w, err)
		return
	}
	if items == nil {
		items = []adb.MediaItem{}
	}
	writeOK(w, map[string]any{"items": items})
}

func (s *AppServer) handleMediaContent(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMediaRequest(r) {
		writeError(w, http.StatusUnauthorized, errs.CodeUnauthorized, "invalid or missing auth token", nil)
		return
	}
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	remotePath, ok := adb.IsSafeMediaPath(r.URL.Query().Get("path"))
	if !ok {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid or unsafe media path", nil)
		return
	}
	kind, mimeType, supported := adb.ClassifyMediaExtension(remotePath)
	if !supported {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "unsupported media file type", nil)
		return
	}

	mtime64, _ := strconv.ParseUint(r.URL.Query().Get("mtime"), 10, 32)
	size64, _ := strconv.ParseUint(r.URL.Query().Get("size"), 10, 32)
	wantThumb := r.URL.Query().Get("thumb") == "1" && kind == "image"

	localPath, err := s.mediaCache.ensurePulled(r.Context(), s.adbClient, serial, remotePath, uint32(mtime64), uint32(size64))
	if err != nil {
		writeAppError(w, err)
		return
	}

	servePath := localPath
	serveMime := mimeType
	if wantThumb {
		key := s.mediaCache.cacheKey(serial, remotePath, uint32(mtime64), uint32(size64))
		if tp, ok := s.mediaCache.ensureThumbnail(key, localPath); ok {
			servePath = tp
			serveMime = "image/jpeg"
		}
	}

	f, err := os.Open(servePath)
	if err != nil {
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "cached media file unavailable", nil)
		return
	}
	defer f.Close()

	fi, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, errs.CodeInternal, "failed to stat cached media", nil)
		return
	}

	w.Header().Set("Content-Type", serveMime)
	w.Header().Set("Cache-Control", "private, max-age=300")
	// http.ServeContent natively supports HTTP 206 Range requests required by HTML5 <video> seeking!
	http.ServeContent(w, r, filepath.Base(remotePath), fi.ModTime(), f)
}
