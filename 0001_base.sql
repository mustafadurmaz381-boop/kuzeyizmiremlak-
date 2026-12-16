CREATE TABLE listings(
 id INTEGER PRIMARY KEY,
 source TEXT NOT NULL,
 external_id TEXT,
 url TEXT NOT NULL,
 district TEXT NOT NULL CHECK(district IN ('aliaga','dikili','foca','menemen')),
 neighborhood TEXT,
 deal TEXT NOT NULL CHECK(deal IN ('sale','rent')),
 title TEXT NOT NULL,
 price_try INTEGER NOT NULL CHECK(price_try>0),
 area_m2 REAL CHECK(area_m2 IS NULL OR area_m2>0),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(source,url),
 UNIQUE(source,external_id)
);
CREATE INDEX listings_by_district ON listings(district,id DESC);
CREATE INDEX listings_by_deal ON listings(deal,id DESC);
CREATE INDEX listings_by_district_deal ON listings(district,deal,id DESC);
CREATE TABLE sync_state(
 id INTEGER PRIMARY KEY CHECK(id=1),
 cursor INTEGER NOT NULL DEFAULT 0,
 lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
 last_attempt TEXT, last_success TEXT, last_status TEXT NOT NULL DEFAULT 'never',
 last_found INTEGER NOT NULL DEFAULT 0, last_changed INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_state(id) VALUES(1);
CREATE TABLE provider_state(
 provider TEXT PRIMARY KEY, day TEXT NOT NULL, attempts INTEGER NOT NULL,
 paused_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE source_state(
 feed TEXT PRIMARY KEY,district TEXT NOT NULL,deal TEXT NOT NULL,last_success TEXT,last_status TEXT NOT NULL
);
