import MapKit
import SwiftUI

struct NativeProfilePhotosView: View {
    let repo: String
    let load: () async throws -> NativeProfilePhotoIndex
    @State private var index: NativeProfilePhotoIndex?
    @State private var failure = false
    @State private var facets: [ProfilePhotoFacet: Set<String>] = [:]
    @State private var areas: Set<String> = []
    @State private var from = Date()
    @State private var through = Date()
    @State private var hasFrom = false
    @State private var hasThrough = false
    @State private var filtersOpen = false
    @State private var limit = 60

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let index {
                    filterBar(index)
                    locationMap(index.areas)
                    photoResults(index)
                } else if failure {
                    Button("Retry loading photos") { Task { await reload() } }
                } else {
                    ProgressView("Loading photos…")
                }
            }
            .padding()
        }
        .navigationTitle("Map and filters")
        .task { if index == nil { await reload() } }
        .refreshable { await reload() }
        .sheet(isPresented: $filtersOpen) {
            if let index {
                NavigationStack {
                    Form { filters(index) }
                        .navigationTitle("Filters")
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { filtersOpen = false }
                            }
                        }
                }
            }
        }
    }

    private func filterBar(_ index: NativeProfilePhotoIndex) -> some View {
        HStack {
            Button {
                filtersOpen = true
            } label: {
                Label(
                    activeFilterCount == 0 ? "Filters" : "Filters (\(activeFilterCount))",
                    systemImage: "line.3.horizontal.decrease")
            }
            .accessibilityIdentifier("profile.filters")
            if !index.areas.isEmpty {
                NavigationLink {
                    areaList(index.areas)
                } label: {
                    Label("Areas", systemImage: "mappin")
                }
                .accessibilityIdentifier("profile.areas")
            }
            if activeFilterCount > 0 {
                Button("Clear filters") {
                    facets = [:]
                    areas = []
                    hasFrom = false
                    hasThrough = false
                }
            }
        }
        .buttonStyle(.bordered)
    }

    private var activeFilterCount: Int {
        facets.values.reduce(0) { $0 + $1.count } + areas.count + (hasFrom ? 1 : 0) + (hasThrough ? 1 : 0)
    }

    @ViewBuilder private func filters(_ index: NativeProfilePhotoIndex) -> some View {
        ForEach(ProfilePhotoFacet.allCases) { facet in
            let values = index.options[facet, default: []]
            if !values.isEmpty {
                NavigationLink {
                    List(values, id: \.self) { value in
                        Button {
                            if facets[facet, default: []].remove(value) == nil {
                                facets[facet, default: []].insert(value)
                            }
                        } label: {
                            HStack {
                                Text(index.title(value, facet: facet))
                                Spacer()
                                if facets[facet, default: []].contains(value) {
                                    Image(systemName: "checkmark")
                                }
                            }
                        }
                        .accessibilityAddTraits(facets[facet, default: []].contains(value) ? .isSelected : [])
                    }
                    .navigationTitle(facet.title)
                } label: {
                    LabeledContent(facet.title, value: "\(facets[facet, default: []].count) selected")
                }
            }
        }
        Toggle("Start date", isOn: $hasFrom)
        if hasFrom { DatePicker("From", selection: $from, displayedComponents: .date) }
        Toggle("End date", isOn: $hasThrough)
        if hasThrough { DatePicker("Through", selection: $through, displayedComponents: .date) }
    }

    private func locationMap(_ cells: [NativeProfilePhotoIndex.Area]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Map {
                ForEach(cells.prefix(250)) { cell in
                    let point = CLLocationCoordinate2D(latitude: cell.latitude, longitude: cell.longitude)
                    Annotation(cell.name, coordinate: point) { areaButton(cell) }
                        .annotationTitles(.hidden)
                }
            }
            .frame(height: 248)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .accessibilityIdentifier("profile.location-map")
            Text(cells.isEmpty ? "No photos have recorded locations." : "Tap a marker to filter by area.")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func areaList(_ cells: [NativeProfilePhotoIndex.Area]) -> some View {
        List(cells) { cell in
            Button {
                toggleArea(cell.id)
            } label: {
                LabeledContent(cell.name, value: "\(cell.count) photos")
            }
            .accessibilityAddTraits(areas.contains(cell.id) ? .isSelected : [])
        }
        .navigationTitle("Locations")
    }

    private func areaButton(_ cell: NativeProfilePhotoIndex.Area) -> some View {
        Button {
            toggleArea(cell.id)
        } label: {
            Text(cell.count, format: .number)
                .font(.caption.bold()).monospacedDigit()
                .frame(minWidth: 36, minHeight: 36)
                .background(areas.contains(cell.id) ? Color.accentColor : Color.indigo, in: Circle())
                .foregroundStyle(.white)
                .padding(4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(cell.name), \(cell.count) photos")
        .accessibilityAddTraits(areas.contains(cell.id) ? .isSelected : [])
    }

    private func toggleArea(_ id: String) {
        if areas.remove(id) == nil { areas.insert(id) }
    }

    private func photoResults(_ index: NativeProfilePhotoIndex) -> some View {
        let first = hasFrom ? day(from) : nil
        let last = hasThrough ? day(through) : nil
        let matches = index.photos.filter {
            index.matches($0.uri, facets: facets, areas: areas, from: first, through: last)
        }
        return VStack(alignment: .leading, spacing: 8) {
            Text("\(matches.count) photos").font(.headline).accessibilityAddTraits(.isHeader)
            if matches.isEmpty {
                Text("No photos match these filters.").foregroundStyle(.secondary)
            } else {
                NativePhotoGrid(photos: Array(matches.prefix(limit)), repo: repo, pds: index.pds) {
                    NativePublicPhoto(photo: $0, repo: repo, pds: index.pds)
                }
            }
            if limit < matches.count { Button("Show more photos") { limit += 60 } }
        }
    }

    private func day(_ date: Date) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    private func reload() async {
        failure = false
        do { index = try await load() } catch {
            if !Task.isCancelled { failure = true }
        }
    }
}
