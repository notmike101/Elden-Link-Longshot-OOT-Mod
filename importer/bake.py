"""Run in Blender's factory-startup background process. Accept only self-contained glTF."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import struct
import sys

import bpy

MIB = 1024 ** 2


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read_glb(path):
    require(path.stat().st_size <= 64 * MIB, "GLB exceeds 64 MiB")
    data = path.read_bytes()
    magic, version, size, n, kind = struct.unpack_from("<4sIII4s", data)
    require((magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON"), "Expected a GLB 2.0 file")
    doc = json.loads(data[20:20+n])
    length, kind = struct.unpack_from("<I4s", data, 20+n)
    binary = data[28+n:]
    require(kind == b"BIN\0" and len(binary) == length and len(doc["buffers"]) == 1
            and "uri" not in doc["buffers"][0], "Embed all buffer data in a single GLB")
    require(not doc.get("extensionsRequired"), "Export without required extensions or compression")
    require(len(doc.get("scenes", [])) == 1, "Export one scene")
    require(len(doc.get("images", [])) <= 16, "Use at most 16 images")
    pixels = 0
    for image in doc.get("images", []):
        require(image.get("mimeType") == "image/png" and "uri" not in image, "Embed PNG images only")
        view = doc["bufferViews"][image["bufferView"]]
        pos = view.get("byteOffset", 0)
        require(binary[pos:pos+8] == b"\x89PNG\r\n\x1a\n", "Invalid PNG header")
        w, h = struct.unpack_from(">II", binary, pos+16)
        require(0 < w <= 2048 and 0 < h <= 2048, "Resize PNG to at most 2048 per side")
        pixels += w*h
    return doc, binary, pixels


def select_clip(path, name, temp):
    doc, binary, _ = read_glb(path)
    clips = doc.get("animations", [])
    matches = [a for a in clips if not name or a.get("name") == name]
    require(len(matches) == 1, "Specify one clip by name. Available: " + str([a.get("name") for a in clips]))
    clip = matches[0]
    times = [doc["accessors"][sampler["input"]] for sampler in clip["samplers"]]
    start = min(t["min"][0] for t in times)
    stop = max(t["max"][0] for t in times)
    require(0 <= start < stop and math.isfinite(stop), "Clip has no finite duration")
    doc["animations"] = [clip]
    header = json.dumps(doc, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    temp.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(binary), len(header), b"JSON")
                     + header + struct.pack("<I4s", len(binary), b"BIN\0") + binary)
    return start, stop, clip.get("name", ""), len(doc.get("skins", []))


def snapshot(scene, sources, frame, dest):
    scene.frame_set(math.floor(frame), subframe=frame % 1)
    graph = bpy.context.evaluated_depsgraph_get()
    bpy.ops.object.select_all(action="DESELECT")
    copies = []
    for obj in sources:
        evaluated = obj.evaluated_get(graph)
        mesh = bpy.data.meshes.new_from_object(evaluated, depsgraph=graph)
        clone = bpy.data.objects.new("Pose_" + obj.name, mesh)
        scene.collection.objects.link(clone)
        clone.matrix_world = evaluated.matrix_world
        clone.select_set(True)
        copies.append(clone)
    try:
        result = bpy.ops.export_scene.gltf(filepath=str(dest), export_format="GLB", use_selection=True,
            export_current_frame=True, export_skins=False, export_morph=False, export_animations=False,
            export_normals=False, export_yup=True)
        require("FINISHED" in result, "GLB export failed")
    finally:
        for clone in copies:
            mesh = clone.data
            bpy.data.objects.remove(clone, do_unlink=True)
            bpy.data.meshes.remove(mesh)


def inspect_pose(path):
    doc, _, pixels = read_glb(path)
    require(not doc.get("animations") and not doc.get("skins"), "Bake retained animation or skin")
    vertices = triangles = 0
    for mesh in doc["meshes"]:
        for part in mesh["primitives"]:
            require(part.get("mode", 4) == 4, "Only triangle primitives are supported")
            pos = doc["accessors"][part["attributes"]["POSITION"]]
            require(all(math.isfinite(x) for x in pos["min"]+pos["max"]), "Invalid vertex bounds")
            vertices += pos["count"]
            triangles += (doc["accessors"][part["indices"]]["count"] if "indices" in part else pos["count"]) // 3
    require(0 < triangles <= 200000, "Pose exceeds 200k triangles or contains no triangles")
    # Longshot 4.2 expands each triangle to three 36-byte vertices at load time on the test build.
    return dict(vertices=vertices, triangles=triangles, pixels=pixels,
                estimate=triangles*3*36 + pixels*4, sha256=hashlib.sha256(path.read_bytes()).hexdigest())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--fps", type=int, choices=range(1, 61), default=12)
    parser.add_argument("--clip")
    parser.add_argument("--offset", type=float, default=0)
    parser.add_argument("--duration", type=float, default=0)
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:])
    work = args.work
    temp = work / "selected.glb"
    start, stop, name, skins = select_clip(args.source, args.clip, temp)
    require(0 <= args.offset < stop-start, "Start offset outside this animation")
    start += args.offset
    if args.duration:
        require(args.duration > 0, "Duration must be positive")
        stop = min(stop, start+args.duration)
    require(stop-start <= 24, "Select a preview of at most 24 seconds")
    count = max(1, math.ceil((stop-start)*args.fps - 1e-6))
    require(1 <= count <= 240, "For this preview, shorten the clip or lower the sampling rate to 240 poses or fewer")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 60
    result = bpy.ops.import_scene.gltf(filepath=str(temp), import_pack_images=True, disable_bone_shape=True)
    require("FINISHED" in result, "Blender rejected this clip")
    sources = [obj for obj in scene.objects if obj.type == "MESH"]
    require(sources, "No meshes to bake")
    if skins:
        require(any(mod.type == "ARMATURE" for obj in sources for mod in obj.modifiers),
                "Armature missing after import")
    models = work / "preview" / "models"
    models.mkdir()
    unique, frames, metadata = {}, [], []
    total = 0
    for index in range(count):
        pose = models / f"pose{len(unique):03}.glb"
        snapshot(scene, sources, (start + index/args.fps)*60, pose)
        info = inspect_pose(pose)
        key = info["sha256"]
        if key in unique:
            pose.unlink()
        else:
            total += info["estimate"]
            require(total <= 64*MIB, "Estimated model memory exceeds 64 MiB. Reduce texture size, detail, fps or clip length")
            unique[key] = "models/" + pose.name
            metadata.append(info)
        frames.append(unique[key])
    require(count == 1 or len(unique) >= 2, "All sampled poses are identical. Verify the clip or increase the sample rate")
    report = dict(clip=name, skins=skins, fps=args.fps, offset=args.offset, seconds=stop-start,
                  frames=frames, poses=metadata, estimatedBytes=total)
    (work / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    source = "export const clip = " + json.dumps({k: report[k] for k in ("fps", "seconds", "frames")}) + ";\n"
    (work / "preview" / "src" / "clip.ts").write_text(source, encoding="utf-8")
    temp.unlink()


if __name__ == "__main__":
    main()


