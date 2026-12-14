from PIL import Image, ImageDraw, ImageFilter
S=1024; SS=3; D=S*SS
CY=(34,211,238); VI=(124,92,255); INK=(7,11,20)

def grad(size):
    img=Image.new('RGB',(size,size)); px=img.load()
    for y in range(size):
        for x in range(size):
            t=(x*0.55+y*0.45)/(size-1)
            px[x,y]=tuple(int(CY[k]+(VI[k]-CY[k])*t) for k in range(3))
    return img
GRAD=grad(1024)

def mark_layers(size, fill_ratio=0.60):
    """returns (back_mask, front_mask) in a square canvas, mark centred"""
    back=Image.new('L',(size,size),0); bd=ImageDraw.Draw(back)
    front=Image.new('L',(size,size),0); fd=ImageDraw.Draw(front)
    # normalized design box 1000x1000 -> scale
    bw, bh = 820, 770                      # bounding box of the mark
    s = (size*fill_ratio)/max(bw,bh)
    ox = (size - bw*s)/2 - 110*s
    oy = (size - bh*s)/2 - 140*s
    def P(x,y): return (ox + x*s, oy + y*s)
    def R(x0,y0,x1,y1,r,width,fill=None):
        return [P(x0,y0),P(x1,y1)], r*s, width*s
    # back bubble (outline only)
    box, r, w = R(110,140,700,540,120,66)
    bd.rounded_rectangle(box, radius=int(r), outline=255, width=int(w))
    bd.polygon([P(200,525),P(200,660),P(340,540)], fill=255)
    # front bubble (filled)
    box, r, w = R(330,400,930,800,130,0)
    fd.rounded_rectangle(box, radius=int(r), fill=255)
    fd.polygon([P(830,780),P(830,915),P(690,800)], fill=255)
    return back, front

def compose(size, plate=True, fill_ratio=0.60):
    img=Image.new('RGBA',(size,size),(0,0,0,0))
    if plate:
        d=ImageDraw.Draw(img); pad=int(size*0.045); r=int(size*0.235)
        d.rounded_rectangle([pad,pad,size-pad,size-pad],radius=r,fill=INK+(255,))
    back,front = mark_layers(size, fill_ratio)
    back_only = Image.composite(Image.new('L',(size,size),255), back, front)
    g=Image.new('RGBA',(size,size),(0,0,0,0)); b=back_only.filter(ImageFilter.GaussianBlur(size*0.035))
    g.paste(GRAD.resize((size,size)),(0,0),b); g.putalpha(b.point(lambda v:int(v*0.45)))
    img=Image.alpha_composite(img,g)
    img.paste(GRAD.resize((size,size)),(0,0),back_only)
    g2=Image.new('RGBA',(size,size),(0,0,0,0)); b2=front.filter(ImageFilter.GaussianBlur(size*0.035))
    g2.paste(GRAD.resize((size,size)),(0,0),b2); g2.putalpha(b2.point(lambda v:int(v*0.45)))
    img=Image.alpha_composite(img,g2)
    img.paste(GRAD.resize((size,size)),(0,0),front)
    return img

compose(D).resize((S,S),Image.LANCZOS).save('icon-b2-front-filled.png')
print('wrote icon-b2-front-filled.png')

# ---- adaptive mask proof: 108dp layer, 72dp safe zone, four launcher masks ----
def mask_shape(kind,size):
    m=Image.new('L',(size,size),0); d=ImageDraw.Draw(m)
    if kind=='circle': d.ellipse([0,0,size-1,size-1],fill=255)
    elif kind=='squircle': d.rounded_rectangle([0,0,size-1,size-1],radius=int(size*0.28),fill=255)
    elif kind=='rounded': d.rounded_rectangle([0,0,size-1,size-1],radius=int(size*0.16),fill=255)
    else: d.rectangle([0,0,size-1,size-1],fill=255)
    return m

AD=600*SS
kinds=['circle','squircle','rounded','square']
sheet=Image.new('RGB',(1150,560),(26,30,38)); sd=ImageDraw.Draw(sheet)
# background layer = dark plate; foreground layer = the mark at 60% of the 108dp canvas
fg_layer=compose(AD, plate=False, fill_ratio=0.60)
bg_layer=Image.new('RGBA',(AD,AD),INK+(255,))
layer=Image.alpha_composite(bg_layer,fg_layer)
col=0
for kind in kinds:
    masked=Image.new('RGBA',(AD,AD),(0,0,0,0)); masked.paste(layer,(0,0),mask_shape(kind,AD))
    x=40+col*270
    for i,ps in enumerate((48,72,96)):
        ic=masked.resize((ps,ps),Image.LANCZOS)
        sheet.paste(ic,(x+ (96-ps)//2, 40 + (96-ps)),ic)
    small=masked.resize((48,48),Image.LANCZOS)
    zoom=small.resize((192,192),Image.NEAREST)
    sheet.paste(zoom,(x,300),zoom)
    sd.text((x,505),kind+'  (48/72/96 px, then 48px x4)',fill=(200,210,230))
    col+=1
sheet.save('adaptive-mask-proof.png')
print('wrote adaptive-mask-proof.png')
