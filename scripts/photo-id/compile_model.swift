import CoreML
import Foundation

// Compiles packaging/PhotoID/CardCLIP.mlpackage into CardCLIP.mlmodelc without needing Xcode.

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let source = folder.appendingPathComponent("CardCLIP.mlpackage")
let target = folder.appendingPathComponent("CardCLIP.mlmodelc")
do {
    let compiled = try MLModel.compileModel(at: source)
    try? FileManager.default.removeItem(at: target)
    try FileManager.default.moveItem(at: compiled, to: target)
    print("Compiled \(target.path)")
} catch {
    print("Couldn’t compile the model: \(error)")
    exit(1)
}
