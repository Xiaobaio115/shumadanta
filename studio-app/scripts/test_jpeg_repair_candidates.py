"""Independent small-array oracles and strip/format contracts for isolated candidates."""
import json
import unittest
from pathlib import Path
import numpy as np
from PIL import Image
from jpeg_repair_candidates import apply, bilateral, dct_firm

CANDIDATES = json.loads((Path(__file__).resolve().parents[1]/'contracts/R43-JPEG-REPAIR-EXPERIMENT-v1.json').read_text('utf8'))['candidates']


class CandidateTests(unittest.TestCase):
    def test_bilateral_matches_scalar_oracle(self):
        a = np.random.default_rng(72).integers(0, 256, (7, 9, 3), dtype=np.uint8)
        expected = np.zeros_like(a)
        for y in range(7):
            for x in range(9):
                sums = np.zeros(3); divisor = 0.
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        p = a[max(0, min(6, y+dy)), max(0, min(8, x+dx))].astype(float)
                        delta = p-a[y, x]
                        w = np.exp(-(dx*dx+dy*dy)/(2*1.2**2)-np.dot(delta, delta)/(6*12**2))
                        sums += w*p; divisor += w
                expected[y, x] = np.rint(sums/divisor)
        actual = np.asarray(bilateral(Image.fromarray(a), 2, 1.2, 12, rows=3))
        np.testing.assert_array_equal(actual, expected)

    def test_dct_matches_dense_64x64_patch_oracle(self):
        # Dense transform and independent per-patch accumulation on the whole
        # tiny grid, instead of batched separable transforms and row strips.
        a = np.random.default_rng(83).integers(0, 256, (9, 11, 3), dtype=np.uint8)
        q = a.astype(float)
        y = .2126*q[..., 0]+.7152*q[..., 1]+.0722*q[..., 2]
        opponent = np.stack((y, (q[..., 2]-y)/1.8556, (q[..., 0]-y)/1.5748), axis=2)
        dct = np.array([[np.cos(np.pi*(n+.5)*k/8)*(np.sqrt(1/8) if k==0 else .5) for n in range(8)] for k in range(8)])
        dense = np.kron(dct, dct)
        acc = np.zeros((9, 11, 3)); count = np.zeros((9, 11))
        window = np.outer(np.sin(np.pi*(np.arange(8)+.5)/8)**2, np.sin(np.pi*(np.arange(8)+.5)/8)**2)
        for top in range(-4, 9, 4):
            for left in range(-4, 11, 4):
                patch = opponent[np.clip(np.arange(top, top+8), 0, 8)][:, np.clip(np.arange(left, left+8), 0, 10)]
                reconstructed = np.empty_like(patch)
                for channel, threshold in enumerate((6., 10., 10.)):
                    coefficients = dense @ patch[..., channel].ravel()
                    for i in range(1, 64):
                        v = abs(coefficients[i])
                        if v <= threshold: coefficients[i] = 0
                        elif v < 3*threshold: coefficients[i] = np.sign(coefficients[i])*1.5*(v-threshold)
                    reconstructed[..., channel] = (dense.T @ coefficients).reshape(8, 8)
                for dy in range(8):
                    for dx in range(8):
                        yy, xx = top+dy, left+dx
                        if 0<=yy<9 and 0<=xx<11:
                            acc[yy, xx] += reconstructed[dy, dx]*window[dy, dx]
                            count[yy, xx] += window[dy, dx]
        q = acc/count[..., None]
        r, b = q[..., 0]+1.5748*q[..., 2], q[..., 0]+1.8556*q[..., 1]
        g = (q[..., 0]-.2126*r-.0722*b)/.7152
        expected = np.rint(np.clip(np.stack((r, g, b), axis=2), 0, 255)).astype(np.uint8)
        np.testing.assert_array_equal(np.asarray(dct_firm(Image.fromarray(a), 6., 10., rows=4)), expected)

    def test_strips_are_pixel_identical(self):
        image = Image.fromarray(np.random.default_rng(112).integers(0, 256, (137, 43, 3), dtype=np.uint8))
        for candidate in CANDIDATES:
            with self.subTest(candidate=candidate['id']):
                np.testing.assert_array_equal(np.asarray(apply(image, candidate, rows=4)), np.asarray(apply(image, candidate, rows=128)))

    def test_constant_colours_survive(self):
        for colour in [(0, 0, 0), (255, 255, 255), (22, 142, 230), (128, 128, 128)]:
            for candidate in CANDIDATES:
                with self.subTest(candidate=candidate['id'], colour=colour):
                    image=Image.new('RGB', (19, 13), colour)
                    self.assertEqual(apply(image, candidate).tobytes(), image.tobytes())

    def test_tiny_edges_and_one_pixel_axes(self):
        for size in [(1, 1), (1, 17), (17, 1), (3, 2)]:
            image=Image.fromarray(np.random.default_rng(5).integers(0, 256, (size[1], size[0], 3), dtype=np.uint8))
            for candidate in CANDIDATES:
                with self.subTest(candidate=candidate['id'], size=size):
                    self.assertEqual(apply(image, candidate).size, size)

    def test_dct_zero_threshold_identity(self):
        image=Image.fromarray(np.random.default_rng(18).integers(0, 256, (33, 45, 3), dtype=np.uint8))
        self.assertEqual(dct_firm(image, 0., 0.).tobytes(), image.tobytes())

    def test_input_metadata_and_determinism(self):
        image=Image.fromarray(np.random.default_rng(2).integers(0, 256, (21, 25, 3), dtype=np.uint8))
        image.info['icc_profile']=b'opaque-test-metadata'
        before=image.tobytes()
        for candidate in CANDIDATES:
            output=apply(image, candidate)
            self.assertEqual(output.tobytes(), apply(image, candidate).tobytes())
            self.assertEqual(image.tobytes(), before)
            self.assertEqual(output.info['icc_profile'], image.info['icc_profile'])
            self.assertEqual(output.mode, 'RGB')

    def test_unsupported_modes_are_rejected(self):
        for mode in ['RGBA', 'L', 'P']:
            for candidate in CANDIDATES:
                with self.assertRaises(ValueError): apply(Image.new(mode, (8, 8)), candidate)

    def test_invalid_configuration_is_rejected(self):
        image=Image.new('RGB', (8, 8))
        for kw in [{'rows':3}, {'ratio':1}, {'luma_threshold':-1}]:
            args={'luma_threshold':6, 'chroma_threshold':10, **kw}
            with self.assertRaises(ValueError): dct_firm(image, **args)
        with self.assertRaises(ValueError): bilateral(image, 2, 1.2, 0)
        with self.assertRaises(ValueError): apply(image, {'method':'unknown'})


if __name__ == '__main__': unittest.main()
