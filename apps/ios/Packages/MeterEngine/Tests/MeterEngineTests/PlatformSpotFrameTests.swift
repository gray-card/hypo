#if canImport(CoreImage) && canImport(ImageIO)
    import CoreGraphics
    import Foundation
    import ImageIO
    import Testing
    import UniformTypeIdentifiers

    @testable import MeterEngine

    @Test func spotFrameKeepsUnrotatedSensorCoordinatesForTaggedPhotos() throws {
        let width = 32
        let height = 16
        let pixels: [UInt8] = (0..<(width * height)).map { index in index % width < width / 2 ? 26 : 230 }
        let provider = try #require(CGDataProvider(data: Data(pixels) as CFData))
        let image = try #require(
            CGImage(
                width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
            ))
        let encoded = NSMutableData()
        let destination = try #require(
            CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(
            destination, image,
            [kCGImagePropertyOrientation: CGImagePropertyOrientation.right.rawValue] as CFDictionary
        )
        try #require(CGImageDestinationFinalize(destination))
        let frame = try CapturedFrame(
            payload: .processedImage(encoded as Data, codec: .jpeg),
            provenance: .init(
                capturedAt: Date(),
                camera: .init(id: "test", name: "Test sensor", module: .wide),
                negotiation: .init(path: .processed(codec: .jpeg)),
                dimensions: .init(width: width, height: height)
            )
        )
        let plane = try PlatformFrameDecoder.linearLuminancePlane(from: frame)
        #expect(plane.width == width)
        #expect(plane.height == height)
        #expect(plane.values[width * 8 + 4] < 0.1)
        #expect(plane.values[width * 8 + 24] > 0.5)
    }
#endif
