// Local-only segment cursor. No URLs, credentials or binaries in the cursor.
// Reuse is bound to the exact, completely downloaded original, never a CDN path.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const movOptions = ['-max_alloc','67108864','-protocol_whitelist','file','-threads','1',
  '-f','mov','-enable_drefs','0','-use_absolute_path','0'];

async function transcribe(bytes,options) {
  const {analyzeTikTokMedia}=await import('../scripts/tiktok-official-media.mjs');
  return analyzeTikTokMedia(bytes,options);
}

export async function inspectVideo({file,tempDir,index,sha,config,deadline=Infinity,now,exec,positionPlan,ocr,
  prior,onProgress,recognize=transcribe,hasOffer,clock=Date.now}) {
  if (!/^[a-f0-9]{64}$/.test(sha)) throw Error('missing-video-digest');
  const budget=()=>Math.min(90000,deadline-clock());
  const limits={timeout:config.ocrTimeoutMs,maxBuffer:1024*1024};
  const {stdout}=await exec('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height',
    '-of','json',...movOptions,'-i',file],limits);
  const {format,streams}=JSON.parse(stdout);
  const duration=Number(format?.duration);
  const video=streams?.filter(t=>t.codec_type==='video');
  const audio=streams?.filter(t=>t.codec_type==='audio');
  const {width,height}=video?.[0] || {};
  if (!Number.isFinite(duration) || duration<.25 || duration>3600 || video?.length!==1
    || streams.length>16 || audio.length>1 || !(width>0 && height>0) || width>4096 || height>4096
    || width*height>8847360) throw Error('invalid-video-stream');

  const size=Math.max(1,Math.min(4,Math.floor(config.mediaMaxVideoFrames || 1)));
  const count=Math.max(Math.min(size,Math.ceil(duration)),Math.ceil(duration/4));
  const audioTrack=audio.length===1;
  const reusable=prior?.v===1 && prior.sha===sha && prior.duration===duration && prior.audioTrack===audioTrack
    && Date.parse(prior.at)>=+now-86400000 && Date.parse(prior.at)<=+now
    && prior.positions?.length===count && prior.positions.every(n=>Number.isFinite(n) && n>=0 && n<duration)
    && Array.isArray(prior.frames) && prior.frames.length<=count
    && prior.frames.every((f,i)=>f.at===prior.positions[i] && typeof f.text==='string' && /^[a-f0-9]{64}$/.test(f.sha))
    && Array.isArray(prior.voice) && prior.voice.length<=(audioTrack?Math.ceil(duration/60):0)
    && prior.voice.every((f,i)=>f.start===60*i && f.seconds===Math.min(60,duration-f.start) && typeof f.text==='string');
  const positions=reusable ? prior.positions : duration<1 ? [duration/2] : await positionPlan(duration,count,file,config,exec);
  const state={v:1,sha,duration,audioTrack,positions,truncatedText:!!(reusable && prior.truncatedText),at:reusable?prior.at:now.toISOString(),
    frames:reusable ? [...prior.frames] : [],voice:reusable ? [...prior.voice] : []};
  const shots=[],warnings=[];
  const frame=async (at,slot)=>{
    const dest=path.join(tempDir,'sample-'+index+'-'+slot+'.jpg');
    await exec('ffmpeg',['-y','-hide_banner','-nostdin','-loglevel','error','-filter_threads','1',...movOptions,
      '-ss',at.toFixed(3),'-i',file,'-an','-sn','-dn','-map','0:v:0','-frames:v','1',
      '-vf',"scale='min(1600,iw)':-1:flags=lanczos",'-q:v','4',dest],limits);
    const bytes=await fs.readFile(dest);
    if (!bytes.length) throw Error('empty-video-frame');
    return {dest,sha:createHash('sha256').update(bytes).digest('hex')};
  };
  let newFrames=0,newWindows=0;
  while (state.frames.length<count && budget()>0) {
    const packet=positions.slice(state.frames.length,state.frames.length+size);
    const results=await Promise.allSettled(packet.map(async(at,n)=>{
      const {dest,sha}=await frame(at,n);
      try {
        const text=await ocr(dest);
        if (typeof text!=='string') throw Error('frame-ocr-failed');
        return {at,sha,text};
      } finally {
        await fs.rm(dest,{force:true});
        await fs.rm(dest+'.ocr.png',{force:true});
      }
    }));
    // Advance only through a contiguous prefix. Never skip an errored frame.
    for (const result of results) {
      if (result.status!=='fulfilled') {warnings.push('video-frame-failed'); break;}
      state.frames.push(result.value);newFrames++;
    }
    onProgress?.(state);
    if (warnings.length) break;
  }
  if (state.frames.length===count && audioTrack && state.voice.length*60<duration && budget()>0) {
    if (!config.mediaAudioReady) warnings.push('audio-unavailable');
    else {
      const bytes=await fs.readFile(file);
      while (state.voice.length*60<duration && budget()>0) {
        const start=state.voice.length*60;
        const seconds=Math.min(60,duration-start);
        let result;
        try { result=await recognize(bytes,{audioWindowStart:start,remainingMs:budget()}); }
        catch { /* A missing window stays open. Do not retain local tool diagnostics. */ }
        if (result?.status!=='completed' || result.duration!==duration || result.start!==start
            || result.seconds!==seconds || typeof result.speech!=='string' || result.warnings?.length) {
          warnings.push('audio-window-failed'); break;
        }
        state.voice.push({start,seconds,text:result.speech});
        newWindows++;
        onProgress?.(state);
      }
    }
  }
  state.complete=state.frames.length===count && (!audioTrack || state.voice.length*60>=duration);
  // Present the strongest timestamps to the existing single model call.
  // Speech can suggest a frame but it is never an original date or address.
  if (state.complete && config.mediaVisionEnabled) {
    const rank=f=>4*Number(hasOffer(f.text))+2*Number(hasOffer(state.voice[Math.floor(f.at/60)]?.text||''))
      +Number(f===state.frames[0] || f===state.frames.at(-1));
    const picks=state.frames.slice().sort((a,b)=>rank(b)-rank(a)).slice(0,Math.min(size,config.mediaVisionMaxImagesPerPost));
    for (const pick of picks) {
      if (budget()<=0) break;
      try {
        const shot=await frame(pick.at,shots.length);
        if (shot.sha!==pick.sha) throw Error('frame-content-changed');
        shots.push(shot.dest);
      } catch {warnings.push('video-vision-frame-failed'); break;}
    }
  }
  return {state,shots,warnings,newFrames,newWindows};
}

// Inspect every local segment before applying the existing downstream text
// bounds. Never concatenate a transcript into the visible source evidence.
const strong=/(?:gratis|kostenlos|kostenfrei|geschenk|rabatt|1\s*\+\s*1|(?:2|zwei)\s*(?:für|for|statt)\s*(?:1|ein)|\bfree\b|bogo|complimentary|aufs haus|on us|offert|sconto|omaggio|bedava|ücretsiz|indirim|ikram|hediye|besplat|popust|poklon|grátis|مجانا|مجاني|خصم|скидк|бесплат|безкоштов|免费|半价|買一|买一|\d\s*%|€\s*\d|\d\s*(?:€|eur\b))/iu;
const hint=/(?:neueröff|eröff|opening|reopening|jubiläum|preis|aktion|angebot|gutschein|coupon|bonus|special|promo|offer|save|discount|deal|verkost|verkauf|zugabe|[0-9][,.][0-9]{2})/iu;
const condition=/(?:\b(?:nur|bis|gültig|am|ab|heute|morgen|solange|eingelöst|einlösbar|filiale|abholung|mindestbestellwert|ausgenommen|only|until|valid|excluding|except|while|limited|pro person|wien|vienna|[1-9]\.\d+)\b|\d[./-]\d|straße|gasse|platz)/iu;
export function segmentScore(text) {
  return (strong.test(text)?8:hint.test(text)?4:0)+Number(condition.test(text))*2;
}
export function selectEvidenceWindows(records,max) {
  const unique=new Set(),sections=[];
  for (const {text:raw,...source} of records) {
    const text=String(raw || '').replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim();
    if (!text || unique.has(text)) continue;
    unique.add(text);
    let at=0;
    while (at<text.length) {
      let end=Math.min(text.length,at+Math.min(420,max));
      if (end<text.length) {
        const space=text.lastIndexOf(' ',end);
        if (space>at+200) end=space;
        if (text.charCodeAt(end-1)>=0xd800 && text.charCodeAt(end-1)<=0xdbff) end--;
      }
      if (end<=at) break;
      const body=text.slice(at,end);
      sections.push({body,score:segmentScore(body),index:sections.length,source:{...source,from:at,to:end}});
      at=end+Number(text[end]===' ');
    }
  }
  // Score even the final window and its neighbouring conditions before
  // selecting an excerpt. Keep compact texts verbatim and in source order.
  const length=[...unique].reduce((n,t)=>n+t.length+3,-3);
  const intact=()=>({text:[...unique].join(' | '),truncated:false,
    positions:sections.filter(s=>s.score).map(s=>s.source)});
  if (length<=Math.min(1600,max)) return intact();
  const ranked=sections.map((s,i)=>({...s,weight:s.score+
    Number(s.score>0 && (sections[i-1]?.score>=8 || sections[i+1]?.score>=8))}));
  ranked.sort((a,b)=>b.weight-a.weight || (a.weight ? b.index-a.index : a.index-b.index));
  const parts=[],positions=[];
  let used=0;
  for (const {body,source} of ranked) {
    if (used+body.length>max) continue;
    parts.push(body);
    positions.push(source);
    used+=body.length+3;
  }
  // Separators between chunks of a single original can cost more than
  // the spaces they replace. Never drop a chunk when the source fits.
  if (parts.length<sections.length && length<=max) return intact();
  return {text:parts.join(' | '),truncated:parts.length<sections.length,positions};
}
