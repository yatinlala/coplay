"""Long paired playback on live Peacock: long.py NAME MINUTES, after pair.js.

Counts time only while both are really in sync. Dismisses error pages. store.ep
must reopen the episode from its list, e.g. by clicking its title."""
import json,os,subprocess,sys,time
os.chdir(os.path.dirname(os.path.abspath(__file__)))
name,mins=sys.argv[1],float(sys.argv[2]); end=time.time()+mins*60; out=open(f'long_{name}.log','a',buffering=1)
def say(*a): print(time.strftime('%H:%M:%S'),*a,file=out)
def js(c): return subprocess.run(['python3','cdp.py'],input=c,capture_output=True,text=True,timeout=60).stdout.strip()
Q=r"""const r=await Promise.all([store.A,store.B].map(p=>p.evaluate(()=>{const v=document.querySelector('video');const t=document.body.innerText;return {raw:v?.currentTime??null,paused:v?.paused??null,err:/something went wrong|playback error/i.test(t),txt:/something went wrong|playback error/i.test(t)?t.slice(0,300):'',asset:/watch\/asset/.test(location.pathname),q:document.querySelector('video')?.getVideoPlaybackQuality?.().droppedVideoFrames}})));return JSON.stringify([r,await store.stat()])"""
good=ads=other=0; errs=0; last=time.time(); key=None; gaps=[]; stretch=best=0; inerr=[0,0]; restarts=0
while time.time()<end:
    try: r,s=json.loads(js(Q))
    except Exception as e: say('read failed',str(e)[:80]); time.sleep(3); last=time.time(); continue
    now=time.time(); dt=now-last; last=now
    modes=[x['sync'] for x in s]; ad=any(x['ad'] for x in s)
    playing=modes==['playing','playing'] and not ad and not any(x['paused'] in (None,True) for x in r)
    if playing:
        g=abs((s[0]['pos'] or 0)-(s[1]['pos'] or 0)); gaps.append(g); good+=dt; stretch+=dt; best=max(best,stretch)
        if g>.35: say('GAP %.2f'%g,s)
    elif ad: ads+=dt
    else: other+=dt; stretch=0
    k=(modes,[x['ad'] for x in s],[x['phase'] for x in s],[x['err'] for x in r],[x['raw'] is None for x in r])
    if k!=key: say(*k,[round(x['raw'] or 0) for x in r],[x['err'] for x in s]); key=k
    for i in (0,1):
        if r[i]['err']:
            if not inerr[i]: errs+=1; inerr[i]=now; say('PEACOCK ERROR','AB'[i],r[i]['txt'].replace('\n',' | '))
            js("await store.%s.getByRole('button',{name:/dismiss/i}).click({timeout:4000}).catch(()=>{});return 1"%'AB'[i])
        else: inerr[i]=0
        if r[i]['asset']: say('on the episode list, opening it again','AB'[i]); js("await store.ep(store.%s).catch(()=>{});await wait(5000);return 1"%'AB'[i])
        if s[i]['ad']=='held': say('held ad, pressing play','AB'[i]); js("await store.btn(store.%s,'play-button').catch(()=>{});return 1"%'AB'[i])
    time.sleep(2)
gaps.sort(); n=len(gaps)
say(f'DONE in-sync playing {good/60:.1f} min, ads {ads/60:.1f}, other {other/60:.1f}; longest stretch {best/60:.1f}; errors {errs}; gap median {gaps[n//2]:.3f} p99 {gaps[int(n*.99)]:.3f} max {gaps[-1]:.3f}' if n else 'DONE nothing in sync')
