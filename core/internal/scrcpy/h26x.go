package scrcpy

import (
	"fmt"
)

// VideoCodecInfo holds WebCodecs-ready metadata extracted from Annex-B parameter sets.
type VideoCodecInfo struct {
	CodecString string
	Width       uint32
	Height      uint32
}

// SplitAnnexBNALUs splits an Annex-B bitstream (3-byte or 4-byte start codes) into raw NAL units without start codes.
func SplitAnnexBNALUs(data []byte) [][]byte {
	var nalus [][]byte
	n := len(data)
	i := 0

	findStart := func(from int) (start, scLen int) {
		for j := from; j+2 < n; j++ {
			if data[j] == 0 && data[j+1] == 0 {
				if data[j+2] == 1 {
					return j, 3
				}
				if j+3 < n && data[j+2] == 0 && data[j+3] == 1 {
					return j, 4
				}
			}
		}
		return -1, 0
	}

	pos, scLen := findStart(i)
	for pos >= 0 {
		nalStart := pos + scLen
		nextPos, nextSCLen := findStart(nalStart)
		if nextPos < 0 {
			if nalStart < n {
				nalus = append(nalus, data[nalStart:n])
			}
			break
		}
		if nalStart < nextPos {
			nalus = append(nalus, data[nalStart:nextPos])
		}
		pos, scLen = nextPos, nextSCLen
	}
	return nalus
}

// ParseCodecConfig inspects an Annex-B config packet (SPS/PPS or VPS/SPS/PPS) and returns an accurate WebCodecs codec string and dimensions.
func ParseCodecConfig(codec string, annexB []byte, fallbackW, fallbackH uint32) VideoCodecInfo {
	info := VideoCodecInfo{
		Width:  fallbackW,
		Height: fallbackH,
	}
	nalus := SplitAnnexBNALUs(annexB)
	switch codec {
	case "h265", "hevc":
		info.CodecString = "hvc1.1.6.L120.90"
		for _, nal := range nalus {
			if len(nal) < 2 {
				continue
			}
			nalType := (nal[0] >> 1) & 0x3F
			if nalType == 33 { // HEVC SPS
				if parsed, ok := parseHEVCSPS(nal); ok {
					if parsed.CodecString != "" {
						info.CodecString = parsed.CodecString
					}
					if parsed.Width > 0 && parsed.Height > 0 {
						info.Width = parsed.Width
						info.Height = parsed.Height
					}
					break
				}
			}
		}
	default:
		info.CodecString = "avc1.640028"
		for _, nal := range nalus {
			if len(nal) < 4 {
				continue
			}
			nalType := nal[0] & 0x1F
			if nalType == 7 { // H.264 SPS
				if parsed, ok := parseH264SPS(nal); ok {
					info.CodecString = parsed.CodecString
					if parsed.Width > 0 && parsed.Height > 0 {
						info.Width = parsed.Width
						info.Height = parsed.Height
					}
					break
				}
			}
		}
	}
	return info
}

// removeEmulationPrevention strips 0x03 bytes following 0x00 0x00 inside NAL RBSP.
func removeEmulationPrevention(nal []byte) []byte {
	out := make([]byte, 0, len(nal))
	zeros := 0
	for _, b := range nal {
		if zeros == 2 && b == 0x03 {
			zeros = 0
			continue
		}
		out = append(out, b)
		if b == 0x00 {
			zeros++
		} else {
			zeros = 0
		}
	}
	return out
}

type bitReader struct {
	data []byte
	pos  int // bit offset
}

func (b *bitReader) readBits(n int) (uint32, bool) {
	if n == 0 {
		return 0, true
	}
	if b.pos+n > len(b.data)*8 {
		return 0, false
	}
	var val uint32
	for i := 0; i < n; i++ {
		byteIdx := b.pos >> 3
		bitIdx := 7 - (b.pos & 7)
		val = (val << 1) | uint32((b.data[byteIdx]>>bitIdx)&1)
		b.pos++
	}
	return val, true
}

func (b *bitReader) skipBits(n int) bool {
	if b.pos+n > len(b.data)*8 {
		return false
	}
	b.pos += n
	return true
}

func (b *bitReader) readUE() (uint32, bool) {
	leadingZeros := 0
	for {
		bit, ok := b.readBits(1)
		if !ok {
			return 0, false
		}
		if bit == 1 {
			break
		}
		leadingZeros++
		if leadingZeros > 31 {
			return 0, false
		}
	}
	if leadingZeros == 0 {
		return 0, true
	}
	suffix, ok := b.readBits(leadingZeros)
	if !ok {
		return 0, false
	}
	return (1 << leadingZeros) - 1 + suffix, true
}

func (b *bitReader) readSE() (int32, bool) {
	u, ok := b.readUE()
	if !ok {
		return 0, false
	}
	if u%2 == 0 {
		return -int32(u / 2), true
	}
	return int32((u + 1) / 2), true
}

func parseH264SPS(nal []byte) (VideoCodecInfo, bool) {
	if len(nal) < 4 {
		return VideoCodecInfo{}, false
	}
	rbsp := removeEmulationPrevention(nal[1:])
	if len(rbsp) < 3 {
		return VideoCodecInfo{}, false
	}
	profileIDC := rbsp[0]
	constraintFlags := rbsp[1]
	levelIDC := rbsp[2]

	res := VideoCodecInfo{
		CodecString: fmt.Sprintf("avc1.%02x%02x%02x", profileIDC, constraintFlags, levelIDC),
	}

	br := &bitReader{data: rbsp[3:]}
	if _, ok := br.readUE(); !ok { // seq_parameter_set_id
		return res, true
	}

	chromaFormatIDC := uint32(1)
	separateColourPlane := uint32(0)
	switch profileIDC {
	case 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135:
		var ok bool
		if chromaFormatIDC, ok = br.readUE(); !ok {
			return res, true
		}
		if chromaFormatIDC == 3 {
			if separateColourPlane, ok = br.readBits(1); !ok {
				return res, true
			}
		}
		if _, ok = br.readUE(); !ok { // bit_depth_luma_minus8
			return res, true
		}
		if _, ok = br.readUE(); !ok { // bit_depth_chroma_minus8
			return res, true
		}
		if !br.skipBits(1) { // qpprime_y_zero_transform_bypass_flag
			return res, true
		}
		scalingPresent, ok := br.readBits(1)
		if !ok {
			return res, true
		}
		if scalingPresent == 1 {
			count := 8
			if chromaFormatIDC == 3 {
				count = 12
			}
			for i := 0; i < count; i++ {
				listPresent, ok := br.readBits(1)
				if !ok {
					return res, true
				}
				if listPresent == 1 {
					size := 16
					if i >= 6 {
						size = 64
					}
					lastScale, nextScale := int32(8), int32(8)
					for j := 0; j < size; j++ {
						if nextScale != 0 {
							delta, ok := br.readSE()
							if !ok {
								return res, true
							}
							nextScale = (lastScale + delta + 256) % 256
						}
						if nextScale != 0 {
							lastScale = nextScale
						}
					}
				}
			}
		}
	}

	if _, ok := br.readUE(); !ok { // log2_max_frame_num_minus4
		return res, true
	}
	picOrderCntType, ok := br.readUE()
	if !ok {
		return res, true
	}
	if picOrderCntType == 0 {
		if _, ok := br.readUE(); !ok {
			return res, true
		}
	} else if picOrderCntType == 1 {
		if !br.skipBits(1) {
			return res, true
		}
		if _, ok := br.readSE(); !ok {
			return res, true
		}
		if _, ok := br.readSE(); !ok {
			return res, true
		}
		numRef, ok := br.readUE()
		if !ok {
			return res, true
		}
		for i := uint32(0); i < numRef; i++ {
			if _, ok := br.readSE(); !ok {
				return res, true
			}
		}
	}
	if _, ok := br.readUE(); !ok { // max_num_ref_frames
		return res, true
	}
	if !br.skipBits(1) { // gaps_in_frame_num_value_allowed_flag
		return res, true
	}

	picWidthInMbsMinus1, ok := br.readUE()
	if !ok {
		return res, true
	}
	picHeightInMapUnitsMinus1, ok := br.readUE()
	if !ok {
		return res, true
	}
	frameMbsOnly, ok := br.readBits(1)
	if !ok {
		return res, true
	}
	if frameMbsOnly == 0 {
		if !br.skipBits(1) { // mb_adaptive_frame_field_flag
			return res, true
		}
	}
	if !br.skipBits(1) { // direct_8x8_inference_flag
		return res, true
	}

	var cropLeft, cropRight, cropTop, cropBottom uint32
	cropping, ok := br.readBits(1)
	if !ok {
		return res, true
	}
	if cropping == 1 {
		cropLeft, _ = br.readUE()
		cropRight, _ = br.readUE()
		cropTop, _ = br.readUE()
		cropBottom, _ = br.readUE()
	}

	var cropUnitX, cropUnitY uint32 = 1, 2 - frameMbsOnly
	if separateColourPlane == 0 {
		switch chromaFormatIDC {
		case 1:
			cropUnitX = 2
			cropUnitY = 2 * (2 - frameMbsOnly)
		case 2:
			cropUnitX = 2
			cropUnitY = 2 - frameMbsOnly
		case 3:
			cropUnitX = 1
			cropUnitY = 2 - frameMbsOnly
		}
	}

	width := (picWidthInMbsMinus1 + 1) * 16
	height := (2 - frameMbsOnly) * (picHeightInMapUnitsMinus1 + 1) * 16
	if width > (cropLeft+cropRight)*cropUnitX {
		width -= (cropLeft + cropRight) * cropUnitX
	}
	if height > (cropTop+cropBottom)*cropUnitY {
		height -= (cropTop + cropBottom) * cropUnitY
	}
	res.Width = width
	res.Height = height
	return res, true
}

func parseHEVCSPS(nal []byte) (VideoCodecInfo, bool) {
	if len(nal) < 16 {
		return VideoCodecInfo{}, false
	}
	rbsp := removeEmulationPrevention(nal[2:])
	br := &bitReader{data: rbsp}

	if !br.skipBits(4) { // sps_video_parameter_set_id
		return VideoCodecInfo{}, false
	}
	maxSubLayersMinus1, ok := br.readBits(3)
	if !ok {
		return VideoCodecInfo{}, false
	}
	if !br.skipBits(1) { // sps_temporal_id_nesting_flag
		return VideoCodecInfo{}, false
	}

	// profile_tier_level(1, maxSubLayersMinus1)
	profileSpace, ok := br.readBits(2)
	if !ok {
		return VideoCodecInfo{}, false
	}
	tierFlag, ok := br.readBits(1)
	if !ok {
		return VideoCodecInfo{}, false
	}
	profileIDC, ok := br.readBits(5)
	if !ok {
		return VideoCodecInfo{}, false
	}
	compatFlags, ok := br.readBits(32)
	if !ok {
		return VideoCodecInfo{}, false
	}
	// 48-bit general_constraint_indicator_flags
	constraintHi, ok := br.readBits(32)
	if !ok {
		return VideoCodecInfo{}, false
	}
	constraintLo, ok := br.readBits(16)
	if !ok {
		return VideoCodecInfo{}, false
	}
	levelIDC, ok := br.readBits(8)
	if !ok {
		return VideoCodecInfo{}, false
	}

	subLayerProfilePresent := make([]uint32, maxSubLayersMinus1)
	subLayerLevelPresent := make([]uint32, maxSubLayersMinus1)
	for i := uint32(0); i < maxSubLayersMinus1; i++ {
		subLayerProfilePresent[i], ok = br.readBits(1)
		if !ok {
			return VideoCodecInfo{}, false
		}
		subLayerLevelPresent[i], ok = br.readBits(1)
		if !ok {
			return VideoCodecInfo{}, false
		}
	}
	if maxSubLayersMinus1 > 0 {
		for i := maxSubLayersMinus1; i < 8; i++ {
			if !br.skipBits(2) {
				return VideoCodecInfo{}, false
			}
		}
	}
	for i := uint32(0); i < maxSubLayersMinus1; i++ {
		if subLayerProfilePresent[i] == 1 {
			if !br.skipBits(88) {
				return VideoCodecInfo{}, false
			}
		}
		if subLayerLevelPresent[i] == 1 {
			if !br.skipBits(8) {
				return VideoCodecInfo{}, false
			}
		}
	}

	spacePrefix := ""
	switch profileSpace {
	case 1:
		spacePrefix = "A"
	case 2:
		spacePrefix = "B"
	case 3:
		spacePrefix = "C"
	}
	tierChar := "L"
	if tierFlag == 1 {
		tierChar = "H"
	}
	// Bit-reverse 32-bit general_profile_compatibility_flags as required by RFC 6381 / ISO 14496-15.
	revCompat := reverseBits32(compatFlags)
	constraintBytes := [6]byte{
		byte((constraintHi >> 24) & 0xFF),
		byte((constraintHi >> 16) & 0xFF),
		byte((constraintHi >> 8) & 0xFF),
		byte(constraintHi & 0xFF),
		byte((constraintLo >> 8) & 0xFF),
		byte(constraintLo & 0xFF),
	}
	// Trim trailing zero constraint bytes per ISO/IEC 14496-15 E.3, keeping at least 1 byte.
	lastNonZero := 0
	for i := len(constraintBytes) - 1; i >= 1; i-- {
		if constraintBytes[i] != 0 {
			lastNonZero = i
			break
		}
	}
	constraintStr := fmt.Sprintf("%02X", constraintBytes[0])
	for i := 1; i <= lastNonZero; i++ {
		constraintStr += fmt.Sprintf(".%02X", constraintBytes[i])
	}

	res := VideoCodecInfo{
		CodecString: fmt.Sprintf("hvc1.%s%d.%X.%s%d.%s", spacePrefix, profileIDC, revCompat, tierChar, levelIDC, constraintStr),
	}

	if _, ok := br.readUE(); !ok { // sps_seq_parameter_set_id
		return res, true
	}
	chromaFormatIDC, ok := br.readUE()
	if !ok {
		return res, true
	}
	if chromaFormatIDC == 3 {
		if !br.skipBits(1) {
			return res, true
		}
	}
	width, ok := br.readUE()
	if !ok {
		return res, true
	}
	height, ok := br.readUE()
	if !ok {
		return res, true
	}
	conformanceWindow, ok := br.readBits(1)
	if ok && conformanceWindow == 1 {
		left, _ := br.readUE()
		right, _ := br.readUE()
		top, _ := br.readUE()
		bottom, _ := br.readUE()
		var subWidthC, subHeightC uint32 = 1, 1
		if chromaFormatIDC == 1 {
			subWidthC, subHeightC = 2, 2
		} else if chromaFormatIDC == 2 {
			subWidthC, subHeightC = 2, 1
		}
		if width > (left+right)*subWidthC {
			width -= (left + right) * subWidthC
		}
		if height > (top+bottom)*subHeightC {
			height -= (top + bottom) * subHeightC
		}
	}
	res.Width = width
	res.Height = height
	return res, true
}

func reverseBits32(v uint32) uint32 {
	var out uint32
	for i := 0; i < 32; i++ {
		out = (out << 1) | (v & 1)
		v >>= 1
	}
	return out
}
