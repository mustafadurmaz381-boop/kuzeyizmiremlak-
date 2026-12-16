import {DISTRICTS,SOURCES,TTL,validFeed} from './config.mjs';
import {sync} from './sync.mjs';
const PAGE_SIZE=24, MAX_CACHE_AGE=5*60*1000;
const json=(data,status=200)=>
  new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
function filters(url){
  const p=url.searchParams;
  const district=p.get('district')||null, deal=p.get('deal')||null, cursor=p.get('cursor');
  if((district&&!DISTRICTS.includes(district))||(deal&&!['sale','rent'].includes(deal))||
      (cursor!==null&&(!/^[1-9]\d{0,14}$/.test(cursor)||!Number.isSafeInteger(Number(cursor))))||
      [...p.keys()].some(k=>!['district','deal','cursor'].includes(k)||p.getAll(k).length!==1))return null;
  return {district,deal,before:cursor===null?null:Number(cursor)};
}
function fresh(data,t,forced=false) {
  const oldest=Date.parse(data.oldest_success??'');
  const stale=forced||!Number.isFinite(oldest)||t-oldest>(data.freshForMs??TTL)||data.incomplete;
  const payload={listings:data.listings,next_cursor:data.next_cursor,collected_at:data.collected_at??null,stale,source:forced?'cache_fallback':'catalog'};
  return json(payload);
}
async function getListings(request,env,ctx){
  const f=filters(new URL(request.url));
  if(!f)return json({error:'invalid_filters'},400);
  const cacheKey=f.before===null?`kuz-v1:page:${f.district??'all'}:${f.deal??'all'}`:null,t=Date.now();
  let cached=null;
  if(cacheKey&&env.KUZ_CACHE){
    cached=await env.KUZ_CACHE.get(cacheKey,'json').catch(()=>null);
    if(cached&&Array.isArray(cached.listings)&&Number.isFinite(cached.ts)&&t-cached.ts<MAX_CACHE_AGE)return fresh(cached,t);
  }
  try {
    const where=[],args=[];
    if(f.district){where.push('district=?');args.push(f.district);}
    if(f.deal){where.push('deal=?');args.push(f.deal);}
    const predicate=where.length?' WHERE '+where.join(' AND '):'';
    if(f.before){where.push('id<?');args.push(f.before);}
    const rowsQuery=env.KUZ_DB.prepare(`SELECT id,source,url,district,neighborhood,deal,title,price_try,area_m2,updated_at
      FROM listings${where.length?' WHERE '+where.join(' AND '):''} ORDER BY id DESC LIMIT ${PAGE_SIZE+1}`);
    const metaQuery=env.KUZ_DB.prepare(`SELECT feed,last_success FROM source_state${predicate}`);
    const [rows,state]=await env.KUZ_DB.batch([args.length?rowsQuery.bind(...args):rowsQuery,
      (f.district||f.deal)?metaQuery.bind(...args.slice(0,Number(!!f.district)+Number(!!f.deal))):metaQuery]);
    const all=rows.results??[];
    const slice=all.slice(0,PAGE_SIZE), wanted=SOURCES.filter(x=>validFeed(x)&&(!f.district||x.district===f.district)&&(!f.deal||x.deal===f.deal));
    const done=new Map((state.results??[]).map(x=>[x.feed,x.last_success]));
    const dates=wanted.map(x=>done.get(x.id)).filter(x=>typeof x==='string').sort();
    const result={ts:t,listings:slice.map(({id,...x})=>x),next_cursor:all.length>PAGE_SIZE?String(slice.at(-1).id):null,
      collected_at:dates.at(-1)??null,oldest_success:dates[0]??null,incomplete:!wanted.length||dates.length!==wanted.length,
      freshForMs:TTL*Math.max(1,SOURCES.filter(validFeed).length+1)};
    if(cacheKey&&env.KUZ_CACHE&&result.listings.length){
      ctx.waitUntil(env.KUZ_CACHE.put(cacheKey,JSON.stringify(result),{expirationTtl:86400}).catch(()=>{}));
    }
    return fresh(result,t);
  }catch{
    if(cached&&Array.isArray(cached.listings))return fresh(cached,t,true);
    return json({error:'catalog_unavailable'},503);
  }
}
export default {
  async fetch(request,env,ctx){
    const {pathname}=new URL(request.url);
    if(!['/api/listings','/api/health'].includes(pathname))return json({error:'not_found'},404);
    if(request.method!=='GET')return json({error:'method_not_allowed'},405);
    if(pathname==='/api/listings')return getListings(request,env,ctx);
    try{
      const s=await env.KUZ_DB.prepare('SELECT last_attempt,last_success,last_status,last_found,last_changed FROM sync_state WHERE id=1').first();
      return json({ok:true,collector_enabled:env.COLLECTOR_ENABLED==='true',sources:SOURCES.filter(validFeed).length,...s});
    }catch{return json({ok:false,error:'database_unavailable'},503);}
  },
  async scheduled(controller,env){
    controller.noRetry();
    const result=await sync(env).catch(()=>({status:'database_error'}));
    console.log(JSON.stringify({event:'kuzey_sync',...result}));
  }
};
