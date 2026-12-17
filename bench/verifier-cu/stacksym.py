"""Symbolize a call stack of instruction indices (harness-x calldepth). usage: stacksym.py <so> <stack> <llvm-readelf>"""
import subprocess, sys, bisect, re
so, st, readelf = sys.argv[1:4]
sec = subprocess.run([readelf, '-S', so], capture_output=True, text=True).stdout
text_addr = int(re.search(r'\.text\s+PROGBITS\s+([0-9a-f]+)', sec).group(1), 16)
syms = sorted((int(p[1], 16), p[7]) for p in (l.split() for l in subprocess.run([readelf, '-sW', so], capture_output=True, text=True).stdout.splitlines()) if len(p) >= 8 and p[3] == 'FUNC')
addrs = [a for a, _ in syms]
dem = subprocess.run(['c++filt'], input='\n'.join(n for _, n in syms), capture_output=True, text=True).stdout.splitlines()
for d, line in enumerate(open(st)):
    a = text_addr + 8 * int(line)
    i = bisect.bisect_right(addrs, a) - 1
    print(d, re.sub(r'17h[0-9a-f]{16}E$', '', dem[i])[:170] if i >= 0 else '?')
