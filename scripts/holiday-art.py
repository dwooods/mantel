"""
Mantel's holiday art (David, 2026-11-28): original drawings, made by this script, not copied from any set.
Each theme gets <key>-left.svg and <key>-right.svg (corner scenes, 300x170) and <key>-edge.svg (a 320x44 tile
that repeats seamlessly along the bottom edge). Run from the repo root:  python3 scripts/holiday-art.py
It writes public/themes/; add --sheet to also write public/themes/all.html, a page showing every piece.
"""
import math, os, sys
OUT=os.path.join("public","themes")
os.makedirs(OUT, exist_ok=True)
def f(v): return f"{v:.1f}"
def svg(w,h,body): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}">{body}</svg>'
def save(name,w,h,body): open(os.path.join(OUT,name),"w").write(svg(w,h,body))
# ---------- primitives
def maple(cx,cy,s,rot,fill,edge):
    pts=[]
    for i in range(10):
        a=math.radians(rot-90+i*36); r=s*(1.0 if i%2==0 else 0.62)
        if i in (4,6): r*=0.8
        pts.append((cx+r*math.cos(a), cy+r*math.sin(a)))
    a=math.radians(rot+90)
    return (f'<path d="M'+" L".join(f"{f(x)} {f(y)}" for x,y in pts)+f'Z" fill="{fill}" stroke="{edge}" stroke-width="{f(s*0.08)}" stroke-linejoin="round"/>'
            f'<path d="M{f(cx)} {f(cy)} L{f(cx+s*0.9*math.cos(a))} {f(cy+s*0.9*math.sin(a))}" stroke="{edge}" stroke-width="{f(s*0.12)}" stroke-linecap="round"/>')
def oval(cx,cy,l,w,rot,fill,edge,vein=True):
    v=f'<path d="M0 {f(-l/2+2)} L0 {f(l/2)}" stroke="{edge}" stroke-width="1"/>' if vein else ""
    return f'<g transform="translate({f(cx)} {f(cy)}) rotate({rot})"><path d="M0 {f(-l/2)} C{f(w/2)} {f(-l/4)} {f(w/2)} {f(l/4)} 0 {f(l/2)} C{f(-w/2)} {f(l/4)} {f(-w/2)} {f(-l/4)} 0 {f(-l/2)}Z" fill="{fill}" stroke="{edge}" stroke-width="1.3"/>{v}</g>'
def circle(cx,cy,r,fill,edge,sw=1.2): return f'<circle cx="{f(cx)}" cy="{f(cy)}" r="{f(r)}" fill="{fill}" stroke="{edge}" stroke-width="{sw}"/>'
def star(cx,cy,r,fill,edge,rot=0,inner=0.45):
    pts=[]
    for i in range(10):
        a=math.radians(rot-90+i*36); rr=r if i%2==0 else r*inner
        pts.append((cx+rr*math.cos(a), cy+rr*math.sin(a)))
    return '<path d="M'+" L".join(f"{f(x)} {f(y)}" for x,y in pts)+f'Z" fill="{fill}" stroke="{edge}" stroke-width="1.2" stroke-linejoin="round"/>'
def heart(cx,cy,s,fill,edge,rot=0):
    return f'<g transform="translate({f(cx)} {f(cy)}) rotate({rot}) scale({f(s/10)})"><path d="M0 9 C-2 7 -10 2 -10 -3 C-10 -8 -4 -10 0 -5 C4 -10 10 -8 10 -3 C10 2 2 7 0 9Z" fill="{fill}" stroke="{edge}" stroke-width="{f(12/s)}" stroke-linejoin="round"/></g>'
def clover(cx,cy,s,fill,edge,rot=0,four=False):
    n=4 if four else 3; g=""
    for i in range(n):
        g+=heart(0,-s*0.55,s*0.62,fill,edge,0).replace('translate(0.0 ','translate(0.0 ') if False else ""
        a=360/n*i
        g+=f'<g transform="rotate({a})">'+heart(0,-s*0.42,s*0.5,fill,edge,0)+'</g>'
    return f'<g transform="translate({f(cx)} {f(cy)}) rotate({rot})"><path d="M0 0 Q{f(s*0.3)} {f(s*0.6)} {f(s*0.15)} {f(s*1.1)}" stroke="{edge}" stroke-width="{f(max(1.2,s*0.12))}" fill="none" stroke-linecap="round"/>{g}</g>'
def pumpkin(cx,base,w,h,body="#ec8a2c",rib="#b85b12"):
    o=""
    for dx,rw in [(-0.36,0.30),(0.36,0.30),(-0.18,0.36),(0.18,0.36),(0,0.38)]:
        o+=f'<ellipse cx="{f(cx+dx*w)}" cy="{f(base-h/2)}" rx="{f(rw*w)}" ry="{f(h/2)}" fill="{body}" stroke="{rib}" stroke-width="2"/>'
    k=w/110
    o+=f'<path d="M{f(cx-2*k)} {f(base-h+3)} C{f(cx-3*k)} {f(base-h-8*k)} {f(cx+2*k)} {f(base-h-14*k)} {f(cx+9*k)} {f(base-h-15*k)}" stroke="#6b7a2e" stroke-width="{f(max(2,5*k))}" fill="none" stroke-linecap="round"/>'
    o+=f'<path d="M{f(cx+3*k)} {f(base-h-4*k)} c {f(10*k)} {f(-10*k)} {f(22*k)} {f(-4*k)} {f(18*k)} {f(6*k)} c {f(-8*k)} {f(2*k)} {f(-14*k)} 0 {f(-18*k)} {f(-6*k)}z" fill="#7d9a3a" stroke="#4e6220" stroke-width="1.3"/>'
    return o
def jack(cx,base,w,h):
    o=pumpkin(cx,base,w,h)
    cy=base-h/2
    o+=f'<path d="M{f(cx-w*0.22)} {f(cy-h*0.12)} l{f(w*0.08)} {f(-h*0.14)} l{f(w*0.08)} {f(h*0.14)}z M{f(cx+w*0.06)} {f(cy-h*0.12)} l{f(w*0.08)} {f(-h*0.14)} l{f(w*0.08)} {f(h*0.14)}z" fill="#3a2410"/>'
    o+=f'<path d="M{f(cx-w*0.24)} {f(cy+h*0.06)} Q{f(cx)} {f(cy+h*0.32)} {f(cx+w*0.24)} {f(cy+h*0.06)} l{f(-w*0.06)} {f(h*0.06)} l{f(-w*0.05)} {f(-h*0.05)} l{f(-w*0.06)} {f(h*0.07)} l{f(-w*0.06)} {f(-h*0.07)} l{f(-w*0.05)} {f(h*0.05)}z" fill="#3a2410"/>'
    return o
def wheat(x,base,h,lean):
    o=f'<path d="M{x} {base} Q{f(x+lean/2)} {f(base-h/2)} {f(x+lean)} {f(base-h)}" stroke="#b8862f" stroke-width="2.4" fill="none"/>'
    for i in range(6):
        t=0.62+i*0.06; px=x+lean*t; py=base-h*t
        for side in (-1,1):
            o+=f'<ellipse cx="{f(px+side*4)}" cy="{f(py)}" rx="3" ry="6.5" transform="rotate({side*30} {f(px+side*4)} {f(py)})" fill="#e2b04a" stroke="#a87623" stroke-width="1"/>'
    return o+f'<ellipse cx="{f(x+lean)}" cy="{f(base-h-4)}" rx="3" ry="7" fill="#e2b04a" stroke="#a87623" stroke-width="1"/>'
def pie(cx,base,w):
    h=w*0.32
    return (f'<path d="M{f(cx-w/2)} {f(base-h*0.55)} L{f(cx-w*0.42)} {base} L{f(cx+w*0.42)} {base} L{f(cx+w/2)} {f(base-h*0.55)}Z" fill="#d8dde3" stroke="#8b939c" stroke-width="2"/>'
            f'<ellipse cx="{f(cx)}" cy="{f(base-h*0.55)}" rx="{f(w/2)}" ry="{f(h*0.45)}" fill="#d78b3a" stroke="#9a5a1e" stroke-width="2"/>'
            f'<ellipse cx="{f(cx)}" cy="{f(base-h*0.58)}" rx="{f(w*0.38)}" ry="{f(h*0.30)}" fill="#c06a22"/>'
            +"".join(circle(cx+w*0.47*math.cos(math.radians(a)), base-h*0.55+h*0.42*math.sin(math.radians(a)), w*0.045,"#e7a95a","#9a5a1e",1) for a in range(0,360,24))
            +f'<path d="M{f(cx-6)} {f(base-h*0.62)} c 6 -6 14 -6 18 0 c -6 5 -12 5 -18 0z" fill="#fbf5ea" stroke="#c9b9a0" stroke-width="1"/>')
def tree(cx,base,h):
    w=h*0.62; o=f'<rect x="{f(cx-h*0.06)}" y="{f(base-h*0.14)}" width="{f(h*0.12)}" height="{f(h*0.14)}" fill="#7a4b22" stroke="#4e2f12" stroke-width="1.2"/>'
    for i,(t,ww) in enumerate([(0.14,1.0),(0.42,0.78),(0.66,0.55)]):
        yb=base-h*t; yt=yb-h*0.36
        o+=f'<path d="M{f(cx-w*ww/2)} {f(yb)} L{f(cx)} {f(yt)} L{f(cx+w*ww/2)} {f(yb)} Q{f(cx)} {f(yb+6)} {f(cx-w*ww/2)} {f(yb)}Z" fill="#2f8a4a" stroke="#1d5c30" stroke-width="1.6" stroke-linejoin="round"/>'
    for (dx,dy,c) in [(-0.18,0.24,"#d93a32"),(0.15,0.30,"#f2c230"),(-0.08,0.46,"#3a7fd0"),(0.12,0.55,"#d93a32"),(-0.02,0.70,"#f2c230"),(0.2,0.18,"#3a7fd0")]:
        o+=circle(cx+dx*w, base-h*dy, h*0.035, c, "#00000055", 0.8)
    return o+star(cx, base-h*1.02, h*0.08, "#f5c52a", "#a87a00")
def gift(x,base,w,h,box,ribbon):
    return (f'<rect x="{f(x)}" y="{f(base-h)}" width="{f(w)}" height="{f(h)}" rx="2" fill="{box}" stroke="#00000055" stroke-width="1.4"/>'
            f'<rect x="{f(x+w/2-w*0.08)}" y="{f(base-h)}" width="{f(w*0.16)}" height="{f(h)}" fill="{ribbon}"/>'
            f'<rect x="{f(x)}" y="{f(base-h*0.62)}" width="{f(w)}" height="{f(h*0.14)}" fill="{ribbon}"/>'
            f'<path d="M{f(x+w/2)} {f(base-h)} c {f(-w*0.3)} {f(-h*0.35)} {f(-w*0.4)} {f(-h*0.05)} 0 0 c {f(w*0.3)} {f(-h*0.35)} {f(w*0.4)} {f(-h*0.05)} 0 0z" fill="{ribbon}" stroke="#00000044" stroke-width="1"/>')
def pine_sprig(cx,cy,l,rot):
    o=f'<g transform="translate({f(cx)} {f(cy)}) rotate({rot})"><path d="M0 0 L{f(l)} 0" stroke="#5a4020" stroke-width="2"/>'
    for i in range(1,int(l/4)):
        x=i*4
        o+=f'<path d="M{x} 0 l4 -6 M{x} 0 l4 6" stroke="#2f7a44" stroke-width="2" stroke-linecap="round"/>'
    return o+"</g>"
def holly(cx,cy,s):
    return oval(cx-s*0.6,cy,s*1.6,s*0.7,-60,"#2f8a4a","#1d5c30")+oval(cx+s*0.6,cy,s*1.6,s*0.7,60,"#2f8a4a","#1d5c30")+circle(cx-s*0.15,cy-s*0.1,s*0.28,"#d93a32","#8a1c16",1)+circle(cx+s*0.2,cy+s*0.05,s*0.28,"#d93a32","#8a1c16",1)
def tulip(x,base,h,col,edge):
    return (f'<path d="M{x} {base} Q{f(x+3)} {f(base-h/2)} {x} {f(base-h*0.8)}" stroke="#4e8a32" stroke-width="2.6" fill="none"/>'
            +oval(x+7,base-h*0.3,h*0.42,h*0.14,35,"#6aa84f","#3f6e2a",False)
            +f'<path d="M{f(x-h*0.12)} {f(base-h*0.8)} Q{f(x-h*0.13)} {f(base-h*1.05)} {f(x-h*0.06)} {f(base-h*1.02)} L{x} {f(base-h*0.94)} L{f(x+h*0.06)} {f(base-h*1.02)} Q{f(x+h*0.13)} {f(base-h*1.05)} {f(x+h*0.12)} {f(base-h*0.8)} Q{x} {f(base-h*0.7)} {f(x-h*0.12)} {f(base-h*0.8)}Z" fill="{col}" stroke="{edge}" stroke-width="1.4" stroke-linejoin="round"/>')
def daisy(cx,cy,r,petal="#ffffff",edge="#b8b8c8",mid="#f2c230"):
    o=""
    for i in range(8): o+=oval(cx+r*0.55*math.cos(math.radians(i*45)),cy+r*0.55*math.sin(math.radians(i*45)),r*0.9,r*0.42,i*45+90,petal,edge,False)
    return o+circle(cx,cy,r*0.32,mid,"#b88a10",1)
def egg(cx,base,w,h,col,stripe,edge):
    cy=base-h/2
    return (f'<path d="M{f(cx)} {f(base-h)} C{f(cx+w*0.62)} {f(base-h)} {f(cx+w*0.55)} {base} {f(cx)} {base} C{f(cx-w*0.55)} {base} {f(cx-w*0.62)} {f(base-h)} {f(cx)} {f(base-h)}Z" fill="{col}" stroke="{edge}" stroke-width="1.6"/>'
            f'<path d="M{f(cx-w*0.42)} {f(cy)} q{f(w*0.14)} -6 {f(w*0.28)} 0 t{f(w*0.28)} 0 t{f(w*0.28)} 0" stroke="{stripe}" stroke-width="3" fill="none"/>'
            +circle(cx-w*0.15,cy-h*0.22,w*0.07,stripe,"none",0)+circle(cx+w*0.15,cy+h*0.2,w*0.07,stripe,"none",0))
def chick(cx,base,s):
    return (circle(cx,base-s*0.5,s*0.5,"#f7d64a","#c9a412",1.4)+circle(cx+s*0.2,base-s*1.05,s*0.32,"#f7d64a","#c9a412",1.4)
            +circle(cx+s*0.3,base-s*1.12,s*0.05,"#3a2a10","none",0)+f'<path d="M{f(cx+s*0.5)} {f(base-s*1.06)} l{f(s*0.18)} {f(s*0.05)} l{f(-s*0.18)} {f(s*0.06)}z" fill="#ee8a2a"/>'
            +oval(cx-s*0.15,base-s*0.55,s*0.5,s*0.28,-60,"#f2c230","#c9a412",False))
def flag_bunting_tri(x,y,w,h,col,edge): return f'<path d="M{f(x)} {f(y)} L{f(x+w)} {f(y)} L{f(x+w/2)} {f(y+h)}Z" fill="{col}" stroke="{edge}" stroke-width="1.2" stroke-linejoin="round"/>'
def burst(cx,cy,r,col,n=12):
    o=""
    for i in range(n):
        a=math.radians(i*360/n)
        o+=f'<path d="M{f(cx+r*0.25*math.cos(a))} {f(cy+r*0.25*math.sin(a))} L{f(cx+r*math.cos(a))} {f(cy+r*math.sin(a))}" stroke="{col}" stroke-width="2.4" stroke-linecap="round"/>'
        o+=circle(cx+r*1.1*math.cos(a),cy+r*1.1*math.sin(a),2,col,"none",0)
    return o
def bat(cx,cy,s,col="#3b2e4a"):
    return f'<g transform="translate({f(cx)} {f(cy)}) scale({f(s/20)})"><path d="M0 -3 C3 -8 6 -6 7 -4 C10 -9 16 -8 20 -2 C16 -3 14 0 13 3 C11 0 8 1 6 4 C4 1 2 2 0 5 C-2 2 -4 1 -6 4 C-8 1 -11 0 -13 3 C-14 0 -16 -3 -20 -2 C-16 -8 -10 -9 -7 -4 C-6 -6 -3 -8 0 -3Z" fill="{col}"/><circle cx="-1.5" cy="-2" r=".8" fill="#ffd34a"/><circle cx="1.5" cy="-2" r=".8" fill="#ffd34a"/></g>'
def ghost(cx,base,s):
    return (f'<path d="M{f(cx-s)} {f(base)} L{f(cx-s)} {f(base-s*1.3)} C{f(cx-s)} {f(base-s*2.4)} {f(cx+s)} {f(base-s*2.4)} {f(cx+s)} {f(base-s*1.3)} L{f(cx+s)} {f(base)} l{f(-s*0.4)} {f(-s*0.3)} l{f(-s*0.4)} {f(s*0.3)} l{f(-s*0.4)} {f(-s*0.3)} l{f(-s*0.4)} {f(s*0.3)} l{f(-s*0.4)} {f(-s*0.3)}Z" fill="#fbfbfd" stroke="#8d8aa8" stroke-width="1.6" stroke-linejoin="round"/>'
            +f'<ellipse cx="{f(cx-s*0.35)}" cy="{f(base-s*1.45)}" rx="{f(s*0.14)}" ry="{f(s*0.22)}" fill="#3a3550"/><ellipse cx="{f(cx+s*0.35)}" cy="{f(base-s*1.45)}" rx="{f(s*0.14)}" ry="{f(s*0.22)}" fill="#3a3550"/>')
def candy(cx,cy,s,col):
    return (f'<path d="M{f(cx-s*1.6)} {f(cy-s*0.6)} L{f(cx-s*0.8)} {f(cy)} L{f(cx-s*1.6)} {f(cy+s*0.6)}Z M{f(cx+s*1.6)} {f(cy-s*0.6)} L{f(cx+s*0.8)} {f(cy)} L{f(cx+s*1.6)} {f(cy+s*0.6)}Z" fill="{col}" stroke="#00000044" stroke-width="1"/>'
            +f'<ellipse cx="{f(cx)}" cy="{f(cy)}" rx="{f(s*0.9)}" ry="{f(s*0.62)}" fill="{col}" stroke="#00000044" stroke-width="1"/>')
def bottle_glass(cx,base,h):
    return (f'<path d="M{f(cx-h*0.22)} {f(base-h)} L{f(cx+h*0.22)} {f(base-h)} L{f(cx+h*0.05)} {f(base-h*0.45)} L{f(cx+h*0.05)} {f(base-h*0.08)} L{f(cx+h*0.2)} {base} L{f(cx-h*0.2)} {base} L{f(cx-h*0.05)} {f(base-h*0.08)} L{f(cx-h*0.05)} {f(base-h*0.45)}Z" fill="#fff6d0" stroke="#a9924a" stroke-width="1.4" stroke-linejoin="round"/>'
            +f'<path d="M{f(cx-h*0.17)} {f(base-h*0.88)} L{f(cx+h*0.17)} {f(base-h*0.88)} L{f(cx+h*0.05)} {f(base-h*0.5)} L{f(cx-h*0.05)} {f(base-h*0.5)}Z" fill="#f2c94c"/>')
# ---------- edges (vines). stem y(x) seamless over 320
EW,EH=320,44
def yv(x,amp=6,base=27): return base+amp*math.sin(2*math.pi*x/EW)
def stem(col,width=3,amp=6,base=27,phase=1):
    return f'<path d="M0 {f(yv(0,amp*phase,base))} '+" ".join(f"L{x} {f(yv(x,amp*phase,base))}" for x in range(4,EW+1,4))+f'" fill="none" stroke="{col}" stroke-width="{width}" stroke-linecap="round"/>'
def twin(col): return f'<path d="M0 27 '+" ".join(f"L{x} {f(27-4*math.sin(4*math.pi*x/EW))}" for x in range(4,EW+1,4))+f'" fill="none" stroke="{col}" stroke-width="1.4" opacity=".8"/>'
def edge_items(fn, xs):
    return "".join(fn(x, yv(x), i) for i,x in enumerate(xs))
LEAVES=[("#c8452c","#7f2614"),("#e09a2a","#9a6212"),("#b5651d","#6f3c0e"),("#d4702a","#8a4210"),("#8f9a3a","#4e6220")]
def T_thanksgiving():
    def it(x,y,i):
        side=-1 if i%2==0 else 1; f_,e=LEAVES[i%5]
        if i%3==1: return oval(x,y+side*7,19,9,-40 if side<0 else 40,f_,e)
        return maple(x,y+side*10,11,(-35 if side<0 else 145),f_,e)
    edge=stem("#7a4b22")+twin("#9a6a35")+edge_items(it,[18,46,78,104,132,166,196,226,258,290])+"".join(circle(x,yv(x)+2,2.6,"#a3311f","#6b1d12",.8) for x in (40,120,200,280))
    H=170
    left=wheat(40,H-12,110,-14)+wheat(54,H-12,124,4)+wheat(68,H-12,104,18)+pumpkin(120,H-6,112,76)+pumpkin(205,H-6,72,50,"#f2a53e","#bf7419")+oval(255,H-14,30,16,62,"#7d9a3a","#4e6220")+"".join(maple(x,y,s,r,*LEAVES[i%4]) for i,(x,y,s,r) in enumerate([(28,H-14,15,-20),(170,H-60,12,25),(262,H-40,13,40),(95,H-90,10,-35),(240,H-80,9,10)]))
    right=pie(110,H-6,120)+pumpkin(220,H-6,96,66)+oval(40,H-18,34,16,-60,"#7d9a3a","#4e6220")+"".join(maple(x,y,s,r,*LEAVES[i%4]) for i,(x,y,s,r) in enumerate([(30,H-48,14,-15),(170,H-80,12,30),(275,H-28,15,20),(70,H-100,10,-40),(268,H-95,11,5)]))+wheat(272,H-10,90,-10)
    return left,right,edge
def T_christmas():
    def it(x,y,i):
        if i%3==0: return circle(x,y+9,5,["#d93a32","#f2c230","#3a7fd0"][i%3 if i%3 else (i//3)%3],"#00000055",1)+f'<rect x="{f(x-2)}" y="{f(y+2)}" width="4" height="3" fill="#c9a43a"/>'
        if i%3==1: return circle(x-3,y-2,3,"#d93a32","#8a1c16",.8)+circle(x+3,y-1,3,"#d93a32","#8a1c16",.8)
        return ""
    sprigs="".join(pine_sprig(x,yv(x),26,(-20 if i%2 else 200)) for i,x in enumerate(range(0,EW,20)))
    edge=stem("#4e3a1e",2.4)+sprigs+edge_items(it,[10,30,70,90,130,150,190,210,250,270,300])
    H=170
    left=tree(80,H-4,150)+gift(130,H-4,56,40,"#d93a32","#f2c230")+gift(178,H-4,40,30,"#2f7fd0","#ffffff")+gift(150,H-44,34,24,"#3aa055","#d93a32")+holly(240,H-20,14)+"".join(star(x,y,5,"#f5c52a","#a87a00") for x,y in [(30,H-120),(200,H-110),(260,H-80)])
    right=gift(40,H-4,60,46,"#3aa055","#d93a32")+gift(102,H-4,44,34,"#d93a32","#ffffff")+tree(205,H-4,140)+holly(270,H-22,13)+"".join(star(x,y,5,"#f5c52a","#a87a00") for x,y in [(60,H-110),(130,H-90),(285,H-120)])
    return left,right,edge
def T_newyear():
    cols=["#e2a93b","#7b61d6","#e4567a","#3aa0d8","#45b07c"]
    def it(x,y,i):
        c=cols[i%5]
        return f'<rect x="{f(x-3)}" y="{f(y+ (6 if i%2 else -10))}" width="6" height="3" rx="1" fill="{c}" transform="rotate({(i*37)%90-45} {f(x)} {f(y)})"/>'+circle(x+8,y+(-8 if i%2 else 9),2,cols[(i+2)%5],"none",0)
    edge=stem("#e2a93b",2.4,7)+stem("#7b61d6",2,5,27,-1)+edge_items(it,range(10,EW,20))
    H=170
    left=burst(70,H-100,40,"#e2a93b")+burst(170,H-120,28,"#7b61d6")+burst(240,H-70,22,"#e4567a")+bottle_glass(60,H-4,60)+bottle_glass(95,H-4,52)+"".join(f'<rect x="{x}" y="{y}" width="7" height="3" rx="1" fill="{cols[i%5]}" transform="rotate({i*40} {x} {y})"/>' for i,(x,y) in enumerate([(140,H-20),(180,H-30),(210,H-15),(250,H-25),(30,H-40),(270,H-40)]))
    right=burst(220,H-100,42,"#3aa0d8")+burst(120,H-115,26,"#e2a93b")+burst(60,H-70,22,"#45b07c")+bottle_glass(240,H-4,56)+"".join(star(x,y,6,cols[i%5],"#00000033") for i,(x,y) in enumerate([(40,H-25),(100,H-35),(160,H-20),(190,H-50)]))
    return left,right,edge
def T_valentines():
    def it(x,y,i):
        side=-1 if i%2==0 else 1
        if i%3==2: return oval(x,y+side*7,16,8,-40 if side<0 else 40,"#6aa84f","#3f6e2a")
        return heart(x,y+side*9,8 if i%2 else 10,["#e0405f","#f07aa0","#c8243f"][i%3],"#8a1a30",(i*23)%40-20)
    edge=stem("#9a3a52",2.4)+twin("#d2869a")+edge_items(it,range(14,EW,24))
    H=170
    def rose(cx,cy,r): return circle(cx,cy,r,"#d8304f","#8a1a30",1.4)+f'<path d="M{f(cx-r*0.5)} {f(cy)} q{f(r*0.5)} {f(-r*0.8)} {f(r)} 0 q{f(-r*0.5)} {f(r*0.6)} {f(-r*0.7)} {f(-r*0.1)}" fill="none" stroke="#8a1a30" stroke-width="1.4"/>'+oval(cx-r*1.1,cy+r*0.8,r*1.2,r*0.6,-60,"#6aa84f","#3f6e2a",False)
    left=heart(80,H-55,48,"#e0405f","#8a1a30",-10)+heart(165,H-40,30,"#f07aa0","#a8304f",12)+rose(225,H-30,16)+rose(40,H-25,13)+"".join(heart(x,y,s,"#f7a8bf","#c8607e",r) for x,y,s,r in [(200,H-100,10,15),(30,H-110,8,-10),(260,H-90,7,20)])
    right=heart(210,H-55,50,"#c8243f","#7a1428",10)+heart(120,H-38,28,"#f07aa0","#a8304f",-15)+rose(60,H-28,16)+"".join(heart(x,y,s,"#f7a8bf","#c8607e",r) for x,y,s,r in [(90,H-100,9,-15),(150,H-110,7,10),(280,H-120,8,0)])
    return left,right,edge
def T_stpatricks():
    def it(x,y,i):
        side=-1 if i%2==0 else 1
        return clover(x,y+side*4,9 if i%3 else 11,"#3aa055","#1f6a35",(i*31)%60-30,four=(i==4))
    edge=stem("#2f6a35",2.4)+twin("#7cbf6a")+edge_items(it,range(16,EW,26))
    H=170
    def pot(cx,base,w):
        h=w*0.7
        return (f'<path d="M{f(cx-w/2)} {f(base-h)} Q{f(cx-w*0.62)} {f(base-h*0.4)} {f(cx-w*0.35)} {base} L{f(cx+w*0.35)} {base} Q{f(cx+w*0.62)} {f(base-h*0.4)} {f(cx+w/2)} {f(base-h)}Z" fill="#2b2b33" stroke="#111" stroke-width="1.6"/>'
                +f'<rect x="{f(cx-w*0.55)}" y="{f(base-h-6)}" width="{f(w*1.1)}" height="9" rx="4" fill="#3a3a44" stroke="#111" stroke-width="1.4"/>'
                +"".join(circle(cx+dx,base-h-8-dy,6,"#f2c230","#a87a00",1.2) for dx,dy in [(-14,0),(0,2),(14,0),(-7,8),(7,8),(0,14)]))
    def rainbow(cx,base,r):
        o=""
        for i,c in enumerate(["#e4483a","#ef8a2a","#f2c230","#4fae4a","#3a7fd0","#7b61d6"]):
            rr=r-i*6
            o+=f'<path d="M{f(cx-rr)} {base} A{f(rr)} {f(rr)} 0 0 1 {f(cx+rr)} {base}" fill="none" stroke="{c}" stroke-width="6"/>'
        return o
    left=rainbow(110,H-6,95)+pot(110,H-4,70)+clover(30,H-40,22,"#3aa055","#1f6a35",-15)+clover(250,H-30,18,"#4fae4a","#1f6a35",10,True)+clover(210,H-60,12,"#3aa055","#1f6a35",25)
    right=clover(70,H-45,26,"#3aa055","#1f6a35",-10,True)+clover(150,H-30,18,"#4fae4a","#1f6a35",15)+clover(230,H-55,22,"#3aa055","#1f6a35",-20)+"".join(circle(x,y,6,"#f2c230","#a87a00",1.2) for x,y in [(110,H-10),(122,H-8),(116,H-18),(270,H-12),(258,H-10)])
    return left,right,edge
def T_easter():
    flcols=[("#f2a7c8","#b8608a"),("#b9a3f0","#6f55c0"),("#ffe17a","#c9a412"),("#9fd6f2","#3a8ab8")]
    def it(x,y,i):
        side=-1 if i%2==0 else 1
        if i%2: return oval(x,y+side*7,16,8,-40 if side<0 else 40,"#6aa84f","#3f6e2a")
        p,e=flcols[(i//2)%4]
        return daisy(x,y+side*8,8,p,e)
    edge=stem("#4e8a32",2.4)+twin("#8cc06a")+edge_items(it,range(14,EW,24))
    H=170
    grass="".join(f'<path d="M{x} {H} q2 -14 {(x%3)-1+4} -{14+(x*7)%10}" stroke="#5aa043" stroke-width="2.2" fill="none" stroke-linecap="round"/>' for x in range(4,300,7))
    left=tulip(30,H-6,90,"#e4567a","#9a2a48")+tulip(55,H-6,110,"#f2c230","#a87a00")+tulip(80,H-6,84,"#7b61d6","#4a3a96")+egg(140,H-6,44,58,"#9fd6f2","#3a8ab8","#3a6a8a")+egg(190,H-6,38,50,"#f7b7c9","#d8607e","#a0405a")+chick(245,H-6,34)+grass
    right=egg(70,H-6,46,60,"#ffe17a","#e08a2a","#a87a00")+egg(120,H-6,36,48,"#b9a3f0","#6f55c0","#4a3a96")+daisy(170,H-50,14)+tulip(230,H-6,100,"#e4567a","#9a2a48")+tulip(258,H-6,82,"#9fd6f2","#3a8ab8")+tulip(282,H-6,96,"#f2c230","#a87a00")+grass
    return left,right,edge
def T_july4():
    def it(x,y,i):
        return flag_bunting_tri(x-11,y-3,22,18,["#c8303a","#ffffff","#2f5aa8"][i%3],"#5a5a6a")+(star(x,y+4,3.4,"#ffffff","#2f5aa8") if i%3==2 else "")
    edge=f'<path d="M0 {f(yv(0,4,22))} '+" ".join(f"L{x} {f(yv(x,4,22))}" for x in range(4,EW+1,4))+'" fill="none" stroke="#5a5a6a" stroke-width="1.6"/>'
    edge+="".join(flag_bunting_tri(x-11,yv(x,4,22)-1,22,18,["#c8303a","#ffffff","#2f5aa8"][i%3],"#5a5a6a")+(star(x,yv(x,4,22)+5,3.6,"#ffffff","#1d3c7a") if i%3==2 else "") for i,x in enumerate(range(13,EW,27)))
    H=170
    def flag(x,base,w,h):
        o=f'<path d="M{x} {base} L{x} {f(base-h-w*0.6)}" stroke="#6b5a3a" stroke-width="3"/>'
        top=base-h-w*0.6
        for i in range(7): o+=f'<rect x="{x+1}" y="{f(top+i*(w*0.6/7))}" width="{w}" height="{f(w*0.6/7)}" fill="{"#c8303a" if i%2==0 else "#ffffff"}"/>'
        o+=f'<rect x="{x+1}" y="{f(top)}" width="{f(w*0.42)}" height="{f(w*0.6*4/7)}" fill="#2f5aa8"/>'
        o+="".join(circle(x+5+c*w*0.09,top+4+r*w*0.08,1.3,"#ffffff","none",0) for r in range(3) for c in range(4))
        return o+f'<rect x="{x+1}" y="{f(top)}" width="{w}" height="{f(w*0.6)}" fill="none" stroke="#5a5a6a" stroke-width="1"/>'
    left=flag(40,H-4,80,40)+burst(190,H-110,34,"#c8303a")+burst(250,H-70,24,"#2f5aa8")+burst(150,H-60,18,"#e2a93b")+"".join(star(x,y,7,c,"#00000033") for x,y,c in [(30,H-140,"#2f5aa8"),(140,H-20,"#c8303a"),(210,H-20,"#2f5aa8"),(270,H-18,"#c8303a")])
    right=burst(100,H-105,36,"#2f5aa8")+burst(40,H-60,22,"#c8303a")+burst(170,H-70,20,"#e2a93b")+flag(215,H-4,72,36)+"".join(star(x,y,7,c,"#00000033") for x,y,c in [(60,H-18,"#c8303a"),(130,H-22,"#2f5aa8"),(180,H-18,"#c8303a")])
    return left,right,edge
def T_halloween():
    def it(x,y,i):
        side=-1 if i%2==0 else 1
        if i%3==0: return jack(x,y+12,16,13)
        if i%3==1: return oval(x,y+side*7,16,8,-40 if side<0 else 40,"#5a6b2a","#33401a")
        return bat(x,y-9,11)
    edge=stem("#3b2e2a",2.6)+twin("#5a4a3a")+edge_items(it,range(14,EW,25))
    H=170
    moon=f'<path d="M265 20 A26 26 0 1 0 290 58 A20 20 0 0 1 265 20Z" fill="#f6e08a" stroke="#b89a2a" stroke-width="1.4"/>'
    left=jack(85,H-4,110,74)+pumpkin(185,H-4,66,46,"#f2a53e","#bf7419")+ghost(250,H-20,22)+bat(60,H-130,30)+bat(170,H-115,22)+candy(30,H-12,8,"#e4567a")+candy(150,H-10,7,"#7b61d6")
    right=moon+ghost(70,H-10,26)+jack(190,H-4,104,70)+bat(120,H-120,26)+bat(250,H-110,20)+candy(270,H-12,8,"#f2c230")+candy(120,H-12,7,"#45b07c")
    return left,right,edge
THEMES={"thanksgiving":T_thanksgiving,"christmas":T_christmas,"newyear":T_newyear,"valentines":T_valentines,"stpatricks":T_stpatricks,"easter":T_easter,"july4":T_july4,"halloween":T_halloween}
html='<html><body style="margin:0;font-family:sans-serif;background:#eef1f5">'
for k,fn in THEMES.items():
    l,r,e=fn()
    save(f"{k}-left.svg",300,170,l); save(f"{k}-right.svg",300,170,r); save(f"{k}-edge.svg",EW,EH,e)
    html+=f'<div style="display:flex;align-items:flex-end;gap:12px;padding:6px 10px;border-bottom:1px solid #ccd"><b style="width:90px">{k}</b><img src="{k}-left.svg" height="100"><img src="{k}-right.svg" height="100"><div style="flex:1;height:30px;background:url({k}-edge.svg) repeat-x left bottom/auto 30px"></div></div>'
if "--sheet" in sys.argv: open(os.path.join(OUT,"all.html"),"w").write(html+"</body></html>")
