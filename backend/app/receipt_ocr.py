from collections.abc import Sequence

from PIL import Image
from rapidocr import RapidOCR


def text_is_vertical(boxes: Sequence[Sequence[Sequence[float]]]) -> bool:
    horizontal = vertical = 0
    for box in boxes:
        width = max(point[0] for point in box) - min(point[0] for point in box)
        height = max(point[1] for point in box) - min(point[1] for point in box)
        horizontal += width > height * 2
        vertical += height > width * 2
    return vertical >= 3 and vertical > (horizontal + vertical) * 0.7


def upright_image(engine: RapidOCR, image: Image.Image) -> tuple[Image.Image, int]:
    """Определяет направление страницы по геометрии строк и их ориентации."""
    detection = engine(image, use_det=True, use_cls=False, use_rec=False)
    if detection.boxes is None:
        return image, 0
    rotation = 0
    if text_is_vertical(detection.boxes.tolist()):
        image = image.transpose(Image.Transpose.ROTATE_270)
        rotation = 90
        detection = engine(image, use_det=True, use_cls=False, use_rec=False)
    if detection.boxes is None or detection.img is None:
        return image, rotation

    # Широкие строки содержат больше букв и надёжнее одиночных цифр.
    regions = []
    for box in detection.boxes:
        left, top = int(min(point[0] for point in box)), int(min(point[1] for point in box))
        right, bottom = int(max(point[0] for point in box)), int(max(point[1] for point in box))
        if right - left > (bottom - top) * 3 and bottom > top:
            regions.append((right - left, left, top, right, bottom))
    votes = {"0": 0, "180": 0}
    for _, left, top, right, bottom in sorted(regions, reverse=True)[:12]:
        crop = detection.img[max(top, 0):bottom, max(left, 0):right]
        if crop.size == 0:
            continue
        classified = engine(crop, use_det=False, use_cls=True, use_rec=False)
        for label, score in getattr(classified, "cls_res", None) or ():
            if label in votes and score >= 0.9:
                votes[label] += 1
    if votes["180"] >= 3 and votes["180"] > votes["0"] * 1.5:
        image = image.transpose(Image.Transpose.ROTATE_180)
        rotation = (rotation + 180) % 360
    return image, rotation
