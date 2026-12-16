'use strict';
const form = document.querySelector('#filters');
const cards = document.querySelector('#results');
const status = document.querySelector('#status');
const fresh = document.querySelector('#fresh');
const more = document.querySelector('#more');
const retry = document.querySelector('#retry');
const districts = {aliaga:'Aliağa',dikili:'Dikili',foca:'Foça',menemen:'Menemen'};
const money = new Intl.NumberFormat('tr-TR', {style:'currency',currency:'TRY',maximumFractionDigits:0});
const number = new Intl.NumberFormat('tr-TR',{maximumFractionDigits:1});
const dates = new Intl.DateTimeFormat('tr-TR',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Istanbul'});
let key, active, cursor, count=0, generation=0, retryPage=false;
const value = (n, fmt) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? fmt.format(n) : null;
function el(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if(className) node.className = className;
  return node;
}
function card(row) {
  const item = el('li','');
  const district = Object.hasOwn(districts,row.district) ? districts[row.district] : '';
  item.append(el('h3', typeof row.title==='string' ? row.title : 'Başlıksız ilan'));
  item.append(el('p',[district,row.neighborhood,row.deal==='sale'?'Satılık':row.deal==='rent'?'Kiralık':null].filter(v=>typeof v==='string' && v).join(' · '),'muted'));
  const area=value(row.area_m2,number);
  item.append(el('p',[value(row.price_try,money)||'Fiyat belirtilmemiş',area ? area+' m²' : ''].filter(Boolean).join(' · '),'price'));
  if(typeof row.source==='string') item.append(el('p',row.source,'muted'));
  if(typeof row.url==='string') try {
    const url=new URL(row.url);
    if(url.protocol==='https:'&&!url.username&&!url.password) {
      const link=el('a','Kaynak ilanı aç'); link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';item.append(link);
    }
  } catch {}
  return item;
}
function selection() {
  const data = new FormData(form), p=new URLSearchParams();
  for(const name of ['district','deal']) {const v=data.get(name);if(v)p.set(name,v);}
  return p.toString();
}
async function load(append=false, force=false) {
  const requested=selection();
  if(append && (!cursor || requested!==key || active)) return;
  if(!append && !force && requested===key) return;
  const id=++generation;
  if(active) active.abort();
  const op=new AbortController();active=op;
  if(!append){key=requested;cursor=null;count=0;cards.replaceChildren();fresh.textContent='';}
  const p=new URLSearchParams(key);
  if(append)p.set('cursor',cursor);
  retry.hidden=true;more.disabled=true;
  status.textContent=append?'Sonraki sayfa yükleniyor…':'İlanlar yükleniyor…';
  const timeout=setTimeout(()=>op.abort(),10000);
  try {
    const res=await fetch('/api/listings'+(p.size?'?'+p.toString():''),{signal:op.signal,headers:{accept:'application/json'}});
    if(!res.ok)throw Error('http');
    const data=await res.json();
    if(id!==generation)return;
    if(!Array.isArray(data.listings))throw Error('format');
    const items=data.listings.filter(x=>x&&typeof x==='object').map(card);
    cards.append(...items);
    count+=items.length;
    const next=typeof data.next_cursor==='string'&&data.next_cursor?data.next_cursor:null;
    cursor=next===cursor?null:next;
    const date=typeof data.collected_at==='string' ? Date.parse(data.collected_at) : NaN;
    fresh.textContent=(data.stale?'Önbellekteki eski veri gösteriliyor. ':'')+(Number.isFinite(date)?'Son başarılı toplama: '+dates.format(date)+' (TSİ)':'Başarılı toplama zamanı henüz yok.');
    status.textContent=count?count+' ilan gösteriliyor.':'Bu seçimde ilan bulunamadı. Başka bir ilçe veya işlem türü seçebilirsin.';
  } catch{
    if(id!==generation)return;
    retryPage=append;retry.hidden=false;
    status.textContent=append?'Sonraki sayfa yüklenemedi. Açılmış ilanlar korundu.':'İlanlar yüklenemedi. Bağlantını kontrol edip tekrar dene.';
  } finally{
    clearTimeout(timeout);
    if(id===generation){active=null;more.hidden=!cursor;more.disabled=false;}
  }
}
form.addEventListener('submit', e=>{e.preventDefault();void load();});
more.addEventListener('click',()=>void load(true));
retry.addEventListener('click',()=>void load(retryPage,true));
void load();
