# Kuzey İzmir Emlak
Aliağa, Dikili, Foça ve Menemen için **bağımsız** Cloudflare Pages + Worker projesi. EmlakRadar veya Ege Emlak Takip yapılandırmalarını kullanmaz.

## Çalışan parçalar
- **Pages:** Türkçe ilçe/işlem filtreleri, mobil ilan listesi, sayfalama ve bayat veri uyarısı. Yalnızca aynı origin `/api/listings` ve gerektiğinde sayfalama isteği.
- **Pages Functions:** `KUZ_WORKER` servis bağlaması, yalnızca GET `/api/listings` ve `/api/health`. Worker kamuya açık bir tarama tetikleyicisi sunmaz.
- **Worker:** İzinli kaynak başına sağlayıcı sırası, bir Cron turunda bir kaynak ve en fazla iki dış istek, rotasyon, D1 lease, sağlayıcı başına UTC günlük tavan ve bekleme süresi. Kaynak 401/403/429, erişim engeli veya doğrulama sayfası görüldüğünde aynı kaynağı başka sağlayıcıyla zorlamaz.
- **D1:** Ana veri; kaynak sitesi + dış kimlik/standart URL ile tekilleştirme; veri aynıysa yazılmaz, boş/hatalı sonuçta toplu silme yok. İlan kaynağı ve sağlayıcı ayrı kavramlardır. Siteler arası aynı mülk tahminle birleştirilmez.
- **KV:** Yalnızca ilk sayfa için düşük hacimli okuma önbelleği, 5 dk taze kullanım, 24 saat yedek. Filtre/kaynak kapsamı tamamlanmadıysa veya okuma D1 yerine yedekten gelirse yanıt bayat olarak işaretlenir. Tazelik eşiği, planlanan 6 saatlik döngü ve kaynak sayısına göre hesaplanır.

## Kredi ve sağlayıcı davranışı
Jina (anahtar isteğe bağlı), ScrapingAnt, Firecrawl, ZenRows adaptörleri ayrı ayrı açılır. Varsayılan **hepsi kapalı**; ödeme, premium proxy veya JS render açılmaz. ZenRows denemesini kalıcı ücretsiz paket olarak varsaymayın. D1 günlük tavanları sırayla 24 / 12 / 8 / 4 dış **istektir**, sağlayıcı tarafından faturalanan kredi sayısı değildir. Aktivasyondan önce hesap planınızı doğrulayın.

- [Jina Reader](https://jina.ai/reader/)
- [ScrapingAnt API ve maliyet](https://docs.scrapingant.com/credits-cost)
- [Firecrawl Scrape](https://docs.firecrawl.dev/api-reference/endpoint/scrape)
- [ZenRows Universal Scraper](https://www.zenrows.com/products/universal-scraper)
- [Cloudflare Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Pages Functions bağlamaları](https://developers.cloudflare.com/pages/functions/bindings/)

## Yerel doğrulama (sağlayıcı çağrısı yapmaz)
Node.js 22.13+ kullanın.
```sh
npm ci
npm test
npm run db:local
npx wrangler deploy --config wrangler.worker.toml --dry-run
# İki ayrı terminalde:
npm run worker:dev
npm run pages:dev
# Sağlık/katalog:
curl -f http://localhost:8788/api/health
curl -f 'http://localhost:8788/api/listings?district=foca'
```
Yerelde ilk sonuç `disabled`/boş katalogdur. Testlerde sahte kaynak ve SQLite kullanılır; gerçek ilan veya hesap anahtarı içermez.

## Yeni projeye güvenli kurulum
1. Dosyaları yalnızca yeni depoya bir inceleme dalında ekleyin. Pages ayarlarında kök depo, üretim dalı mevcut ayar, derleme komutu yok, çıktı `pages`. `functions/` depo kökünde kalır. Pages projesi adı farklıysa yalnızca `wrangler.toml` adını eşleştirin.
2. Dashboard’dan **yeni** D1 veritabanının adı/kimliği ve **yeni** KV namespace kimliğini doğrulayın. `wrangler.worker.toml` içindeki örnek kimlikleri ve D1 adını değiştirin; eski EmlakRadar kimliklerini kullanmayın. D1 migration öncesi listede yalnızca `0001_base.sql` beklenir.
3. Onaylı dağıtımdan önce Cron ve kolektör kapalı kalsın. Doğrulanmış yeni D1 ve KV ile önce Worker’ı, sonra aynı projeye bağlı Pages önizlemesini kontrol edin. Gerekirse Pages → Settings → Bindings → Service binding: `KUZ_WORKER` → `kuzey-izmir-emlak-worker` (üretim ve önizleme ayrı ayrı).
4. Kullanımınıza izin verilen her kaynak için `src/config.mjs` içindeki `SOURCES` listesine manifest ekleyin. Kaynakta belirtilen fiyat TRY olmalı, ilçe satırın kendisinde doğrulanmalı. Standart JSON-LD veya aşağıdaki JSON feed sözleşmesi dışındaki siteler için **gerçek izinli bir örnekle** ayrı parser uyarlaması gerekir. Varsayılan listede kaynak yoktur; sistem yetki sınırı veya kota engelini aşmak için kullanılmaz.
5. Yalnız kullanılacak sağlayıcıların gizli anahtarlarını **yeni Worker** secrets alanına ekleyin: `JINA_API_KEY` (opsiyonel), `SCRAPINGANT_API_KEY`, `FIRECRAWL_API_KEY`, `ZENROWS_API_KEY`. Secret’ları repo veya sohbete yazmayın. `ENABLED_PROVIDERS` virgülle ayrılmış küçük harfli isimlerdir.
6. İzinli kaynak, örnek yanıt ve kota doğrulandıktan sonra `COLLECTOR_ENABLED="true"` ve `crons=["0 */6 * * *"]` ile Cron’u açın (TSİ 03.00/09.00/15.00/21.00). İlk çalışmada `/api/health` ile `last_status, last_found, last_changed, last_success` değerlerini kontrol edin. `empty_or_unrecognized` veri başarısı sayılmaz.

### Örnek kaynak manifesti (etkin değil, gerçek site değil)
```js
{ id:"kaynak-foca-satilik", source:"kaynak", hosts:["veri.example.com"],
  url:"https://veri.example.com/foca-satilik", district:"foca", deal:"sale",
  format:"json", providers:["jina","scrapingant"], enabled:false }
```
JSON yanıtı: `{"listings":[{"external_id":"123","url":"https://veri.example.com/ilan/123","title":"Örnek","district":"Foça","city":"İzmir","neighborhood":"Kozbeyli","deal":"sale","currency":"TRY","price":2750000,"area_m2":125}]}`.
