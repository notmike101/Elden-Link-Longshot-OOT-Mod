"""Pack Margit's embedded images into the opaque and cutout BFRES UV layouts."""
import io
import json
import sys

from PIL import Image


source, prefix = sys.argv[1:]
with open(source, 'rb') as glb:
    for group, tiles in json.load(sys.stdin).items():
        color = Image.new('RGBA', (2048, 2048))
        normal = Image.new('RGB', color.size, (128, 128, 255))
        for tile in tiles:
            x, y, width, height = tile['box']
            for target, image in [(color, tile['color']), (normal, tile['normal'])]:
                if image is None:
                    continue
                offset, length = image
                glb.seek(offset)
                pixels = Image.open(io.BytesIO(glb.read(length))).convert(target.mode)
                if pixels.size != (width, height):
                    pixels = pixels.resize((width, height), Image.Resampling.LANCZOS)
                target.paste(pixels, (x, y))
        color.save(f'{prefix}_{group}.png', compress_level=2)
        normal.save(f'{prefix}_{group}N.png', compress_level=2)

# The source has scalar roughness and no baked AO. Do not shade it with the
# Stalfos' surface detail, which has a completely unrelated UV layout.
for suffix, level in [('Rough', 209), ('AO', 255)]:
    Image.new('RGB', (8, 8), (level,) * 3).save(f'{prefix}_{suffix}.png')
