import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {preserveFailedInstagramIntake} from '../scraper/instagram-intake-publication.js';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const STATE='docs/meta-instagram-state.json';

// The final durable write can fail after the collector has returned. Keep its
// actual provider usage and holds, but never publish uncommitted intake as
// completed collection progress. No private key or provider request is needed.
export function guardInstagramIntakePublication({root=ROOT,now=new Date()}={}) {
  const file=path.join(root,STATE);
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>16*1024*1024)throw Error('invalid-instagram-publication-state');
  const previous=JSON.parse(execFileSync('git',['show','HEAD:'+STATE],
    {cwd:root,encoding:'utf8',maxBuffer:16*1024*1024,timeout:10000}));
  const current=JSON.parse(fs.readFileSync(file,'utf8'));
  for(const state of [previous,current])
    if(!state||Array.isArray(state)||typeof state!=='object'||state.version!==4)
      throw Error('invalid-instagram-publication-state');
  const preserved=preserveFailedInstagramIntake({previous,current,now});
  const reportFile=path.join(root,'docs/meta-instagram-report.json');
  let report;
  try {
    const reportStat=fs.lstatSync(reportFile);
    if(!reportStat.isFile()||reportStat.size>16*1024*1024)throw Error('invalid-instagram-publication-report');
    report=JSON.parse(fs.readFileSync(reportFile,'utf8'));
    if(!report||Array.isArray(report)||typeof report!=='object')throw Error('invalid-instagram-publication-report');
    report.status='degraded';
    report.discoveryWork={...report.discoveryWork,publicationFailed:true};
    report.intakePublicationGuard={applied:true,progressPublished:false};
    report.message='Checkpoint persistence failed; new collector candidates are withheld pending durable intake.';
  } catch(error) {if(error.code!=='ENOENT')throw error;}
  const temp=file+'.publication-'+process.pid+'.tmp';
  try {
    fs.writeFileSync(temp,JSON.stringify(preserved,null,2)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temp,file);
  } finally {
    try {fs.unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  if(report) {
    const reportTemp=reportFile+'.publication-'+process.pid+'.tmp';
    try {
      fs.writeFileSync(reportTemp,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      fs.renameSync(reportTemp,reportFile);
    } finally {try {fs.unlinkSync(reportTemp);}catch(error){if(error.code!=='ENOENT')throw error;}}
  }
  return {preserved:true,intakeProgressPublished:false};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {console.log(JSON.stringify(guardInstagramIntakePublication()));}
  catch {console.error('instagram-publication-state-guard-failed');process.exitCode=1;}
}
