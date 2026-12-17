from __future__ import annotations

import hashlib
import io
import json
import re
import tempfile
import zipfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT.parent / "outputs" / "画质评审-R75-补充包.zip"
HAIR = ROOT / ".run" / "r75-hair-repair-ui-c75ab18d-b404-4661-8279-db941e91ed4b"
PIXEL_REPORT = HAIR / "pixel-report.json"
CAPTION_REPORT = ROOT / "verification" / "r75-caption" / "report.json"
SOURCE_HTML = ROOT / "verification" / "R75-REVIEW.html"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def verify_image(path: Path, expected: str | None = None) -> bytes:
    data = path.read_bytes()
    if expected is not None:
        assert sha256(data) == expected, f"sha256 mismatch: {path}"
    with Image.open(io.BytesIO(data)) as image:
        image.load()
        assert image.width > 0 and image.height > 0, path
        assert set(image.info).issubset({"icc_profile", "dpi", "jfif", "jfif_version", "jfif_unit", "jfif_density"}), path
    return data


def fixed_zip_write(z: zipfile.ZipFile, name: str, data: bytes) -> None:
    info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 0
    info.external_attr = 0o644 << 16
    z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def portable_html() -> str:
    html = SOURCE_HTML.read_text(encoding="utf-8")
    html = html.replace("数码蛋挞　/　R75", "数码蛋挞　/　R75 补充对照")
    html = html.replace(
        '<a href="R74-REVIEW.html#group">合影互保</a><a href="R74-REVIEW.html#detail">降噪</a><a href="../../阶段2-3验收.html">验收记录</a>',
        '<span>本包聚焦文字位置与发丝修边</span>',
    )
    html = html.replace('src="r75-caption/paired.jpg"', 'src="images/paired.jpg"')
    html = html.replace(
        '<a href="r75-caption/report.json">核对区域与文件摘要</a>',
        '<span>区域统计：柔肤框内影响像素 14,054 → 0；总改变像素均为 14,090。</span>',
    )
    html = re.sub(r'<nav><a href="\.\./\.run/r74-first-use-[^"]+/finished\.png">.*?</a><a href="\.\./\.run/r75-first-use-[^"]+/finished\.png">.*?</a></nav>', '', html)
    html = re.sub(r'src="\.\./\.run/r75-hair-repair-ui-c75ab18d-b404-4661-8279-db941e91ed4b/(ear|crown)-(\d+)\.png"', r'src="images/\1-\2.png"', html)
    html = html.replace('href="r74-hair/eight-strokes.png"', 'href="images/eight-strokes.png"')
    html = html.replace('href="r74-hair/one-stroke.png"', 'href="images/one-stroke.png"')
    html = re.sub(r'<a href="R74-REVIEW\.html#hair">.*?</a>', '', html)
    html = re.sub(r'<a href="\.\./\.run/r75-hair-repair-ui-c75ab18d-b404-4661-8279-db941e91ed4b/pixel-report\.json">.*?</a>', '<span>像素摘要：22/22 个固定采样通过，RGB 改变 0，重启前后改变 0。</span>', html)
    html = html.replace(
        '<footer>',
        '<p><strong>便携补充包</strong>　仅含文字位置与发丝修边的离线对照，不包含项目数据或整张大图。请完整解压后打开本页。</p><footer>',
    )
    html = html.replace(
        '本页可离线阅图，原作者与许可链接需要联网。',
        '本页可离线阅图，原作者与许可链接需要联网。完整来源和使用说明见 README.txt。',
    )
    assert "../" not in html
    assert ".run/" not in html
    assert re.search(r'(?<!https:)//', html) is None
    assert 'images/paired.jpg' in html
    assert 'images/ear-255.png' in html and 'images/crown-255.png' in html
    assert 'images/eight-strokes.png' in html and 'images/one-stroke.png' in html
    return html


def main() -> None:
    caption = json.loads(CAPTION_REPORT.read_text(encoding="utf-8"))
    pixel = json.loads(PIXEL_REPORT.read_text(encoding="utf-8"))
    expected = {entry["file"]: entry["sha256"] for entry in pixel["files"]}
    image_sources = [
        ("images/paired.jpg", ROOT / "verification" / "r75-caption" / "paired.jpg", caption["chart"]),
        *[(f"images/ear-{value}.png", HAIR / f"ear-{value}.png", expected[f"ear-{value}.png"]) for value in (255, 128, 0)],
        *[(f"images/crown-{value}.png", HAIR / f"crown-{value}.png", expected[f"crown-{value}.png"]) for value in (255, 128, 0)],
        ("images/eight-strokes.png", ROOT / "verification" / "r74-hair" / "eight-strokes.png", None),
        ("images/one-stroke.png", ROOT / "verification" / "r74-hair" / "one-stroke.png", None),
    ]
    image_data = []
    for name, path, digest in image_sources:
        assert path.is_file(), path
        data = verify_image(path, digest)
        image_data.append((name, data))
    readme = """数码蛋挞 R75 · 画质评审补充包

本包只含文字位置与发丝修边的轻量离线对照，不包含项目数据库、用户照片、整张原图或正式服务。
完整解压后打开 index.html。页面可在白底、中灰和黑底之间切换；八笔位置图和耳后末笔图可单独查看。

文字位置：R75 在轻松创作新增文字时参考已有保护型柔肤范围，示例中柔肤框内受文字影响的像素由 14,054 降为 0；拥挤画面、形变或手动移动后仍应人工检查。
发丝修边：网页画布按预设完成 8 笔补选/擦除，固定采样 22/22 通过，RGB 改变 0，重启前后像素一致。该证据验证操作、范围和保存路径，不等于复杂发丝的真人自然度验收。

来源与许可
首用人像：fwolny，summer portrait，CC BY-SA 4.0
https://discuss.pixls.us/t/summer-portrait/14077
发丝人像：pu.photograph，Cinematic Portrait in Golden Hour，CC BY-SA 4.0
https://discuss.pixls.us/t/cinematic-portrait-in-golden-hour/54881
派生图保留上述许可。原作者与许可链接需要联网查看。
"""
    html = portable_html().encode("utf-8")
    entries = [("index.html", html), ("README.txt", readme.encode("utf-8")), *image_data]
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / ".run") as temp_name:
        temp = Path(temp_name)
        staged = temp / "stage"
        staged.mkdir()
        for name, data in entries:
            target = staged / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        zip_path = temp / OUTPUT.name
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name, data in entries:
                fixed_zip_write(z, name, data)
        with zipfile.ZipFile(zip_path) as z:
            assert z.testzip() is None
            assert [item.filename for item in z.infolist()] == [name for name, _ in entries]
            assert all(item.date_time == (2020, 1, 1, 0, 0, 0) for item in z.infolist())
            z.extractall(temp / "unpacked")
            assert (temp / "unpacked" / "index.html").read_text(encoding="utf-8") == html.decode("utf-8")
        payload = zip_path.read_bytes()
        if OUTPUT.exists():
            assert OUTPUT.read_bytes() == payload, "existing package differs; remove only if intentionally regenerating"
        else:
            OUTPUT.write_bytes(payload)
    print(json.dumps({"status": "passed", "file": str(OUTPUT), "bytes": OUTPUT.stat().st_size, "sha256": sha256(OUTPUT.read_bytes()), "images": len(image_data), "entries": len(entries)}, ensure_ascii=False))


if __name__ == "__main__":
    main()

