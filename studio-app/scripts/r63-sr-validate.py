"""Independent readback of R63 evidence. Checks only the two specified RGB inputs and outputs."""
import runpy
from pathlib import Path
import sys
sys.dont_write_bytecode = True
b = runpy.run_path(str(Path(__file__).with_name('r63-sr-experiment.py')))
OUT, ROOT, sha, digest, read, write, np, Image = (b[k] for k in ('OUT','ROOT','sha','digest','read','write','np','Image'))


def validate():
    protocol = b['verify']()
    b['check_geometry']()
    report = read(OUT/'report.json')
    assert report['protocol'] == digest(OUT/'protocol.json')
    assert len(protocol['sources']) == len(report['results']) == 2
    evidence = []
    receipts = []
    for src, row in zip(protocol['sources'], report['results'], strict=True):
        sid = row['sample']
        assert sid == src['id']
        path = OUT/row['output']
        assert digest(path) == row['sha256']
        with Image.open(ROOT/src['bicubic']['path']) as bic, Image.open(ROOT/src['modelOutput']['path']) as single, Image.open(path) as d4:
            assert d4.info['icc_profile'] == single.info['icc_profile'] == bic.info['icc_profile']
            for arm, im in [('single',single),('d4',d4)]:
                for i in [1,2]:
                    rec = read(OUT/f'{sid}-{arm}-{i}.json')
                    assert rec['pixelSha256'] == sha(im.tobytes())
                    assert rec['protocol'] == report['protocol']
                    assert rec['osPeakBytes'] <= b['LIMIT'] and rec['wallSec'] < b['SECONDS']
                    assert rec['wallSec'] == row['cost'][arm]['wallSec'][i-1]
                    receipts.append(rec)
            assert len(row['rois']) == 3
            for r, orig in zip(row['rois'],src['rois'],strict=True):
                assert all(r[k] == orig[k] for k in orig)
                comp = r['comparison']
                assert digest(OUT/comp['path']) == comp['sha256']
                with Image.open(OUT/comp['path']) as sheet:
                    assert sheet.size == (1168,428)
                    for x, im in zip((0,392,784), (bic,single,d4)):
                        assert sheet.crop((x,44,x+384,428)).tobytes() == im.crop(orig['outputBox']).tobytes()
            m, c, ref = map(np.asarray,(single,d4,bic))
            newly_black = np.all(c == 0,axis=2) & np.any(m != 0,axis=2)
            assert int(newly_black.sum()) == row['fullFrame']['Black']['addedVsSingle']
            points = [dict(x=int(x),y=int(y), bicubic=ref[y,x].tolist(),single=m[y,x].tolist(),d4=c[y,x].tolist()) for y,x in np.argwhere(newly_black)]
            evidence.append(dict(id=sid, nativeComparisonsMatched=3, iccMatched=True, addedBlackPixelsVsSingle=points,
                             d4VariationPctVsBicubic={r['name']:100*(r['metrics']['d4']['variation']/r['metrics']['bicubic']['variation']-1) for r in row['rois']}))
    assert len(receipts)==8 and sum(r['forwards'] for r in receipts) == report['modelForwards'] == 504
    summary = dict(protectedHashesVerified=len(protocol['protected']), protocol=report['protocol'],report=digest(OUT/'report.json'),
                   verifiedReceipts=len(receipts),rawPixelsRepeat=True,forwardCount=report['modelForwards'],samples=evidence)
    print(summary)
    write(OUT/'validation.json',summary)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    validate()
