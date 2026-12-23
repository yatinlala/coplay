"""Tests random controls, ads and outages on two live Peacock windows. Usage: soak.py SEED ACTIONS.

After each action, checks that both sides have the same mode and position and, while paused,
that both display the same picture. Writes soakSEED.log, traces and
screenshots to this directory. Scrubber clicks near the ends can miss by about 40 s."""
import os
import json,random,subprocess,sys,time,socket
os.chdir(os.path.dirname(os.path.abspath(__file__)))
seed=int(sys.argv[1]); N=int(sys.argv[2]); rnd=random.Random(seed); out=open(f'soak{seed}.log','a',buffering=1)
def say(*a): print(time.strftime('%H:%M:%S'),*a,file=out)
def js(code,timeout=60):
    s=socket.socket(socket.AF_UNIX); s.settimeout(timeout); s.connect('sock'); s.sendall(code.encode()); s.shutdown(socket.SHUT_WR); d=b''
    while (c:=s.recv(65536)): d+=c
    d=d.decode()
    if d.startswith('ERR'): raise RuntimeError(d[:200])
    try: return json.loads(d)
    except Exception: return d
def state():
    # Over Wi-Fi a reply can be delayed by seconds, so that the two readings are not comparable.
    for _ in range(5):
        r=js('const t=Date.now(),[x,y]=await Promise.all([store.read(store.A),store.read(store.B)]),s=await store.stat();return JSON.stringify([[x,y,s],Date.now()-t])')
        if r[1]<700: break
    return r[0]
def settle(want,limit=90):
    """Waits until both sides report the same stable mode. Ads extend the time limit."""
    t=time.time(); ok=t; adtime=0; sawad=False; nudged=0
    while True:
        a,b,s=state(); ad=any(x['ad'] for x in s) or a['ad'] or b['ad']
        # Synchronization must restart automatically soon after an outage.
        if any(x['sync']!='stopped' for x in s): ok=time.time()
        if any(x['phase']!='connected' for x in s) or time.time()-ok>15: return 'STOPPED '+json.dumps(s),sawad,time.time()-t
        if not ad and s[0]['sync']==s[1]['sync']==want: return None,sawad,time.time()-t-adtime
        if ad:
            sawad=True
            # A paused ad continues only after the viewer presses play.
            for i,x in enumerate(s):
                if x['ad']=='held' and time.time()-nudged>6: nudged=time.time(); press('AB'[i],'play-button',quiet=True); want=globals()['want']='playing'; say('  pressed play on held ad','AB'[i])
            adtime+=.5
        time.sleep(.5)
        if ('raw' not in a or 'raw' not in b) and time.time()-t>45: return 'PEACOCK ERROR',sawad,time.time()-t
        if time.time()-t>limit+(400 if sawad else 0): return f'TIMEOUT want {want} '+json.dumps([a,b,s]),sawad,time.time()-t
def press(w,id,quiet=False):
    try: js(f"await store.btn(store.{w},'{id}');return 1")
    except Exception as e:
        if not quiet: say('  press failed',w,id,str(e)[:100]); 
        raise
def picture():
    if TWO: return 'dark' # vm.sh can capture only the virtual machine's screen.
    subprocess.run(['./vm.sh','move','.5','.285']); time.sleep(.2)
    subprocess.run(['./vm.sh','shot','soak']); 
    v=[]
    w,h=map(int,subprocess.run(['magick','identify','-format','%w %h','soak.png'],capture_output=True,text=True,check=True).stdout.split())
    # The video area of each window, if the two windows fill the left and right half of the screen.
    for x in (.031,.531):
        d=subprocess.run(['magick','soak.png','-crop',f'{w*.435:.0f}x{h*.314:.0f}+{w*x:.0f}+{h*.318:.0f}','+repage','-colorspace','Gray','-resize','83x33!','-depth','8','gray:-'],capture_output=True).stdout
        m=sum(d)/len(d); v.append([c-m for c in d])
    x,y=v; den=(sum(a*a for a in x)*sum(b*b for b in y))**.5
    return f'{sum(a*b for a,b in zip(x,y))/den:.3f}' if den>20000 else 'dark'
def heal():
    say('  PEACOCK ERROR: reloading and pairing again')
    js("await Promise.all([store.A,store.B].map(p=>p.reload({waitUntil:'domcontentloaded'}).catch(()=>{})));return 1",90); time.sleep(12)
    js(open('pair.js').read(),90); time.sleep(3)
    for _ in range(400):
        x=state()[2]
        if x[0]['sync']==x[1]['sync'] and x[0]['sync'] in ('playing','paused') and not x[0]['ad'] and not x[1]['ad']: return x[0]['sync']
        for i,y in enumerate(x):
            if y['ad']=='held': press('AB'[i],'play-button',quiet=True)
        time.sleep(1)
    return 'playing'
TWO=js('return !!store.panels'); bad=0; want='playing' if state()[2][0]['sync']=='playing' else 'paused'; ads=0; gaps=[]
def keep(n):
    time.sleep(.2)
    for i in (0,1):
        try: open(f'tr{seed}_{n}_{"AB"[i]}.txt','w').write('\n'.join(js(f"return JSON.stringify((await store.ask({i},{{action:'trace'}})).trace||[])")[-150:]))
        except Exception as e: say('  no trace',e)
for n in range(N):
    w=rnd.choice('AB'); a,b,s=state()
    if 'raw' not in a or 'raw' not in b: want=heal(); a,b,s=state()
    pos=s[0].get('pos') or 0; top=js("return store.A.evaluate(()=>+document.querySelector('input[data-testid=scrubber-bar]')?.max||0)") or 3000
    act=rnd.choices(['toggle','rew','fwd','pick','far','burst','resync','offline','cross','idle'],[5,3,3,5,2,3,1,2,2,3])[0]
    if pos>top-240: act='back'
    target=None; desc=act
    try:
        if act=='toggle': press(w,'pause-button' if want=='playing' else 'play-button'); want='paused' if want=='playing' else 'playing'
        elif act in('rew','fwd'): press(w,'seek-rewind-button' if act=='rew' else 'seek-forward-button'); target=max(0,pos+(10 if act=='fwd' else -10))
        elif act in('pick','far','back'):
            t=pos+rnd.uniform(-120,120) if act=='pick' else rnd.uniform(20,top-400) if act=='far' else 60
            t=max(5,min(top-300,t)); js(f'return JSON.stringify(await store.click(store.{w},{t:.0f}))'); target=t; desc+=f'->{t:.0f}'
        elif act=='burst':
            for _ in range(rnd.randint(2,5)): press(rnd.choice('AB'),rnd.choice(['seek-rewind-button','seek-forward-button'])); 
        elif act=='cross': js("await Promise.all([store.btn(store.A,'seek-forward-button'),store.btn(store.B,'seek-rewind-button')]);return 1")
        elif act=='resync': js(f"await store.ask({'AB'.index(w)},{{action:'sync'}});return 1")
        elif act=='offline':
            js(f"const c=await store.{w}.context().newCDPSession(store.{w});await c.send('Network.enable');await c.send('Network.emulateNetworkConditions',{{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0}});await wait({rnd.randint(2,20)*1000});await c.send('Network.emulateNetworkConditions',{{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1}});await c.detach();return 1")
    except Exception as e:
        x=state(); say(n,w,desc,'ACTION FAILED',str(e)[:120],json.dumps(x[2]))
        if any(q['ad'] for q in x[2]): want='playing'
    time.sleep(.6); err,ad,took=settle(want); ads+=ad
    if err and 'TIMEOUT' in err and state()[2][0]['sync'] in ('playing','paused'): want=state()[2][0]['sync']
    if err: keep(n); bad+=1; say(n,w,desc,'!!',err); TWO or subprocess.run(['./vm.sh','shot',f'bad{seed}_{n}'])
    if err and 'STOPPED' in err:
        try: js("await store.ask(0,{action:'sync'});return 1"); time.sleep(3); err,_,_=settle(want); say('  after resync',err); 
        except Exception as e: say('  resync failed',e)
        if err and 'STOPPED' in err: say('giving up'); break
    time.sleep(rnd.choice([3,5,8,20]))
    a,b,s=state(); d=(s[0].get('pos') or 0)-(s[1].get('pos') or 0)
    g=d; flags=[]
    if abs(g)>.35: flags.append('GAP')
    if a.get('ui') is not None and b.get('ui') is not None and want=='playing' and abs(a.get('ui')-b.get('ui'))>1: flags.append('UI-DIFF')
    for x,q in ((a,s[0]),(b,s[1])):
        if x.get('ui') is not None and want=='playing' and abs(x.get('ui')+.5-(q.get('pos') or 0))>2.5: flags.append('POS-VS-UI')
    if target and not ad and act in('pick','far','back') and abs((s[0].get('pos') or 0)-target)>(60): flags.append(f'TARGET {target:.0f}')
    pic=''
    if want=='paused' and not any(q['ad'] for q in s):
        pic=picture()
        if pic!='dark' and float(pic)<.9: flags.append('PICTURE'); subprocess.run(['cp','soak.png',f'pic{seed}_{n}.png'])
    if flags: keep(n)
    if set(flags)=={'POS-VS-UI'}: flags=[]
    bad+=bool(flags); gaps.append(abs(g))
    say(n,w,desc,want,f"{took:.1f}s",'ad' if ad else '',f"pos {s[0].get("pos") or 0:.2f} gap {g:+.3f} raw {a.get("raw") or 0:.1f}/{b.get("raw") or 0:.1f} ui {a.get('ui')}/{b.get('ui')} {pic}",*(['!! '+' '.join(flags)] if flags else []))
gaps.sort(); say('DONE actions',len(gaps),'problems',bad,'ads',ads,'median gap',gaps[len(gaps)//2],'max',gaps[-1])
