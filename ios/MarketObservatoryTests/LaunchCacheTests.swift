import Foundation
import Testing
@testable import MarketObservatory

struct LaunchCacheTests {
    @Test func roundTripsRawResponseAndClears() {
        LaunchCache.write(Data(#"{"id":"1","email":"a@example.test","isOwner":false}"#.utf8), "test-me")
        #expect(LaunchCache.read("test-me", as: Me.self)?.email == "a@example.test")
        // A response the current models cannot decode counts as no cache.
        LaunchCache.write(Data("{}".utf8), "test-me")
        #expect(LaunchCache.read("test-me", as: Me.self) == nil)
        LaunchCache.write(Data(#"{"id":"1","email":"a@example.test","isOwner":false}"#.utf8), "test-me")
        LaunchCache.clear()
        #expect(LaunchCache.read("test-me", as: Me.self) == nil)
    }
}
