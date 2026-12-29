"""Offline Swift/Kotlin checks using production filter bodies, local compilers and isolated sample data."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

IOS = Path("FreeFinderWien")
ANDROID = Path("FreeFinderWien-Android/app/src/main/java/com/stefanataalla/freefinderwien")
NAMES = ("DealCategoryFilter", "DealSearch", "DealCardText", "ViennaStreetAddress")


def segment(source, begin, end):
    start = source.index(begin)
    return source[start:source.index(end, start)]


def swift(root, old):
    view = (root / IOS / 'ContentView.swift').read_text()
    function = segment(view, '    func filteredDeals(', '        if feedSort == .recommended')
    index = segment(view, '    private var searchIndexDeals:', '    private var searchIndex:') + next(
        line for line in view.splitlines() if 'private var searchIndex:' in line)
    if not old:
        for name in ['LockedID', 'English']:
            index += '\n' + next(line for line in view.splitlines() if 'private var searchIndex' + name in line)
            assert 'cachedDealItems' + name + ' == ' in view
        assert 'filteredDealItems(lockedID: hasDailyDealAccess ? nil : dailyDeal?.id' in view
        assert 'guard !deal.isBusinessAdvertisement' in segment(view, '    private func isDailyDealCandidate(', '    private func dailyDealScore(')
        assert 'guard !deal.isBusinessAdvertisement' in segment(view, '    private func isWeeklyDealCandidate(', '    private func isManualEventWeeklyCandidate(')
    invocation = 'filteredDeals()' if old else 'filteredDeals(lockedID: item.locked, isEnglish: item.english)'
    return r'''import Foundation
struct NativeDeal: Codable, Equatable {
    let id, title, description, brand, type: String
    let address, category, location, distance: String?
    var displayTitle: String { title }
    var displayBrand: String { brand }
    var isFree: Bool { DealCategoryFilter.benefit(type:type, title:title, description:description) == .free }
}
struct Request: Decodable { let query, filter: String; let locked: String?; let english: Bool }
struct Example: Decodable { let rows: [NativeDeal]; let requests: [Request] }
func normalized(_ text: String?) -> String { text?.lowercased() ?? "" }
final class Store {
    let deals: [NativeDeal]
    var selectedType = "alle", searchText = ""
    init(_ deals: [NativeDeal]) { self.deals = deals }
    func matchesCategory(_ selected: String, deal: NativeDeal) -> Bool {
        DealCategoryFilter.matches(selected, category:deal.category, text:deal.title)
    }
''' + index + '\n' + function + '''
        return result
    }
    func ids(_ item: Request) -> [String] {
        selectedType = item.filter
        searchText = item.query
        return ''' + invocation + r'''.map(\.id)
    }
}
@main struct Regression {
    static func main() throws {
        let data = try Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))
        let tests = try JSONDecoder().decode([Example].self, from:data)
        for test in tests {
            let store = Store(test.rows)
            for request in test.requests {
                print(store.ids(request).joined(separator:","))
            }
            print(test.rows.filter(\.isFree).map(\.id).joined(separator:","))
        }
    }
}
'''


def kotlin(root, old):
    view = (root / ANDROID / 'MainActivity.kt').read_text()
    model = (root / ANDROID / 'NativeDealModels.kt').read_text()
    function = segment(view, '    private fun filteredDeals()', '        if (feedSort == DealFeedSort.RECOMMENDED)')
    index = segment(model, '    val feedSearch', '    fun withCategory(')
    access = segment(view, '    private data class DailyAccess(', '    private var renderedDailyAccess')
    if not old:
        assert '!deal.isBusinessAdvertisement' in segment(view, '    private fun dailyDeal()', '    private fun weeklyDeal(')
        assert 'deal.isBusinessAdvertisement' in segment(view, '    private fun isWeeklyDealCandidate(', '    private fun isFoodOrDrinkDeal(')
        assert 'DealCategoryFilter.selection(state.getString(STATE_SELECTED_CATEGORY' in view
    return '''package com.stefanataalla.freefinderwien
import com.google.gson.Gson
import java.io.File

class NativeDeal(row: Row) {
    val id = row.id
    val title = row.title
    val description = row.description
    val brand = row.brand
    val type = row.type
    val category = row.category
    val address = row.address
    val location = row.location
    val distance = row.distance
    val displayTitle get() = title
    val normalizedTypeKey get() = type.lowercase()
    val isFree get() = DealCategoryFilter.benefit(type, title, description) == DealCategoryFilter.Benefit.FREE
''' + index + '''
}
data class Row(val id:String,val title:String,val description:String,val brand:String,val type:String,
               val address:String?,val category:String?,val location:String?,val distance:String?)
data class Request(val query:String,val filter:String,val locked:String?,val english:Boolean)
data class Example(val rows:List<Row>,val requests:List<Request>)
fun normalized(text:String?) = text.orEmpty().lowercase()
object FreeFinderConfig { fun isEnglish(store: Store) = store.english }
class Store(val deals:List<NativeDeal>) {
    var selectedCategory = "alle"
    var feedSearchText = ""
    var english = false
    private fun matchesCategory(s:String,d:NativeDeal) = DealCategoryFilter.matches(s,d.category,d.title)
''' + access + '''
    private var renderedDailyAccess = DailyAccess(null,false)
''' + function + '''
        return filtered
    }
    fun ids(item: Request): List<String> {
        selectedCategory = item.filter
        feedSearchText = item.query
        english = item.english
        renderedDailyAccess = DailyAccess(item.locked, item.locked == null)
        return filteredDeals().map { it.id }
    }
}
fun main(args:Array<String>) {
    val tests = Gson().fromJson(File(args[0]).readText(), Array<Example>::class.java)
    for (test in tests) {
        val store = Store(test.rows.map(::NativeDeal))
        for (request in test.requests) println(store.ids(request).joinToString(","))
        println(store.deals.filter { it.isFree }.joinToString(",") { it.id })
    }
}
'''


def run(root, temp, payload, old):
    temp.mkdir()
    def exec_local(*cmd):
        return subprocess.check_output(cmd, text=True, timeout=100)
    source = temp / "Verify.swift"
    source.write_text(swift(root, old))
    binary = temp / "swift"
    exec_local("swiftc", "-parse-as-library", "-swift-version", "5",
               *(root / IOS / (n+".swift") for n in NAMES), source, "-o", binary)
    ios = exec_local(binary, payload).splitlines()
    source = temp / "Verify.kt"
    source.write_text(kotlin(root, old))
    # Reuse the installed Android toolchain. No Gradle invocation or dependency downloads.
    studio = Path("/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/java")
    java = str(studio) if studio.exists() else shutil.which("java")
    cache = Path(os.environ.get("GRADLE_USER_HOME", Path.home()/".gradle")) / "caches/modules-2/files-2.1"
    def jar(group, name, version):
        match = next((cache / group / name).glob(f"{version}/*/{name}-{version}.jar"), None)
        if match is None:
            raise RuntimeError(f"Missing local dependency {group}:{name}:{version}")
        return str(match)
    cp = os.pathsep.join([
        jar("org.jetbrains.kotlin", "kotlin-compiler-embeddable", "2.2.10"),
        jar("org.jetbrains.kotlin", "kotlin-stdlib", "2.2.10"),
        jar("org.jetbrains.kotlin", "kotlin-script-runtime", "2.2.10"),
        jar("org.jetbrains.kotlin", "kotlin-reflect", "1.6.10"),
        jar("org.jetbrains", "annotations", "13.0"),
        jar("org.jetbrains.kotlinx", "kotlinx-coroutines-core-jvm", "1.8.0"),
        jar("com.google.code.gson", "gson", "2.11.0"),
    ])
    classes = temp / "classes"
    exec_local(java, "-Xmx384m", "-cp", cp, "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
               "-no-stdlib", "-no-reflect", "-classpath", cp, "-d", classes, source,
               *(root / ANDROID / (n+".kt") for n in NAMES))
    android = exec_local(java, "-Xmx128m", "-cp", str(classes)+os.pathsep+cp,
                         "com.stefanataalla.freefinderwien.VerifyKt", payload).splitlines()
    return ios, android

# These sums pin the exact order of the two frozen samples without distributing any row data.
HASHES = {
    'feed-prueffelder.json': 'ceefd57ac1087f823cfac723d5cdd7c5be8bf8dc4438311709cee89d9d26953e',
    'historische-prueffelder.json': 'f84456cda2a878d2129931ea758ebb0bb070cfe53f513bdb0d99d27c2b79dca9',
    'soll.json': 'b7201f4c9f8101af07e53c5ea51b7af8b3cd10dd5a624f9de8f80c5e9a147655',
}
ALIASES = ('1+1', '1 + 1', '2 für 1', '2-für-1', '2für1', '2fuer1', 'BOGO',
           '1+1 gratis', '2 zum Preis von 1', 'zwei für eins', 'buy one get one free', '１＋１')


def examples(audit):
    batches, expected = [], []

    def make(label, data, tests, free):
        rows = [dict({'brand': '', 'description': '', 'type': ''}, **row, id=str(j))
                for j, row in enumerate([{k:v for k,v in x.items() if k != 'id'} for x in data])]
        requests = []
        for q, positives, *args in tests:
            category, lock, english = (args + ['alle', None, False][len(args):])[:3]
            requests.append(dict(query=q, filter=category, locked=lock, english=english))
            expected.append((label, q or 'filter', category, lock, set(positives)))
        expected.append((label, 'isFree', 'alle', None, set(free)))
        batches.append(dict(rows=rows, requests=requests))

    sample = [
        dict(title="1+1 Pizza", type="bogo", brand="HiddenMerchant", description="HiddenWord",
             address="Privatweg 1170", category="essen"),
        dict(title="Box 11 für 1,90 €", type="rabatt", category="essen", address="Wien 1010"),
        dict(title="Gratis Kaffee", type="gratis", category="kaffee"),
        dict(title="Kaffee gratis zum Hauptgericht", type="gratis", category="essen"),
        dict(title="3 Döner zum Preis von 2", type="bogo"),
        dict(title="2 für 1 €", type="rabatt"),
        dict(title="Gratis Pizza ab 20 €", type="gratis"),
        dict(title="Kopfhörer gratis", type="gratis", description="Kaufe die Aktionsbox."),
        dict(title="3 Baguettes kaufen, 1 Baguette gratis", type="freebie"),
        dict(title="1+1 per Cashback", type="bogo"),
        dict(title="1 + 1 Kinoticket", type="gratis", category="freizeit"),
        dict(title="4+1 Krapfen", type="gratis"),
        dict(title="Gewinnspiel Gratis Pizza", type="gratis"),
        dict(title="1+1 Pizza", type="bogo", category="essen"),
        dict(title="1+1 ohne Produkt", type="bogo", description="Kategorie „1+1 Deals“"),
        dict(title="2-für-1 Sandwich", type="rabatt"),
        dict(title="Gratis Lieferung", type="gratis"),
    ]
    pairs, free = [0,10,13,15], [2]
    make("synthetic", sample, [(q,pairs) for q in ALIASES] + [
        ('gratis',free), ('ohne Kauf',free), ('2+1',[4]), ('3für2',[4]), ('3+1',[8]), ('4+1',[11]),
        ('1+1 2+1',[]), ('11+1',[]), ('1+10',[]), ('1+1 Pizza',[0,13]), ('',pairs,'pair'),
        ('Pizza',[0,13],'pair'), ('1+1',[10],'freizeit'), ('',free,'no_purchase'), ('gratis',[], 'pair'),
        ('1010',[1]), ('HiddenWord',[0]), ('HiddenWord',[],'alle','0'),
        ('1170',[],'alle','0'), ('HiddenMerchant',[],'alle','0',True),
        ('HiddenMerchant',[0]), ('HiddenWord',[],'alle','0'), ('HiddenWord',[0],'alle','1'),
    ],free)
    if audit:
        def load(name):
            buf = (audit / name).read_bytes()
            if hashlib.sha256(buf).hexdigest() != HASHES[name]:
                raise ValueError(f'Unexpected audit version or row order in {name}')
            return json.loads(buf)
        feed = load('feed-prueffelder.json')['deals']
        labels = load('soll.json')
        assert len(feed) == 91 and set(labels) == {x['id'] for x in feed}
        def targets(tag):
            return [i for i,x in enumerate(feed) if labels[x['id']] == tag]
        pair, free = targets("1+1"), targets("ohne_kauf")
        make("feed91", feed, [(q,pair) for q in ALIASES] + [
            ('1+1 Pizza',[i for i in pair if 'pizza' in feed[i]['title'].lower()]),
            ('gratis',free),('kostenlos',free),('2+1',targets('2+1')),('3+1',targets('3+1')),
            ('',pair,'pair'),('',free,'no_purchase'),
        ], free)
        rows = load('historische-prueffelder.json')
        # Zero-based frozen rows. Exclude only category ads (75,116), rebate (83),
        # contradictory reference prices (104) and add separate quantities.
        pair = [13,18,19,27,35,40,46,47,60,62,63,67,68,69,81,87,94,107,119,126,131,133,142,155]
        free = [9,45,76,79,92,112,114,132,137]  # 84 says "pro Bestellung"
        bad = {i for i,x in enumerate(rows) if x.get('gegenbeispiel')}
        assert len(rows) == 156 and len(bad) == 9 and not bad.intersection(free)
        make("history156", rows, [(q,pair) for q in ALIASES] + [
            ('gratis',free), ('kostenlos',free),('2+1',[14,58]),('3+1',[]),('4+1',[78,144]), ('1+1 Pizza',[13]),
            ('',pair,'pair'),('',free,'no_purchase'),
        ],free)
    return batches, expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("--audit", type=Path, help="directory containing feed-prueffelder, historische-prueffelder and soll JSON")
    parser.add_argument("--baseline", type=Path, help="unmodified project, after update 2026-12-28")
    args = parser.parse_args()
    batches, expected = examples(args.audit)
    with tempfile.TemporaryDirectory(prefix="native-search-") as directory:
        temp = Path(directory)
        payload = temp / "cases.json"
        payload.write_text(json.dumps(batches, ensure_ascii=False))
        for root, old in [(args.baseline, True), (args.project, False)]:
            if not root:
                continue
            left, right = run(root, temp / ("before" if old else "after"), payload, old)
            if len(left) != len(expected) or len(right) != len(expected):
                raise ValueError("Incomplete native test output")
            print("Baseline" if old else "Updated", "count per platform (iOS / Android)")
            errors = 0
            for (name,q,category,locked,want), a,b in zip(expected,left,right):
                ios, android = ({int(i) for i in values.split(',') if i} for values in (a,b))
                if category == "alle" and not locked and q in ["1+1","2 für 1","BOGO","gratis","1+1 Pizza","2+1","3+1","4+1","isFree"]:
                    print(f"{name} {q} {len(ios)} / {len(android)}")
                if not old and (ios != want or android != want):
                    print(name,q,category,"iOS delta",sorted(ios ^ want),"Android delta", sorted(android ^ want))
                    errors += 1
            if errors:
                raise RuntimeError(f"{errors} failed queries")
    print(f"PASS {len(expected)} result sets per platform, including filter chips, access changes and benefit badges")


if __name__ == "__main__":
    main()
