import {SOURCES,POLICIES,MAX_ATTEMPTS,validFeed} from './config.mjs';
import {parseListings} from './parser.mjs';
import {configured,fetchFeed} from './providers.mjs';

const UPSERT=`INSERT INTO listings(source,external_id,url,district,neighborhood,deal,title,price_try,area_m2,created_at,updated_at)
 VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
 external_id=COALESCE(listings.external_id, excluded.external_id), url=excluded.url,
 district=excluded.district, neighborhood=COALESCE(excluded.neighborhood,listings.neighborhood),
 deal=excluded.deal, title=excluded.title, price_try=excluded.price_try,
 area_m2=COALESCE(excluded.area_m2,listings.area_m2), updated_at=excluded.updated_at
 WHERE (listings.external_id IS NULL OR excluded.external_id IS NULL OR listings.external_id=excluded.external_id) AND
 ((listings.external_id IS NULL AND excluded.external_id IS NOT NULL) OR listings.url<>excluded.url OR
 listings.district<>excluded.district OR listings.neighborhood IS NOT COALESCE(excluded.neighborhood,listings.neighborhood) OR
 listings.deal<>excluded.deal OR listings.title<>excluded.title OR listings.price_try<>excluded.price_try OR
 listings.area_m2 IS NOT COALESCE(excluded.area_m2,listings.area_m2))`;
const CLAIM=`UPDATE sync_state SET lease=?1, lease_until=?2, cursor=cursor+1,last_attempt=?3
 WHERE id=1 AND lease_until<?4 RETURNING cursor`;
const BUDGET=`INSERT INTO provider_state(provider,day,attempts,paused_until) VALUES(?1,?2,1,0)
 ON CONFLICT(provider) DO UPDATE SET day=?2, attempts=CASE WHEN day=?2 THEN attempts+1 ELSE 1 END
 WHERE paused_until<=?3 AND (day<>?2 OR attempts<?4) RETURNING attempts`;
export async function sync(env,{sources=SOURCES, reader=fetchFeed, now=Date.now}={}){
  if(env.COLLECTOR_ENABLED!=='true')return {status:'disabled'};
  const feeds=sources.filter(validFeed);
  if(!feeds.length)return {status:'no_sources'};
  const t=now(), at=new Date(t).toISOString(), lease=crypto.randomUUID(), day=at.slice(0,10);
  const db=env.KUZ_DB;
  const claim=await db.prepare(CLAIM).bind(lease,t+90000,at,t).first();
  if(!claim)return {status:'busy'};
  const feed=feeds[(claim.cursor-1)%feeds.length];
  let status='quota_or_disabled', attempts=0, found=0, changed=0, rows=null;
  try {
    for(const name of new Set(feed.providers)){
      if(attempts>=MAX_ATTEMPTS)break;
      if(!configured(env,name))continue;
      const budget=await db.prepare(BUDGET).bind(name,day,t,POLICIES[name].max).first();
      if(!budget)continue;
      attempts++;
      try{
        const result=parseListings(await reader(env,name,feed),feed);
        if(result.length){rows=result;found=result.length;status='ok';break;}
        status='empty_or_unrecognized';
      }catch(e){
        status=e.code??'provider_error';
        if(e.pause)await db.prepare('UPDATE provider_state SET paused_until=MAX(paused_until,?) WHERE provider=?').bind(now()+e.pause,name).run();
        if(e.stop)break;
      }
    }
    const done=new Date(now()).toISOString();
    // Conditional release + listing mutations in one transaction. Abort if a lost lease
    // is seen before writing by gating every mutation with the lease check.
    const active=await db.prepare('SELECT 1 AS active FROM sync_state WHERE id=1 AND lease=? AND lease_until>=?').bind(lease,now()).first();
    if(!active)return {status:'lease_expired'};
    const gated=UPSERT.replace('VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT',
      'SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sync_state WHERE id=1 AND lease=? AND lease_until>=?) ON CONFLICT');
    const cutoff=now();
    const statements=(rows??[]).map(x=>db.prepare(gated).bind(x.source,x.external_id,x.url,x.district,x.neighborhood,x.deal,x.title,x.price_try,x.area_m2,done,done,lease,cutoff));
    const finalize=`UPDATE sync_state SET lease=NULL,lease_until=0,last_status=?1,last_found=?2,
      last_changed=?3,last_success=CASE WHEN ?1='ok' THEN ?4 ELSE last_success END WHERE id=1 AND lease=?5`;
    const sourceState=db.prepare(`INSERT INTO source_state(feed,district,deal,last_success,last_status)
      SELECT ?1,?5,?6,CASE WHEN ?2='ok' THEN ?3 ELSE NULL END,?2 WHERE EXISTS(SELECT 1 FROM sync_state WHERE id=1 AND lease=?4)
      ON CONFLICT(feed) DO UPDATE SET district=excluded.district,deal=excluded.deal,last_success=COALESCE(excluded.last_success,last_success),last_status=excluded.last_status`).bind(feed.id,status,done,lease,feed.district,feed.deal);
    const written=await db.batch([...statements,sourceState]);
    changed=written.slice(0,statements.length).reduce((n,z)=>n+(z.meta?.changes??0),0);
    await db.prepare(finalize).bind(status,found,changed,done,lease).run();
    return {status,attempts,found,changed};
  }catch(e){
    await db.prepare(`UPDATE sync_state SET lease=NULL,lease_until=0,last_status='database_error' WHERE id=1 AND lease=?`).bind(lease).run().catch(()=>{});
    return {status:'database_error',attempts};
  }
}
