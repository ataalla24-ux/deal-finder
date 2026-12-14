// Read-only replay. No new web or app observation is created by a report.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureWestfield, westfieldPlan } from '../scraper/westfield-coverage.js';
import { formatWestfieldCoverage, summarizeWestfieldCoverage } from './server-operations-report.mjs';

export function latestCoverage(root=process.cwd(), now=new Date()) {
  let report;
  try {
    const member=JSON.parse(fs.readFileSync(path.join(root,'docs/deals-pending-member-benefits.json'),'utf8'));
    report=member.centreReport;
    if (report?.westfield) {
      if (report.checkedAt!==report.westfield.checkedAt) return {status:'invalid-report',checkedAt:null,centres:{}};
      return summarizeWestfieldCoverage(report.westfield,now);
    }
    // Before the first rollout only the individual detail status records
    // exist. Replaying those must not pretend to have seen an app export.
    if (report?.checkedAt && Array.isArray(report.pages) && Array.isArray(report.links)) {
      const {knownLinks}=westfieldPlan(root,now);
      const comparison={scs:{links:[],appOnly:null},donauzentrum:{links:[],appOnly:null}};
      const snapshot=measureWestfield({report,knownLinks,comparison});
      return {...summarizeWestfieldCoverage(snapshot,now),replay:true};
    }
  } catch { /* do not print raw data or error bodies */ }
  return summarizeWestfieldCoverage(null,now);
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const result=latestCoverage();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result,null,2));
  else console.log(formatWestfieldCoverage(result)+(result.replay
    ? '\nAuswertung des letzten Suchlaufs vor der Umstellung. Ein Vergleich mit früheren Konditionen lag damals noch nicht vor.\n' : ''));
}
