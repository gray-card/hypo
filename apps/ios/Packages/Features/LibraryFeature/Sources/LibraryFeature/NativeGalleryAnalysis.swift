import Foundation
import HypoLexicon
import Security

enum GalleryAnalysisProvider: String, CaseIterable, Identifiable, Sendable {
    case claude, gemini

    var id: Self { self }
    var name: String { self == .claude ? "Claude" : "Gemini" }
    var defaultModel: String { self == .claude ? "claude-opus-4-8" : "gemini-flash-latest" }

    func request(image: Data, key: String, model: String) throws -> URLRequest {
        let model = try validatedModel(model)
        let image = image.base64EncodedString()
        let url: String
        let body: [String: Any]
        switch self {
        case .claude:
            url = "https://api.anthropic.com/v1/messages"
            body = [
                "model": model, "max_tokens": 4_096, "system": Self.prompt,
                "messages": [
                    [
                        "role": "user",
                        "content": [
                            [
                                "type": "image",
                                "source": ["type": "base64", "media_type": "image/jpeg", "data": image],
                            ],
                            ["type": "text", "text": "Describe this photograph."],
                        ],
                    ]
                ],
                "output_config": ["format": ["type": "json_schema", "schema": Self.schema]],
            ]
        case .gemini:
            url = "https://generativelanguage.googleapis.com/v1beta/models/\(model):generateContent"
            body = [
                "systemInstruction": ["parts": [["text": Self.prompt]]],
                "contents": [
                    [
                        "role": "user",
                        "parts": [
                            ["inlineData": ["mimeType": "image/jpeg", "data": image]],
                            ["text": "Describe this photograph."],
                        ],
                    ]
                ],
                "generationConfig": Self.geminiJSONConfig(Self.schema),
            ]
        }
        return try post(to: url, body: body, key: key)
    }

    static func geminiJSONConfig(_ schema: [String: Any]) -> [String: Any] {
        ["responseMimeType": "application/json", "responseJsonSchema": schema]
    }

    func validatedModel(_ value: String) throws -> String {
        let model = value.isEmpty ? defaultModel : value
        guard model.wholeMatch(of: /[A-Za-z0-9._-]{1,128}/) != nil else {
            throw NativeAccountRecordError.validation("Enter a valid provider model name.")
        }
        return model
    }

    func post(to url: String, body: [String: Any], key: String, timeout: TimeInterval = 90) throws
        -> URLRequest
    {
        guard let endpoint = URL(string: url) else {
            throw NativeAccountRecordError.validation("The selected provider address is invalid.")
        }
        var request = URLRequest(url: endpoint, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(key, forHTTPHeaderField: self == .claude ? "x-api-key" : "x-goog-api-key")
        if self == .claude { request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    func parse(_ response: Data) throws -> GalleryImageDescription {
        try JSONDecoder().decode(GalleryImageDescription.self, from: Data(responseText(response).utf8))
    }

    func responseText(_ response: Data) throws -> String {
        guard let object = try JSONSerialization.jsonObject(with: response) as? [String: Any] else {
            throw NativeAccountRecordError.validation("The provider returned an unreadable response.")
        }
        let content: [[String: Any]]
        if self == .claude {
            content = object["content"] as? [[String: Any]] ?? []
        } else {
            let candidate = (object["candidates"] as? [[String: Any]])?.first
            content = (candidate?["content"] as? [String: Any])?["parts"] as? [[String: Any]] ?? []
        }
        let text = content.filter {
            $0["thought"] as? Bool != true && ($0["type"] as? String ?? "text") == "text"
        }
        .compactMap { $0["text"] as? String }.joined()
        guard !text.isEmpty else {
            throw NativeAccountRecordError.validation("The provider returned no analysis.")
        }
        return text
    }

    private static let prompt = """
        Describe only what is visible. Write concise, specific screen-reader alt text in one sentence,
        without a photo-of preamble. List salient objects with distinct keys, general class names,
        and approximate normalized boxes when reliable. Box coordinates use fractions of the image
        from its top-left corner. List visible spatial or semantic relations using the object keys.
        """
    private static var schema: [String: Any] {
        func object(_ properties: [String: Any], required: [String]) -> [String: Any] {
            ["type": "object", "properties": properties, "required": required, "additionalProperties": false]
        }
        let string = ["type": "string"]
        let box = object(
            Dictionary(uniqueKeysWithValues: ["x", "y", "w", "h"].map { ($0, ["type": "number"]) }),
            required: ["x", "y", "w", "h"])
        let entity = object(
            ["key": string, "type": string, "label": string, "box": box], required: ["key", "type"])
        let relation = object(
            ["from": string, "to": string, "type": string], required: ["from", "to", "type"])
        return object(
            [
                "altText": string, "description": string, "objects": ["type": "array", "items": entity],
                "relations": ["type": "array", "items": relation],
            ], required: ["altText", "objects", "relations"])
    }
}

struct GalleryImageDescription: Codable, Sendable {
    struct Entity: Codable, Sendable {
        let key: String
        let type: String
        let label: String?
        let box: Box?
    }
    struct Box: Codable, Sendable {
        let x: Double
        let y: Double
        let w: Double
        let h: Double
        var scaled: [String: Int] {
            func clamp(_ amount: Double) -> Int { Int((max(0, min(1, amount)) * 1_000_000).rounded()) }
            return ["x": clamp(x), "y": clamp(y), "w": clamp(min(w, 1 - x)), "h": clamp(min(h, 1 - y))]
        }
    }
    struct Relation: Codable, Sendable {
        let from: String
        let to: String
        let type: String
    }
    let altText: String
    let description: String?
    let objects: [Entity]
    let relations: [Relation]
}

enum GalleryAnalysisKey {
    static func read(repo: String, provider: GalleryAnalysisProvider) -> String {
        var request = query(repo: repo, provider: provider)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess,
            let data = value as? Data
        else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    static func save(_ key: String, repo: String, provider: GalleryAnalysisProvider) throws {
        let query = query(repo: repo, provider: provider)
        let values: [String: Any] = [kSecValueData as String: Data(key.utf8)]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound,
            SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) == errSecSuccess
        else { throw NativeAccountRecordError.validation("The provider key could not be saved to Keychain.") }
    }

    static func remove(repo: String, provider: GalleryAnalysisProvider) {
        SecItemDelete(query(repo: repo, provider: provider) as CFDictionary)
    }

    private static func query(repo: String, provider: GalleryAnalysisProvider) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.graycard.hypo.image-analysis",
            kSecAttrAccount as String: "\(repo)/\(provider.rawValue)",
        ]
    }
}

private final class GalleryAnalysisRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct NativeGalleryAnalysisClient: Sendable {
    private let session = URLSession(
        configuration: .ephemeral, delegate: GalleryAnalysisRedirects(), delegateQueue: nil)

    func analyze(photo: URL, provider: GalleryAnalysisProvider, model: String, key: String) async throws
        -> GalleryImageDescription
    {
        let (bytes, response) = try await session.bytes(from: photo)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw NativeAccountRecordError.validation("The photo could not be loaded from its repository.")
        }
        let limit = 25_000_000
        var original = Data()
        for try await byte in bytes {
            guard original.count < limit else {
                throw NativeAccountRecordError.validation("This photo is too large to analyze.")
            }
            original.append(byte)
        }
        let input = original
        let prepared = try await Task.detached { try NativePreparedPhoto.prepare(input) }.value
        let request = try provider.request(image: prepared.data, key: key, model: model)
        let (data, result) = try await session.data(for: request)
        guard let result = result as? HTTPURLResponse, (200..<300).contains(result.statusCode) else {
            throw NativeAccountRecordError.validation(
                "The provider rejected the request. Check the key and model.")
        }
        return try provider.parse(data)
    }
}
