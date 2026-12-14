import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyzeTikTokMedia } from './tiktok-official-media.mjs';

const execute=promisify(execFile);
const header=Buffer.alloc(64);
header.write('ftyp',4);
async function fixture(t) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'tiktok-media-test-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  return temp;
}

test('MP4 analysis omits credentials, forbids network and external references, and samples within bounds',async t=>{
  const temp=await fixture(t);
  const calls=[];
  const exec=async(command,args,options)=>{
    calls.push(args);
    assert.equal(command,'/usr/bin/sudo');
    assert.deepEqual(options.env,{PATH:'/usr/bin:/bin'});
    assert.ok(options.timeout<=42000 && options.timeout>0);
    for(const flag of ['--unshare-net','--unshare-pid','--clearenv','--no-new-privs','--core=0']) assert.ok(args.includes(flag));
    assert.equal(args.includes(process.cwd()),false);
    for(const flag of ['--bounding-set=-all','--inh-caps=-all','--ambient-caps=-all']) assert.ok(args.includes(flag));
    assert.equal(args[args.indexOf('--chdir')+1],'/');
    assert.ok(args.indexOf('--chdir=/work')>args.indexOf('--no-new-privs'));
    if(args.includes('/usr/bin/ffprobe') || args.includes('/usr/bin/ffmpeg')){
      assert.equal(args[args.indexOf('-protocol_whitelist')+1],'file');
      assert.equal(args[args.indexOf('-f')+1],'mov');
      assert.equal(args[args.indexOf('-enable_drefs')+1],'0');
      assert.equal(args[args.indexOf('-use_absolute_path')+1],'0');
    }
    if(args.includes('/usr/bin/ffprobe')) return {stdout:JSON.stringify({format:{duration:90},
      streams:[{codec_type:'video',width:1080,height:1920},{codec_type:'audio'}]})};
    if(args.includes('/usr/bin/ffmpeg')) assert.equal(args[args.indexOf('-t')+1],'60');
    if(args.includes('/usr/bin/tesseract')) return {stdout:'Wien\nKaffee gratis.'};
    if(args.includes('/whisper-cli')) return {stdout:'  Freier Eintritt.\n'};
    return {stdout:''};
  };
  const result=await analyzeTikTokMedia(header,{temp,exec});
  assert.deepEqual(result,{frames:8,status:'partial',ocr:'Wien Kaffee gratis.',speech:'Freier Eintritt.',
    warnings:['duration-truncated']});
  assert.equal(calls.length,12);
  assert.deepEqual(await fs.readdir(temp),[]);
});

test('reject links, symlinks, non-MP4s and malformed streams without emitting subprocess details',async t=>{
  const temp=await fixture(t);
  const file=path.join(temp,'private.mp4');
  await fs.writeFile(file,header);
  await fs.symlink(file,file+'.alias');
  let calls=0;
  const exec=async()=>{calls++;throw Error('sensitive path with token');};
  for (const input of ['https://example.invalid/a.mp4',file+'.alias',Buffer.from('#EXTM3U')]) {
    const result=await analyzeTikTokMedia(input,{temp,exec});
    assert.equal(result.status,'failed');
  }
  assert.equal(calls,0);
  const result=await analyzeTikTokMedia(file,{temp,exec});
  assert.equal(calls,1);
  assert.deepEqual(result,{status:'failed',frames:0,speech:'',ocr:'',warnings:['analysis-failed']});
  assert.deepEqual((await fs.readdir(temp)).sort(),['private.mp4','private.mp4.alias']);
});

test('an audio failure retains independently extracted frame text without faking a transcript',async t=>{
  const temp=await fixture(t);
  const exec=async(command,args)=>{
    if(args.includes('/usr/bin/ffprobe')) return {stdout:JSON.stringify({format:{duration:2},
      streams:[{codec_type:'video',width:480,height:640},{codec_type:'audio'}]})};
    if(args.includes('/usr/bin/tesseract')) return {stdout:'Freier Eintritt in Wien.'};
    if(args.includes('/whisper-cli')) throw Error('private');
    return {stdout:''};
  };
  const result=await analyzeTikTokMedia(header,{temp,exec});
  assert.deepEqual(result,{frames:2,status:'partial',ocr:'Freier Eintritt in Wien.',speech:'',warnings:['speech-failed']});
});

// Only the native calibration step sets this flag. The clip exists solely
// during this test and never enters the discovery, review or Slack queues.
if(process.env.TIKTOK_MEDIA_CALIBRATION==='1'){
  test('real isolated German OCR and speech recognition on independently generated picture and voice',async t=>{
    const temp=await fixture(t);
    const options={cwd:temp,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},timeout:20000,maxBuffer:64000};
    await execute('/usr/bin/espeak-ng',['-v','de','-s','135','-w','fixture.wav',
      'Herzlich willkommen in Wien. Heute ist der Eintritt frei. Der Eintritt ist kostenlos. Heute ist der Eintritt frei.'],options);
    const font='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
    const overlay='drawtext=fontfile='+font+':text=Wien:fontsize=62:fontcolor=black:x=(w-tw)/2:y=80,'+
      'drawtext=fontfile='+font+':text=Kaffee gratis:fontsize=60:fontcolor=black:x=(w-tw)/2:y=210';
    await execute('/usr/bin/ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=white:size=800x400:rate=8',
      '-i','fixture.wav','-vf',overlay,'-c:v','mpeg4','-c:a','aac','-shortest','-t','14','fixture.mp4'],options);
    // On calibration failures surface only the sandbox's synthetic diagnostic.
    // Do not log errors or any native output for real API media.
    let diagnostic='';
    const exec=async (...args)=>{
      try { return await execute(...args); }
      catch (error) {
        diagnostic ||= String(error.stderr||error.code||'unknown').slice(0,320)
          .replace(/[\r\n]+/g,' ').replace(/::/g,' ');
        throw error;
      }
    };
    const result=await analyzeTikTokMedia(await fs.readFile(path.join(temp,'fixture.mp4')),{exec});
    assert.equal(result.status,'completed',JSON.stringify({result,diagnostic}));
    assert.ok(result.frames>=2);
    assert.match(result.ocr,/Wien/i);
    assert.match(result.ocr,/Kaffee\s+gratis/i);
    assert.match(result.speech,/\b(?:kostenlos|[Ee]intritt\s+frei)\b/i);
    assert.doesNotMatch(result.ocr,/Eintritt/i);
    assert.doesNotMatch(result.speech,/Kaffee/i);
  });
}
