package adb

import (
	"context"
	"path"
	"sort"
	"strconv"
	"strings"
)

// MediaItem represents a photo or video file stored on the Android device.
type MediaItem struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Album      string `json:"album"` // "camera" | "screenshots" | "pictures" | "movies" | "download"
	Kind       string `json:"kind"`  // "image" | "video"
	MimeType   string `json:"mimeType"`
	Size       uint32 `json:"size"`
	MtimeUnix  int64  `json:"mtimeUnix"`
	DurationMs int64  `json:"durationMs,omitempty"`
	ThumbPath  string `json:"thumbPath,omitempty"` // Android MediaStore cached JPEG thumbnail if available (e.g. /sdcard/Movies/.thumbnails/<id>.jpg)
}

// ClassifyMediaExtension returns (kind, mimeType, ok) for supported photo/video extensions.
func ClassifyMediaExtension(fileName string) (string, string, bool) {
	ext := strings.ToLower(path.Ext(fileName))
	switch ext {
	case ".jpg", ".jpeg":
		return "image", "image/jpeg", true
	case ".png":
		return "image", "image/png", true
	case ".webp":
		return "image", "image/webp", true
	case ".gif":
		return "image", "image/gif", true
	case ".bmp":
		return "image", "image/bmp", true
	case ".heic":
		return "image", "image/heic", true
	case ".heif":
		return "image", "image/heif", true
	case ".mp4", ".m4v":
		return "video", "video/mp4", true
	case ".mov":
		return "video", "video/quicktime", true
	case ".webm":
		return "video", "video/webm", true
	case ".mkv":
		return "video", "video/x-matroska", true
	case ".3gp":
		return "video", "video/3gpp", true
	default:
		return "", "", false
	}
}

// IsSafeMediaPath ensures remote media preview requests stay inside Android shared storage.
func IsSafeMediaPath(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > syncMaxPathBytes || strings.ContainsRune(trimmed, 0) {
		return "", false
	}
	clean := path.Clean("/" + strings.TrimPrefix(trimmed, "/"))
	if strings.HasPrefix(clean, "/sdcard/") || strings.HasPrefix(clean, "/storage/emulated/0/") {
		return clean, true
	}
	return "", false
}

type videoMetaEntry struct {
	mediaID    string
	durationMs int64
}

// normalizeStoragePath maps /storage/emulated/0/... to /sdcard/... for uniform lookup.
func normalizeStoragePath(p string) string {
	clean := path.Clean("/" + strings.TrimPrefix(strings.TrimSpace(p), "/"))
	if strings.HasPrefix(clean, "/storage/emulated/0/") {
		return "/sdcard/" + strings.TrimPrefix(clean, "/storage/emulated/0/")
	}
	return clean
}

// ParseMediaStoreVideoMeta parses `content query --uri content://media/external/video/media --projection _id:_data:duration`.
// Example row:
//   Row: 95 _id=1000011715, _data=/storage/emulated/0/Pictures/WeiXin/wx_camera_1795249490899.mp4, duration=14977
func ParseMediaStoreVideoMeta(raw string) map[string]videoMetaEntry {
	out := make(map[string]videoMetaEntry)
	for _, line := range strings.Split(raw, "\n") {
		idxID := strings.Index(line, "_id=")
		idxData := strings.Index(line, ", _data=")
		if idxID < 0 || idxData < 0 || idxData <= idxID {
			continue
		}
		idStr := strings.TrimSpace(line[idxID+4 : idxData])
		rest := line[idxData+8:]
		dataStr := rest
		var durMs int64
		if idxDur := strings.LastIndex(rest, ", duration="); idxDur >= 0 {
			dataStr = rest[:idxDur]
			durVal := strings.TrimSpace(rest[idxDur+11:])
			if parsed, err := strconv.ParseInt(durVal, 10, 64); err == nil && parsed > 0 {
				durMs = parsed
			}
		}
		norm := normalizeStoragePath(dataStr)
		if idStr != "" && norm != "" {
			out[norm] = videoMetaEntry{
				mediaID:    idStr,
				durationMs: durMs,
			}
		}
	}
	return out
}

// probeVideoThumbnails queries Android MediaStore video IDs/durations and matches existing cached
// `/sdcard/Movies/.thumbnails/<id>.jpg` (or DCIM/Pictures `.thumbnails`) files so video thumbnails load in <20ms!
func (c *Client) probeVideoThumbnails(ctx context.Context, serial string) (map[string]videoMetaEntry, map[string]string) {
	metaOut, err := c.Shell(ctx, serial, "content query --uri content://media/external/video/media --projection _id:_data:duration 2>/dev/null")
	if err != nil || strings.TrimSpace(metaOut) == "" {
		return nil, nil
	}
	videoMeta := ParseMediaStoreVideoMeta(metaOut)
	if len(videoMeta) == 0 {
		return nil, nil
	}

	// Build a lookup of available cached thumbnail files by media ID (<id>.jpg -> full path).
	thumbByID := make(map[string]string)
	for _, thumbDir := range []string{"/sdcard/Movies/.thumbnails", "/sdcard/DCIM/.thumbnails", "/sdcard/Pictures/.thumbnails"} {
		entries, lErr := c.ListDir(ctx, serial, thumbDir)
		if lErr != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir || !strings.HasSuffix(strings.ToLower(e.Name), ".jpg") {
				continue
			}
			idPart := strings.TrimSuffix(e.Name, path.Ext(e.Name))
			if _, exists := thumbByID[idPart]; !exists {
				thumbByID[idPart] = e.Path
			}
		}
	}
	return videoMeta, thumbByID
}

// ListMedia scans common Android photo/video directories via ADB sync LIST and returns items sorted newest-first.
func (c *Client) ListMedia(ctx context.Context, serial string) ([]MediaItem, error) {
	type scanRoot struct {
		dir      string
		album    string
		maxDepth int
	}
	roots := []scanRoot{
		{dir: "/sdcard/DCIM/Camera", album: "camera", maxDepth: 1},
		{dir: "/sdcard/DCIM/Screenshots", album: "screenshots", maxDepth: 1},
		{dir: "/sdcard/Pictures/Screenshots", album: "screenshots", maxDepth: 1},
		{dir: "/sdcard/Pictures", album: "pictures", maxDepth: 2},
		{dir: "/sdcard/Movies", album: "movies", maxDepth: 2},
		{dir: "/sdcard/Download", album: "download", maxDepth: 1},
	}

	seenDirs := make(map[string]struct{})
	seenFiles := make(map[string]struct{})
	var items []MediaItem
	hasVideos := false
	const maxItems = 1500

	var scanDir func(dir, album string, depth, maxDepth int)
	scanDir = func(dir, album string, depth, maxDepth int) {
		if ctx.Err() != nil || len(items) >= maxItems {
			return
		}
		cleanDir := path.Clean(dir)
		if _, visited := seenDirs[cleanDir]; visited {
			return
		}
		seenDirs[cleanDir] = struct{}{}

		entries, err := c.ListDir(ctx, serial, cleanDir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(items) >= maxItems {
				return
			}
			// Skip hidden files/folders (like .thumbnails, .trashed)
			if strings.HasPrefix(e.Name, ".") {
				continue
			}
			if e.IsDir {
				if depth < maxDepth {
					subAlbum := album
					if strings.EqualFold(e.Name, "Screenshots") {
						subAlbum = "screenshots"
					}
					scanDir(e.Path, subAlbum, depth+1, maxDepth)
				}
				continue
			}
			kind, mime, ok := ClassifyMediaExtension(e.Name)
			if !ok {
				continue
			}
			if _, dup := seenFiles[e.Path]; dup {
				continue
			}
			seenFiles[e.Path] = struct{}{}
			if kind == "video" {
				hasVideos = true
			}
			items = append(items, MediaItem{
				Name:      e.Name,
				Path:      e.Path,
				Album:     album,
				Kind:      kind,
				MimeType:  mime,
				Size:      e.Size,
				MtimeUnix: e.MtimeUnix,
			})
		}
	}

	for _, r := range roots {
		scanDir(r.dir, r.album, 0, r.maxDepth)
	}

	// Enrich video items with Android MediaStore duration & pre-rendered JPEG thumbnails (fast ~50KB files!).
	if hasVideos && ctx.Err() == nil {
		if videoMeta, thumbByID := c.probeVideoThumbnails(ctx, serial); len(videoMeta) > 0 {
			for i := range items {
				if items[i].Kind != "video" {
					continue
				}
				if meta, ok := videoMeta[normalizeStoragePath(items[i].Path)]; ok {
					items[i].DurationMs = meta.durationMs
					if tp, hasThumb := thumbByID[meta.mediaID]; hasThumb {
						items[i].ThumbPath = tp
					}
				}
			}
		}
	}

	sort.Slice(items, func(i, j int) bool {
		if items[i].MtimeUnix != items[j].MtimeUnix {
			return items[i].MtimeUnix > items[j].MtimeUnix
		}
		return strings.ToLower(items[i].Name) > strings.ToLower(items[j].Name)
	})

	return items, nil
}
