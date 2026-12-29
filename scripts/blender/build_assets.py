#!/usr/bin/env python3
"""
Headless Blender 4.0 asset generator for Subway Dash FP.

Exports sculpted, beveled, UV-mapped .glb assets (Y-up, grounded at Z=0 -> Y=0,
front facing Blender -Y -> Three.js +Z toward the player camera) with semantic
material names mapped cleanly to shared WebP PBR textures in Three.js.

Usage:
  blender -b --python scripts/blender/build_assets.py
"""

import math
import os
from pathlib import Path
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT = Path("/home/antigravity/pelosek2525/demomap")
MODELS_DIR = ROOT / "public" / "assets" / "models"
PREVIEWS_DIR = ROOT / "public" / "assets" / "previews"
TEX_DIR = ROOT / "public" / "assets" / "textures"

MODELS_DIR.mkdir(parents=True, exist_ok=True)
PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def get_or_create_material(name: str, color=(0.8, 0.8, 0.8, 1.0), metallic=0.0, roughness=0.5, emission=None, emission_strength=1.0, tex_file: str | None = None):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if tex_file is not None:
        path = TEX_DIR / tex_file
        if path.exists():
            img = bpy.data.images.load(str(path), check_existing=True)
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = img
            links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def make_object(name: str, bm: bmesh.types.BMesh, mat, smooth=False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def add_beveled_box(name: str, size: tuple[float, float, float], center: tuple[float, float, float], mat, bevel_width=0.03, bevel_segs=2, rot=(0.0, 0.0, 0.0), smooth=False):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel_width > 0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            segments=bevel_segs,
            affect="EDGES",
            clamp_overlap=True,
        )
    # Box UV projection in local meters
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x / max(size[0], 0.01) + 0.5, co.y / max(size[1], 0.01) + 0.5)
            elif ax >= ay:
                loop[uv_layer].uv = (co.y / max(size[1], 0.01) + 0.5, co.z / max(size[2], 0.01) + 0.5)
            else:
                loop[uv_layer].uv = (co.x / max(size[0], 0.01) + 0.5, co.z / max(size[2], 0.01) + 0.5)

    mat_rot = Euler(rot, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_rot, verts=bm.verts)
    return make_object(name, bm, mat, smooth=smooth)


def add_cylinder(name: str, radius: float, depth: float, center: tuple[float, float, float], mat, segs=16, rot=(0.0, 0.0, 0.0), smooth=True, radius2=None):
    bm = bmesh.new()
    r2 = radius if radius2 is None else radius2
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segs,
        radius1=radius,
        radius2=r2,
        depth=depth,
    )
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            u = math.atan2(co.y, co.x) / (2.0 * math.pi) + 0.5
            v = co.z / max(depth, 0.01) + 0.5
            loop[uv_layer].uv = (u, v)
    mat_rot = Euler(rot, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_rot, verts=bm.verts)
    return make_object(name, bm, mat, smooth=smooth)


def add_uv_panel(name: str, width: float, height: float, center: tuple[float, float, float], mat, normal_axis="-Y", thickness=0.04, rot=(0.0, 0.0, 0.0)):
    """Create a clean front-facing rectangular panel mapped 0..1 UVs on its main face."""
    bm = bmesh.new()
    if normal_axis in ("-Y", "+Y"):
        sx, sy, sz = width, thickness, height
    elif normal_axis in ("-X", "+X"):
        sx, sy, sz = thickness, width, height
    else:
        sx, sy, sz = width, height, thickness

    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((sx, sy, sz)), verts=bm.verts)
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            if normal_axis in ("-Y", "+Y"):
                u = co.x / max(sx, 0.001) + 0.5
                v = co.z / max(sz, 0.001) + 0.5
                if normal_axis == "+Y":
                    u = 1.0 - u
            elif normal_axis in ("-X", "+X"):
                u = co.y / max(sy, 0.001) + 0.5
                v = co.z / max(sz, 0.001) + 0.5
            else:
                u = co.x / max(sx, 0.001) + 0.5
                v = co.y / max(sy, 0.001) + 0.5
            loop[uv_layer].uv = (u, v)
    mat_rot = Euler(rot, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_rot, verts=bm.verts)
    return make_object(name, bm, mat, smooth=False)


def export_glb(filename: str):
    out_path = MODELS_DIR / filename
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        export_yup=True,
        export_materials="EXPORT",
        export_image_format="NONE",
        export_apply=True,
        export_attributes=True,
        use_selection=True,
    )
    print(f"[blender] Exported {out_path} ({out_path.stat().st_size // 1024} KB)")


def render_preview(name: str, cam_loc: tuple[float, float, float], target: tuple[float, float, float], ortho=False):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(PREVIEWS_DIR / f"{name}.png")

    # Bright daylight world
    world = bpy.data.worlds.new("PreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.52, 0.78, 0.98, 1.0)
        bg.inputs["Strength"].default_value = 0.95

    # Ground plane (not exported!)
    bpy.ops.mesh.primitive_plane_add(size=40.0, location=(0, 0, -0.005))
    ground = bpy.context.active_object
    ground.data.materials.append(get_or_create_material("_PreviewGround", (0.76, 0.79, 0.82, 1.0), 0.0, 0.9))

    # Sun light
    sun_data = bpy.data.lights.new("PreviewSun", type="SUN")
    sun_data.energy = 3.2
    sun_obj = bpy.data.objects.new("PreviewSun", sun_data)
    bpy.context.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = Euler((math.radians(48), math.radians(15), math.radians(-35)), "XYZ")

    # Camera looking at target
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 35
    if ortho:
        cam_data.type = "ORTHO"
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = Vector(cam_loc)
    direction = Vector(target) - Vector(cam_loc)
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    bpy.ops.render.render(write_still=True)
    print(f"[blender] Preview saved: {scene.render.filepath}")


# ---------------------------------------------------------------------------
# 1. Subway Train (subway_train.glb)
# Dimensions: ~2.64m wide (X), ~13.8m long (Y), ~3.45m tall (Z), front faces -Y
# ---------------------------------------------------------------------------

def build_subway_train():
    clear_scene()
    m_body = get_or_create_material("Mat_TrainBody", (0.14, 0.48, 0.86, 1.0), 0.35, 0.34, tex_file="train_side_albedo.webp")
    m_accent = get_or_create_material("Mat_TrainAccent", (1.0, 0.78, 0.08, 1.0), 0.25, 0.28)
    m_roof = get_or_create_material("Mat_RoofMetal", (0.74, 0.79, 0.84, 1.0), 0.45, 0.40)
    m_dark = get_or_create_material("Mat_DarkMetal", (0.16, 0.19, 0.24, 1.0), 0.72, 0.44)
    m_glass = get_or_create_material("Mat_TrainGlass", (0.09, 0.18, 0.28, 1.0), 0.12, 0.08)
    m_light = get_or_create_material("Mat_TrainLight", (1.0, 0.96, 0.80, 1.0), 0.0, 0.2, emission=(1.0, 0.94, 0.72, 1.0), emission_strength=4.5)
    m_red = get_or_create_material("Mat_TrainTailLight", (1.0, 0.20, 0.18, 1.0), 0.0, 0.2, emission=(1.0, 0.18, 0.15, 1.0), emission_strength=3.5)

    # Undercarriage chassis
    add_beveled_box("Chassis", (2.38, 13.0, 0.48), (0, 0, 0.48), m_dark, 0.04, 1)

    # Two bogies + 8 steel wheels grounded at Z=0
    for by in (-4.2, 4.2):
        add_beveled_box(f"Bogie_{by}", (2.15, 2.4, 0.36), (0, by, 0.38), m_dark, 0.04, 1)
        for wy in (by - 0.85, by + 0.85):
            for wx in (-0.82, 0.82):
                add_cylinder(
                    f"Wheel_{wx}_{wy}",
                    0.34,
                    0.18,
                    (wx, wy, 0.34),
                    m_dark,
                    segs=14,
                    rot=(0, math.pi / 2, 0),
                )

    # Main passenger car shell (beveled upper & lower)
    add_beveled_box("BodyShell", (2.56, 13.4, 2.42), (0, 0, 1.92), m_body, 0.18, 3, smooth=True)

    # Bold horizontal accent livery stripe around lower-mid flanks
    add_beveled_box("StripeLeft", (0.06, 13.05, 0.30), (-1.28, 0, 1.56), m_accent, 0.015, 1)
    add_beveled_box("StripeRight", (0.06, 13.05, 0.30), (1.28, 0, 1.56), m_accent, 0.015, 1)

    # Rounded roof cowling + 2 AC units + pantograph trim bars
    add_beveled_box("RoofCowling", (2.28, 13.1, 0.32), (0, 0, 3.16), m_roof, 0.12, 2, smooth=True)
    for ay in (-3.2, 3.2):
        add_beveled_box(f"RoofAC_{ay}", (1.58, 2.25, 0.24), (0, ay, 3.38), m_dark, 0.06, 2)
        add_beveled_box(f"RoofACGrille_{ay}", (1.22, 1.65, 0.04), (0, ay, 3.50), m_roof, 0.01, 1)

    # Front nose face (-Y) — sloped windshield, LED headsign, bumper, coupler, headlights
    add_beveled_box("FrontFrame", (2.34, 0.30, 2.18), (0, -6.68, 1.90), m_body, 0.10, 2)
    add_beveled_box("FrontWindshield", (1.96, 0.10, 0.92), (0, -6.82, 2.28), m_glass, 0.03, 1, rot=(math.radians(6), 0, 0))
    add_beveled_box("FrontWindshieldDivider", (0.08, 0.12, 0.94), (0, -6.83, 2.28), m_dark, 0.01, 1, rot=(math.radians(6), 0, 0))
    add_beveled_box("FrontDestSign", (1.42, 0.08, 0.22), (0, -6.80, 2.94), m_accent, 0.02, 1)
    add_beveled_box("FrontAccentBand", (2.22, 0.08, 0.24), (0, -6.83, 1.54), m_accent, 0.02, 1)
    add_beveled_box("FrontBumper", (2.42, 0.36, 0.28), (0, -6.78, 0.80), m_dark, 0.05, 2)
    add_beveled_box("Coupler", (0.36, 0.48, 0.26), (0, -7.02, 0.68), m_dark, 0.04, 1)

    for hx in (-0.82, 0.82):
        add_cylinder(f"HeadlightBezel_{hx}", 0.19, 0.10, (hx, -6.83, 1.15), m_dark, segs=14, rot=(math.pi / 2, 0, 0))
        add_cylinder(f"HeadlightLens_{hx}", 0.14, 0.08, (hx, -6.87, 1.15), m_light, segs=14, rot=(math.pi / 2, 0, 0))
        # Red rear tail lights (+Y)
        add_cylinder(f"Taillight_{hx}", 0.13, 0.08, (hx, 6.76, 1.15), m_red, segs=12, rot=(math.pi / 2, 0, 0))

    # Rear end cap details (+Y)
    add_beveled_box("RearGlass", (1.84, 0.10, 0.86), (0, 6.71, 2.26), m_glass, 0.03, 1)
    add_beveled_box("RearBumper", (2.40, 0.30, 0.26), (0, 6.74, 0.80), m_dark, 0.04, 1)

    # Side windows & sliding door bays (3 door pairs, 4 wide windows per side)
    for sx in (-1, 1):
        face_x = sx * 1.29
        for wy in (-4.8, -1.6, 1.6, 4.8):
            add_beveled_box(f"WinFrame_{sx}_{wy}", (0.06, 2.08, 0.92), (face_x, wy, 2.30), m_dark, 0.02, 1)
            add_beveled_box(f"WinGlass_{sx}_{wy}", (0.07, 1.92, 0.78), (face_x + sx * 0.006, wy, 2.30), m_glass, 0.01, 1)
        for dy in (-3.2, 0.0, 3.2):
            add_beveled_box(f"DoorFrame_{sx}_{dy}", (0.06, 1.14, 1.98), (face_x, dy, 1.84), m_roof, 0.02, 1)
            add_beveled_box(f"DoorSplit_{sx}_{dy}", (0.07, 0.05, 1.94), (face_x + sx * 0.008, dy, 1.84), m_dark, 0.005, 1)
            for dx_off in (-0.28, 0.28):
                add_beveled_box(f"DoorGlass_{sx}_{dy}_{dx_off}", (0.08, 0.36, 0.74), (face_x + sx * 0.01, dy + dx_off, 2.26), m_glass, 0.01, 1)

    export_glb("subway_train.glb")
    render_preview("subway_train", (6.2, -13.5, 4.2), (0, -2.5, 1.65))


# ---------------------------------------------------------------------------
# 2. Low Jump Barrier (low_barrier.glb)
# Dimensions: ~2.6m wide (X), ~1.12m tall (Z), grounded at Z=0
# ---------------------------------------------------------------------------

def build_low_barrier():
    clear_scene()
    m_hazard = get_or_create_material("Mat_Hazard", (1.0, 0.80, 0.05, 1.0), 0.12, 0.42, tex_file="hazard_stripes_albedo.webp")
    m_dark = get_or_create_material("Mat_DarkMetal", (0.17, 0.20, 0.26, 1.0), 0.75, 0.42)
    m_beacon = get_or_create_material("Mat_Beacon", (1.0, 0.56, 0.08, 1.0), 0.1, 0.2, emission=(1.0, 0.55, 0.05, 1.0), emission_strength=3.8)

    # A-frame steel legs on left & right
    for sx in (-1.06, 1.06):
        add_beveled_box(f"FootBase_{sx}", (0.14, 0.84, 0.09), (sx, 0, 0.045), m_dark, 0.015, 1)
        add_beveled_box(f"LegFront_{sx}", (0.09, 0.09, 1.08), (sx, -0.22, 0.52), m_dark, 0.015, 1, rot=(math.radians(-18), 0, 0))
        add_beveled_box(f"LegBack_{sx}", (0.09, 0.09, 1.08), (sx, 0.22, 0.52), m_dark, 0.015, 1, rot=(math.radians(18), 0, 0))
        # Cross brace
        add_beveled_box(f"LegBrace_{sx}", (0.07, 0.52, 0.07), (sx, 0, 0.42), m_dark, 0.01, 1)
        # Amber warning beacons on top of each upright
        add_cylinder(f"BeaconBase_{sx}", 0.09, 0.09, (sx, 0, 1.06), m_dark, segs=12)
        add_cylinder(f"BeaconLamp_{sx}", 0.07, 0.14, (sx, 0, 1.15), m_beacon, segs=12)

    # Thick upper hazard board + lower secondary rail
    add_uv_panel("HazardBoardMain", 2.58, 0.46, (0, -0.08, 0.84), m_hazard, normal_axis="-Y", thickness=0.14)
    add_uv_panel("HazardBoardLow", 2.42, 0.18, (0, -0.14, 0.36), m_hazard, normal_axis="-Y", thickness=0.10)
    # Bolted end caps
    for ex in (-1.28, 1.28):
        add_beveled_box(f"EndCap_{ex}", (0.07, 0.18, 0.48), (ex, -0.08, 0.84), m_dark, 0.015, 1)

    export_glb("low_barrier.glb")
    render_preview("low_barrier", (2.8, -3.9, 1.65), (0, 0, 0.55))


# ---------------------------------------------------------------------------
# 3. High Overhead Gantry (high_gantry.glb)
# Bottom clearance strictly at Z = 1.44m so standing (1.70m) hits & crouch (0.85m) clears!
# ---------------------------------------------------------------------------

def build_high_gantry():
    clear_scene()
    m_hazard = get_or_create_material("Mat_Hazard", (1.0, 0.80, 0.05, 1.0), 0.12, 0.42, tex_file="hazard_stripes_albedo.webp")
    m_dark = get_or_create_material("Mat_DarkMetal", (0.16, 0.19, 0.24, 1.0), 0.78, 0.40)
    m_sig_red = get_or_create_material("Mat_SignalLight", (1.0, 0.22, 0.16, 1.0), 0.0, 0.2, emission=(1.0, 0.22, 0.12, 1.0), emission_strength=4.2)

    # Outer truss pillars (leaving wide central lane opening X in [-1.32, +1.32])
    for sx in (-1.42, 1.42):
        add_beveled_box(f"PillarBase_{sx}", (0.38, 0.68, 0.18), (sx, 0, 0.09), m_dark, 0.02, 1)
        add_beveled_box(f"PillarColF_{sx}", (0.14, 0.14, 3.62), (sx, -0.20, 1.81), m_dark, 0.02, 1)
        add_beveled_box(f"PillarColB_{sx}", (0.14, 0.14, 3.62), (sx, 0.20, 1.81), m_dark, 0.02, 1)
        # Diagonal truss rungs
        for rz in (0.6, 1.25, 1.9, 2.55, 3.2):
            add_beveled_box(f"Rung_{sx}_{rz}", (0.12, 0.42, 0.07), (sx, 0, rz), m_dark, 0.01, 1)

    # Heavy overhead warning beam (bottom edge at Z = 1.46m!)
    add_beveled_box("OverheadFrame", (3.12, 0.66, 1.18), (0, 0, 2.05), m_dark, 0.04, 1)
    add_uv_panel("OverheadHazardFront", 2.98, 1.02, (0, -0.34, 2.05), m_hazard, normal_axis="-Y", thickness=0.08)
    add_uv_panel("OverheadHazardBack", 2.98, 1.02, (0, 0.34, 2.05), m_hazard, normal_axis="+Y", thickness=0.08)

    # Top bridge bar & hanging railway signal housing
    add_beveled_box("TopBeam", (3.24, 0.56, 0.28), (0, 0, 3.56), m_dark, 0.03, 1)
    for lx in (-0.85, 0.85):
        add_beveled_box(f"SignBox_{lx}", (0.42, 0.28, 0.58), (lx, -0.24, 3.06), m_dark, 0.03, 1)
        add_cylinder(f"SignLampTop_{lx}", 0.11, 0.08, (lx, -0.39, 3.16), m_sig_red, segs=12, rot=(math.pi / 2, 0, 0))
        add_cylinder(f"SignLampBot_{lx}", 0.11, 0.08, (lx, -0.39, 2.94), m_sig_red, segs=12, rot=(math.pi / 2, 0, 0))

    # Downward arrow warning chevron tabs along bottom edge
    for tx in (-0.95, 0.0, 0.95):
        add_beveled_box(f"ClearTab_{tx}", (0.48, 0.16, 0.14), (tx, -0.32, 1.48), m_sig_red, 0.02, 1)

    export_glb("high_gantry.glb")
    render_preview("high_gantry", (3.6, -6.2, 2.2), (0, 0, 1.85))


# ---------------------------------------------------------------------------
# 4. Breakable Smash Crate (breakable_crate.glb)
# Dimensions: ~2.25m wide, ~2.12m tall, ~1.25m deep, bold punch target facing -Y
# ---------------------------------------------------------------------------

def build_breakable_crate():
    clear_scene()
    m_target = get_or_create_material("Mat_CrateTarget", (0.85, 0.50, 0.22, 1.0), 0.05, 0.68, tex_file="breakable_crate_albedo.webp")
    m_wood = get_or_create_material("Mat_CrateWood", (0.68, 0.42, 0.20, 1.0), 0.02, 0.78, tex_file="crate_wood_albedo.webp")
    m_dark = get_or_create_material("Mat_DarkMetal", (0.18, 0.21, 0.26, 1.0), 0.72, 0.44)
    m_accent = get_or_create_material("Mat_CrateAccent", (1.0, 0.42, 0.10, 1.0), 0.05, 0.45, emission=(1.0, 0.35, 0.05, 1.0), emission_strength=0.8)

    # Core wooden crate cube sitting on ground
    add_beveled_box("CrateCore", (2.06, 1.12, 1.98), (0, 0, 1.02), m_wood, 0.05, 2)

    # Front & back UV-mapped target shield panels (0..1 clean bullseye mapping)
    add_uv_panel("CrateFaceFront", 2.04, 1.96, (0, -0.57, 1.02), m_target, normal_axis="-Y", thickness=0.06)
    add_uv_panel("CrateFaceBack", 2.04, 1.96, (0, 0.57, 1.02), m_target, normal_axis="+Y", thickness=0.06)

    # Left & right side panels with matching crate face (no awkward stretched strip UV on corner posts!)
    add_uv_panel("CrateFaceLeft", 1.10, 1.92, (-1.04, 0, 1.02), m_target, normal_axis="-X", thickness=0.06)
    add_uv_panel("CrateFaceRight", 1.10, 1.92, (1.04, 0, 1.02), m_target, normal_axis="+X", thickness=0.06)

    # Dark bolted steel edge corner armor posts (super crisp arcade silhouette!)
    for px in (-1.06, 1.06):
        for py in (-0.56, 0.56):
            add_beveled_box(f"Post_{px}_{py}", (0.16, 0.16, 2.08), (px, py, 1.04), m_dark, 0.025, 1)

    # Steel corner armor brackets (top & bottom)
    for px in (-1.08, 1.08):
        for pz in (0.16, 1.92):
            add_beveled_box(f"Bracket_{px}_{pz}", (0.20, 1.28, 0.22), (px, 0, pz), m_dark, 0.02, 1)

    # Glowing side warning strips so breakable crates pop unmistakably in daylight
    for sx in (-1.11, 1.11):
        add_beveled_box(f"GlowTrim_{sx}", (0.04, 0.85, 0.14), (sx, 0, 1.02), m_accent, 0.01, 1)
    add_beveled_box("TopCap", (2.28, 1.28, 0.12), (0, 0, 2.06), m_dark, 0.025, 1)

    export_glb("breakable_crate.glb")
    render_preview("breakable_crate", (2.8, -4.6, 1.75), (0, 0, 1.05))


# ---------------------------------------------------------------------------
# 5. First-Person Parkour/Boxing Glove (fp_glove.glb) — Left hand oriented forward (-Y)
# In Three.js we clone and flip X scale for the right hand.
# ---------------------------------------------------------------------------

def build_fp_glove():
    clear_scene()
    m_main = get_or_create_material("Mat_GloveMain", (0.94, 0.22, 0.18, 1.0), 0.12, 0.34)
    m_accent = get_or_create_material("Mat_GloveAccent", (1.0, 0.80, 0.06, 1.0), 0.18, 0.28)
    m_sleeve = get_or_create_material("Mat_Sleeve", (0.10, 0.18, 0.30, 1.0), 0.05, 0.70)

    # Forearm sleeve extending toward +Y (back to camera) so knuckles point -Y (down track)
    add_cylinder("Forearm", 0.095, 0.36, (0, 0.28, 0.18), m_sleeve, segs=18, rot=(math.pi / 2, 0, 0), radius2=0.082)
    # Wrist strap cuff
    add_cylinder("WristStrap", 0.108, 0.095, (0, 0.095, 0.18), m_accent, segs=18, rot=(math.pi / 2, 0, 0))
    # Smooth padded boxing glove body (UV sphere sculpted into fist!)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=14, radius=0.145)
    bmesh.ops.scale(bm, vec=Vector((0.96, 1.18, 0.88)), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector((0, -0.055, 0.195)), verts=bm.verts)
    make_object("FistBody", bm, m_main, smooth=True)

    # Rounded golden knuckle guard stripe wrapped across front of fist
    bm2 = bmesh.new()
    bmesh.ops.create_uvsphere(bm2, u_segments=18, v_segments=12, radius=0.115)
    bmesh.ops.scale(bm2, vec=Vector((1.05, 0.56, 0.58)), verts=bm2.verts)
    bmesh.ops.translate(bm2, vec=Vector((0, -0.175, 0.215)), verts=bm2.verts)
    make_object("KnuckleGuard", bm2, m_accent, smooth=True)

    # Tucked rounded thumb along inner side (+X for left glove)
    bm3 = bmesh.new()
    bmesh.ops.create_uvsphere(bm3, u_segments=14, v_segments=10, radius=0.068)
    bmesh.ops.scale(bm3, vec=Vector((0.88, 1.48, 0.85)), verts=bm3.verts)
    mat_t = Matrix.Translation(Vector((0.125, -0.055, 0.175))) @ Euler((0, 0, math.radians(-20)), "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm3, matrix=mat_t, verts=bm3.verts)
    make_object("ThumbPad", bm3, m_main, smooth=True)

    export_glb("fp_glove.glb")
    render_preview("fp_glove", (0.55, -0.68, 0.48), (0, 0.02, 0.19))


# ---------------------------------------------------------------------------
# 6. Metro Gold Coin Token (metro_coin.glb)
# Centered around (0, 0, 0), standing upright facing -Y so Y-spin looks crisp!
# ---------------------------------------------------------------------------

def build_metro_coin():
    clear_scene()
    m_gold = get_or_create_material("Mat_Gold", (1.0, 0.78, 0.08, 1.0), 0.90, 0.20, emission=(0.55, 0.36, 0.0, 1.0), emission_strength=0.25)
    m_gold_inner = get_or_create_material("Mat_GoldInner", (1.0, 0.90, 0.32, 1.0), 0.94, 0.16)

    add_cylinder("CoinDisc", 0.38, 0.10, (0, 0, 0), m_gold, segs=24, rot=(math.pi / 2, 0, 0), smooth=True)
    bm = bmesh.new()
    segs = 24
    r_out, r_in, half_t = 0.38, 0.28, 0.065
    for i in range(segs):
        a0 = (i / segs) * math.tau
        a1 = ((i + 1) / segs) * math.tau
        for sy in (-half_t, half_t):
            v0 = bm.verts.new((math.cos(a0) * r_out, sy, math.sin(a0) * r_out))
            v1 = bm.verts.new((math.cos(a1) * r_out, sy, math.sin(a1) * r_out))
            v2 = bm.verts.new((math.cos(a1) * r_in, sy, math.sin(a1) * r_in))
            v3 = bm.verts.new((math.cos(a0) * r_in, sy, math.sin(a0) * r_in))
            bm.faces.new((v0, v1, v2, v3) if sy > 0 else (v3, v2, v1, v0))
    make_object("CoinRim", bm, m_gold_inner, smooth=True)
    add_beveled_box("EmblemFront", (0.18, 0.13, 0.18), (0, 0, 0), m_gold_inner, 0.015, 1, rot=(0, math.radians(45), 0))

    export_glb("metro_coin.glb")


# ---------------------------------------------------------------------------
# 7. Tunnel Arch Segment (tunnel_arch.glb)
# Watertight arched roof vault (zero sky slits!) across 12.6m span, 10m deep
# ---------------------------------------------------------------------------

def build_tunnel_arch():
    clear_scene()
    m_concrete = get_or_create_material("Mat_Concrete", (0.72, 0.72, 0.68, 1.0), 0.04, 0.85, tex_file="tunnel_concrete_albedo.webp")
    m_dark = get_or_create_material("Mat_DarkMetal", (0.18, 0.21, 0.26, 1.0), 0.65, 0.46)
    m_light = get_or_create_material("Mat_TunnelLight", (1.0, 0.96, 0.82, 1.0), 0.0, 0.15, emission=(1.0, 0.95, 0.80, 1.0), emission_strength=4.8)

    # Side walls (vertical up to Z=4.2m)
    for sx in (-6.5, 6.5):
        add_uv_panel(f"Wall_{sx}", 10.04, 4.4, (sx, 0, 2.2), m_concrete, normal_axis="-X" if sx > 0 else "+X", thickness=0.76)
        add_beveled_box(f"Curb_{sx}", (0.82, 10.04, 0.58), (sx + (-0.65 if sx > 0 else 0.65), 0, 0.29), m_concrete, 0.04, 1)
        for ry in (-4.2, 0.8):
            add_beveled_box(f"RibCol_{sx}_{ry}", (0.62, 0.74, 4.8), (sx + (-0.42 if sx > 0 else 0.42), ry, 2.4), m_dark, 0.04, 1)
        add_cylinder(f"Conduit_{sx}", 0.08, 10.04, (sx + (-0.42 if sx > 0 else 0.42), 0, 3.1), m_dark, segs=8, rot=(math.pi / 2, 0, 0))

    # Seamless overlapping elliptical concrete vault panels (9 segments, generous overlap)
    segments = 9
    rx = 6.75
    rz = 2.85
    arch_center_z = 3.70
    for i in range(segments):
        a = math.radians(5 + (i / (segments - 1)) * 170)
        x = math.cos(a) * rx
        z = arch_center_z + math.sin(a) * rz
        # Exact tangent angle of the ellipse
        tx = -rx * math.sin(a)
        tz = rz * math.cos(a)
        tilt = math.atan2(tz, tx)
        add_beveled_box(f"Vault_{i}", (2.95, 10.12, 0.66), (x, 0, z), m_concrete, 0.02, 1, rot=(0, -tilt, 0))
        for ry in (-4.2, 0.8):
            add_beveled_box(f"VaultRib_{i}_{ry}", (3.00, 0.58, 0.42), (x * 0.96, ry, z - 0.18), m_dark, 0.02, 1, rot=(0, -tilt, 0))

    # Outer cap slab so even grazing angles show zero sky leakage above vault seams
    add_beveled_box("OuterRoofCap", (13.8, 10.12, 0.45), (0, 0, 6.72), m_dark, 0.02, 1)

    # Warm overhead LED ceiling strip lights down the center & flanks
    for lx, lz in ((-2.8, 6.00), (0.0, 6.22), (2.8, 6.00)):
        add_beveled_box(f"LightFixture_{lx}", (0.44, 4.8, 0.16), (lx, 0, lz), m_light, 0.02, 1)

    export_glb("tunnel_arch.glb")
    render_preview("tunnel_arch", (0.0, -14.5, 2.2), (0, 2.0, 2.8))


# ---------------------------------------------------------------------------
# 8. City Buildings (city_building_a.glb & city_building_b.glb)
# ---------------------------------------------------------------------------

def build_city_building(name: str, width: float, depth: float, height: float, wall_color):
    clear_scene()
    m_wall = get_or_create_material("Mat_BuildingWall", wall_color, 0.02, 0.78, tex_file="city_facade_albedo.webp")
    m_trim = get_or_create_material("Mat_BuildingTrim", (0.94, 0.90, 0.82, 1.0), 0.04, 0.65)
    m_dark = get_or_create_material("Mat_DarkMetal", (0.20, 0.23, 0.28, 1.0), 0.65, 0.45)

    # Ground storefront plinth
    add_beveled_box("Plinth", (width + 0.35, depth + 0.35, 3.0), (0, 0, 1.5), m_trim, 0.08, 1)
    # Main tower body
    add_beveled_box("Tower", (width, depth, height - 3.0), (0, 0, 3.0 + (height - 3.0) * 0.5), m_wall, 0.08, 1)
    # Roof cornice
    add_beveled_box("Cornice", (width + 0.7, depth + 0.7, 0.68), (0, 0, height + 0.16), m_trim, 0.08, 1)
    # Rooftop mechanical penthouse + antenna/AC silhouette
    add_beveled_box("Penthouse", (width * 0.46, depth * 0.46, 2.2), (-width * 0.14, 0, height + 1.4), m_trim, 0.06, 1)
    add_beveled_box("ACBox", (width * 0.25, depth * 0.25, 1.1), (width * 0.22, 0.8, height + 0.9), m_dark, 0.04, 1)
    add_cylinder("Antenna", 0.09, 3.6, (-width * 0.22, -0.5, height + 3.8), m_dark, segs=8)

    export_glb(f"{name}.glb")


# ---------------------------------------------------------------------------
# 9. Railside Catenary / Signal Pole (track_pole.glb)
# ---------------------------------------------------------------------------

def build_track_pole():
    clear_scene()
    m_dark = get_or_create_material("Mat_DarkMetal", (0.20, 0.23, 0.28, 1.0), 0.75, 0.42)
    m_hazard = get_or_create_material("Mat_Hazard", (1.0, 0.80, 0.05, 1.0), 0.12, 0.42, tex_file="hazard_stripes_albedo.webp")

    add_beveled_box("BasePlinth", (0.52, 0.52, 0.55), (0, 0, 0.275), m_dark, 0.03, 1)
    add_beveled_box("HazardCollar", (0.36, 0.36, 0.65), (0, 0, 0.86), m_hazard, 0.02, 1)
    add_cylinder("Mast", 0.11, 6.2, (0, 0, 3.6), m_dark, segs=10, radius2=0.075)
    add_beveled_box("Cantilever", (2.4, 0.12, 0.14), (1.1, 0, 6.0), m_dark, 0.02, 1)
    add_beveled_box("Brace", (1.75, 0.08, 0.08), (0.72, 0, 5.45), m_dark, 0.01, 1, rot=(0, math.radians(-30), 0))
    add_cylinder("Insulator", 0.11, 0.32, (2.1, 0, 5.80), m_hazard, segs=10)

    export_glb("track_pole.glb")


def main():
    print("[blender] Building Subway Dash FP sculpted assets...")
    build_subway_train()
    build_low_barrier()
    build_high_gantry()
    build_breakable_crate()
    build_fp_glove()
    build_metro_coin()
    build_tunnel_arch()
    build_city_building("city_building_a", 9.0, 10.5, 15.5, (0.86, 0.44, 0.32, 1.0))
    build_city_building("city_building_b", 8.5, 9.5, 21.0, (0.92, 0.78, 0.58, 1.0))
    build_track_pole()
    print("[blender] All assets built successfully!")


if __name__ == "__main__":
    main()
