// 用 macOS 內建的本機辨識把一個音訊檔轉成逐字稿。
// stdout 每行一個 JSON：{"start":秒,"end":秒,"text":"..."}
// exit code：10 這台不支援、11 沒有安裝 zh-TW 語言檔、1 其他錯誤。
// 只使用已安裝的語言檔，不下載任何東西。
import AVFoundation
import Foundation
import Speech

@main struct Transcribe {
  static func fail(_ message: String, code: Int32) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
  }

  static func main() async {
    guard CommandLine.arguments.count == 2 else { fail("usage: transcribe <audio>", code: 1) }
    guard SpeechTranscriber.isAvailable else { fail("SpeechTranscriber unavailable", code: 10) }
    let installed = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }
    guard installed.contains("zh-TW") else { fail("zh-TW not installed", code: 11) }

    do {
      let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
      let transcriber = SpeechTranscriber(
        locale: Locale(identifier: "zh-TW"),
        transcriptionOptions: [],
        reportingOptions: [],
        attributeOptions: [.audioTimeRange])
      let analyzer = SpeechAnalyzer(modules: [transcriber])
      let output = Task {
        for try await result in transcriber.results where result.isFinal {
          // result.range 會含前後的靜音，改用文字本身的時間
          let ranges = result.text.runs.compactMap { $0.audioTimeRange }
          let line: [String: Any] = [
            "start": ranges.map { $0.start.seconds }.min() ?? result.range.start.seconds,
            "end": ranges.map { $0.end.seconds }.max() ?? result.range.end.seconds,
            "text": String(result.text.characters),
          ]
          var data = try JSONSerialization.data(withJSONObject: line)
          data.append(0x0A)
          try FileHandle.standardOutput.write(contentsOf: data)
        }
      }
      if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
      } else {
        await analyzer.cancelAndFinishNow()
      }
      try await output.value
    } catch {
      fail("\(error)", code: 1)
    }
  }
}
