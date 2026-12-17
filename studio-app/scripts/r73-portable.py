"""Package only pinned, licensed review images. No run directories, logs or reviewer records."""
from pathlib import Path
import re,sys,hashlib,json,zipfile,io,subprocess,tempfile
from PIL import Image
root=Path(__file__).resolve().parents[1]
ver=root/'verification'
zip_path=root.parent/'outputs/画质评审-R73-离线包.zip'
def load(p): return json.loads(p.read_text('utf8'))
def sha(data): return hashlib.sha256(data).hexdigest()
def checked(item):
    f=root/item['file'];assert sha(f.read_bytes())==item['sha256'];return f
if not __debug__: raise RuntimeError('Assertions required')
e=load(ver/'R73-EVIDENCE.json'); audit=load(checked(e['report']))
i=load(checked(e['supplemental'])); s=load(ver/'R73-SUPPLEMENT.json'); assert checked(s['selection'])==ver/'R73-EVIDENCE.json'
metrics,portrait=[load(checked(x)) for x in s['offline']]
template=ver/'R73-REVIEW.html';assert sha(template.read_bytes())==audit['references']['verification/R73-REVIEW.html']
html=template.read_text('utf8');images={}
for name,key in zip(['skin','repair','detail','faces','hair','fine','glass'],['skin','creative','sr','reverse','hair','fine','glass']):
    prefix=Path(i['receipts'][key]['file']).parent.as_posix()+'/'
    assert '../'+prefix in html
    html=html.replace('../'+prefix,'images/'+name+'/')
    for file,h in i['images'].items():
        if file.startswith(prefix): images['images/'+name+'/'+file[len(prefix):]]=(root/file,h)
assert len(images)==20
html=re.sub('<a href="R73-DELIVERY.md">.*?</aside>','<a href="credits.txt" target="_blank" rel="noopener noreferrer">照片来源与许可</a></aside>',html)
html=html.replace("dir+'report.json'","'credits.txt'").replace('查看实测与素材来源','查看照片来源与许可').replace('a.href=it.report;',"a.href=it.report;a.target='_blank';a.rel='noopener noreferrer';").replace('请从项目原目录打开本页','请完整解压后打开 index.html').replace('R73 人像与蒙版对照','R73 独立画质评审')
extra=[('超分与普通放大','native','比较相邻两列。观察发丝、眼睑、面颊与明暗边缘。前两列关闭降噪，后两列打开降噪。'),('缩小后还原','reconstruction','第一列是带噪原图，右侧是还原结果。检查是否出现了参考图中没有的纹理。图块已放大两倍。'),('局部妆容','F04','依次检查牙齿、眼睛、腮红、组合效果。'),('身体调整 −25%','F03-minus','观察肩、腰、胯和交叠的衣袖，注意背景直线。'),('身体调整 +25%','F03-plus','观察肩、腰、胯和交叠的衣袖，注意背景直线。'),('手动腰宽 −30%','waist-web-view','关注衣服纹理及腰部轮廓的连续性。')]
add=[]
for n,(title,key,question) in enumerate(extra):
    filename=key+'.png'; dest='images/extra/'+filename
    if n<2:
        images[dest]=(ver/'r73-detail'/filename,metrics[key]['sha256']);src='USDA / Bob Nichols · 公有领域。ISO 3200，离线同位置对照。'
    else:
        images[dest]=(ver/'r73-local-portrait'/filename,portrait['files'][filename]);src=('Abiba Pauline · CC BY 4.0。' if n==2 else 'Mozel W. · CC BY-SA 4.0。')+'离线对照，从左到右为中性、效果、作用范围和放大差异。'
    add.append(dict(title=title,question=question,source=src,images=[[dest,title]],report='credits.txt',webJar=i['jar']['sha256'],verdict='未测',notes='',seen=False))
html=html.replace('let index=0,view=', 'items.push(...'+json.dumps(add,ensure_ascii=False)+');\nlet index=0,view=')
assert '.run/' not in html and '../' not in html and ':\\' not in html and 'items.push(...' in html
credits='''数码蛋挞 R73 · 画质观察 · 照片来源和许可
完整解压后打开 index.html。请选择检查过的组并记录观察位置。关闭前下载记录，文件由评审者自行保管，不会自动上传。
1–2　NASA / Bill Ingalls · Portrait - Astronaut Victor Glover。柔肤、裁切、旋转与翻转。无机构或人物背书。
https://images-assets.nasa.gov/image/NHQ202009150002/collection.json
3–4、7、13　Abiba Pauline · Avec Florence, Eliane et Fatou。CC BY 4.0。滤镜、修补、柔肤、局部妆容、裁切与标注。
https://commons.wikimedia.org/wiki/File:Avec_Florence,_Eliane_et_Fatou.jpg
5–6、11–12　USDA / Bob Nichols，公有领域。裁切、缩放、降噪、超分对照。
https://commons.wikimedia.org/wiki/File:20170427-OSEC-PJK-0410_(33927171360).jpg
8–9　pu.photograph · Cinematic Portrait in Golden Hour。CC BY-SA 4.0。裁切、蒙版、修补与合成。
https://discuss.pixls.us/t/cinematic-portrait-in-golden-hour/54881
10　Almanta · Bent drinking glass - 2。CC BY-SA 4.0。蒙版与合成。
https://commons.wikimedia.org/wiki/File:Bent_drinking_glass_-_2.jpg
14–16　Mozel W. · Snjezana Kordic5。CC BY-SA 4.0。局部形变、裁切与差异标注。
https://commons.wikimedia.org/wiki/File:Snjezana_Kordic5.jpg
各摄影作品及其衍生图沿用以上各自许可。
CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/
'''
with tempfile.TemporaryDirectory(dir=root/'.run') as tmp:
    temp=Path(tmp);z=temp/'review.zip'
    with zipfile.ZipFile(z,'w') as out:
        def write(name,data): out.writestr(zipfile.ZipInfo(name,(2026,12,14,0,0,0)),data)
        write('index.html',html.encode('utf8'));write('credits.txt',credits.encode('utf-8-sig'))
        for name,(p,h) in images.items():
            data=p.read_bytes();assert sha(data)==h
            with Image.open(io.BytesIO(data)) as im:
                im.load();assert set(im.info)<= {'icc_profile','dpi'}
            write(name,data)
    with zipfile.ZipFile(z) as out:
        assert out.testzip() is None and len(out.infolist())==28
        out.extractall(temp/'review')
    subprocess.run(['node',str(root/'scripts/verify-r73-portable.mjs'),str(temp/'review')],check=True,cwd=root)
    data=z.read_bytes();print('zip',len(data),sha(data));
    if zip_path.exists(): assert zip_path.read_bytes()==data
    else: z.rename(zip_path)
