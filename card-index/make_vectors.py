"""Test vectors so the Swift and TypeScript fingerprints can be checked against this one."""
import base64, json
import numpy as np
import fingerprint as fp

rng = np.random.default_rng(7)
cases = []
for k, (h, w) in enumerate([(279, 200), (349, 250), (140, 100), (500, 360)]):
    y, x = np.mgrid[0:h, 0:w]
    img = np.stack([
        (127 + 120 * np.sin(x / (7 + k) + y / 11)),
        (127 + 120 * np.cos(y / (5 + k))),
        ((x * 3 + y * 2 + k * 40) % 256),
    ], axis=-1)
    img += rng.normal(0, 18, img.shape)
    img = np.clip(img, 0, 255).astype(np.uint8)
    cases.append({"w": w, "h": h, "rgb": base64.b64encode(img.tobytes()).decode(), "fingerprint": fp.fingerprint(img).tobytes().hex()})
json.dump(cases, open("vectors.json", "w"))
print("wrote", len(cases), "vectors")
