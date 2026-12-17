"""Executed call counts into a function, by caller (from harness-x profile histogram).
usage: python3 -I callers.py <unstripped.so> <hist> <llvm-bin-dir> <symbol-substring>..."""
import subprocess, sys, bisect, re
so, hist, bindir = sys.argv[1:4]
pats = sys.argv[4:]
readelf, objdump = bindir + '/llvm-readelf', bindir + '/llvm-objdump'
sec = subprocess.run([readelf, '-S', so], capture_output=True, text=True).stdout
text_addr = int(re.search(r'\.text\s+PROGBITS\s+([0-9a-f]+)', sec).group(1), 16)
syms = []
for line in subprocess.run([readelf, '-sW', so], capture_output=True, text=True).stdout.splitlines():
    p = line.split()
    if len(p) >= 8 and p[3] == 'FUNC':
        syms.append((int(p[1], 16), p[7]))
syms.sort(); addrs = [a for a, _ in syms]
dem = subprocess.run(['c++filt'], input='\n'.join(n for _, n in syms), capture_output=True, text=True).stdout.splitlines()
def fn(a):
    i = bisect.bisect_right(addrs, a) - 1
    return re.sub(r'::h[0-9a-f]{16}$', '', dem[i]) + ' @' + hex(addrs[i]) if i >= 0 else '?'
h = {}
for line in open(hist):
    pc, c = map(int, line.split()); h[text_addr + 8 * pc] = c
calls = {}
for line in subprocess.run([objdump, '-d', so], capture_output=True, text=True).stdout.splitlines():
    m = re.match(r'\s*([0-9a-f]+):\s+85 10 .*call (-?0x[0-9a-f]+)', line)
    if not m: continue
    a = int(m.group(1), 16); tgt = a + 8 + 8 * int(m.group(2), 16)
    c = h.get(a, 0)
    if c: calls.setdefault(fn(tgt), {}).setdefault(fn(a), 0); calls[fn(tgt)][fn(a)] += c
for callee, d in calls.items():
    if any(p in callee for p in pats):
        print('==', callee[:160], 'total calls', sum(d.values()))
        for caller, c in sorted(d.items(), key=lambda x: -x[1])[:8]:
            print(f'   {c:>8}  {caller[:170]}')
