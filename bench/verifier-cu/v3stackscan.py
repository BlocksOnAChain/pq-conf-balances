"""SBPF v3 stack-frame scan (Stage 3 brief, "SBPF v3 stack-frame check"; D-070).

usage: v3stackscan.py <disasm.txt> [symbol substring ...]
  disasm.txt: `llvm-objdump -d --no-show-raw-insn` (platform-tools v1.54) of the UNSTRIPPED build
  (bench/verifier-cu/target/sbpfv3-solana-solana/release/pqcb_stream_verifier.so); first check that
  its .text is byte-identical to the stripped deployable .so (llvm-objcopy --only-section=.text).

On v3 a function's locals sit upward from r10-4096, so a frame over 4,096 B shows up as accesses
at r10+k. Reports, over every function: lowest/highest direct r10 offset, loads above r10 (must be
0), stores above r10 and whether each reaches a `call` on its straight-line path (following `ja`,
60 instructions, no `exit`) — outgoing-argument stores into the callee's frame — and the r10-derived
pointers (`mov rX, r10; add64 rX, imm`). Accesses through a derived pointer plus an offset are not
tracked; the compiler's frame warnings cover those. Optional symbol substrings print per-function rows.
"""
import re, sys, collections
fn = None
insns = collections.defaultdict(list)
addrs = collections.defaultdict(list)
start = {}
for line in open(sys.argv[1]):
    m = re.match(r'^([0-9a-f]+) <(.+)>:$', line)
    if m:
        fn = m.group(2); start[fn] = int(m.group(1), 16); continue
    m = re.match(r'^\s*([0-9a-f]+):\s+(.*)$', line)
    if m and fn:
        insns[fn].append(m.group(2).strip()); addrs[fn].append(int(m.group(1), 16))
off_re = re.compile(r'\[r10 ([+-]) (0x[0-9a-f]+|\d+)\]')
tot = collections.Counter()
rows = []
bad = []
for f, L in insns.items():
    lo = hi = None; above_ld = above_st = 0; above_st_nocall = 0; derived = []
    for i, s in enumerate(L):
        m = off_re.search(s)
        if m:
            k = int(m.group(2), 0) * (1 if m.group(1) == '+' else -1)
            lo = k if lo is None else min(lo, k); hi = k if hi is None else max(hi, k)
            op = s.split()[0]
            if k >= 0:
                if op.startswith('ldx'):
                    above_ld += 1; bad.append((f, i, s))
                else:
                    above_st += 1
                    ok = False; j = i + 1; steps = 0
                    A = addrs[f]
                    while j < len(L) and steps < 60:
                        n = L[j]; steps += 1
                        if n.startswith('call'): ok = True; break
                        if n.startswith('exit'): break
                        mj = re.match(r'ja [+-]0x[0-9a-f]+ <.*\+(0x[0-9a-f]+)>', n)
                        if mj:
                            j = A.index(start[f] + int(mj.group(1), 16)); continue
                        j += 1
                    if not ok:
                        above_st_nocall += 1; bad.append((f, i, s + '  [store not followed by call]'))
            tot['direct'] += 1
        m = re.match(r'mov64 (r\d+), r10$', s)
        if m:
            r = m.group(1); k = 0
            for s2 in L[i + 1:i + 8]:
                m2 = re.match(r'add64 ' + r + r', (-?(?:0x[0-9a-f]+|\d+))$', s2)
                if m2:
                    k += int(m2.group(1), 0); break
                if re.match(r'\w+ ' + r + r'\b', s2):
                    break
            derived.append(k)
            tot['derived'] += 1
            if k >= 0:
                bad.append((f, i, f'derived pointer r10{k:+d}'))
    if lo is not None or derived:
        rows.append((f, lo, hi, above_ld, above_st, above_st_nocall, min(derived) if derived else None, max(derived) if derived else None))
print('functions touching r10:', len(rows), ' direct accesses:', tot['direct'], ' derived ptrs:', tot['derived'])
print('min direct offset:', min(r[1] for r in rows if r[1] is not None))
print('max direct offset:', max(r[2] for r in rows if r[2] is not None))
print('loads above r10 (k>=0):', sum(r[3] for r in rows))
print('stores above r10:', sum(r[4] for r in rows), ' of which not followed by a call on the straight-line path (following ja, 60 insns, no exit):', sum(r[5] for r in rows))
print('max positive store offset:', max((r[2] for r in rows if r[4]), default=None))
dv = [r for r in rows if r[6] is not None]
print('derived pointer offsets: min', min(r[6] for r in dv), 'max', max(r[7] for r in dv))
print('functions with an access below -4096:', sum(1 for r in rows if r[1] is not None and r[1] < -4096))
for b in bad[:40]:
    print('FLAG', b)
if len(sys.argv) > 2:
    for r in rows:
        if any(p in r[0] for p in sys.argv[2:]):
            print('FN', r)
