#!/usr/bin/env python3
"""
Ekstraksi Jaringan Jalan Utama Kabupaten Lampung Utara (Tanpa PyQGIS)
-> Menghasilkan public/data/jaringan_jalan.geojson dalam EPSG:4326 yang ringan.
"""

import json
import math
import os
import struct
import time
import numpy as np


CANDIDATES = [
    r"D:\QGIS\P4\data\jalan_utama_lampura.shp",
    r"D:\QGIS\P1\data\jalan_utama_lampura.shp",
    r"D:\QGIS\output\jalan_utama_lampura.shp",
]
SHP_PATH = next((p for p in CANDIDATES if os.path.exists(p)), CANDIDATES[0])

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_GEOJSON = os.path.join(PROJECT_ROOT, "public", "data", "jaringan_jalan.geojson")


def read_dbf(dbf_path):
    with open(dbf_path, "rb") as f:
        hdr = f.read(32)
        num_rec, hdr_len, rec_len = struct.unpack("<IHH", hdr[4:12])
        fields = []
        while True:
            fd = f.read(32)
            if not fd or fd[0] == 0x0D:
                break
            name = fd[:11].split(b"\x00")[0].decode("utf-8", "replace")
            fields.append((name, fd[16]))
        f.seek(hdr_len)
        raw = f.read(num_rec * rec_len)

    records = []
    for i in range(num_rec):
        base = i * rec_len
        if raw[base] == 0x2A:
            continue
        pos = base + 1
        row = {}
        for name, flen in fields:
            row[name] = raw[pos : pos + flen].decode("utf-8", "replace").strip()
            pos += flen
        records.append(row)
    return records


def iter_shp_polylines(shp_path):
    with open(shp_path, "rb") as f:
        header = f.read(100)
        if len(header) < 100:
            raise ValueError(f"Header SHP tidak valid: {shp_path}")
        idx = 0
        while True:
            rh = f.read(8)
            if len(rh) < 8:
                break
            _rec_num, content_words = struct.unpack(">ii", rh)
            content = f.read(content_words * 2)
            if len(content) < 4:
                break
            shape_type = struct.unpack("<i", content[:4])[0]
            if shape_type == 0:
                yield idx, []
            elif shape_type in (3, 13, 23):  # PolyLine / PolyLineZ / PolyLineM
                num_parts, num_points = struct.unpack("<ii", content[36:44])
                parts_end = 44 + 4 * num_parts
                parts = struct.unpack(f"<{num_parts}i", content[44:parts_end])
                pts_end = parts_end + 16 * num_points
                pts = np.frombuffer(content[parts_end:pts_end], dtype="<f8").reshape(num_points, 2)
                lines = []
                for p_i in range(num_parts):
                    s = parts[p_i]
                    e = parts[p_i + 1] if p_i + 1 < num_parts else num_points
                    lines.append(pts[s:e])
                yield idx, lines
            else:
                raise ValueError(f"Tipe shape bukan PolyLine ({shape_type}) pada {shp_path}")
            idx += 1


def utm48s_to_wgs84(easting, northing):
    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    ep2 = e2 / (1.0 - e2)
    k0 = 0.9996
    lon0 = math.radians(105.0)

    x = easting - 500000.0
    y = northing - 10000000.0

    M = y / k0
    mu = M / (a * (1.0 - e2 / 4.0 - 3.0 * e2**2 / 64.0 - 5.0 * e2**3 / 256.0))
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))

    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * e1**3 / 32.0) * math.sin(2.0 * mu)
        + (21.0 * e1**2 / 16.0 - 55.0 * e1**4 / 32.0) * math.sin(4.0 * mu)
        + (151.0 * e1**3 / 96.0) * math.sin(6.0 * mu)
        + (1097.0 * e1**4 / 512.0) * math.sin(8.0 * mu)
    )

    sin_p = math.sin(phi1)
    cos_p = math.cos(phi1)
    tan_p = math.tan(phi1)

    C1 = ep2 * cos_p * cos_p
    T1 = tan_p * tan_p
    N1 = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
    R1 = a * (1.0 - e2) / ((1.0 - e2 * sin_p * sin_p) ** 1.5)
    D = x / (N1 * k0)

    lat = phi1 - (N1 * tan_p / R1) * (
        D**2 / 2.0
        - (5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1**2 - 9.0 * ep2) * D**4 / 24.0
        + (61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * T1**2 - 252.0 * ep2 - 3.0 * C1**2) * D**6 / 720.0
    )
    lon = lon0 + (
        D
        - (1.0 + 2.0 * T1 + C1) * D**3 / 6.0
        + (5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * C1**2 + 8.0 * ep2 + 24.0 * T1**2) * D**5 / 120.0
    ) / cos_p

    return round(math.degrees(lon), 5), round(math.degrees(lat), 5)


def rdp_polyline(pts, tol):
    n = len(pts)
    if n <= 2:
        return pts
    keep = np.zeros(n, dtype=bool)
    keep[0] = True
    keep[-1] = True
    stack = [(0, n - 1)]
    tol_sq = tol * tol

    while stack:
        s, e = stack.pop()
        if e <= s + 1:
            continue
        p0 = pts[s]
        p1 = pts[e]
        dx = p1[0] - p0[0]
        dy = p1[1] - p0[1]
        seg_len_sq = dx * dx + dy * dy
        sub = pts[s + 1 : e]
        if seg_len_sq == 0.0:
            dist_sq = (sub[:, 0] - p0[0]) ** 2 + (sub[:, 1] - p0[1]) ** 2
        else:
            t = ((sub[:, 0] - p0[0]) * dx + (sub[:, 1] - p0[1]) * dy) / seg_len_sq
            t = np.clip(t, 0.0, 1.0)
            proj_x = p0[0] + t * dx
            proj_y = p0[1] + t * dy
            dist_sq = (sub[:, 0] - proj_x) ** 2 + (sub[:, 1] - proj_y) ** 2
        max_rel = int(np.argmax(dist_sq))
        if dist_sq[max_rel] > tol_sq:
            idx = s + 1 + max_rel
            keep[idx] = True
            stack.append((s, idx))
            stack.append((idx, e))
    return pts[keep]


def classify_highway(hw):
    hw_l = (hw or "").lower()
    if hw_l in ("trunk", "trunk_link"):
        return "Jalan Arteri Primer", 1
    if hw_l in ("primary", "primary_link"):
        return "Jalan Kolektor Primer", 2
    if hw_l in ("secondary", "secondary_link"):
        return "Jalan Kolektor Sekunder", 3
    return "Jalan Penghubung Kecamatan", 4


def main():
    t0 = time.time()
    print(f"Membaca jaringan jalan dari: {SHP_PATH}")
    records = read_dbf(SHP_PATH[:-4] + ".dbf")

    features = []
    pts_before = 0
    pts_after = 0

    for idx, lines in iter_shp_polylines(SHP_PATH):
        if idx >= len(records) or not lines:
            continue
        rec = records[idx]
        hw = rec.get("highway", "").strip()
        kelas, tingkat = classify_highway(hw)
        nama = rec.get("name", "").strip() or kelas

        converted_parts = []
        for line in lines:
            if len(line) < 2:
                continue
            pts_before += len(line)
            simp = rdp_polyline(line, tol=15.0)
            coords = []
            for x, y in simp:
                lon, lat = utm48s_to_wgs84(float(x), float(y))
                assert 104.0 <= lon <= 106.0 and -5.5 <= lat <= -4.0, (
                    f"Koordinat jalan di luar Lampung: {lon}, {lat}"
                )
                if not coords or coords[-1] != [lon, lat]:
                    coords.append([lon, lat])
            if len(coords) >= 2:
                pts_after += len(coords)
                converted_parts.append(coords)

        if not converted_parts:
            continue

        geom = (
            {"type": "LineString", "coordinates": converted_parts[0]}
            if len(converted_parts) == 1
            else {"type": "MultiLineString", "coordinates": converted_parts}
        )
        features.append({
            "type": "Feature",
            "properties": {
                "nama_jalan": nama,
                "kelas_jalan": kelas,
                "tingkat": tingkat,
                "highway": hw,
            },
            "geometry": geom,
        })

    geojson = {"type": "FeatureCollection", "features": features}
    os.makedirs(os.path.dirname(OUT_GEOJSON), exist_ok=True)
    with open(OUT_GEOJSON, "w", encoding="utf-8", newline="\n") as f:
        json.dump(geojson, f, separators=(",", ":"), ensure_ascii=False)

    size_kb = os.path.getsize(OUT_GEOJSON) / 1024.0
    print(
        f"Selesai! {len(features)} segmen jalan ({pts_before} -> {pts_after} simpul) "
        f"ditulis ke {OUT_GEOJSON} ({size_kb:.1f} KB) dalam {time.time() - t0:.2f} detik."
    )


if __name__ == "__main__":
    main()
