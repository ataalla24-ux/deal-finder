import sys
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch
from pathlib import Path
from datetime import date

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from wien_deals import church_scraper as churches
from wien_deals.church_scraper import Source, build_deal


class ChurchCategoryTests(unittest.TestCase):
    def test_service_category_merges_without_changing_identity_or_content(self):
        for kind, expected in [("gottesdienste", "kirche"), ("kirche", "kirche"), ("events", "events")]:
            with self.subTest(kind=kind):
                deal = build_deal(
                    source=Source(slug="icf", name="ICF Wien", homepage="https://www.icf-wien.at"),
                    kind=kind, title="Test title", description="Test description", url="https://www.icf-wien.at",
                    expires="Dauerhaft", priority=3,
                )
                self.assertEqual(deal["category"], expected)
                self.assertTrue(deal["id"].startswith(f"icf-{kind}-"))
                self.assertEqual(deal["title"], "Test title")
                self.assertEqual(deal["description"], "Test description")


    def test_free_events_need_one_explicit_future_date_and_their_own_benefit(self):
        source = Source("test", "Gemeinde Wien", "https://church.example")
        url = source.homepage + "/termine"
        event = "Gospelkonzert am 14. Jänner 2027 um 18:00 Uhr. Eintritt frei!"
        pages = [(url, event + "\nWorkshop 05.02.2027, Teilnahme kostenlos"), (source.homepage, event)]
        results = churches.dated_events(source, pages, date(2026, 12, 29))
        self.assertEqual([x["validOn"] for x in results], ["2027-01-14", "2027-02-05"])
        self.assertEqual([x["url"] for x in results], [url, url])
        self.assertEqual(results[0]["id"], churches.dated_events(source, pages, date(2026, 12, 30))[0]["id"])
        self.assertEqual(churches.dated_events(source, pages, date(2027, 2, 6)), [])
        for bad in ["Konzert 31.02.2027 Eintritt frei", event + " Abgesagt", event + " 15.01.2027",
                    "Eintritt frei\nKonzert am 14.01.2027", "Konzert Eintritt frei für Kinder, sonst 10 Euro",
                    "Gottesdienst am Sonntag 10:30", "Konzert 14.01.2027 kein freier Eintritt"]:
            self.assertEqual(churches.dated_events(source, [(url, bad)], date(2026, 12, 29)), [], bad)

    def test_only_observed_evidence_counts_and_advent_is_not_a_denomination(self):
        for source in churches.SOURCES:
            with self.subTest(source=source.slug):
                check = churches.looks_like_supported_free_church
                self.assertFalse(check(source, None, None, "Site under maintenance / Coming soon"))
                self.assertFalse(check(source, source.name, "Gottesdienst", "Wartungsarbeiten"))
                self.assertFalse(check(source, None, None, "Community und Connect"))
                self.assertFalse(check(source, source.name, None, "Adventisten mit Gottesdienst"))
                self.assertTrue(check(source, None, None, "Freikirche mit Gottesdienst im Advent"))
                self.assertTrue(check(source, source.aliases[0], None, "Celebration am Sonntag"))
                with patch.object(churches, "fetch_url", return_value="<p>Site under maintenance</p>") as fetch:
                    self.assertEqual(churches.scrape_source(source), ([], [], []))
                    self.assertEqual(fetch.call_count, 1)

    def test_unavailable_link_is_not_used_and_total_outage_preserves_files(self):
        source = Source("test", "Gemeinde Wien", "https://www.church.example", extra_paths=["/events"])
        def fixture(url):
            if url != source.homepage:
                raise RuntimeError("unavailable")
            return ('<p>Freikirche mit Gottesdienst im Advent. Events am Sonntag</p>'
                    '<a href="https://example/events">Extern</a>')
        with patch.object(churches, "fetch_url", side_effect=fixture) as fetch:
            entries, services, events = churches.scrape_source(source)
            self.assertEqual(fetch.call_count, 2)
            self.assertEqual([row["url"] for row in entries + services + events], [source.homepage] * 3)
        with TemporaryDirectory() as root, patch.object(churches, "OUTPUT_DIR", root), \
                patch.object(churches, "DiscoveryCheckpoint"), patch.object(churches, "fetch_url", return_value="Coming soon"):
            path = Path(root) / "deals-pending-church-gemeinde.json"
            path.write_text("unchanged")
            self.assertNotEqual(churches.main(), 0)
            self.assertEqual(path.read_text(), "unchanged")
            self.assertEqual(list(Path(root).iterdir()), [path])


if __name__ == "__main__":
    unittest.main()
