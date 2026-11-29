import Foundation
import HypoLexicon
import SwiftUI
import TimerFeature

struct NativePrintStep: View {
    @Binding var step: PrintExposure
    let photo: NativeAccountRecord?
    let pds: URL?
    let repo: String
    let store: NativeAccountRecords
    let precedingBase: String?
    @State private var regions: [NativeAccountRecord] = []
    @State private var subjects: [NativeAccountRecord] = []

    var body: some View {
        Form {
            Section {
                PrintDurationField(label: "Exposure (seconds)", value: $step.durationMs)
                PrintStopAdjustment(milliseconds: $step.durationMs)
                if step.action == .dodge {
                    if let precedingBase, step.baseId != precedingBase {
                        Button("Use previous base") { step.baseId = precedingBase }
                    }
                    PrintDurationField(
                        label: "Start offset (seconds)",
                        value: Binding(
                            get: { step.startOffsetMs ?? 0 }, set: { step.startOffsetMs = $0 }))
                }
                TextField("Contrast grade", text: binding(\.grade))
            }
            DisclosureGroup("Color-head filtration") {
                filtration("Cyan", channel: \.cyan)
                filtration("Magenta", channel: \.magenta)
                filtration("Yellow", channel: \.yellow)
            }
            if let photo, let url = photo.imageURL(repo: repo, pds: pds) {
                NativePrintCanvas(
                    url: url, photo: photo,
                    regions: Binding(
                        get: { step.selections ?? [] }, set: { step.selections = $0 }))
                if !regions.isEmpty {
                    Menu("Reuse a scene region", systemImage: "square.on.square") {
                        ForEach(regions) { scene in
                            Button(scene.title == "Untitled" ? scene.field("kind").capitalized : scene.title)
                            {
                                if let region = NativePrintPlan.reusedRegion(scene) {
                                    step.selections = (step.selections ?? []) + [region]
                                }
                            }
                        }
                    }
                    .disabled((step.selections?.count ?? 0) >= 16)
                }
            } else if step.action != .base {
                Label("Choose a reference photo to draw regions.", systemImage: "photo")
            }
            DisclosureGroup("Instructions") {
                TextField("Step label", text: binding(\.label))
                TextField("Target", text: binding(\.targetLabel))
                if !subjects.isEmpty || step.targetNode != nil { subjectPicker }
                TextField("Mask or tool", text: binding(\.toolNote))
                TextField("Notes", text: binding(\.notes), axis: .vertical)
            }
        }
        .navigationTitle(step.action.rawValue.capitalized)
        .task(id: photo?.uri) { await loadRegions() }
    }

    private var subjectPicker: some View {
        Picker("Scene subject", selection: $step.targetNode) {
            Text("None").tag(nil as ATURI?)
            if let current = step.targetNode, !subjects.contains(where: { $0.uri == current.rawValue }) {
                Text("Linked subject").tag(Optional(current))
            }
            ForEach(subjects) { subject in
                Text(subject.title == "Untitled" ? subject.childField("type", key: "label") : subject.title)
                    .tag(try? ATURI(subject.uri))
            }
        }
    }

    private func filtration(
        _ name: String, channel: WritableKeyPath<AppGraycardProcessPrintSessionFiltration, Int?>
    ) -> some View {
        TextField(
            name,
            value: .init(
                get: { step.filtration?[keyPath: channel] },
                set: { value in
                    var filters = step.filtration ?? .init()
                    filters[keyPath: channel] = value
                    step.filtration = filters == .init() ? nil : filters
                }), format: .number)
    }

    private func binding(_ path: WritableKeyPath<PrintExposure, String?>) -> Binding<String> {
        .init(get: { step[keyPath: path] ?? "" }, set: { step[keyPath: path] = $0.isEmpty ? nil : $0 })
    }

    private func loadRegions() async {
        guard let photo else { regions = []; subjects = []; return }
        let collection = "app.graycard.scene.region"
        async let records = store.sceneSearchRecords(repo: repo)
        try? await store.updateCache(repo: repo, collection: collection)
        let cached = try? await store.cached(repo: repo, collection: collection)
        let scene = (try? await records) ?? []
        guard !Task.isCancelled else { return }
        regions = (cached ?? []).filter {
            $0.field("photo") == photo.uri && NativePrintPlan.reusedRegion($0) != nil
        }
        let graphs = Set(scene.filter { $0.field("subject") == photo.uri }.map(\.uri))
        subjects = scene.filter { graphs.contains($0.field("scene")) && !$0.field("label").isEmpty }
    }
}

struct PrintDurationField: View {
    let label: String
    @Binding var value: Int
    var body: some View {
        TextField(
            label,
            value: Binding(
                get: { Double(value) / 1_000 },
                set: { seconds in
                    if seconds.isFinite { value = Int((max(-1, min(3_601, seconds)) * 1_000).rounded()) }
                }), format: .number.precision(.fractionLength(0...3)))
    }
}

struct NativePrintTestStrips: View {
    @Binding var strips: [AppGraycardPrintExposurePlanTestStrip]?

    var body: some View {
        let values = Binding(get: { strips ?? [] }, set: { strips = $0 })
        ForEach(Array(values.wrappedValue.indices), id: \.self) { index in
            if values.wrappedValue.indices.contains(index) {
                let strip = values[index]
                DisclosureGroup("Test strip \(index + 1)") {
                    PrintDurationField(label: "First exposure (seconds)", value: strip.baseDurationMs)
                    PrintDurationField(
                        label: "Increment (seconds)", value: optionalTime(strip.incrementMs, initial: 2_000))
                    PrintDurationField(
                        label: "Chosen exposure (seconds)",
                        value: optionalTime(strip.chosenDurationMs, initial: 0))
                    Stepper(
                        "Strips: \(strip.wrappedValue.strips ?? 5)",
                        value: optionalTime(strip.strips, initial: 5), in: 1...64)
                    TextField("Grade", text: optionalText(strip.grade))
                    TextField("Notes", text: optionalText(strip.notes), axis: .vertical)
                    Button("Remove test strip", role: .destructive) { strips?.remove(at: index) }
                }
            }
        }
        Button("Add test strip", systemImage: "plus.circle") {
            values.wrappedValue.append(.init(baseDurationMs: 5_000, incrementMs: 2_000, strips: 5))
        }
        .disabled(values.wrappedValue.count >= 24)
    }

    private func optionalTime(_ value: Binding<Int?>, initial: Int) -> Binding<Int> {
        .init(get: { value.wrappedValue ?? initial }, set: { value.wrappedValue = $0 == 0 ? nil : $0 })
    }

    private func optionalText(_ value: Binding<String?>) -> Binding<String> {
        .init(get: { value.wrappedValue ?? "" }, set: { value.wrappedValue = $0.isEmpty ? nil : $0 })
    }
}

private struct NativePrintCanvas: View {
    let url: URL
    let photo: NativeAccountRecord
    @Binding var regions: [PrintSelection]
    @State private var draft: [PrintPoint] = []
    @State private var drawing = false
    @State private var tool: AppGraycardPrintExposurePlanSelectionKind = .brush
    @State private var combine: AppGraycardPrintExposurePlanSelectionCombine = .add
    @State private var width = 500.0
    @State private var softness = 0.0
    @State private var strength = 100.0
    @State private var invert = false
    @State private var ready = false

    var body: some View {
        Section("Reference photo") {
            AsyncImage(url: url) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFit()
                        .overlay { overlay }
                        .task { ready = true }
                } else if phase.error != nil {
                    Label("Reference photo unavailable", systemImage: "photo")
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 130)
                }
            }
            .accessibilityLabel(photo.title == "Untitled" ? "Reference photo" : photo.title)
            .accessibilityIdentifier("print.reference-canvas")
            if drawing {
                Picker("Selection tool", selection: $tool) {
                    Text("Brush").tag(AppGraycardPrintExposurePlanSelectionKind.brush)
                    Text("Polygon").tag(AppGraycardPrintExposurePlanSelectionKind.polygon)
                    Text("Ellipse").tag(AppGraycardPrintExposurePlanSelectionKind.ellipse)
                    Text("Linear gradient").tag(AppGraycardPrintExposurePlanSelectionKind.linearGradient)
                }
                .onChange(of: tool) { draft.removeAll() }
                if tool == .polygon {
                    Text("Tap the corners of the region.").font(.footnote).foregroundStyle(.secondary)
                    Button("Finish polygon") { commit() }.disabled(draft.count < 3 || regions.count >= 16)
                }
                DisclosureGroup("Selection options") { options }
                Button("Done drawing") {
                    draft.removeAll(); drawing = false
                }
            } else {
                Button("Draw a region", systemImage: "hand.draw") { drawing = true }
                    .disabled(!ready || regions.count >= 16)
            }
            if !regions.isEmpty {
                DisclosureGroup(regions.count == 1 ? "1 region" : "\(regions.count) regions") {
                    Button("Undo last selection", systemImage: "arrow.uturn.backward") {
                        _ = regions.popLast()
                    }
                    ForEach(regions.indices, id: \.self) { index in
                        if regions.indices.contains(index) {
                            NavigationLink(regions[index].kind.rawValue.capitalized) {
                                NativePrintRegionEditor(region: $regions[index])
                            }
                            Button("Remove region \(index + 1)", role: .destructive) {
                                regions.remove(at: index)
                            }
                        }
                    }
                }
            }
        }
    }

    private var options: some View {
        Group {
            Picker("Combine", selection: $combine) {
                Text("Add").tag(AppGraycardPrintExposurePlanSelectionCombine.add)
                Text("Subtract").tag(AppGraycardPrintExposurePlanSelectionCombine.subtract)
                Text("Intersect").tag(AppGraycardPrintExposurePlanSelectionCombine.intersect)
            }
            if tool == .brush { LabeledContent("Brush width") { Slider(value: $width, in: 25...5_000) } }
            LabeledContent("Feather") { Slider(value: $softness, in: 0...100) }
            LabeledContent("Strength") { Slider(value: $strength, in: 0...100) }
            Toggle("Invert region", isOn: $invert)
        }
    }

    private var overlay: some View {
        GeometryReader { geometry in
            Canvas { context, size in
                for region in regions { paint(region, context: context, size: size) }
                if !draft.isEmpty { paint(selection, context: context, size: size) }
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { change in
                        guard drawing, tool != .polygon, regions.count < 16 else { return }
                        let start = point(change.startLocation, size: geometry.size)
                        let end = point(change.location, size: geometry.size)
                        if tool == .brush {
                            if draft.isEmpty { draft = [start] }
                            if draft.count < 256, draft.last != end { draft.append(end) }
                        } else {
                            draft = [start, end]
                        }
                    }
                    .onEnded { change in
                        guard drawing, regions.count < 16 else { return }
                        if tool == .polygon {
                            if draft.count < 256 { draft.append(point(change.location, size: geometry.size)) }
                        } else {
                            commit()
                        }
                    }
            )
            .allowsHitTesting(drawing)
        }
    }

    private var selection: PrintSelection {
        .init(
            kind: tool, points: draft, combine: combine, width: tool == .brush ? Int(width) : nil,
            feather: Int(softness * 100), opacity: Int(strength * 100), invert: invert ? true : nil)
    }

    private func commit() {
        if NativePrintPlan.validRegion(selection), regions.count < 16 { regions.append(selection) }
        draft.removeAll()
    }

    private func point(_ point: CGPoint, size: CGSize) -> PrintPoint {
        func normalize(_ coordinate: CGFloat, extent: CGFloat) -> Int {
            guard extent > 0 else { return 0 }
            return Int((min(1, max(0, coordinate / extent)) * 10_000).rounded())
        }
        return .init(x: normalize(point.x, extent: size.width), y: normalize(point.y, extent: size.height))
    }

    private func paint(_ region: PrintSelection, context: GraphicsContext, size: CGSize) {
        let points = region.points.map {
            CGPoint(x: CGFloat($0.x) * size.width / 10_000, y: CGFloat($0.y) * size.height / 10_000)
        }
        guard let first = points.first else { return }
        let color: Color = region.combine == .subtract ? .red : .orange
        let alpha = Double(region.opacity ?? 10_000) / 10_000
        var path = Path()
        path.move(to: first)
        for point in points.dropFirst() { path.addLine(to: point) }
        switch region.kind {
        case .brush:
            let diameter = max(1, CGFloat(region.width ?? 500) * size.width / 10_000)
            if points.count == 1 {
                context.fill(
                    Path(
                        ellipseIn: .init(
                            x: first.x - diameter / 2, y: first.y - diameter / 2,
                            width: diameter, height: diameter)), with: .color(color.opacity(alpha * 0.6)))
            }
            context.stroke(
                path, with: .color(color.opacity(alpha * 0.55)),
                style: .init(lineWidth: diameter, lineCap: .round, lineJoin: .round))
        case .ellipse:
            guard let last = points.last, points.count == 2 else { return }
            path = Path(
                ellipseIn: .init(
                    x: min(first.x, last.x), y: min(first.y, last.y),
                    width: abs(first.x - last.x), height: abs(first.y - last.y)))
            context.fill(path, with: .color(color.opacity(alpha * 0.25)))
            context.stroke(path, with: .color(color), lineWidth: 1.5)
        case .linearGradient:
            guard let last = points.last, first != last else { return }
            context.fill(
                Path(CGRect(origin: .zero, size: size)),
                with: .linearGradient(
                    .init(colors: [color.opacity(alpha * 0.5), .clear]), startPoint: first, endPoint: last))
            context.stroke(path, with: .color(color), lineWidth: 2)
        default:
            if points.count >= 3 {
                path.closeSubpath(); context.fill(path, with: .color(color.opacity(alpha * 0.25)))
            }
            context.stroke(path, with: .color(color), lineWidth: 1.5)
        }
    }
}

private struct NativePrintRegionEditor: View {
    @Binding var region: PrintSelection

    var body: some View {
        Form {
            Picker(
                "Combine", selection: Binding(get: { region.combine ?? .add }, set: { region.combine = $0 })
            ) {
                Text("Add").tag(AppGraycardPrintExposurePlanSelectionCombine.add)
                Text("Subtract").tag(AppGraycardPrintExposurePlanSelectionCombine.subtract)
                Text("Intersect").tag(AppGraycardPrintExposurePlanSelectionCombine.intersect)
            }
            LabeledContent("Feather") { Slider(value: percent($region.feather, initial: 0), in: 0...100) }
            LabeledContent("Strength") {
                Slider(value: percent($region.opacity, initial: 10_000), in: 0...100)
            }
            Toggle(
                "Invert region", isOn: Binding(get: { region.invert == true }, set: { region.invert = $0 }))
            if region.kind == .brush {
                LabeledContent("Brush width") {
                    Slider(value: percent($region.width, initial: 500), in: 0.01...50)
                }
            }
            DisclosureGroup("Coordinates") {
                ForEach(region.points.indices, id: \.self) { index in
                    if region.points.indices.contains(index) {
                        let point = $region.points[index]
                        TextField(
                            "Point \(index + 1) horizontal (%)", value: coordinate(point.x), format: .number)
                        TextField(
                            "Point \(index + 1) vertical (%)", value: coordinate(point.y), format: .number)
                    }
                }
            }
        }
        .navigationTitle("Selection")
    }

    private func percent(_ value: Binding<Int?>, initial: Int) -> Binding<Double> {
        .init(
            get: { Double(value.wrappedValue ?? initial) / 100 },
            set: { value.wrappedValue = Int(($0 * 100).rounded()) })
    }

    private func coordinate(_ value: Binding<Int>) -> Binding<Double> {
        .init(
            get: { Double(value.wrappedValue) / 100 },
            set: {
                if $0.isFinite { value.wrappedValue = Int((min(100, max(0, $0)) * 100).rounded()) }
            })
    }
}
