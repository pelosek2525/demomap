#!/usr/bin/env python3
"""Process AI-generated textures into 512x512 WebP PBR triplets (albedo, normal, roughness)."""

from pathlib import Path
from PIL import Image, ImageFilter

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    HAS_NUMPY = False

ARTIFACT_DIR = Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/b016f17d-9267-49cc-8b4a-964a199b98f5"
)
OUT_DIR = Path("/home/antigravity/pelosek2525/demomap/public/assets/textures")
SIZE = 512

TEXTURES = [
    # (output_name, filename_prefix, normal_strength, rough_min, rough_max, crop_margin_ratio, fill_white_corners)
    ("track_ballast", "tex_track_ballast_", 2.4, 0.72, 0.96, 0.0, False),
    ("train_side", "tex_train_side_", 1.4, 0.28, 0.56, 0.0, False),
    ("breakable_crate", "tex_breakable_crate_", 2.2, 0.58, 0.88, 0.032, True),
    ("hazard_stripes", "tex_hazard_stripes_", 1.2, 0.38, 0.68, 0.0, False),
    ("tunnel_concrete", "tex_tunnel_concrete_", 1.8, 0.68, 0.94, 0.0, False),
    ("city_facade", "tex_city_facade_", 1.9, 0.55, 0.88, 0.0, False),
]


def find_latest_image(prefix: str) -> Path:
    matches = sorted(ARTIFACT_DIR.glob(f"{prefix}*"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not matches:
        raise FileNotFoundError(f"No texture matching {prefix}* in {ARTIFACT_DIR}")
    return matches[0]


def make_crate_wood_from_crate(crate_img: Image.Image) -> Image.Image:
    """Extract clean center plank band to create a matching wood texture without target."""
    w, h = crate_img.size
    # Take the outer wood border beam strips and tile them softly
    top_bar = crate_img.crop((int(w * 0.22), int(h * 0.04), int(w * 0.78), int(h * 0.14)))
    wood = Image.new("RGB", (SIZE, SIZE))
    band_h = max(32, SIZE // 8)
    for row in range(8):
        strip = top_bar.resize((SIZE, band_h), Image.Resampling.LANCZOS)
        if row % 2 == 1:
            strip = strip.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        wood.paste(strip, (0, row * band_h))
    return wood


def replace_corner_white(img: Image.Image) -> Image.Image:
    """Fill tiny outer near-white corner pixels with dark steel tone so crate edges have zero halos."""
    rgb = img.convert("RGB")
    w, h = rgb.size
    pixels = rgb.load()
    margin = int(min(w, h) * 0.09)
    steel = (64, 70, 80)
    for y in range(h):
        in_y = y < margin or y >= h - margin
        if not in_y:
            continue
        for x in range(w):
            if x < margin or x >= w - margin:
                r, g, b = pixels[x, y]
                if r > 228 and g > 228 and b > 228:
                    pixels[x, y] = steel
    return rgb


def generate_normal_map(albedo: Image.Image, strength: float) -> Image.Image:
    gray = albedo.convert("L").filter(ImageFilter.GaussianBlur(radius=0.6))
    if HAS_NUMPY:
        h = np.asarray(gray, dtype=np.float32) / 255.0
        # Sobel gradients with wrap padding for seamless edges
        p = np.pad(h, 1, mode="wrap")
        dx = (
            (p[:-2, 2:] + 2.0 * p[1:-1, 2:] + p[2:, 2:])
            - (p[:-2, :-2] + 2.0 * p[1:-1, :-2] + p[2:, :-2])
        ) * strength
        dy = (
            (p[2:, :-2] + 2.0 * p[2:, 1:-1] + p[2:, 2:])
            - (p[:-2, :-2] + 2.0 * p[:-2, 1:-1] + p[:-2, 2:])
        ) * strength
        nz = np.ones_like(dx)
        nx = -dx
        ny = dy
        length = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
        nx /= length
        ny /= length
        nz /= length
        rgb = np.stack([(nx * 0.5 + 0.5), (ny * 0.5 + 0.5), (nz * 0.5 + 0.5)], axis=-1)
        rgb = np.clip(rgb * 255.0, 0, 255).astype(np.uint8)
        return Image.fromarray(rgb, mode="RGB")

    # Pure-PIL fallback
    w, h = gray.size
    src = gray.load()
    out = Image.new("RGB", (w, h))
    dst = out.load()
    for y in range(h):
        ym = (y - 1) % h
        yp = (y + 1) % h
        for x in range(w):
            xm = (x - 1) % w
            xp = (x + 1) % w
            dx = (
                src[xp, ym] + 2 * src[xp, y] + src[xp, yp]
                - (src[xm, ym] + 2 * src[xm, y] + src[xm, yp])
            ) / 255.0 * strength
            dy = (
                src[xm, yp] + 2 * src[x, yp] + src[xp, yp]
                - (src[xm, ym] + 2 * src[x, ym] + src[xp, ym])
            ) / 255.0 * strength
            nx, ny, nz = -dx, dy, 1.0
            ln = (nx * nx + ny * ny + nz * nz) ** 0.5 + 1e-8
            dst[x, y] = (
                int(max(0, min(255, (nx / ln * 0.5 + 0.5) * 255))),
                int(max(0, min(255, (ny / ln * 0.5 + 0.5) * 255))),
                int(max(0, min(255, (nz / ln * 0.5 + 0.5) * 255))),
            )
    return out


def generate_roughness_map(albedo: Image.Image, r_min: float, r_max: float) -> Image.Image:
    gray = albedo.convert("L")
    if HAS_NUMPY:
        lum = np.asarray(gray, dtype=np.float32) / 255.0
        # Invert subtly so darker crevices feel rougher, lighter highlights slightly glossier
        rough = r_max - (r_max - r_min) * lum
        arr = np.clip(rough * 255.0, 0, 255).astype(np.uint8)
        return Image.fromarray(arr, mode="L")
    return gray.point(lambda v: int(max(0, min(255, (r_max - (r_max - r_min) * (v / 255.0)) * 255))))


def save_triplet(name: str, albedo: Image.Image, normal_strength: float, r_min: float, r_max: float) -> None:
    albedo_path = OUT_DIR / f"{name}_albedo.webp"
    normal_path = OUT_DIR / f"{name}_normal.webp"
    rough_path = OUT_DIR / f"{name}_roughness.webp"

    albedo.save(albedo_path, "WEBP", quality=86, method=6)
    generate_normal_map(albedo, normal_strength).save(normal_path, "WEBP", quality=84, method=6)
    generate_roughness_map(albedo, r_min, r_max).save(rough_path, "WEBP", quality=82, method=6)
    print(f"[tex] Saved {name}: albedo={albedo_path.stat().st_size//1024}KB")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    crate_img_for_wood = None

    for name, prefix, strength, r_min, r_max, margin, fill_white in TEXTURES:
        src = find_latest_image(prefix)
        img = Image.open(src).convert("RGB")
        if margin > 0:
            w, h = img.size
            mx, my = int(w * margin), int(h * margin)
            img = img.crop((mx, my, w - mx, h - my))
        if fill_white:
            img = replace_corner_white(img)
        img = img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
        save_triplet(name, img, strength, r_min, r_max)
        if name == "breakable_crate":
            crate_img_for_wood = img

    if crate_img_for_wood is not None:
        wood = make_crate_wood_from_crate(crate_img_for_wood)
        save_triplet("crate_wood", wood, 1.8, 0.65, 0.90)

    print(f"[tex] Done! Processed textures into {OUT_DIR}")


if __name__ == "__main__":
    main()
