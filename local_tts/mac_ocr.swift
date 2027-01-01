import Foundation
import Vision
import ImageIO

// macOS 原生 Vision.framework 常驻高速多语种 OCR
// 特性：
// 1. 直接用 CGImageSource 解码并按需缩放到 maxDim=1280（省去 NSImage->TIFF 巨量内存拷贝）
// 2. 支持 `--daemon` 常驻 stdin/stdout 模式，Vision + Neural Engine 永驻热态，单帧识别压至 ~80-150ms

struct OcrBox: Codable {
    let original: String
    let left: Int
    let top: Int
    let width: Int
    let height: Int
}

struct OcrOutput: Codable {
    let width: Int
    let height: Int
    let text: String
    let lineBoxes: [OcrBox]
    let error: String?
}

let jsonEncoder = JSONEncoder()

func loadCGImage(atPath path: String, maxDimension: Int = 1280) -> (CGImage, Int, Int)? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    // 读取原图尺寸，确保返回的坐标仍基于原图或缩放后的准确比例（width/height 与 box 同坐标系）
    let opts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxDimension,
        kCGImageSourceShouldCacheImmediately: true
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else {
        return nil
    }
    return (cgImage, cgImage.width, cgImage.height)
}

func recognizeImage(atPath path: String) -> OcrOutput {
    guard let (cgImage, iw, ih) = loadCGImage(atPath: path, maxDimension: 1280) else {
        return OcrOutput(width: 0, height: 0, text: "", lineBoxes: [], error: "Failed to decode image")
    }

    let imgW = Double(iw)
    let imgH = Double(ih)

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    if #available(macOS 13.0, *) {
        request.automaticallyDetectsLanguage = true
    } else {
        request.recognitionLanguages = ["en-US", "ja-JP", "ko-KR", "zh-Hans", "fr-FR", "de-DE", "es-ES", "pt-BR", "ru-RU"]
    }

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return OcrOutput(width: iw, height: ih, text: "", lineBoxes: [], error: "Vision error: \(error)")
    }

    var boxes: [OcrBox] = []
    if let observations = request.results {
        for obs in observations {
            guard let candidate = obs.topCandidates(1).first else { continue }
            let line = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let bb = obs.boundingBox
            let left = max(0, Int(round(bb.origin.x * imgW)))
            let width = max(1, Int(round(bb.size.width * imgW)))
            let height = max(1, Int(round(bb.size.height * imgH)))
            let top = max(0, Int(round((1.0 - bb.origin.y - bb.size.height) * imgH)))
            boxes.append(OcrBox(original: line, left: left, top: top, width: width, height: height))
        }
    }

    boxes.sort { a, b in
        if abs(a.top - b.top) > max(a.height, b.height) / 2 {
            return a.top < b.top
        }
        return a.left < b.left
    }

    let text = boxes.map { $0.original }.joined(separator: "\n")
    return OcrOutput(width: iw, height: ih, text: text, lineBoxes: boxes, error: nil)
}

func emitJson(_ out: OcrOutput) {
    if let data = try? jsonEncoder.encode(out), let str = String(data: data, encoding: .utf8) {
        print(str)
        fflush(stdout)
    }
}

if CommandLine.arguments.count >= 2 && CommandLine.arguments[1] == "--daemon" {
    // 常驻守护循环：每行从 stdin 读取一个图片路径，立即输出单行 JSON
    while let line = readLine() {
        let path = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if path.isEmpty { continue }
        if path == "__QUIT__" { break }
        autoreleasepool {
            emitJson(recognizeImage(atPath: path))
        }
    }
} else if CommandLine.arguments.count >= 2 {
    emitJson(recognizeImage(atPath: CommandLine.arguments[1]))
} else {
    fputs("Usage: mac_ocr [--daemon | <image_path>]\n", stderr)
    exit(1)
}
