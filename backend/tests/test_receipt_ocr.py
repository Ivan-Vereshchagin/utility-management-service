import unittest
from types import SimpleNamespace

import numpy as np
import pytest
from PIL import Image

from app.receipt_ocr import text_is_vertical, upright_image


def box(width, height):
    return [[0, 0], [width, 0], [width, height], [0, height]]


class ReceiptOrientationTests(unittest.TestCase):
    def test_detects_sideways_text(self):
        self.assertTrue(text_is_vertical([box(10, 100)] * 8 + [box(40, 10)]))

    def test_keeps_horizontal_and_square_blocks(self):
        self.assertFalse(text_is_vertical([box(100, 10)] * 8 + [box(10, 100)]))
        self.assertFalse(text_is_vertical([box(10, 10)] * 8))

    def test_requires_enough_evidence(self):
        self.assertFalse(text_is_vertical([]))
        self.assertFalse(text_is_vertical([box(10, 100)] * 2))
        self.assertFalse(text_is_vertical([box(10, 100)] * 3 + [box(100, 10)] * 3))


class OrientationEngineStub:
    """Возвращает только геометрию и оценки направления, не загружая OCR-модели."""

    def __init__(self, *, vertical=False, labels=(), empty=False):
        self.vertical = vertical
        self.labels = iter(labels or [("0", 0.99)] * 4)
        self.empty = empty
        self.detections = 0

    def __call__(self, image, *, use_det, use_cls, use_rec):
        assert not use_rec, "Проверка направления не должна распознавать текст"
        if use_det:
            self.detections += 1
            if self.empty:
                return SimpleNamespace(boxes=None, img=np.asarray(image))
            if self.vertical and self.detections == 1:
                boxes = [box(10, 60)] * 4
            else:
                boxes = [
                    [[5, y], [55, y], [55, y + 10], [5, y + 10]]
                    for y in (5, 20, 35, 50)
                ]
            return SimpleNamespace(boxes=np.array(boxes), img=np.asarray(image))
        assert use_cls
        return SimpleNamespace(cls_res=[next(self.labels)])


@pytest.mark.parametrize(("vertical", "label", "rotation", "size", "marker"), [
    (False, "0", 0, (120, 80), (0, 0)),
    (True, "0", 90, (80, 120), (79, 0)),
    (False, "180", 180, (120, 80), (119, 79)),
    (True, "180", 270, (80, 120), (0, 119)),
])
def test_orientation_rotates_the_whole_page(vertical, label, rotation, size, marker):
    image = Image.new("RGB", (120, 80), "white")
    image.putpixel((0, 0), (255, 0, 0))
    engine = OrientationEngineStub(vertical=vertical, labels=[(label, 0.99)] * 4)

    upright, actual_rotation = upright_image(engine, image)

    assert actual_rotation == rotation
    assert upright.size == size
    assert upright.getpixel(marker) == (255, 0, 0)


@pytest.mark.parametrize("labels", [
    [("180", 0.6)] * 4,
    [("180", 0.99)] * 2 + [("0", 0.99)] * 2,
])
def test_uncertain_or_conflicting_orientation_does_not_flip_the_page(labels):
    image = Image.new("RGB", (120, 80), "white")
    image.putpixel((0, 0), (255, 0, 0))
    upright, rotation = upright_image(OrientationEngineStub(labels=labels), image)
    assert rotation == 0
    assert upright.getpixel((0, 0)) == (255, 0, 0)


def test_page_without_text_has_no_assumed_rotation():
    image = Image.new("RGB", (120, 80), "white")
    upright, rotation = upright_image(OrientationEngineStub(empty=True), image)
    assert rotation == 0
    assert upright is image
