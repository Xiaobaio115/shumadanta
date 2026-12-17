"""Create isolated R8 public-domain face and negative fixtures."""
from pathlib import Path
import json,sys,hashlib
from PIL import Image
root=Path(__file__).resolve().parents[1]
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
portrait=Image.open(root/'verification/r8-model/astronaut.png').convert('RGB')
pair=Image.new('RGB',(1024,512));pair.paste(portrait,(0,0));pair.paste(portrait,(512,0))
portrait.save(out/'face-portrait.png');pair.save(out/'face-pair.png')
Image.new('RGB',(512,512),(110,150,190)).save(out/'face-empty.png')
canvas=Image.new('RGB',(512,640),(35,35,35));canvas.paste(portrait,(0,64))
exif=Image.Exif();exif[274]=6
canvas.transpose(Image.Transpose.ROTATE_90).save(out/'face-oriented.jpg',quality=97,exif=exif)
records={p.name:{'path':str(p.resolve()),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in out.iterdir() if p.is_file()}
print(json.dumps(records))
