import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fetchTikTokMedia, isTikTokMediaUrl } from '../scraper/tiktok-official-media-fetch.js';

const marker = 'private-fixture-marker';
const host = 'v16-eu.tiktokcdn.com';
const url = 'https://'+host+'/fixtures/123?ticket='+marker;
const now = new Date('2026-12-14T20:45:00.000Z');
function box(type, body) {
  const b = Buffer.alloc(8+body.length);
  b.writeUInt32BE(b.length);
  b.write(type,4);
  b.write(body,8);
  return b;
}
const bytes = Buffer.concat([box('ftyp','isom0000mp42'),box('moov','00000000'),box('mdat','fixture')]);
const ip = {address:'93.184.216.34',family:4};
function fixture({status=200,headers={},chunks=[bytes],complete=true,distinct={},stream}={}) {
  const calls = [], lookups = [];
  let destroyed = 0;
  const lookupImpl = async (...args) => { lookups.push(args);return [ip]; };
  const requestImpl = (options,callback) => {
    calls.push(options);
    const req = new EventEmitter();
    req.end = () => callback(Object.assign(stream || Readable.from(chunks), {
      headers:{'content-type':'video/mp4',...headers},headersDistinct:distinct,statusCode:status,complete,
    }));
    req.destroy = ()=>destroyed++;
    return req;
  };
  return {calls,lookups,closed:()=>destroyed,run:(override={},value=url)=>fetchTikTokMedia(value,{
    lookupImpl,requestImpl,clock:()=>now,...override,
  })};
}

test('official TikTok media accepts only direct HTTPS CDN links',async()=>{
  for (const suffix of ['tiktokcdn.com','tiktokcdn-eu.com','tiktokcdn-us.com','tiktokcdn.eu',
      'tiktokv.com','byteoversea.com','ibytedtos.com']) {
    assert.equal(isTikTokMediaUrl('https://v1.example.'+suffix+'/video.mp4?t=1'),true);
  }
  const f=fixture();
  for(const bad of [null,1,'',url.replace('https','http'),url+'#private',url+'\n',url+' '.repeat(6),url+'a'.repeat(8193),
    ...['', 'foo', 'www.tiktok.com','tiktokcdn.com','exampletiktokcdn.com','v.tiktokcdn.com.invalid',
      'example.org@'+host,host+'@example.org',host+':443',host+':8443',host+'.','v..tiktokcdn.com',
      'https:%2f%2f'+host,'a\\'+host,'a%2e'+host,'v-tiktokcdn.com','-x.tiktokcdn.com','127.0.0.1',
      '[::1]','[::ffff:127.0.0.1]'].map(h=>'https://'+h+'/v.mp4')]) {
    assert.equal(isTikTokMediaUrl(bad),false);
    assert.deepEqual(await f.run({},bad),{status:'invalid-url'});
  }
  assert.equal(f.calls.length,0);assert.equal(f.lookups.length,0);
});

test('pin public IPv4 while TLS and Host still match the approved origin, no credentials',async()=>{
  const f=fixture({headers:{'content-type':'application/octet-stream; charset=binary',
    'content-length':String(bytes.length)},chunks:[bytes.subarray(0,5),bytes.subarray(5)]});
  assert.deepEqual(await f.run(),{status:'ok',bytes});
  assert.deepEqual(f.lookups,[[host,{family:4,all:true}]]);
  assert.equal(f.closed(),1);assert.equal(f.calls.length,1);
  const [r]=f.calls;
  assert.equal(r.method,'GET');assert.equal(r.hostname,ip.address);
  assert.equal(r.headers.Host,host);assert.equal(r.servername,host);
  assert.equal(r.port,443);assert.equal(r.agent,false);assert.equal(r.rejectUnauthorized,true);
  assert.equal(r.path,'/fixtures/123?ticket='+marker);
  assert.equal(r.auth,undefined);
  assert.deepEqual(Object.keys(r.headers).sort(),['Accept','Accept-Encoding','Host','User-Agent']);
});

test('mixed DNS, non-public special networks, IPv6 and invalid address formats fail before any GET',async()=>{
  const f=fixture();
  for(const address of ['127.1.2.3','127.0.0.1','0.0.0.0','10.1.2.3','192.0.2.3','100.64.5.6','172.31.0.1',
    '192.168.10.1','169.254.169.254','198.19.1.2','203.0.113.1','224.0.0.1','255.255.255.255',
    '168.63.129.16','bad','::1','::ffff:169.254.169.254','127.1','0x7f000001','127.0.0.1:8080']) {
    assert.deepEqual(await f.run({lookupImpl:async()=>[ip,{address,family:4}]}),{status:'unsafe-address'});
  }
  assert.deepEqual(await f.run({lookupImpl:async()=>[]}),{status:'unsafe-address'});
  assert.equal(f.calls.length,0);
});

test('never follow redirects, never echo links, honor access and provider deadlines on receipt',async()=>{
  for (const [status,headers,expected,hold,distinct] of [
    [301,{location:url},'redirect'],
    [307,{location:'https://example.invalid/'+marker},'redirect'],
    [302,{location:'/login?ticket='+marker},'access-denied',1],
    [401,{},'access-denied',1],[403,{},'access-denied',1],[451,{},'access-denied',1],
    [200,{'cf-mitigated':'challenge'},'access-denied',1],
    [429,{},'rate-limited',1],[429,{'retry-after':'172800'},'rate-limited',2],
    [200,{'retry-after':'5'},'rate-limited',1],[503,{'retry-after':'0'},'rate-limited',1],
    [403,{'retry-after':'Thu, 17 Dec 2026 20:45:00 GMT'},'access-denied',3],
    [503,{'retry-after':'5'},'rate-limited','review',{'retry-after':['5','100']}],
    [500,{},'http-error'],[404,{},'http-error'],[206,{},'http-error'],
    ...['',marker,'-1','1.25','9999999999999999999','Wed, 31 Feb 2026 10:00:00 GMT'].map(v=>
      [503,{'retry-after':v},'rate-limited','review']),
  ]) {
    const f=fixture({status,headers,distinct});
    const result=await f.run();
    const holdUntil=typeof hold==='number' ? new Date(+now+hold*86400000).toISOString() : hold;
    assert.deepEqual(result,{status:expected,httpStatus:status,...(holdUntil && {holdUntil})});
    assert.equal(f.calls.length,1);assert.equal(f.closed(),1);
    assert(!JSON.stringify(result).includes(marker));
  }
});

test('only complete bounded MP4 bodies, no HTML, other formats, ranges or compressed bodies',async()=>{
  const huge=Buffer.from(bytes);huge.writeUInt32BE(0x7fffffff);
  for(const params of [{headers:{'content-type':'text/html'}},{headers:{'content-encoding':'gzip'}},
    {headers:{'content-length':'invalid'}},{headers:{'content-length':'2'}},{headers:{'content-range':'bytes 0-5/10'}},
    {complete:false},{chunks:[Buffer.from('<html>'+marker+'</html>')]},{chunks:[]},{chunks:[huge]},
    {chunks:[box('ftyp','isom0000mp41')]},{chunks:[bytes.subarray(0,-1)]},
    {chunks:[Buffer.from(bytes.toString('latin1').replace('isom','avif'),'latin1')]}]) {
    assert.deepEqual(await fixture(params).run(),{status:'invalid-media'});
  }
  assert.deepEqual(await fixture({headers:{'content-length':'25165825'}}).run(),{status:'too-large'});
  assert.deepEqual(await fixture({chunks:[bytes,bytes]}).run({maxBytes:bytes.length}),{status:'too-large'});
  for(const params of [{maxBytes:0},{maxBytes:Infinity},{timeoutMs:0},{timeoutMs:20001}]) {
    const f=fixture();assert.deepEqual(await f.run(params),{status:'invalid-limit'});assert.equal(f.lookups.length,0);
  }
});

test('transport errors and late DNS or body timeout cannot expose URLs or issue a second request',async()=>{
  const f=fixture();
  const fail=()=>{throw Error(url);};
  for (const options of [{lookupImpl:fail},{requestImpl:fail},{requestImpl:()=>{
    const r=new EventEmitter();
    r.end=()=>r.emit('error',Error(url));r.destroy=()=>{};
    return r;
  }}]) assert.deepEqual(await f.run(options),{status:'transport-error'});
  const broken=Readable.from((async function*(){yield bytes;fail();})());
  assert.deepEqual(await fixture({stream:broken}).run(),{status:'transport-error'});
  let release;
  const slow=new Promise(resolve=>{release=resolve;});
  assert.deepEqual(await f.run({timeoutMs:5,lookupImpl:()=>slow}),{status:'timeout'});
  release([ip]);await new Promise(r=>setImmediate(r));assert.equal(f.calls.length,0);
  const hung=fixture({stream:new Readable({read(){}})});
  assert.deepEqual(await hung.run({timeoutMs:5}),{status:'timeout'});
  assert.equal(hung.closed(),1);
});
