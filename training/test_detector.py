"""detector.py 的測試：python -m unittest training/test_detector.py（模型相關的測試在沒有 PyTorch 時略過）。"""
import importlib.util
import os
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import detector  # noqa: E402

HAS_TORCH = importlib.util.find_spec('torch') is not None


def only_peaks(heat):
    """測試用：只留下每個高斯的中心（值是 1 的點），模擬模型匯出時的峰值篩選。"""
    return np.where(heat >= 1.0, heat, 0).astype(np.float32)


class EncodeDecodeTest(unittest.TestCase):
    def test_encode_then_decode_returns_the_same_boxes(self):
        boxes = np.array([[40, 40, 120, 100], [150, 30, 230, 200]], np.float32)
        heat, reg, mask = detector.encode(boxes, [0, 1], num_classes=3, size=256)
        self.assertEqual(heat.shape, (3, 32, 32))
        self.assertEqual(mask.sum(), 2)
        found = sorted(detector.decode(only_peaks(heat), reg, threshold=0.5))
        self.assertEqual([f[0] for f in found], [0, 1])
        for f, box in zip(found, boxes):
            np.testing.assert_allclose(f[2:], box, atol=1e-3)

    def test_heatmap_peak_is_exactly_one_and_falls_off(self):
        heat, _, _ = detector.encode(np.array([[64, 64, 128, 128]], np.float32), [0], 1, 256)
        self.assertEqual(heat.max(), 1.0)
        self.assertLess(heat[0, 12, 10], 1.0)

    def test_box_at_the_edge_does_not_crash(self):
        heat, reg, mask = detector.encode(np.array([[240, 240, 256, 256]], np.float32), [0], 1, 256)
        self.assertEqual(mask.sum(), 1)


class LetterboxTest(unittest.TestCase):
    def test_wide_image_is_centred_with_padding_and_boxes_follow(self):
        image = Image.new('RGB', (200, 100))
        canvas, boxes, keep = detector.letterbox(image, np.array([[0, 0, 1, 1], [0.5, 0.5, 0.75, 1]], np.float32), 256)
        self.assertEqual(canvas.size, (256, 256))
        np.testing.assert_allclose(boxes[0], [0, 64, 256, 192])
        np.testing.assert_allclose(boxes[1], [128, 128, 192, 192])
        self.assertEqual(list(keep), [0, 1])

    def test_random_augmentation_keeps_boxes_inside_the_canvas(self):
        rng = np.random.default_rng(1)
        image = Image.new('RGB', (300, 200))
        for _ in range(50):
            _, boxes, _ = detector.letterbox(image, np.array([[0.1, 0.1, 0.9, 0.9]], np.float32), 128, rng)
            self.assertTrue(np.all(boxes >= 0) and np.all(boxes <= 128))


class AveragePrecisionTest(unittest.TestCase):
    def test_perfect_and_half_precision(self):
        truths = {0: np.array([[0, 0, 10, 10]], np.float32)}
        self.assertEqual(detector.average_precision([(0, 0.9, [0, 0, 10, 10])], truths), 1.0)
        ranked = [(0, 0.9, [50, 50, 60, 60]), (0, 0.8, [0, 0, 10, 10])]
        self.assertAlmostEqual(detector.average_precision(ranked, truths), 0.5)

    def test_duplicate_detection_counts_once_and_no_truth_returns_none(self):
        truths = {0: np.array([[0, 0, 10, 10]], np.float32)}
        twice = [(0, 0.9, [0, 0, 10, 10]), (0, 0.8, [0, 0, 10, 10])]
        self.assertEqual(detector.average_precision(twice, truths), 1.0)
        self.assertIsNone(detector.average_precision(twice, {0: np.zeros((0, 4), np.float32)}))


@unittest.skipUnless(HAS_TORCH, '沒有安裝 PyTorch')
class ModelTest(unittest.TestCase):
    def test_output_shapes_and_peak_filter(self):
        import torch
        model = detector.build_model(num_classes=5, width=0.5).eval()
        heat, reg = model(torch.zeros(2, 3, 128, 128))
        self.assertEqual(tuple(heat.shape), (2, 5, 16, 16))
        self.assertEqual(tuple(reg.shape), (2, 4, 16, 16))
        logits = torch.full((1, 1, 5, 5), -5.0)
        logits[0, 0, 2, 2], logits[0, 0, 2, 3] = 3.0, 2.0
        kept = detector.peaks(logits)
        self.assertGreater(kept[0, 0, 2, 2].item(), 0.9)
        self.assertEqual(kept[0, 0, 2, 3].item(), 0.0)


if __name__ == '__main__':
    unittest.main()
