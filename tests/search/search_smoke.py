"""Test de bout en bout de la recherche publique, contre le serveur local.

Prérequis : `npm run dev` (port 3001) et la base locale Docker `kaza-pg` avec des
annonces AVAILABLE. Compare, filtre par filtre, le total affiché par la page au
comptage SQL ; vérifie la pagination (aucun doublon, toutes les annonces) et le tri.

    PYTHONUTF8=1 python tests/search/search_smoke.py
"""
import re, subprocess, sys, urllib.request, urllib.parse

BASE = "http://localhost:3001/search"

def sql(q):
    out = subprocess.run(["docker", "exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q],
                         capture_output=True, text=True, encoding="utf-8").stdout.strip()
    return out

def page(qs):
    with urllib.request.urlopen(BASE + ("?" + qs if qs else ""), timeout=180) as r:
        s = r.read().decode("utf-8")
    s = s.replace("<!-- -->", "")
    totals = re.findall(r'text-sm font-semibold text-foreground">\s*([\d\s  ]+) bien', s)
    total = int(re.sub(r"\D", "", totals[-1])) if totals else None
    ids = []
    for m in re.finditer(r'href="/properties/([0-9a-f-]{36})"', s):
        if m.group(1) not in ids:
            ids.append(m.group(1))
    return total, ids

W = "status='AVAILABLE'"
cases = [
    ("aucun filtre", "", W),
    ("ville Cotonou", "country=BJ&city=cotonou", W + " and (lower(city)='cotonou' or (city is null and address ilike '%Cotonou%'))"),
    ("type villa", "type=VILLA", W + " and property_type='VILLA'"),
    ("à vendre", "listingType=SALE", W + " and listing_type='SALE'"),
    ("prix min 100000", "minPrice=100000", W + " and price>=100000"),
    ("prix max 150000", "maxPrice=150000", W + " and price<=150000"),
    ("chambres 3+", "bedrooms=3", W + " and bedrooms>=3"),
    ("chambres 5+", "bedrooms=5%2B", W + " and bedrooms>=5"),
    ("surface 50-100", "minSurface=50&maxSurface=100", W + " and square_meters between 50 and 100"),
    ("meublé", "amenities=furnished", W + " and amenities @> ARRAY['Meublé']"),
    ("meublé + clim", "amenities=furnished&amenities=ac", W + " and amenities @> ARRAY['Meublé','Climatisation']"),
    ("quartier Akpakpa", "country=BJ&city=cotonou&neighborhood=akpakpa", W + " and lower(city)='cotonou' and lower(neighborhood)='akpakpa'"),
    ("combinaison", "country=BJ&city=cotonou&listingType=RENT&maxPrice=150000&bedrooms=2",
     W + " and (lower(city)='cotonou' or (city is null and address ilike '%Cotonou%')) and listing_type='RENT' and price<=150000 and bedrooms>=2"),
    ("trop restrictif", "minPrice=900000000", W + " and price>=900000000"),
    ("récent < 30 j", "recent=1", W + " and created_at >= now() - interval '30 days'"),
]
ok = True
for name, qs, where in cases:
    expected = int(sql(f"select count(*) from properties where {where}"))
    total, ids = page(qs)
    shown = total if total is not None else (0 if not ids else -1)
    good = (shown == expected) or (expected == 0 and total in (None, 0))
    ok &= good
    print(f"{'OK ' if good else 'KO '} {name:22} attendu={expected:4} affiché={total} cartes={len(ids)}")

# Pagination : aucune annonce en double, toutes les annonces parcourues
TOTAL = int(sql(f"select count(*) from properties where {W}"))
PAGES = -(-TOTAL // 24)
seen = []
for p in range(1, PAGES + 1):
    _, ids = page(f"page={p}")
    seen += ids
dup = len(seen) - len(set(seen))
print(f"{'OK ' if (len(set(seen)) == TOTAL and dup == 0) else 'KO '} pagination : {len(set(seen))} annonces distinctes sur {PAGES} pages, {dup} doublon(s)")
ok &= len(set(seen)) == TOTAL and dup == 0
_, p5 = page("page=5")
print(f"{'OK ' if len(p5) == 24 else 'KO '} page 5 (résultats 97 à 120, au-delà de l'ancien plafond) : {len(p5)} cartes")
_, p12 = page(f"page={PAGES + 1}")
print(f"{'OK ' if len(p12) == 0 else 'KO '} page au-delà de la dernière : {len(p12)} carte")
_, pp = page("perPage=96")
print(f"{'OK ' if len(pp) == 96 else 'KO '} 96 par page : {len(pp)} cartes")

# Tri
def prices(ids):
    lst = ",".join("'" + i + "'" for i in ids)
    rows = sql(f"select id||'|'||price from properties where id in ({lst})").splitlines()
    d = dict(r.split("|") for r in rows)
    return [float(d[i]) for i in ids]
_, a = page("sort=price-asc"); pa = prices(a)
_, b = page("sort=price-desc"); pb = prices(b)
print(f"{'OK ' if pa == sorted(pa) else 'KO '} tri prix croissant ({pa[0]:.0f} → {pa[-1]:.0f})")
print(f"{'OK ' if pb == sorted(pb, reverse=True) else 'KO '} tri prix décroissant ({pb[0]:.0f} → {pb[-1]:.0f})")
ok &= pa == sorted(pa) and pb == sorted(pb, reverse=True) and len(p5) == 24 and len(p12) == 0 and len(pp) == 96
sys.exit(0 if ok else 1)
