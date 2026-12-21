"""Rasterize only user ink from one local worksheet snapshot."""

from math import ceil, hypot

from PIL import Image, ImageDraw


def radius(width, pressure):
    return width * (0.28 + 0.72 * pressure) / 2


def rasterize(strokes):
    ink = [(point, radius(stroke["width"], point["pressure"]))
           for stroke in strokes for point in stroke["points"]]
    left = min(point["x"] - pad for point, pad in ink)
    right = max(point["x"] + pad for point, pad in ink)
    top = min(point["y"] - pad for point, pad in ink)
    bottom = max(point["y"] + pad for point, pad in ink)
    scale = min(900 / (right - left), 128 / (bottom - top), 6)
    margin = 10
    sample = 3
    size = (ceil((right - left) * scale) + 2 * margin, ceil((bottom - top) * scale) + 2 * margin)
    image = Image.new("L", (size[0] * sample, size[1] * sample), 255)
    drawing = ImageDraw.Draw(image)

    for stroke in strokes:
        previous = None
        for point in stroke["points"]:
            x = ((point["x"] - left) * scale + margin) * sample
            y = ((point["y"] - top) * scale + margin) * sample
            r = max(sample / 2, radius(stroke["width"], point["pressure"]) * scale * sample)
            if previous:
                px, py, pr = previous
                distance = hypot(x - px, y - py)
                if distance:
                    dx, dy = -(y - py) / distance, (x - px) / distance
                    drawing.polygon([(px + dx * pr, py + dy * pr), (x + dx * r, y + dy * r),
                                     (x - dx * r, y - dy * r), (px - dx * pr, py - dy * pr)], fill=0)
            drawing.ellipse((x - r, y - r, x + r, y + r), fill=0)
            previous = x, y, r
    return image.resize(size, Image.Resampling.LANCZOS)
