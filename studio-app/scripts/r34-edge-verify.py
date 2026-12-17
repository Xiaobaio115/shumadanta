"""Small offline R34 compatibility checks; no service, live edits or full regression."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'verification/r34-edge'
sys.path.insert(0, str(ROOT/'worker'))
import numpy as np
from PIL import Image, ImageDraw
from studio_worker import imaging, segment
from studio_worker.recipe import validate_mask, validate_recipe

CONF = np.load(OUT/'source-confidence.npz',allow_pickle=False)['confidence']
TABLES = {f:np.load(OUT/f'model-table-{name}.npy',allow_pickle=False) for f,name in [(0.,'f000'),(.01,'f001')]}
RECIPE = json.loads((ROOT/'verification/r33-background-e2e.json').read_text('utf-8'))['records'][0]['recipe']
SOURCE = RECIPE['source']['originalSha256']


class EdgeContractTests(unittest.TestCase):
    def test_same_source_classes_feather_reuses_alpha_even_for_new_layer_id(self):
        segment.reset_cache()
        dummy = Image.new('RGB',(8,8))
        with patch.object(segment,'_confidence',return_value=CONF) as inference:
            old = segment.alpha_table(SOURCE,dummy,[],.01)
            new = segment.alpha_table(SOURCE,dummy,[],0)
            self.assertIs(segment.alpha_table(SOURCE,dummy,[],.01),old)
            self.assertIs(segment.alpha_table(SOURCE,dummy,[],0),new)
            self.assertEqual(inference.call_count,2)
        np.testing.assert_array_equal(old,TABLES[.01])
        np.testing.assert_array_equal(new,TABLES[0.])
        self.assertTrue(np.any(old!=new))
        dummy.close()

    def test_zero_feather_preserves_nonbinary_model_edge(self):
        native = np.asarray(Image.open(OUT/'alpha-native-f000.png'))
        self.assertEqual(int(np.count_nonzero((native>0)&(native<255))),417777)
        self.assertTrue(np.any((TABLES[0.] > 0)&(TABLES[0.] < 255)))

    def test_serialized_old_and_new_recipes_keep_explicit_feather(self):
        for feather in [.01,0.]:
            r = copy.deepcopy(RECIPE)
            r['localAdjustments'][0]['mask']['feather']=feather
            before = json.dumps(r,sort_keys=True)
            restored = json.loads(before)
            validated = validate_recipe(restored, restored["source"]["photoId"], restored["source"]["originalSha256"])
            self.assertEqual(validated["localAdjustments"],restored["localAdjustments"])
            self.assertEqual(validated["background"],restored["background"])
            self.assertEqual(json.dumps(restored,sort_keys=True),before)
            self.assertEqual(restored['localAdjustments'][0]['mask']['feather'],feather)

    def test_old_alpha_v1_v2_v3_v4_keep_their_stored_feather(self):
        dummy = Image.new('RGB',(8,8))
        decoded = imaging.Decoded(dummy,{'width':8,'height':8})
        for version in [1,2,3,4]:
            for feather in [.01,0.]:
                r = copy.deepcopy(RECIPE)
                mask = r['localAdjustments'][0]['mask']
                mask.update(version=version,feather=feather)
                if version>=2: mask['strokes']=[]
                if version>=3: mask.update(offsetX=.03,offsetY=-.02)
                if version==4: mask.update(scale=1.1,rotation=5)
                validate_mask(mask)
                original = copy.deepcopy(mask)
                segment.reset_cache()
                with patch.object(segment,'_confidence',return_value=CONF):
                    imaging.attach_alpha_tables(decoded,r,lambda *x:None)
                table = mask.pop('alphaTable')
                self.assertEqual(mask,original)
                np.testing.assert_array_equal(table,TABLES[feather])
        dummy.close()

    def test_default001_renders_are_pixel_exact_against_both_frozen_r33_exports(self):
        metrics=json.loads((OUT/'metrics.json').read_text('utf-8'))
        self.assertEqual(len(metrics['frozenR33PixelComparisons']),2)
        for check in metrics['frozenR33PixelComparisons'].values():
            self.assertTrue(check['pixelExact'])
            self.assertEqual(check['changedPixels'],0)


def extra_native_evidence():
    metrics=json.loads((OUT/'metrics.json').read_text('utf-8'))
    box=metrics['nativeCropBoxes']['hair-crown']
    for background in ['wide','alpha-background']:
        crops=[]
        for label in ['f001','f000']:
            with Image.open(OUT/f'portrait-{background}-{label}.png') as image:
                crop=image.crop(box)
            flat=Image.new('RGBA',crop.size,'#dedede');flat.alpha_composite(crop)
            flat.convert('RGB').save(OUT/f'hair-crown-{background}-{label}-native.png')
            crops.append(flat.convert('RGB'))
        w,h=crops[0].size
        panel=Image.new('RGB',(w*2+12,h+36),'#202225');draw=ImageDraw.Draw(panel)
        for i,image in enumerate(crops):
            panel.paste(image,(i*(w+12),36));draw.text((i*(w+12)+8,11),['feather 0.01 / native','feather 0 / native'][i],fill='white')
        panel.save(OUT/f'hair-crown-{background}-pair-native.png')
    lines=['region,y,x,alpha_feather_001,alpha_feather_0']
    mask=copy.deepcopy(RECIPE['localAdjustments'][0]['mask'])
    for region,profile in metrics['nativeScanlines'].items():
        y=profile['y'];rows=[]
        for feather in [.01,0.]:
            mask.update(feather=feather,alphaTable=TABLES[feather])
            rows.append(imaging.mask_weights(mask,*metrics['dimensions'],y,y+1)[0])
        lines.extend(f'{region},{y},{x},{rows[0][x]:.8f},{rows[1][x]:.8f}' for x in range(len(rows[0])))
    (OUT/'native-alpha-scanlines.csv').write_text('\n'.join(lines)+'\n','utf-8')


if __name__=='__main__':
    result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(EdgeContractTests))
    summary={'testsRun':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'passed':result.wasSuccessful(),
             'inferencePolicy':'Replay one cached confidence tensor; does not claim a second cold inference was measured.'}
    (OUT/'offline-contract-tests.json').write_text(json.dumps(summary,indent=2)+'\n','utf-8')
    if result.wasSuccessful(): extra_native_evidence()
    sys.exit(0 if result.wasSuccessful() else 1)

