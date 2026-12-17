"""Generate explicitly synthetic variants of bundled public samples for R2 acceptance."""
import hashlib
import json
from pathlib import Path
import sys
from PIL import Image, ImageEnhance, ImageFilter
app = Path(__file__).resolve().parents[1]
out = Path(sys.argv[1]).resolve()
assert out.is_relative_to((app / '.run').resolve()), 'Fixtures must remain inside isolated runs'
out.mkdir(parents=True, exist_ok=True)
portrait = Image.open(app / 'assets/samples/astronaut.png').convert('RGB')
portrait.save(out / 'portrait.png', compress_level=1)
portrait.save(out / 'portrait-copy.png', compress_level=9)
portrait.filter(ImageFilter.GaussianBlur(3)).save(out / 'portrait-soft.png')
ImageEnhance.Brightness(portrait).enhance(.18).save(out / 'portrait-dark.png')
Image.open(app / 'assets/samples/coffee.png').convert('RGB').save(out / 'coffee.png')
Image.new('RGB', (512, 512), (128, 128, 128)).save(out / 'blank.png')
files = {p.name: {'path': str(p), 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(out.glob('*.png'))}
assert files['portrait.png']['sha256'] != files['portrait-copy.png']['sha256']
assert Image.open(out/'portrait.png').tobytes() == Image.open(out/'portrait-copy.png').tobytes()
(out/'FIXTURES.md').write_text('Synthetic test variants of public bundled astronaut/coffee sample images. Not a real studio dataset or a portrait quality acceptance.\n', encoding='utf-8')
print(json.dumps(files, ensure_ascii=True))
