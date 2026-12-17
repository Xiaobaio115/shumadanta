"""Test-only entry for the real supervised Worker child. Never imported in production."""
import hashlib
import json
import sys
from time import perf_counter as clock
from pathlib import Path
from threading import Event
from copy import deepcopy

import numpy as np
from PIL import Image
import psutil
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'worker'))
from studio_worker import child, creative, imaging, rendering
from r68_denoise import Preview, denoise

MB = 2**20
original_task = child.execute_task
original_detail = creative.apply_detail
original_decode = rendering.decode_image
original_resize = rendering.resized
original_color = imaging.color_block


class Experiment:
    """Single-owner caches. Only a batch of FAST tasks for one verified JPEG may reuse them."""
    def __init__(self, mode, workers):
        self.mode = mode
        self.workers = workers
        self.decoded = self.proxy = self.fields = None
        self.color_key = self.fields_key = None
        self.color_blocks = {}
        self.stop = Event()

    def decode(self, path, limits):
        if self.decoded is None:
            self.decoded = original_decode(path, limits)
            assert not self.decoded.raw_linear and self.decoded.image.mode == 'RGB'
        else:
            self.info['decodedHit'] = True
        return self.decoded

    def resize(self, image, edge):
        if image is not self.decoded.image:
            return original_resize(image, edge)
        if self.proxy is None or self.proxy[0] != edge:
            self.proxy = edge, original_resize(image, edge)
        else:
            self.info['proxyHit'] = True
        return self.proxy[1].copy()

    def color(self, rgb, params, raw_linear=False):
        key = (tuple(sorted(params.items())), raw_linear)
        if key != self.color_key:
            self.color_blocks.clear()
            self.color_key = key
        block = (rgb.shape, hashlib.sha256(rgb).digest())
        if block not in self.color_blocks:
            self.color_blocks[block] = original_color(rgb, params, raw_linear)
        else:
            self.info['colorBlockHits'] += 1
        return self.color_blocks[block].copy()

    def detail(self, image, params, progress):
        amount = params['denoise']
        if not amount:
            self.info['path'] = 'off'
            return original_detail(image, params, progress)
        if params.get('colorDenoise', {}).get('amount'):
            image = original_detail(image, dict(params, denoise=0, clarity=0), progress)
        progress('DETAIL', .749)
        start = clock()
        a = np.asarray(image)
        if self.mode == 'direct':
            self.info['path'] = 'direct'
            out = denoise(a, amount, workers=self.workers, cancel=self.stop)
        else:
            assert max(image.size) <= 1600
            key = (a.shape, hashlib.sha256(a).hexdigest())
            self.info['detailInput'] = key[1]
            if key != self.fields_key:
                self.fields = self.fields_key = None
                self.fields = Preview(a, workers=self.workers, cancel=self.stop)
                self.fields_key = key
                self.info['path'] = 'build'
            else:
                self.info['path'] = 'hit'
            out = self.fields.render(amount, cancel=self.stop)
        image = Image.fromarray(out)
        self.info['denoiseMs'] = round(1000*(clock()-start), 2)
        del a, out
        return original_detail(image, dict(params, denoise=0, colorDenoise={}), progress)

    def run(self, task, root, limits, progress):
        assert Path(root).resolve().parent == Path(__file__).resolve().parents[1]/'verification/r70-denoise'
        creative.apply_detail = self.detail
        if self.mode == 'session':
            rendering.decode_image = self.decode
            rendering.resized = self.resize
            imaging.color_block = self.color
        seq = json.loads(sys.argv[3])
        if self.mode != 'direct':
            req = task['job']['request']
            assert task['job']['type']=='PREVIEW' and req['previewQuality']=='FAST' and req['maxEdge']==1600
            assert set(req['recipe']) == {'schemaVersion','source','colorNodes','detail'}
        else:
            assert len(seq) == 1
        results = []
        process = psutil.Process()
        for i, (amount, params) in enumerate(seq):
            job = deepcopy(task)
            recipe = job['job']['request']['recipe']
            if i == 0:
                assert recipe['detail']['denoise'] == amount and recipe['colorNodes'][0]['params'] == params
            else:
                job['outputPrefix'] = task['outputPrefix'][:-1] + f'-{i}/'
                recipe['detail']['denoise'] = amount
                recipe['colorNodes'][0]['params'] = params
            self.info = dict(decodedHit=False, proxyHit=False, colorBlockHits=0, denoiseMs=0)
            start = clock()
            result = original_task(job, root, limits, progress)
            elapsed = clock() - start
            mem = process.memory_info()
            self.info.update(taskMs=round(1000*elapsed,2), rssMiB=round(mem.rss/MB,2),
                             peakMiB=round(mem.peak_wset/MB,2), privateMiB=round(mem.private/MB,2),
                             fieldMiB=round(self.fields.nbytes/MB,2) if self.fields else 0)
            result['probe'] = self.info
            results.append(result)
        return dict(batch=results)


if __name__ == '__main__':
    child.execute_task = Experiment(sys.argv[1], int(sys.argv[2])).run
    child.main()

