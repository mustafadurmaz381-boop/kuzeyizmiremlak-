import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { publicUrl } from '../src/config.mjs';
import { parseListings,parseNumber } from '../src/parser.mjs';
import { fetchFeed } from '../src/providers.mjs';
import { sync } from '../src/sync.mjs';
import worker from '../src/index.mjs';

const fixture={id:'sample-foca',source:'fixture',hosts:['feed.example.com'],url:'https://feed.example.com/listings',district:'foca',deal:'sale',enabled:true,format:'json',providers:['jina','scrapingant','firecrawl']};
const listing={title:'Foça deneme',url:'https://feed.example.com/ilan/42?utm_source=x',external_id:'42',district:'Foça',city:'İzmir',neighborhood:'Kozbeyli',deal:'sale',currency:'TRY',price:'2.750.000',area_m2:'125,5'};
const body=(over={})=>JSON.stringify({listings:[{...listing,...over}]});
function database(){
  const sql=new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../migrations/0001_base.sql',import.meta.url),'utf8'));
  function statement(q,a=[]){
    const execute=()=>{
      const s=sql.prepare(q);
      const binds={};let i=0;
      if(/\?\d+/.test(q))for(const m of new Set(q.match(/\?\d+/g)))binds[m]=a[Number(m.slice(1))-1];
      const args=Object.keys(binds).length?[binds]:a;
      if(/^\s*SELECT/i.test(q)||/\bRETURNING\b/i.test(q))return {results:s.all(...args),meta:{changes:0}};
      return {results:[],meta:s.run(...args)};
    };
    return {bind:(...v)=>statement(q,v),first:async()=>execute().results[0]??null,run:async()=>execute(),execute};
  }
  return {prepare:statement,batch:async statements=>{
    sql.exec('BEGIN');try{const out=statements.map(s=>s.execute());sql.exec('COMMIT');return out;}
    catch(e){sql.exec('ROLLBACK');throw e;}
  }};
}
const env=()=>({KUZ_DB:database(),COLLECTOR_ENABLED:'true',ENABLED_PROVIDERS:'jina,scrapingant,firecrawl',
  SCRAPINGANT_API_KEY:'local-test',FIRECRAWL_API_KEY:'local-test'});
const read=async(env,sql)=>env.KUZ_DB.prepare(sql).first();

test('Turkish values, supported district, canonical links and no duplicate',( )=>{
  assert.equal(parseNumber('2.750.000 TL'),2750000);
  assert.equal(parseNumber('125,5 m²'),125.5);
  assert.equal(parseNumber('1.00.0'),null);
  const [x,...rest]=parseListings(JSON.stringify({listings:[listing,listing,{...listing,district:'Çeşme'}]}),fixture);
  assert.equal(x.url,'https://feed.example.com/ilan/42');
  assert.equal(x.area_m2,125.5);
  assert.equal(rest.length,0);
  assert.equal(parseListings(body({city:'Ankara'}),fixture).length,0);
  assert.equal(parseListings(body({currency:'EUR'}),fixture).length,0);
  assert.equal(parseListings(body({url:'https://other.example.com/ilan/42'}),fixture).length,0);
  assert.equal(publicUrl('https://127.0.0.1/a',['127.0.0.1']),null);
});
test('JSON-LD listing with valid geographic and currency evidence',()=>{
  const x={'@type':'Offer',priceCurrency:'TRY',price:990000,url:'/ilan/2',
    itemOffered:{name:'Foça örnek',address:{addressLocality:'Foça',addressRegion:'İzmir'},floorSize:{value:80,unitCode:'MTK'}}};
  const [r]=parseListings('<script type="application/ld+json">'+JSON.stringify(x)+'</script>',{...fixture,format:'jsonld'});
  assert.equal(r.price_try,990000);assert.equal(r.area_m2,80);
});
test('source denial or challenge must stop, no adapter evasion',async()=>{
  const e=env();
  await assert.rejects(()=>fetchFeed(e,'scrapingant',fixture,async()=>new Response('x',{headers:{'ant-page-status-code':'403'}})),{stop:true,code:'source_access_or_limit'});
  await assert.rejects(()=>fetchFeed(e,'jina',fixture,async()=>new Response('<title>Access Denied</title>')),{stop:true,code:'source_access_or_limit'});
  const used=[];
  const r=await sync(e,{sources:[fixture],reader:async(_,name)=>{used.push(name);throw Object.assign(new Error(),{code:'source_access_or_limit',stop:true});}});
  assert.equal(r.status,'source_access_or_limit');assert.deepEqual(used,['jina']);
});
test('provider envelope and raw HTML request, credentials not on body',async()=>{
  const html='<html><head></head></html>';
  const result=await fetchFeed(env(),'firecrawl',fixture,async(url,opt)=>{
    assert.match(url,/\/v2\/scrape$/);assert.equal(opt.headers.get('Authorization'),'Bearer local-test');
    assert.deepEqual(JSON.parse(opt.body).formats,['rawHtml']);
    return Response.json({success:true,data:{rawHtml:html,metadata:{statusCode:200,sourceURL:fixture.url}}});
  });
  assert.equal(result,html);
});
test('upsert changes price only when changed, empty response never deletes',async()=>{
  const e=env(), n=()=>Date.UTC(2026,11,16);
  let price='2.750.000';const reader=async()=>body({price});
  assert.equal((await sync(e,{sources:[fixture],reader,now:n})).changed,1);
  assert.equal((await sync(e,{sources:[fixture],reader,now:n})).changed,0);
  price='2.900.000';
  assert.equal((await sync(e,{sources:[fixture],reader,now:n})).changed,1);
  const before=await read(e,'SELECT last_success,pause FROM (SELECT last_success,0 AS pause FROM sync_state)');
  assert.equal((await sync(e,{sources:[fixture],reader:async()=>'[]',now:()=>n()+3600000})).status,'empty_or_unrecognized');
  assert.equal((await read(e,'SELECT count(*) AS n,max(price_try) AS price FROM listings')).price,2900000);
  assert.equal((await read(e,'SELECT last_success FROM sync_state')).last_success,before.last_success);
  assert.equal((await read(e,'SELECT count(*) AS n FROM listings')).n,1);
});
test('fallback at most twice and circuit-breaker plus lease prevent repeated work',async()=>{
  const e=env(), used=[];
  const first=await sync(e,{sources:[fixture],reader:async(_,name)=>{
    used.push(name);
    if(name==='jina')throw Object.assign(new Error(),{code:'provider_limit',pause:3600000});
    return '[]';
  }});
  assert.deepEqual(used,['jina','scrapingant']);assert.equal(first.attempts,2);
  const next=[];
  await sync(e,{sources:[fixture],reader:async(_,name)=>{next.push(name);return '[]';}});
  assert.deepEqual(next,['scrapingant','firecrawl']);
  await e.KUZ_DB.prepare("UPDATE sync_state SET lease='active', lease_until=?").bind(Date.now()+60000).run();
  assert.equal((await sync(e,{sources:[fixture],reader:async()=>assert.fail('lease broken')})).status,'busy');
});
test('quote cap, rollover, and fail-closed no sources',async()=>{
  const e=env(), day=Date.UTC(2026,11,16), f={...fixture,providers:['jina']};
  await e.KUZ_DB.prepare('INSERT INTO provider_state VALUES(?,?,?,?)').bind('jina','2026-12-16',24,0).run();
  assert.equal((await sync(e,{sources:[f],reader:async()=>assert.fail(),now:()=>day})).attempts,0);
  assert.equal((await sync(e,{sources:[f],reader:async()=>body(),now:()=>day+86400000})).attempts,1);
  assert.equal((await sync(e)).status,'no_sources');
  assert.equal((await sync({...e,COLLECTOR_ENABLED:'false'},{sources:[f]})).status,'disabled');
});
test('read API pagination, filters, and no mutation endpoint',async()=>{
  const e=env();const deferred=[];const c={waitUntil:v=>deferred.push(v)};
  for(let i=0;i<30;i++)await e.KUZ_DB.prepare(
    "INSERT INTO listings(source,external_id,url,district,deal,title,price_try,created_at,updated_at) VALUES('s',?,?,'foca','sale','a',1,'t','t')").bind(String(i),'https://feed.example.com/a/'+i).run();
  const get=async(q,init)=>worker.fetch(new Request('https://localhost'+q,init),e,c);
  const first=await (await get('/api/listings?district=foca&deal=sale')).json();
  assert.equal(first.listings.length,24);assert.equal(first.next_cursor,'7');
  const second=await (await get('/api/listings?district=foca&deal=sale&cursor='+first.next_cursor)).json();
  assert.equal(second.listings.length,6);assert.equal(second.next_cursor,null);
  assert.equal((await get('/api/listings?district=invalid')).status,400);
  assert.equal((await get('/api/listings',{method:'POST'})).status,405);
  assert.equal((await get('/trigger',{method:'POST'})).status,404);
  assert.equal((await get('/api/health')).status,200);
});
test('D1 outage returns marked cached snapshot, never a silent empty success',async()=>{
  const e=env(); e.KUZ_DB={batch:async()=>{throw Error('offline');},prepare:()=>({})};
  const ctx={waitUntil(){}}, req=new Request('https://localhost/api/listings');
  assert.equal((await worker.fetch(req,e,ctx)).status,503);
  e.KUZ_CACHE={get:async()=>({ts:Date.now()-9e5,listings:[{title:'Son mevcut'}],next_cursor:null,collected_at:'2026-12-16T00:00:00Z',oldest_success:'2026-12-16T00:00:00Z',incomplete:false})};
  const cached=await (await worker.fetch(req,e,ctx)).json();
  assert.equal(cached.source,'cache_fallback');assert.equal(cached.stale,true);assert.equal(cached.listings.length,1);
});

test('Pages forwards only public GET paths to the private Worker service',async()=>{
  const {onRequest}=await import('../functions/api/[[path]].js');
  const backend=env();const received=[];
  const proxy={KUZ_WORKER:{fetch:request=>{received.push(new URL(request.url).pathname);return worker.fetch(request,backend,{waitUntil(){}});}}};
  const response=await onRequest({request:new Request('https://example.com/api/listings?district=foca'),env:proxy});
  assert.equal(response.status,200);assert.deepEqual((await response.json()).listings,[]);
  assert.equal((await onRequest({request:new Request('https://example.com/trigger',{method:'POST'}),env:proxy})).status,404);
  assert.equal((await onRequest({request:new Request('https://example.com/api/listings',{method:'POST'}),env:proxy})).status,405);
  assert.deepEqual(received,['/api/listings']);
});
