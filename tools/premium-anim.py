"""Turn a green-screen character video into the transparent loop the app plays.

The premium animations (legendary and up) come from a video model, which has
no alpha channel: the character is rendered on flat #00FF00 and keyed out
here, then cropped, feathered, loop-closed and written as animated WebP.

usage:
    python3 tools/premium-anim.py in.mp4 icons/anim-premium/<id>.webp [fps] [size]
        [--hard]      key harder; for clips with no teal/cyan in them (fire)
        [--mist]      thin dim haze that reads as dirt on the light theme
        [--crop=N]    tighter window for a portrait drawn small in its frame

Defaults are 12 fps at 288px. Needs ffmpeg, numpy and Pillow.
"""
import sys, subprocess, numpy as np
from PIL import Image
pos = [x for x in sys.argv[1:] if not x.startswith('--')]
src, dst = pos[0], pos[1]
fps = float(pos[2]) if len(pos) > 2 else 12
size = int(pos[3]) if len(pos) > 3 else 288
W = H = 640
raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', src, '-vf', f'fps={fps},scale={W}:{H}',
                      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
fr = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32)
# drop the last frame if it duplicates the first (start == end image)
if len(fr) > 2 and np.abs(fr[-1] - fr[0]).mean() < 6: fr = fr[:-1]
r, g, b = fr[..., 0], fr[..., 1], fr[..., 2]
spill = g - np.maximum(r, b)                      # how much greener than it should be
# 30 = fully opaque, 110 = fully keyed. --hard keys harder, for clips with
# no teal/cyan in them (fire): a flame glow blended with the screen sits at a
# small positive spill and would otherwise stay opaque as olive.
lo, hi = (-15, 90) if '--hard' in sys.argv else (30, 110)
a = 1 - np.clip((spill - lo) / (hi - lo), 0, 1)
# despill. Opaque pixels: green may not exceed the larger of red/blue (keeps
# teal teal). Semi-transparent pixels (sparkles, soft edges) carry screen
# green mixed in, so they are pulled to the mean of red and blue instead,
# which turns a gold sparkle seen through green back into warm gold rather
# than lime. Un-mixing against the screen colour overshoots into magenta.
lim = a * np.maximum(r, b) + (1 - a) * (r + b) / 2
rgb = np.stack([r, np.minimum(g, lim), b], -1)
# Glows and sparkles are light, not paint: seen through the screen they come
# out dim, and dim fire on a light theme reads as mud. Re-brighten
# semi-transparent pixels that carry real colour (dark outline edges don't).
mx = np.maximum(rgb.max(-1, keepdims=True), 1)
f = ((1 - a) * np.clip((np.maximum(r, b) - 60) / 60, 0, 1))[..., None]
rgb = rgb * (1 - f) + rgb * (255 / mx) * f
if '--mist' in sys.argv:
    # thin dim haze (a smoke cloud reads as dirt on a light theme); bright
    # sparkles and anything near-opaque keep their alpha
    lum = rgb.mean(-1)
    thin = np.clip((lum - 120) / 100, 0.15, 1)
    a = np.where(a < 0.85, a * thin, a)
alpha = (a * 255).astype(np.uint8)
# One fixed crop for every character, so they all sit at the same scale as
# each other and as their stills: the source frame put the portrait at 64%
# of the frame, centred, 10px low. A 560px window makes it ~73% of the box.
CROP, CY, CX = 560, 330, 320
for x in sys.argv:
    if x.startswith('--crop='): CROP = int(x[7:])  # a portrait drawn small in its own frame
y0, x0 = CY - CROP // 2, CX - CROP // 2
rgba = np.concatenate([rgb.clip(0, 255), alpha[..., None].astype(np.float32)], -1)[:, y0:y0 + CROP, x0:x0 + CROP]
# feather the edges so a sparkle leaving the window fades instead of cutting
ramp = np.clip(np.minimum(np.arange(CROP), np.arange(CROP)[::-1]) / (CROP * 0.07), 0, 1)
rgba[..., 3] *= np.minimum(ramp[:, None], ramp[None, :])
# close the loop: the clip is meant to return to its first frame but often
# ends with sparkles still in the air, so crossfade the last half-second
# into frame 0 and the restart is invisible
n = len(rgba); k = min(n // 4, int(round(fps * 0.5)))
for j in range(k):
    w = (j + 1) / (k + 1)
    rgba[n - k + j] = rgba[n - k + j] * (1 - w) + rgba[0] * w
frames = [Image.fromarray(f.astype(np.uint8), 'RGBA').resize((size, size), Image.LANCZOS) for f in rgba]
dur = int(round(1000 / fps))
frames[0].save(dst, save_all=True, append_images=frames[1:], duration=dur, loop=0,
               quality=72, method=4, lossless=False, background=(0, 0, 0, 0))
print(f'{dst}: {len(frames)} frames @ {dur}ms, {size}px')
