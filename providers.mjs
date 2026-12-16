import { publicUrl } from './config.mjs';

class ProviderError extends Error {
  constructor(code,{ stop=false, pause=0 }={}){super(code);this.code=code;this.stop=stop;this.pause=pause;}
}
const KEY_NAMES={jina:'JINA_API_KEY',scrapingant:'SCRAPINGANT_API_KEY',firecrawl:'FIRECRAWL_API_KEY',zenrows:'ZENROWS_API_KEY'};
const enabled = (env,name)=>(env.ENABLED_PROVIDERS??'').split(',').map(x=>x.trim()).includes(name);
export function configured(env,name){
  return Object.hasOwn(KEY_NAMES,name)&&enabled(env,name)&&(name==='jina'||Boolean(env[KEY_NAMES[name]]?.trim()));
}
const statuses = new Set(['401','403','407','429','451']);
function assertTarget(status) {
  const s=Number(status);
  if(statuses.has(String(s)))throw new ProviderError('source_access_or_limit',{stop:true});
  if(s>=400&&s<=599)throw new ProviderError('source_http_error',{stop:true});
}
function assertTransport(res){
  if(res.ok)return;
  if ([401,402,403].includes(res.status)) throw new ProviderError('provider_auth_or_policy',{stop: res.status===403, pause:21600000});
  if ([409,429].includes(res.status)){
    const v=res.headers.get('retry-after');
    const delay=Number(v)*1000 || Date.parse(v)-Date.now() || 1800000;
    throw new ProviderError('provider_limit',{stop:res.status===429,pause:Math.max(1800000,Math.min(86400000,delay))});
  }
  if(res.status>=300&&res.status<400)throw new ProviderError('provider_redirect',{stop:true});
  throw new ProviderError('provider_http_error',{stop:res.status>=400&&res.status<500});
}
async function bounded(res,limit=550000){
  if(Number(res.headers.get('content-length'))>limit)throw new ProviderError('response_too_large');
  if(!res.body)return '';
  const read=res.body.getReader(), decoder=new TextDecoder();
  let size=0, out='';
  try{
    while(true){
      const {done,value}=await read.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await read.cancel();throw new ProviderError('response_too_large');}
      out+=decoder.decode(value,{stream:true});
    }
    return out+decoder.decode();
  }finally{read.releaseLock();}
}
function assertNotChallenge(body) {
  // Do not rotate adapters to defeat an access control or an explicit rate limit.
  if(/<title>\s*(?:access denied|attention required|just a moment|request blocked|too many requests)|cf-chl-(?:out|widget)|verify (?:that )?you are (?:a )?human|captcha-delivery\.com|target url returned (?:401|403|429)|["'](?:AccessDenied|TooManyRequests)["']/i.test(body.slice(0,65000)))
    throw new ProviderError('source_access_or_limit',{stop:true});
}
export async function fetchFeed(env,name,feed,fetcher=fetch){
  if(!configured(env,name)||!publicUrl(feed.url,feed.hosts))throw new ProviderError('provider_disabled');
  const key=env[KEY_NAMES[name]]?.trim();
  const headers=new Headers();
  const opt={headers,redirect:'error',signal:AbortSignal.timeout(12000)};
  let url;
  switch(name){
    case 'jina':
      url='https://r.jina.ai/'+feed.url;
      headers.set('X-Respond-With','html');
      if(key)headers.set('Authorization','Bearer '+key);
      break;
    case 'scrapingant': {
      const p=new URLSearchParams({url:feed.url,'x-api-key':key,browser:'false'});
      url='https://api.scrapingant.com/v2/general?'+p;
      break;
    }
    case 'zenrows': {
      const p=new URLSearchParams({url:feed.url,apikey:key,js_render:'false',premium_proxy:'false'});
      url='https://api.zenrows.com/v1/?'+p;
      break;
    }
    case 'firecrawl':
      url='https://api.firecrawl.dev/v2/scrape';
      headers.set('Authorization','Bearer '+key);
      headers.set('Content-Type','application/json');
      opt.method='POST';
      opt.body=JSON.stringify({url:feed.url,formats:['rawHtml'],onlyMainContent:false,timeout:10000});
      break;
  }
  try{
    const res=await fetcher(url,opt);
    // Some adapters report the destination status separately even when outer HTTP=200.
    for(const h of ['ant-page-status-code','x-target-status-code','x-zenrows-target-status-code','x-upstream-status']){
      if(res.headers.has(h))assertTarget(res.headers.get(h));
    }
    for(const h of ['ant-request-url','zr-final-url','x-final-url']){
      const final=res.headers.get(h);if(final&&!publicUrl(final,feed.hosts))throw new ProviderError('source_redirect',{stop:true});
    }
    assertTransport(res);
    let body=await bounded(res);
    if(name==='firecrawl'){
      let payload;try{payload=JSON.parse(body);}catch{throw new ProviderError('provider_invalid_response');}
      const d=payload?.data;
      assertTarget(d?.metadata?.statusCode);
      if(d?.metadata?.sourceURL&&!publicUrl(d.metadata.sourceURL,feed.hosts))throw new ProviderError('source_redirect',{stop:true});
      if(d?.metadata?.url&&!publicUrl(d.metadata.url,feed.hosts))throw new ProviderError('source_redirect',{stop:true});
      if(payload.success!==true||typeof d?.rawHtml!=='string')throw new ProviderError('provider_invalid_response');
      body=d.rawHtml;
    }
    assertNotChallenge(body);
    // Strip provider HTML wrappers around a structured feed, but only use parsed JSON later.
    if(feed.format==='json'){
      const pre=body.match(/^\s*<(?:(?:html|head|body)\b[^>]*>\s*<)*pre\b[^>]*>([\s\S]*?)<\/pre>/i);
      if(pre)body=pre[1].replace(/&(?:quot|amp|lt|gt|#39);/g,x=>({'&quot;':'"','&amp;':'&','&lt;':'<','&gt;':'>','&#39;':"'"}[x]));
    }
    return body;
  }catch(e){
    if(e instanceof ProviderError)throw e;
    // Neither provider URL nor raw body or key is persisted.
    throw new ProviderError(e?.name==='AbortError'||e?.name==='TimeoutError'?'provider_timeout':'provider_network');
  }
}
