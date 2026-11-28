import Foundation
import Testing

@testable import LibraryFeature

@Test func nativeRecordKeysStaySortableWhenTheClockMovesBack() async {
    let keys = NativeRecordKey()
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let first = await keys.next(at: now)
    let second = await keys.next(at: now)
    let third = await keys.next(at: now.addingTimeInterval(-60))

    #expect(first < second && second < third)
    for key in [first, second, third] {
        #expect(key.wholeMatch(of: /[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}/) != nil)
    }
}
