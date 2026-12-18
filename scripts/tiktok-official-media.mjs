// Public MP4 bytes only. No shell, playlist input, HTTP-capable model client,
// runner environment, checkout, or other videos inside the decoding sandbox.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execute = promisify(execFile);
const max = 32 * 1024 * 1024;
const input = ['-v','error','-max_alloc','67108864','-protocol_whitelist','file',
  '-threads','1','-f','mov','-enable_drefs','0','-use_absolute_path','0','-i','source.mp4'];
const ffmpeg = ['-nostdin','-filter_threads','1',...input];
const safeText = raw => raw.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim();
const failed = reason => ({status:'failed',frames:0,ocr:'',speech:'',warnings:[reason]});

async function mediaBytes(source, temp) {
  if (Buffer.isBuffer(source)) return source;
  if (typeof source !== 'string' || !path.isAbsolute(source) ||
      !(await fs.realpath(source)).startsWith(temp + path.sep)) return null;
  const file = await fs.open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink!==1 || stat.size > max) return null;
    return await file.readFile();
  } finally { await file.close(); }
}

function sandbox(dir,temp,program,args,timeout) {
  // The runner starts the container directly with a numeric unprivileged
  // UID. There is no root-to-user transition inside the media sandbox.
  const cmd=['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--user='+process.getuid()+':'+process.getgid(),
    '--memory=2g','--pids-limit=64','--cpus=2','--log-driver=none',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
    '--env=LANG=C.UTF-8','--env=OMP_THREAD_LIMIT=1','--env=OPENBLAS_NUM_THREADS=1',
    '--mount=type=bind,src=/usr,dst=/usr,readonly',
    '--mount=type=bind,src=/etc/ld.so.cache,dst=/etc/ld.so.cache,readonly',
    '--mount=type=bind,src='+dir+',dst=/work','--workdir=/work'];
  if (program==='whisper-cli') {
    for (const name of ['whisper-cli','ggml-base.bin'])
      cmd.push('--mount=type=bind,src='+path.join(temp,'tiktok-local-tools',name)+',dst=/'+name+',readonly');
  }
  cmd.push('freefinder-media:local','/usr/bin/prlimit','--as=3221225472','--fsize=8388608',
    '--core=0','--cpu='+Math.ceil(timeout/1000*2),'--',
    '/usr/bin/timeout','--kill-after=1s',String(Math.max(1,Math.floor(timeout/1000)))+'s',
    program==='whisper-cli' ? '/whisper-cli' : '/usr/bin/'+program,...args);
  return cmd;
}

// Verify the process identity and all capability sets before using any media.
export async function assertMediaIsolation(temp=process.env.RUNNER_TEMP) {
  const dir=await fs.mkdtemp(path.join(temp,'private-probe-'));
  try {
    const uid=process.getuid();
    if (!uid) throw Error('unprivileged-user-required');
    const {stdout}=await execute('/usr/bin/docker',sandbox(dir,temp,'cat',['/proc/self/status'],3000),
      {cwd:dir,env:{PATH:'/usr/bin:/bin'},maxBuffer:65536,timeout:10000});
    const ids=stdout.match(/^Uid:\s+([\d \t]+)$/m)?.[1]?.trim().split(/\s+/);
    const caps=[...stdout.matchAll(/^Cap(?:Inh|Prm|Eff|Bnd|Amb):\s+(\w+)$/gm)];
    if (ids?.length!==4 || !ids.every(n=>+n===uid) || !/^NoNewPrivs:\s+1$/m.test(stdout) ||
        caps.length!==5 || !caps.every(m=>/^0+$/.test(m[1]))) throw Error('media-isolation-unverified');
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}

export async function analyzeTikTokMedia(source,{exec=execute,temp=process.env.RUNNER_TEMP,
  audioWindowStart, remainingMs}={}) {
  let dir;
  const audioOnly=audioWindowStart!==undefined;
  if (audioOnly && (!Number.isSafeInteger(audioWindowStart) || audioWindowStart<0 || audioWindowStart%60
    || !Number.isFinite(remainingMs) || remainingMs<1)) return failed('invalid-audio-window');
  const deadline=performance.now()+(audioOnly ? Math.min(90000,remainingMs) : 90000);
  try {
    if (!temp || !path.isAbsolute(temp) || !process.getuid?.()) return failed('runner-unavailable');
    temp=await fs.realpath(temp);
    const bytes=await mediaBytes(source,temp);
    if (!bytes || bytes.length<32 || bytes.length>max || bytes.toString('latin1',4,8)!=='ftyp')
      return failed('invalid-media');
    dir=await fs.mkdtemp(path.join(temp,'clip-'));
    await fs.writeFile(path.join(dir,'source.mp4'),bytes,{mode:0o600,flag:'wx'});
    const run=async (program,args,limit)=>{
      const timeout=Math.floor(Math.min(limit,deadline-performance.now()));
      if(timeout<=0) throw Error('deadline');
      const result=await exec('/usr/bin/docker',sandbox(dir,temp,program,args,timeout),
        {cwd:dir,env:{PATH:'/usr/bin:/bin'},maxBuffer:65536,timeout,killSignal:'SIGKILL',encoding:'utf8'});
      return result.stdout;
    };
    const meta=JSON.parse(await run('ffprobe',['-show_entries','format=duration:stream=codec_type,width,height',
      '-of','json',...input],5000));
    const tracks=meta.streams;
    const duration=Number(meta.format?.duration);
    const video=tracks.find(t=>t.codec_type==='video');
    if (!video || !(video.width>0 && video.height>0) || video.width>4096 || video.height>4096 ||
        video.width*video.height>8847360 || tracks.length>16 ||
        !Number.isFinite(duration) || duration<0.25 || duration>3600) return failed('invalid-stream');
    if (audioOnly && (audioWindowStart>=duration || tracks.filter(t=>t.codec_type==='audio').length!==1))
      return failed('invalid-audio-window');
    const seconds=Math.min(60,duration-(audioOnly ? audioWindowStart : 0));
    const count=Math.max(1,Math.min(8,Math.ceil(seconds)));
    const warnings=new Set(),texts=new Set();
    let frames=0,speech='',audioRead=false;
    if (!audioOnly) try {
      const filter='fps='+(count/seconds).toFixed(6)+',scale=960:1280:force_original_aspect_ratio=decrease,format=gray';
      await run('ffmpeg',[...ffmpeg,'-map','0:v:0','-t',String(seconds),'-vf',filter,
        '-frames:v',String(count),'-threads','1','-f','image2','frame-%02d.png'],16000);
      for (let n=1;n<=count;n++) {
        const name='frame-'+String(n).padStart(2,'0')+'.png';
        try {
          const raw=await run('tesseract',[name,'stdout','-l','deu+eng','--psm','11'],4000);
          frames++;
          // Deduplicate repeated subtitles while preserving within-frame phrases.
          const text=safeText(raw);
          if(text) texts.add(text);
        } catch { warnings.add('ocr-failed'); }
      }
    } catch { warnings.add('video-decode-failed'); }
    if (tracks.some(t=>t.codec_type==='audio')) {
      try {
        const args=audioOnly ? [...ffmpeg.slice(0,-2),'-ss',String(audioWindowStart),...ffmpeg.slice(-2)] : ffmpeg;
        await run('ffmpeg',[...args,'-map','0:a:0','-t',String(seconds),'-vn','-sn','-dn',
          '-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav','voice.wav'],9000);
        const raw=await run('whisper-cli',['-m','/ggml-base.bin','-l','de','-t','2','-ng',
          '-np','-nt','-nf','-bs','1','-bo','1','-f','voice.wav'],42000);
        speech=safeText(raw);
        audioRead=true;
      } catch { warnings.add('speech-failed'); }
    }
    const ocr=[...texts].join('\n');
    if(!frames && !audioRead) return failed('analysis-unavailable');
    if(!audioOnly && duration>60) warnings.add('duration-truncated');
    // Avoid losing a trailing negation or date while passing a partial statement onward.
    const retain=text=>{
      if(text.length<=1800 && text.isWellFormed()) return text;
      warnings.add('text-overflow');
      return '';
    };
    const result={ocr:retain(ocr),speech:retain(speech),frames,
      ...(audioOnly && {start:audioWindowStart,seconds,duration})};
    return {...result,status:warnings.size?'partial':'completed',warnings:[...warnings]};
  } catch { return failed('analysis-failed'); }
  finally { if(dir) await fs.rm(dir,{recursive:true,force:true}); }
}
