# Prints state changes between two times. Usage: echo 'return store.log' | python3 cdp.py > l.json; python3 events.py 01:00:00 01:05:00 [all]
import json,time,sys
L=[r for r in json.load(open('l.json')) if not isinstance(r,str)]
p=None
for a,b,s in L:
    if not s or 'paused' not in a or 'paused' not in b or 'pos' not in s[0]: continue
    h=time.strftime('%H:%M:%S',time.localtime(a['t']))
    k=(s[0]['sync'],s[1]['sync'],s[0]['ad'],s[1]['ad'],a['raw'] if a['paused'] else 0,b['raw'] if b['paused'] else 0,a['paused'],b['paused'],a['seeking'],b['seeking'],round(s[0].get('pos') or 0),round(s[1].get('pos') or 0)) if len(sys.argv)<4 else None
    if sys.argv[1]<h<sys.argv[2] and (k is None or k!=p): print(h+f"{a['t']%1:.2f}"[1:],f"A {a['raw']:.2f}/{a['ui']}{'P' if a['paused'] else ''}{'s' if a['seeking'] else ''} pos {(s[0].get('pos') or 0):.2f} | B {b['raw']:.2f}/{b['ui']}{'P' if b['paused'] else ''}{'s' if b['seeking'] else ''} pos {(s[1].get('pos') or 0):.2f} | {s[0]['sync']},{s[0]['ad']} {s[1]['sync']},{s[1]['ad']}")
    p=k
