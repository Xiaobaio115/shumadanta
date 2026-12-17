"""Draw annotated guides only in a fresh subdirectory of an R74 replay."""
import sys,json,math,uuid
from pathlib import Path
sys.dont_write_bytecode=True
from PIL import Image,ImageDraw,ImageFont,ImageEnhance
root=Path(__file__).resolve().parents[1]
run=Path(sys.argv[1]).resolve()
assert run.parent==(root/'.run').resolve() and run.name.startswith('r74-hair-')
read=lambda p:json.loads(p.read_text(encoding='utf8'))
assert read(run/'report.json')['output']==run.relative_to(root).as_posix()
out=run/('guide-'+uuid.uuid4().hex[:8]);out.mkdir();print(out.name)
ops=read(run/'stroke-plan.json')['operations']
nine=root/'.run/r59-hair-repair-ui-d25ba0b3-3008-4704-88d5-cb80a1cfaa83'
old=root/'.run/r63-hair-repair-ui-9345fa1d-fe64-4a29-a13f-247e83e69b05'
source=Image.open(root/'verification/r34-edge/original-decoded.png').crop((1370,2080,2180,2900)).convert('RGB')
ink='#162435';mint='#60f7cb';gold='#ffcb59';paper='#f3f5f2';dark='#162435';muted='#425467'
credit='Cinematic Portrait in Golden Hour   /   pu.photograph   /   CC BY-SA 4.0     ·     裁切、合成与标注图沿用同一许可'
def txt(x,y,text,size=21,color=ink,bold=False):
    font=ImageFont.truetype('msyhbd.ttc' if bold else 'msyh.ttc',size)
    assert x+font.getlength(text)<canvas.width,(text,font.getlength(text))
    d.text((x,y),text,font=font,fill=color,anchor='lt')
def setup(w,h,title,sub):
    global d,canvas
    canvas=Image.new('RGB',(w,h),paper);d=ImageDraw.Draw(canvas)
    txt(32,25,title,34,bold=True);txt(34,80,sub,21,muted)
    txt(32,h-38,credit,16,muted)
def trace(pts,col,arrow,th=4):
    d.line(pts,fill=dark,width=th+4,joint='curve');d.line(pts,fill=col,width=th,joint='curve')
    for j in arrow:
        x,y=pts[j];a,b=pts[j-1];angle=math.atan2(y-b,x-a)
        tri=[(x,y)]+[(x-15*math.cos(angle+k),y-15*math.sin(angle+k)) for k in (-.54,.54)]
        d.polygon(tri,fill=col,outline=dark)
    for (x,y),c in [(pts[0],col),(pts[-1],dark)]:
        d.ellipse((x-6,y-6,x+6,y+6),fill=c,outline='#ffffff',width=2)

def guide(i,x,y,box,w,h,title,tip,arrows):
    op=ops[i-1];text='补选' if i==1 else '擦除';col=mint if i==1 else gold
    txt(x,y,f'{i:02}   {title}',25,bold=True)
    txt(x,y+40,f"{text}   {op['radiusPixels']} px   /   硬度 {round(op['hardness']*100)}%",20,muted)
    canvas.paste(ImageEnhance.Brightness(source.crop(box)).enhance(2.3).resize((w,h)),(x,y+74))
    pts=[(x+(u-box[0])*w/(box[2]-box[0]),y+74+(v-box[1])*h/(box[3]-box[1])) for u,v in op['points']]
    trace(pts,col,arrows);txt(x,y+86+h,tip,19)
setup(1496,1300,'从主体蒙版开始   /   先保住轮廓，再向外擦','图中亮线是笔心轨迹，彩点起笔，深色点松手。半径按原图像素设置，不透明度均为 100%。底图已提亮，便于辨位。')
for i,(title,tip,box,arrows) in enumerate([
('从颈内补至发顶','贴着轮廓内侧走，别向背景补。',(120,100,720,730),[14,40,65]),
('沿外沿细擦','从颈外起笔，绕耳背到前额上方。',(120,100,720,730),[13,39,65]),
('向外退一圈','贴着上一道外侧，清掉第二圈。',(120,100,720,730),[14,40,65]),
('耳下小折笔','局部放大。轻折向右，在衣领前停。',(218,495,458,747),[2]),
('从领口上方扫向耳后','向左上弯，不要向下压过衣领。',(150,412,490,769),[4,8]),
('接至发顶上方','先向下搭接第 5 笔，再折向发顶。',(120,70,720,700),[2,15,38]),
('最外圈连扫','从左下向上，拐进左侧残影后扫过头顶。',(0,0,800,820),[4,17,33]),
('收掉耳后小楔形','从左向右再回勾，详见单笔放大图。',(308,631,428,757),[3])],1):
    guide(i,32+((i-1)%4)*365,132+((i-1)//4)*528,box,336,353,title,tip,arrows)
txt(32,1212,'第 4、5、6 笔分别松手。已做过旧 9 笔且只剩耳后缺口时，直接看第 8 笔。',22,muted)
canvas.save(out/'eight-strokes.png')
setup(1472,748,'耳后补一笔   /   沿领口上方走，转角向左上收','专业模式   ·   主体蒙版 → 擦除   ·   半径 12 px   ·   硬度 80%   ·   不透明度 100%   ·   建议先放大，在白底检查下定位')
box=(303,630,423,740)
def crop(folder,shade,box):
    with Image.open(folder/f'ear-{shade}.png') as f:
        return f.crop((424+box[0]-237,24+box[1]-492,424+box[2]-237,24+box[3]-492))
for j,(name,pic) in enumerate([('01   找到领口上方的深色尖块',crop(nine,255,box)),('02   不松手，沿黄线转回',ImageEnhance.Brightness(source.crop(box)).enhance(3.1)),('03   检查颈缘和红色衣领',crop(run,255,box))]):
    x=32+476*j;txt(x,132,name,23,bold=True);canvas.paste(pic.resize((456,418)),(x,177))
pts=[(508+3.8*(u-303),177+3.8*(v-630)) for u,v in ops[7]['points']];trace(pts,gold,[2,4],6)
txt(545,503,'起笔',20,'white',True);txt(740,310,'松手',20,'white',True)
d.ellipse((232,367,410,483),outline='#e07a33',width=4)
txt(32,625,'旧 9 笔与新方案前 7 笔的局部相同。',20);txt(508,625,'中图仅提亮示意，线宽不代表笔径。',20);txt(984,625,'若颈缘变凹或衣领缺角，撤销重画。',20)
canvas.save(out/'one-stroke.png')
setup(1480,1100,'同一张照片   /   换底看边缘','上排为白底头部，下排依次为白底、中灰底、黑底的耳后局部。四列使用相同裁切和缩放。')
for j,(name,folder,col) in enumerate([('模型原始蒙版',nine,1),('旧 9 笔',nine,2),('新 8 笔',run,2),('旧 21 笔',old,2)]):
    x=32+358*j;txt(x,130,name,23,bold=True)
    with Image.open(folder/'head-255.png') as f:
        canvas.paste(f.crop((600*col,24,600*(col+1),674)).resize((342,370)),(x,170))
    for k,val in enumerate((255,128,0)):
        with Image.open(folder/f'ear-{val}.png') as f:
            canvas.paste(f.crop((212*col+21,24+173,212*col+192,24+248)).resize((342,150)),(x,550+158*k))
txt(32,1030,'注意发顶折角、右侧灰边和领口暗影。局部诊断通过，细发与自然度仍需人工检查。',18,muted)
canvas.save(out/'compare.png')

