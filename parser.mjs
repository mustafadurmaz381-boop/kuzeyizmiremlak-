import { MAX_ROWS, publicUrl } from './config.mjs';
const DIST = { aliaga:'aliaga',dikili:'dikili',foca:'foca',menemen:'menemen' };
const slug = s => typeof s === 'string' ? s.trim().toLocaleLowerCase('tr').normalize('NFD').replace(/\p{Diacritic}/gu,'').replace(/ı/g,'i') : '';
function clean(x,max) {
  if (typeof x !== 'string') return null;
  return x.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max) || null;
}
export function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string' || value.length > 32) return null;
  const x=value.trim().replace(/[\u00a0\s]/g,'').replace(/(?:₺|TL|TRY|m²|m2)$/i,'');
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(x) && !/^\d+\.\d{1,2}$/.test(x)) return null;
  const n=Number(/^\d+\.\d{1,2}$/.test(x)?x:x.replace(/\./g,'').replace(',','.'));
  return Number.isFinite(n)&&n>0?n:null;
}
function flat(node,out,depth=0) {
  if (!node || depth>8 || out.length>=200) return;
  if (Array.isArray(node)) { for(const x of node.slice(0,200)) flat(x,out,depth+1); return; }
  if(typeof node!=='object')return;
  if(node['@graph'])flat(node['@graph'],out,depth+1);
  if(node.itemListElement)flat(node.itemListElement,out,depth+1);
  if(node.item && typeof node.item==='object')flat(node.item,out,depth+1);
  const offer=Array.isArray(node.offers)?node.offers[0]:node.offers;
  const place=node.itemOffered ?? offer?.itemOffered ?? node;
  const a=place.address ?? place.location?.address ?? node.address;
  const prop=place.floorSize;
  if((offer?.price ?? node.price ?? offer?.priceSpecification?.price)!=null) out.push({
    title:place.name ?? node.name, url:node.url ?? offer?.url ?? place.url ?? node.mainEntityOfPage?.['@id'],
    external_id:node.identifier?.value ?? node.identifier ?? place.identifier?.value ?? place.identifier,
    price:offer?.price ?? node.price ?? offer?.priceSpecification?.price,
    currency:offer?.priceCurrency ?? node.priceCurrency ?? offer?.priceSpecification?.priceCurrency,
    district:a?.addressLocality, city:a?.addressRegion, neighborhood:a?.addressNeighborhood,
    area_m2:(!prop?.unitCode||['MTK','m2','m²'].includes(prop.unitCode)) ? prop?.value : null,
    deal:offer?.businessFunction?.split('/').pop()==='LeaseOut'?'rent':offer?.businessFunction?.split('/').pop()==='Sell'?'sale':undefined
  });
}
function candidates(body,format) {
  if(format==='json'){
    try { const d=JSON.parse(body); return (Array.isArray(d)?d:Array.isArray(d?.listings)?d.listings:[]).slice(0,200); } catch{return [];}
  }
  const out=[];
  for (const m of body.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)){
    try {flat(JSON.parse(m[1]),out);}catch{}
    if(out.length>=200)break;
  }
  return out;
}
export function parseListings(body,f) {
  const out=new Map();
  for(const x of candidates(body,f.format)){
    if(!x || typeof x!=='object') continue;
    // Require district evidence in each record; never infer it from the search page.
    const district=DIST[slug(x.district)];
    if(district!==f.district || (x.city && slug(x.city)!=='izmir') || (x.deal&&x.deal!==f.deal))continue;
    const currency=String(x.currency??'').toUpperCase();
    if(!['TRY','TL','₺'].includes(currency))continue;
    let u;
    try {u=publicUrl(new URL(x.url,f.url),f.hosts);}catch{continue;}
    if(!u || !x.url || u.pathname==='/' || u.href===f.url)continue;
    u.hash='';
    for(const k of [...u.searchParams.keys()])if(/^(?:utm_.*|fbclid|gclid|msclkid)$/i.test(k))u.searchParams.delete(k);
    u.searchParams.sort(); u.pathname=u.pathname.replace(/\/+$/,'');
    const title=clean(x.title,240), price=parseNumber(x.price ?? x.price_try);
    if(!title||!price||!Number.isSafeInteger(Math.round(price))||price<1||price>1e12||u.href.length>1000)continue;
    const eid=typeof x.external_id==='number'&&Number.isSafeInteger(x.external_id)?String(x.external_id):x.external_id;
    const external_id=typeof eid==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(eid)?eid:null;
    const area=parseNumber(x.area_m2);
    const row={source:f.source,external_id,url:u.href,district,neighborhood:clean(x.neighborhood,90),deal:f.deal,title,price_try:Math.round(price),area_m2:area&&area<=1e8?area:null};
    const key=external_id??u.href;
    if(!out.has(key))out.set(key,row);
    if(out.size>=MAX_ROWS)break;
  }
  return [...out.values()];
}
