"""Map an SBF PC histogram (harness-x `profile`) to functions (flat/self cost).
usage: python3 -I symbolize.py <unstripped.so> <hist> <llvm-readelf> [top]"""
import subprocess, sys, bisect, re
so, hist, readelf = sys.argv[1:4]
top = int(sys.argv[4]) if len(sys.argv) > 4 else 40
sec = subprocess.run([readelf, '-S', so], capture_output=True, text=True).stdout
text_addr = int(re.search(r'\.text\s+PROGBITS\s+([0-9a-f]+)', sec).group(1), 16)
syms = []
for line in subprocess.run([readelf, '-sW', so], capture_output=True, text=True).stdout.splitlines():
    p = line.split()
    if len(p) >= 8 and p[3] == 'FUNC':
        syms.append((int(p[1], 16), int(p[2]), p[7]))
syms.sort()
addrs = [s[0] for s in syms]
names = [s[2] for s in syms]
dem = subprocess.run(['c++filt'], input='\n'.join(names), capture_output=True, text=True).stdout.splitlines()
def clean(n):
    n = re.sub(r'::h[0-9a-f]{16}$', '', n)
    return n
cost = {}
total = 0
for line in open(hist):
    pc, c = map(int, line.split())
    a = text_addr + 8 * pc
    i = bisect.bisect_right(addrs, a) - 1
    name = clean(dem[i]) if i >= 0 else '?'
    cost[name] = cost.get(name, 0) + c
    total += c
print(f"total traced instructions: {total}")
for n, c in sorted(cost.items(), key=lambda x: -x[1])[:top]:
    print(f"{c:>10} {100*c/total:5.1f}%  {n[:150]}")
