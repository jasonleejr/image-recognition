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


TREE = {'LabelName': 'root', 'Subcategory': [
    {'LabelName': 'person', 'Subcategory': [{'LabelName': 'man'}, {'LabelName': 'woman'}],
     'Part': [{'LabelName': 'face'}]},
    {'LabelName': 'furniture', 'Subcategory': [
        {'LabelName': 'table', 'Subcategory': [{'LabelName': 'coffee table'}, {'LabelName': 'desk'}]}]},
]}


def write_csv(folder, name, header, rows):
    path = os.path.join(folder, name)
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(','.join(header) + '\n')
        for row in rows:
            f.write(','.join(row) + '\n')
    return path


class LabelHierarchyTest(unittest.TestCase):
    def test_children_count_as_their_parent_but_parts_and_ancestors_do_not(self):
        table = detector.label_map(TREE, ['person', 'table'])
        self.assertEqual(table, {'person': 0, 'man': 0, 'woman': 0, 'table': 1, 'coffee table': 1, 'desk': 1})

    def test_a_chosen_child_keeps_its_own_class(self):
        table = detector.label_map(TREE, ['table', 'desk'])
        self.assertEqual(table['coffee table'], 0)
        self.assertEqual(table['desk'], 1)


class CollectTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.folder = tempfile.mkdtemp()
        self.table = detector.label_map(TREE, ['person', 'table'])

    def test_boxes_follow_the_hierarchy_and_group_boxes_are_kept_apart(self):
        header = ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin', 'YMax', 'IsGroupOf']
        rows = [['a', 'woman', '0.1', '0.3', '0.2', '0.6', '0'], ['a', 'desk', '0.5', '0.9', '0.5', '0.9', '0'],
                ['a', 'man', '0', '1', '0', '1', '1'], ['b', 'face', '0', '1', '0', '1', '0'],
                ['c', 'man', '0.2', '0.4', '0.2', '0.4', '1']]
        boxes, groups = detector.collect_boxes(write_csv(self.folder, 'boxes.csv', header, rows), self.table)
        self.assertEqual(boxes, {'a': [[0.1, 0.2, 0.3, 0.6, 0], [0.5, 0.5, 0.9, 0.9, 1]]})
        self.assertEqual(groups, {'a': [[0.0, 0.0, 1.0, 1.0, 0]], 'c': [[0.2, 0.2, 0.4, 0.4, 0]]})

    def test_known_classes_use_positive_children_but_only_exact_negatives(self):
        header = ['ImageID', 'Source', 'LabelName', 'Confidence']
        rows = [['a', 'h', 'woman', '1'], ['a', 'h', 'table', '0'], ['b', 'h', 'man', '0'],
                ['b', 'h', 'person', '0'], ['c', 'h', 'desk', '0'], ['z', 'h', 'person', '1']]
        known = detector.collect_known(write_csv(self.folder, 'labels.csv', header, rows), self.table,
                                       ['person', 'table'], {'a', 'b', 'c'})
        self.assertEqual(known, {'a': [0, 1], 'b': [0]})


class NegativeWeightTest(unittest.TestCase):
    def test_group_area_and_unknown_classes_are_not_punished(self):
        weight = detector.negative_weight(np.array([[0, 0, 64, 64]], np.float32), [1], known=[0, 1],
                                          num_classes=3, size=128)
        self.assertEqual(weight.shape, (3, 16, 16))
        self.assertTrue(np.all(weight[0] == 1))
        self.assertTrue(np.all(weight[1, :8, :8] == 0) and weight[1, 8:, 8:].min() == 1)
        self.assertTrue(np.all(weight[2] == 0))

    def test_without_extra_information_everything_counts(self):
        weight = detector.negative_weight(np.zeros((0, 4), np.float32), [], known=None, num_classes=2, size=64)
        self.assertTrue(np.all(weight == 1))


class IgnoreInEvaluationTest(unittest.TestCase):
    def test_detection_inside_a_group_box_is_neither_right_nor_wrong(self):
        truths = {0: np.array([[0, 0, 10, 10]], np.float32)}
        groups = {0: np.array([[50, 50, 100, 100]], np.float32)}
        ranked = [(0, 0.9, [60, 60, 70, 70]), (0, 0.8, [0, 0, 10, 10])]
        self.assertAlmostEqual(detector.average_precision(ranked, truths), 0.5)
        self.assertEqual(detector.average_precision(ranked, truths, groups=groups), 1.0)


class EpochPlanTest(unittest.TestCase):
    def test_epochs_shrink_to_fit_the_time_budget(self):
        self.assertEqual(detector.plan_epochs(80, hours=0, minutes_per_epoch=10), 80)
        self.assertEqual(detector.plan_epochs(80, hours=5, minutes_per_epoch=10), 27)
        self.assertEqual(detector.plan_epochs(20, hours=5, minutes_per_epoch=1), 20)
        self.assertEqual(detector.plan_epochs(80, hours=0.01, minutes_per_epoch=10), 1)


@unittest.skipUnless(HAS_TORCH, '沒有安裝 PyTorch')
class ModelTest(unittest.TestCase):
    def test_weight_zero_removes_the_negative_loss(self):
        import torch
        logits = torch.full((1, 2, 4, 4), 2.0)
        heat = torch.zeros(1, 2, 4, 4)
        reg, mask = torch.zeros(1, 4, 4, 4), torch.zeros(1, 4, 4)
        full, _ = detector.losses(logits, reg, heat, reg, mask)
        none, _ = detector.losses(logits, reg, heat, reg, mask, torch.zeros(1, 2, 4, 4))
        self.assertGreater(full.item(), 0)
        self.assertEqual(none.item(), 0)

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

    def test_web_outputs_give_the_same_boxes_as_decode(self):
        """網站用的格式（每個位置一個候選框、0～1 的中心點與寬高）解回來要和 decode 一模一樣，長寬不同也一樣。"""
        import torch
        torch.manual_seed(0)
        heat_logits = torch.randn(1, 3, 8, 12) * 3
        reg = torch.rand(1, 4, 8, 12) * 4
        width, height = 12 * detector.STRIDE, 8 * detector.STRIDE
        expected = detector.decode(detector.peaks(heat_logits)[0].numpy(), reg[0].numpy(), top_k=1000, threshold=0.3)
        logits, boxes = detector.web_outputs(heat_logits, reg)
        self.assertEqual(tuple(logits.shape), (1, 8 * 12, 3))
        self.assertEqual(tuple(boxes.shape), (1, 8 * 12, 4))
        scores = torch.sigmoid(logits[0])
        picked = [(i, c, scores[i, c].item()) for i in range(scores.shape[0]) for c in range(3) if scores[i, c] >= 0.3]
        picked.sort(key=lambda p: -p[2])
        self.assertEqual(len(picked), len(expected))
        for (i, c, score), (cls, want, x1, y1, x2, y2) in zip(picked, expected):
            cx, cy, w, h = boxes[0, i].tolist()
            self.assertEqual(c, cls)
            self.assertAlmostEqual(score, want, places=4)
            got = [(cx - w / 2) * width, (cy - h / 2) * height, (cx + w / 2) * width, (cy + h / 2) * height]
            np.testing.assert_allclose(got, [x1, y1, x2, y2], atol=1e-3)


if __name__ == '__main__':
    unittest.main()
