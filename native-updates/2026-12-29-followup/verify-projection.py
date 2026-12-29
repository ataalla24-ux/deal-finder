"""Vergleiche die zwei Auslieferungen der 91 archivierten Fälle mit echten Decodern und Suchfunktionen."""
import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path, help='Arbeitskopie mit beiden Updates')
    parser.add_argument('--baseline', type=Path, help='optionale Arbeitskopie vom 28.12.')
    parser.add_argument('--audit', type=Path, required=True, help='unveränderter Ordner Suche')
    parser.add_argument('--old-feed', type=Path, required=True, help='ursprüngliches deals-app.json')
    parser.add_argument('--new-feed', type=Path, required=True, help='neu projiziertes deals-app.json')
    args = parser.parse_args()
    helper = Path(__file__).resolve().parents[1] / '2026-12-29/verify.py'
    spec = importlib.util.spec_from_file_location('search_test', helper)
    tests = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tests)
    batches, expected = tests.examples(args.audit)
    requests = batches[1]['requests']
    wanted = [result for result in expected if result[0] == 'feed91']
    n = len(wanted)
    frozen = json.loads((args.audit / 'feed-prueffelder.json').read_text())['deals']
    data = []
    for feed in [args.old_feed, args.new_feed]:
        rows = json.loads(feed.read_text())['deals']
        if [row['id'] for row in rows] != [row['id'] for row in frozen]:
            raise ValueError(f'Abweichende IDs oder Reihenfolge in {feed.name}')
        data.append(dict(rows=[dict(row, id=str(j)) for j,row in enumerate(rows)], requests=requests))
    with tempfile.TemporaryDirectory(prefix='feed-version-') as directory:
        root = Path(directory)
        cases = root / 'cases.json'
        cases.write_text(json.dumps(data))
        for project, old in [(args.baseline, True), (args.project, False)]:
            if project is None:
                continue
            subprocess.run([sys.executable, '-B', project / 'scripts/test-native-review.py',
                            args.old_feed, args.new_feed], check=True, timeout=160)
            print('Basis' if old else 'Update', 'iOS alt/neu, Android alt/neu')
            ios, android = tests.run(project, root / ('old' if old else 'new'), cases, old)
            if len(ios) != 2*n or len(android) != 2*n:
                raise ValueError('Unvollständige Ausgabe')
            for j,(_,query,category,locked,want) in enumerate(wanted):
                responses = [ios[j], ios[j+n], android[j], android[j+n]]
                groups = [{int(k) for k in r.split(',') if k} for r in responses]
                if not old and not all(s == want for s in groups):
                    raise ValueError(f'Andere Treffer als erwartet bei {query}, {category}')
                if query in ['BOGO','1+1','gratis','isFree','2 für 1','2+1','3+1','1+1 Pizza'] or groups[0] != groups[1] or groups[2] != groups[3]:
                    print(query, *(len(s) for s in groups))
            if not old:
                print(f'PASS {n} Ergebnismengen je Plattform und Projektion')


if __name__ == '__main__':
    main()
