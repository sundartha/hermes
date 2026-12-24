from PIL import Image, ImageOps, ImageDraw
import sys
A='quellen/'  # freigestellte Büsten der Website
for n in 'caesar socrates alexander aphrodite marcus napoleon'.split():
    im=Image.open(A+f'bueste-{n}.png').convert('RGBA')
    b=im.getchannel('A').point(lambda v:255 if v>8 else 0).getbbox(); im=im.crop(b)
    im=ImageOps.mirror(im)
    h=600; im=im.resize((round(im.width*h/im.height),h),Image.LANCZOS)
    # gleicher Rahmen für alle, unten bündig
    c=Image.new('RGBA',(470,600),(0,0,0,0)); c.paste(im,((470-im.width)//2,0),im)
    c.quantize(255,method=Image.Quantize.FASTOCTREE,dither=Image.Dither.FLOYDSTEINBERG).save(f'bilder/bueste-{n}.png',optimize=False)
    print(n,im.size)
w=Image.open(A+'reel-fluegel.png').convert('RGBA').rotate(8,expand=True,resample=Image.BICUBIC); w=w.crop(w.getbbox())
w=w.resize((round(w.width*96/w.height),96),Image.LANCZOS); w.save('bilder/fluegel.png'); print('fl',w.size)
# Fliesenband 600x36 @2x
s=4; t=Image.new('RGB',(36*s,36*s),'#2c1118'); d=ImageDraw.Draw(t)
p=lambda l:[(x*s,y*s) for x,y in l]
d.polygon(p([(18,2),(34,18),(18,34),(2,18)]),fill='#c9a45c'); d.polygon(p([(18,11),(25,18),(18,25),(11,18)]),fill='#8f3a2c')
for x,y in((0,0),(31,0),(0,31),(31,31)): d.rectangle([x*s,y*s,(x+5)*s-1,(y+5)*s-1],fill='#efe6d2')
t=t.resize((48,48),Image.LANCZOS)
b=Image.new('RGB',(1200,48)); [b.paste(t,(i*48,0)) for i in range(25)]; b.quantize(64).save('bilder/fliesen.png')
