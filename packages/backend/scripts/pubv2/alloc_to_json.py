"""The past distribution of publishing as song splits (D-287), read-only, stdlib only.

Reads the table `alloc` of the old publishing check database (quarter, title, net of the song, source, and one row
per artist with its amount) and writes, per song title and quarter, the artists and their shares of the song:

    share = amount / net * 200      (the distribution gave the artists a pool of 50 % of the net)

    python3 -I packages/backend/scripts/pubv2/alloc_to_json.py <v3_check.db> <out.json>

The output is the input of `load-song-splits.ts`. A quarter whose net is not positive is left out.
"""
import json
import sqlite3
import sys
from decimal import Decimal, ROUND_HALF_UP

src, out = sys.argv[1], sys.argv[2]
db = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
songs = {}
for quarter, title, ntitle, net, source in db.execute(
    "select quarter, title, ntitle, net, source from alloc where net is not null"
):
    s = songs.setdefault((ntitle, quarter), {"title": title, "quarter": quarter, "net": Decimal(0), "source": source, "rows": {}})
    s["net"] += Decimal(str(net))  # two spellings of one title in a quarter are one song
for quarter, ntitle, writer, amount in db.execute(
    "select quarter, ntitle, writer, amount from alloc where writer is not null"
):
    s = songs.get((ntitle, quarter))
    if s is not None:
        s["rows"][writer] = s["rows"].get(writer, Decimal(0)) + Decimal(str(amount or 0))
items = []
for (ntitle, quarter), s in sorted(songs.items()):
    if s["net"] <= 0:
        continue
    rows = []
    for writer, amount in sorted(s["rows"].items()):
        share = (amount / s["net"] * 200).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
        if share > 0:
            rows.append({"pseudonym": writer, "share": format(share.normalize(), "f")})
    items.append({"title": s["title"], "quarter": quarter, "source": s["source"], "net": format(s["net"], "f"), "rows": rows})
with open(out, "w", encoding="utf-8") as f:
    json.dump(items, f, ensure_ascii=False, indent=0)
print(f"{len(items)} song quarters of {len({i['title'] for i in items})} titles -> {out}")
