"""Offline Tagesauswahl. Nutzt die echten Produktionsfunktionen und den vorhandenen Testaufbau vom 28.12."""
import argparse
import importlib.util
import json
import shutil
import os
from pathlib import Path
import subprocess
import tempfile

def check(expression, message):
    if not expression:
        raise ValueError(message)


def examples():
    # A Tuesday in Vienna. Only the server may choose an active, unclassified offer.
    cases = []
    def add(name, local, server, **fields):
        row = dict(id=name, title="Pizza", category="essen", brand="Lokal", type="rabatt",
                   description="Aktion", source="Test", validUntil="2026-12-30")
        row.update(fields)
        cases.append((row, int(local) + 2 * int(server)))
    add("today", True, True)
    add("merchant-123", False, False, source="Business-Anzeige")
    add("tomorrow", False, False, validFrom="2026-12-30")
    add("yesterday", False, False, validUntil="2026-12-28")
    add("onsite", True, True, validOn="2026-12-29")
    add("event", False, False, validOn="2026-12-30")
    add("deadline", False, False, validUntil="2026-12-29T11:00:00Z")
    add("justBefore", True, True, validUntil="2026-12-29T11:00:01Z")
    add("tuesday", True, True, title="Pizza nur dienstags")
    add("thursday", False, True, title="Pizza nur donnerstags")
    add("except", False, True, description="Gültig außer Dienstag")
    add("unclassified", False, True, category="kultur", title="Museum mit Bonus")
    add("unknown", False, True, validUntil=None)
    add("estimated", False, True, expiryEstimated=True)
    add("strong", True, True, category="kultur", title="50 % im Museum")
    add("dayEnd", True, True, validUntil="2026-12-29T23:59:59.999Z")
    return cases


def swift(repo, sandbox, payload):
    ios = repo.IOS
    segment = repo.part
    src = (ios / "ContentView.swift").read_text()
    check("isDailyDealCandidate(selected, at: now, serverPick: true)" in src and
          ".filter { isDailyDealCandidate($0, at: now) }" in src and
          "if pick.dealId.isEmpty { return nil }" in src and
          "cachedDailyDeal.map({ NativeDealSanitizer.hasConfirmedExpired" in src and
          "cachedWeeklyDeal.map({ NativeDealSanitizer.hasConfirmedExpired" in src,
          "Swift selection or cache guard missing")
    check("!deal.isBusinessAdvertisement" in segment(src, "    private func isWeeklyDealCandidate", "    private func isManualEventWeeklyCandidate"),
          "Swift weekly ad exclusion missing")
    base = repo.swift_fixture().split("private enum Feed {")[0]
    version = (
        base + "private extension NativeDeal {\n"
        + segment(src, "    var isBusinessAdvertisement:", "    func isActiveBusiness")
        + segment(src, "    var placeText:", "    var cardDescriptionText:") + "}\n"
        + segment(src, "private enum NativeDealDateExpressions", "private enum NativeDealDisplayText")
        + segment(src, "private func normalized(_ value:", "private struct NativeWebLoadingView")
        + segment(src, "private enum NativeDealSanitizer", "    static func clean(")
        + segment(src, "    static func isSingleDayDealActive(", "private struct NativeMerchantCampaignsPayload")
        + "private final class Store {\n"
        + next(line for line in src.splitlines() if "private static let dailyDealPercentRegex =" in line) + "\n"
        + src[src.rindex("    private func containsAny(", 0, src.index("    func favoriteDeals()")):src.index("    func favoriteDeals()")]
        + segment(src, "    private func dailyDealSignalText", "    private func dailyDealScore")
        + r'''
    func result(_ deal: NativeDeal, _ now: Date) -> Int {
        let local = isDailyDealCandidate(deal, at: now)
        let remote = isDailyDealCandidate(deal, at: now, serverPick: true)
        return (local ? 1 : 0) + (remote ? 2 : 0)
    }
}
@main struct Regression {
    static func main() throws {
        let now = ISO8601DateFormatter().date(from: "2026-12-29T11:00:00Z")!
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let rows = try JSONDecoder().decode(NativeDealsPayload.self, from: data).deals
        let store = Store()
        for d in rows { print(store.result(d, now)) }
    }
}
''')
    source = sandbox / "Test.swift"
    source.write_text(version)
    binary = sandbox / "test"
    subprocess.run(["swiftc", "-parse-as-library", "-swift-version", "5",
                    *(ios / (name+".swift") for name in
                      ["DealRedemptionPolicy", "DealCategoryFilter", "DealFeedSort", "DealCardText", "ViennaStreetAddress"]),
                    source, "-o", binary], check=True, timeout=100)
    return list(map(int, subprocess.check_output([binary, payload], text=True, timeout=30).splitlines()))


def kotlin(repo, sandbox, payload):
    android = repo.ANDROID
    main = (android / "MainActivity.kt").read_text()
    model = (android / "NativeDealModels.kt").read_text()
    segment = repo.part
    check("isDailyDealCandidate(it, now, today, serverPick = true)" in main and
          ".filter { isDailyDealCandidate(it, now, today) }" in main and
          "if (featuredDailyDealID.isNullOrBlank()) return null" in main,
          "Kotlin selection guard missing")
    check("deal.isBusinessAdvertisement" in segment(main, "    private fun isWeeklyDealCandidate", "    private fun isFoodOrDrinkDeal"),
          "Kotlin weekly ad exclusion missing")
    first = repo.kotlin_fixture().split("    fun run(args:Array<String>) {")[0]
    first = first.replace("    val displayTitle get()=title",
                          segment(model,"    val normalizedCategoryKey:", "    val isOnlineRedemption:")
                          + segment(model, "    val placeText:", "    }\n\n") + "    }\n    val displayTitle get()=title")
    source = (first
        + next(line for line in main.splitlines() if "private val STRONG_DISCOUNT_PERCENT_REGEX =" in line) + "\n"
        + segment(main, "    private fun isDailyDealCandidate(", "    private fun weeklyDeal(")
        + segment(main, "    private fun isFoodOrDrinkDeal(", "    private fun dailyDealScore(")
        + segment(main, "    private fun isChurchOrReligiousCategory(", "    private fun recommendationContext(")
        + r'''
    fun run(args:Array<String>) {
        val now = Instant.parse("2026-12-29T11:00:00Z")
        val today = now.atZone(ZoneId.of("Europe/Vienna")).toLocalDate()
        val rows = parseDealsPayload(JSONObject(File(args[0]).readText()))
        for (row in rows) {
            val a = isDailyDealCandidate(row, now, today)
            val b = isDailyDealCandidate(row, now, today, serverPick = true)
            println((if (a) 1 else 0) + (if (b) 2 else 0))
        }
    }
}
fun main(args:Array<String>) = Fixture().run(args)
''')
    source_file = sandbox / "Review.kt"
    source_file.write_text(source)
    code = sandbox / "classes"
    # Local compiler and pinned dependencies only.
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
    subprocess.run([java, "-Xmx384m", "-cp", cp, "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
                    "-no-stdlib", "-no-reflect", "-classpath", cp, "-d", code, source_file,
                    *(android / (name+".kt") for name in
                      ["DealRedemptionPolicy", "DealCategoryFilter", "DealFeedSort", "DealCardText", "ViennaStreetAddress"])],
                   check=True, timeout=100)
    output = subprocess.check_output([java, "-Xmx128m", "-cp", str(code)+os.pathsep+cp,
                          "com.stefanataalla.freefinderwien.ReviewKt", payload], text=True, timeout=30)
    return list(map(int,output.splitlines()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("--feed", type=Path, help="optionale v1-App-Projektion")
    args = parser.parse_args()
    helper = args.project.resolve(strict=True) / "scripts/test-native-review.py"
    spec = importlib.util.spec_from_file_location("review", helper)
    repo = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(repo)
    cases = examples()
    rows = [r for r,_ in cases]
    if args.feed:
        rows.extend(json.loads(args.feed.read_text())["deals"])
    with tempfile.TemporaryDirectory(prefix="native-day-") as directory:
        sandbox = Path(directory)
        payload = sandbox / "data.json"
        payload.write_text(json.dumps(dict(deals=rows, totalDeals=len(rows), schemaVersion=1,
                                           lastUpdated="2026-12-29T11:00:00Z", feedVersion="test")))
        results = []
        for fn in (swift, kotlin):
            out = fn(repo, sandbox, payload)
            check(len(out)==len(rows), "wrong row count")
            for got,(row,want) in zip(out,cases):
                check(got==want, f"{fn.__name__} {row['id']}: got {got}, expected {want}")
            print(f"{fn.__name__} PASS {len(cases)} local and {len(cases)} server checks")
            if args.feed:
                rest = out[len(cases):]
                results.append(rest)
                print("Projected",len(rest),"local",sum(n&1 for n in rest),"server",sum(n>>1 for n in rest))
        if args.feed:
            check(results[0] == results[1], "Different classifications in the projected feed")
            print("Identical eligibility by row on both platforms")

if __name__ == "__main__":
    main()

