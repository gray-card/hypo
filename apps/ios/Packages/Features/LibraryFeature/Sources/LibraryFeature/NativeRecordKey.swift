import Foundation

/// Generates stable record keys before related account records enter the outbox.
actor NativeRecordKey {
    static let shared = NativeRecordKey()
    private static let alphabet = Array("234567abcdefghijklmnopqrstuvwxyz".utf8)
    private let clock = UInt64.random(in: 0...1_023)
    private var lastTimestamp: UInt64 = 0

    func next(at date: Date = Date()) -> String {
        let microseconds = UInt64(max(0, date.timeIntervalSince1970 * 1_000_000))
        lastTimestamp = max(microseconds, lastTimestamp + 1)
        var value = (lastTimestamp << 10) | clock
        var encoded = [UInt8](repeating: 0, count: 13)
        for index in encoded.indices.reversed() {
            encoded[index] = Self.alphabet[Int(value & 31)]
            value >>= 5
        }
        return String(decoding: encoded, as: UTF8.self)
    }
}
