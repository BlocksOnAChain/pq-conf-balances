import json, sys, base64, urllib.request
url = sys.argv[1]
rows = [l.split() for l in open(sys.argv[2]) if len(l.split()) == 2]
ids = [r[1] for r in rows]
req = {"jsonrpc": "2.0", "id": 1, "method": "getMultipleAccounts", "params": [ids, {"encoding": "base64"}]}
r = urllib.request.Request(url, data=json.dumps(req).encode(), headers={"Content-Type": "application/json", "User-Agent": "rpc-client"})
res = json.load(urllib.request.urlopen(r, timeout=30))
slot = res["result"]["context"]["slot"]
print("context slot", slot)
for (name, fid), acc in zip(rows, res["result"]["value"]):
    if acc is None:
        st = "inactive (no feature account)"
    else:
        d = base64.b64decode(acc["data"][0])
        st = f"ACTIVE since slot {int.from_bytes(d[1:9], 'little')}" if d and d[0] == 1 else "pending activation (account exists, not activated)"
    print(f"{name:45} {fid:46} {st}")
