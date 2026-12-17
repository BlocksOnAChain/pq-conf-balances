"""Read-only snapshot of a cluster's feature activation state (getMultipleAccounts on every
feature id declared in agave-feature-set 4.3.2). Output: JSON {cluster, slot, taken_at, features: {id: {name, active, slot}}}.
Usage: python3 featsnap.py <rpc-url> agave-4.3.2-feature-ids.txt > devnet-features.json"""
import json, sys, base64, urllib.request, datetime
url = sys.argv[1]
rows = [l.split() for l in open(sys.argv[2]) if len(l.split()) == 2]
out = {"cluster": url, "taken_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "features": {}}
for i in range(0, len(rows), 100):
    batch = rows[i:i+100]
    req = {"jsonrpc": "2.0", "id": 1, "method": "getMultipleAccounts", "params": [[r[1] for r in batch], {"encoding": "base64"}]}
    r = urllib.request.Request(url, data=json.dumps(req).encode(), headers={"Content-Type": "application/json", "User-Agent": "rpc-client"})
    res = json.load(urllib.request.urlopen(r, timeout=30))
    out["slot"] = res["result"]["context"]["slot"]
    for (name, fid), acc in zip(batch, res["result"]["value"]):
        st = {"name": name, "active": False, "slot": None}
        if acc is not None:
            d = base64.b64decode(acc["data"][0])
            if d and d[0] == 1:
                st["active"] = True
                st["slot"] = int.from_bytes(d[1:9], "little")
        out["features"][fid] = st
json.dump(out, sys.stdout, indent=1)
