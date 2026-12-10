#!/usr/bin/env python3
# Self-contained (python3 + curl only). Also fetches per-train delays from Mini Tokyo 3D (/tid).
# Fetch 西武新宿線 / 西武拝島線 operation status from Yahoo!路線情報 (data: レスキューナウ) and print the SetPageData value as JSON.
import re, json, subprocess, sys, os, time, urllib.request
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
# usage: fetch_status.py OUT.json [PREV_STATUS.json]
# PREV_STATUS.json = the status.json currently published on the site; used as fallback when a source fails
# (per-train delays are reused only while < MAX_STALE_MIN old, measured from their ORIGINAL trainsAt).
OUT=sys.argv[1] if len(sys.argv)>1 else "status.json"
PREV=None
if len(sys.argv)>2:
    try: PREV=json.load(open(sys.argv[2]))
    except Exception as e: print("no previous status: %s"%e,file=sys.stderr)
MAX_STALE_MIN=15
LINES = [("西武新宿線", 86), ("西武拝島線", 93)]
def fetch(n):
    return subprocess.run(["curl","-sL","-m","25","-A",UA,f"https://transit.yahoo.co.jp/diainfo/{n}/0"],capture_output=True).stdout.decode("utf-8","replace")
def strip(s): return re.sub(r"\s+"," ",re.sub(r"<[^>]+>","",s)).strip()
out=[]; stamp=""; yahoo_ok=True
for name,n in LINES:
    h=fetch(n)
    m=re.search(r'id="mdServiceStatus">.*?<dt>(.*?)</dt>\s*<dd[^>]*>(.*?)</dd>',h,re.S)
    if not m:
        print(f"parse failed for {name}",file=sys.stderr); yahoo_ok=False; break
    st=strip(m.group(1)); detail=strip(m.group(2))
    t=re.search(r'"updateTimeText":"([^"]+)"',h)
    if t and not stamp: stamp=t.group(1)   # e.g. "12月10日 20時23分" (JST)
    if st=="平常運転": detail=""; delay=0
    else:
        d=re.findall(r'(\d+)分',detail); delay=int(d[0]) if d else 0   # 0 = not stated
    out.append({"line":name,"status":st,"detail":detail,"delayMin":delay})
import datetime
if not yahoo_ok:
    if PREV and PREV.get("lines"): out=PREV["lines"]; stamp=None   # keep previous lines + their old updatedAt (page flags them stale)
    else: sys.exit("Yahoo fetch failed and no previous status")
jst=datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))
mm=re.match(r"(\d+)月(\d+)日 (\d+)時(\d+)分",stamp) if stamp else None
if mm:
    mo,d,h,mi=map(int,mm.groups()); y=jst.year if mo<=jst.month else jst.year-1
    iso=f"{y:04d}-{mo:02d}-{d:02d}T{h:02d}:{mi:02d}:00+09:00"
elif stamp is None:
    iso=PREV.get("updatedAt","")
else:
    iso=jst.strftime("%Y-%m-%dT%H:%M:00+09:00")

# Per-train delays: Mini Tokyo 3D keyless endpoint, [{"id":"Seibu.Shinjuku.135","delay":60000}, ...] (delay in ms).
# Keys: "Shinjuku.135" / "Haijima.5401" -> delay minutes (rounded).
# Robustness: retries with backoff (curl, then urllib), browser-like UA; on total failure reuse the last good
# result cached in last_trains.json if it is < MAX_STALE_MIN old. Output extras (backward compatible):
#   trainsAt    ISO time (JST) of the per-train data ("" if none)
#   trainsStale true when the data is a cached copy (the fetch failed this time)
TID="https://mini-tokyo.appspot.com/tid"
def get_tid():
    last=None
    for attempt in range(4):
        if attempt: time.sleep(2*attempt)   # 2s, 4s, 6s backoff
        try:
            if attempt%2==0:
                r=subprocess.run(["curl","-sL","--fail","-m","20","-A",UA,"-H","Accept: application/json",TID],capture_output=True)
                if r.returncode!=0: raise RuntimeError("curl rc=%d"%r.returncode)
                raw=r.stdout.decode("utf-8","replace")
            else:
                req=urllib.request.Request(TID,headers={"User-Agent":UA,"Accept":"application/json"})
                raw=urllib.request.urlopen(req,timeout=20).read().decode("utf-8","replace")
            data=json.loads(raw)
            if not isinstance(data,list): raise ValueError("unexpected json")
            return data
        except Exception as e:
            last=e; print("tid attempt %d failed: %s"%(attempt+1,e),file=sys.stderr)
    return None
def now_iso():
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime("%Y-%m-%dT%H:%M:%S+09:00")
trains={}; trainsAt=""; stale=False
data=get_tid()
if data is not None:
    for x in data:
        m=re.fullmatch(r"Seibu\.(Shinjuku|Haijima)\.(\d+)",x.get("id","") if isinstance(x,dict) else "")
        if m and isinstance(x.get("delay"),(int,float)):
            trains[m.group(1)+"."+m.group(2)]=int(round(x["delay"]/60000))
    trainsAt=now_iso()
else:
    try:
        c=PREV or {}
        age=(jst-datetime.datetime.fromisoformat(c["trainsAt"])).total_seconds()/60
        if 0<=age<=MAX_STALE_MIN and isinstance(c.get("trains"),dict) and c["trains"]:
            trains=c["trains"]; trainsAt=c["trainsAt"]; stale=True
            print("using previous trains (%.1f min old)"%age,file=sys.stderr)
        else: print("previous trains too old (%.1f min)"%age,file=sys.stderr)
    except Exception as e: print("no usable previous trains: %s"%e,file=sys.stderr)
res={"updatedAt":iso,"lines":out,"trains":trains,"trainsAt":trainsAt,"trainsStale":stale,"generatedAt":now_iso()}
tmp=OUT+".tmp"; json.dump(res,open(tmp,"w"),ensure_ascii=False); os.replace(tmp,OUT)
print(json.dumps(res,ensure_ascii=False)[:300])
