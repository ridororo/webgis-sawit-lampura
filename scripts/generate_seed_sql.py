#!/usr/bin/env python3
"""
Ekstraksi Data Spasial Asli Kabupaten Lampung Utara (Tanpa PyQGIS)
-> Menghasilkan database/schema_and_seed.sql untuk PostgreSQL.

Sumber data:
1. D:\QGIS\P5\data\batas_kecamatan_lampura.shp (23 kecamatan, UTM 48S -> EPSG:4326 simplified)
2. D:\QGIS\P4\data\kesesuaian_lahan_sawit.shp (kelas S1, S2, S3, N)
3. D:\QGIS\P4\data\prioritas_intensifikasi_sawit.shp (Prioritas 1-4)
4. D:\QGIS\P1\data\titik_pks_lampura.shp (atau pks_lampura.shp, 10 titik PKS asli)
5. D:\QGIS\P5\data\chirps_atau_meteo_kecamatan_bulanan.csv (276 baris curah hujan 23 kec x 12 bln)
"""

import csv
import json
import math
import os
import struct
import time
import numpy as np


# ---------------------------------------------------------------------------
# Path konfigurasi sumber & keluaran
# ---------------------------------------------------------------------------
BASE_QGIS = r"D:\QGIS"
SHP_KEC = os.path.join(BASE_QGIS, "P5", "data", "batas_kecamatan_lampura.shp")
CSV_RAIN = os.path.join(BASE_QGIS, "P5", "data", "chirps_atau_meteo_kecamatan_bulanan.csv")
SHP_KES = os.path.join(BASE_QGIS, "P4", "data", "kesesuaian_lahan_sawit.shp")
SHP_PRIO = os.path.join(BASE_QGIS, "P4", "data", "prioritas_intensifikasi_sawit.shp")

PKS_CANDIDATES = [
    os.path.join(BASE_QGIS, "P1", "data", "pks_lampura.shp"),
    os.path.join(BASE_QGIS, "P1", "data", "titik_pks_lampura.shp"),
    os.path.join(BASE_QGIS, "P4", "data", "titik_pks_lampura.shp"),
]
SHP_PKS = next((p for p in PKS_CANDIDATES if os.path.exists(p)), PKS_CANDIDATES[1])

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_SQL = os.path.join(PROJECT_ROOT, "database", "schema_and_seed.sql")


# ---------------------------------------------------------------------------
# Utilitas baca DBF & SHP murni (stdlib + numpy)
# ---------------------------------------------------------------------------
def read_dbf(dbf_path):
    """Membaca seluruh record file .dbf sebagai list of dict."""
    with open(dbf_path, "rb") as f:
        hdr = f.read(32)
        num_rec, hdr_len, rec_len = struct.unpack("<IHH", hdr[4:12])
        fields = []
        while True:
            fd = f.read(32)
            if not fd or fd[0] == 0x0D:
                break
            name = fd[:11].split(b"\x00")[0].decode("utf-8", "replace")
            ftype = chr(fd[11])
            flen = fd[16]
            fields.append((name, ftype, flen))
        f.seek(hdr_len)
        raw = f.read(num_rec * rec_len)

    records = []
    for i in range(num_rec):
        base = i * rec_len
        if raw[base] == 0x2A:  # deleted record
            continue
        pos = base + 1
        row = {}
        for name, ftype, flen in fields:
            val = raw[pos : pos + flen].decode("utf-8", "replace").strip()
            row[name] = val
            pos += flen
        records.append(row)
    return records


def iter_shp_polygons(shp_path):
    """
    Generator membaca record poligon (shapeType=5) dari file .shp.
    Menghasilkan tuple: (rec_idx, bbox_tuple, parts_list_of_ndarray)
    """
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
                yield idx, None, []
            elif shape_type in (5, 15, 25):  # Polygon / PolygonZ / PolygonM
                bbox = struct.unpack("<4d", content[4:36])
                num_parts, num_points = struct.unpack("<ii", content[36:44])
                parts_end = 44 + 4 * num_parts
                parts = struct.unpack(f"<{num_parts}i", content[44:parts_end])
                pts_end = parts_end + 16 * num_points
                pts = np.frombuffer(content[parts_end:pts_end], dtype="<f8").reshape(num_points, 2)
                rings = []
                for p_i in range(num_parts):
                    s = parts[p_i]
                    e = parts[p_i + 1] if p_i + 1 < num_parts else num_points
                    rings.append(pts[s:e])
                yield idx, bbox, rings
            else:
                raise ValueError(f"Tipe shape tidak didukung ({shape_type}) pada {shp_path}")
            idx += 1


# ---------------------------------------------------------------------------
# Proyeksi UTM Zone 48S (WGS84 / EPSG:32748) -> WGS84 (EPSG:4326)
# ---------------------------------------------------------------------------
def utm48s_to_wgs84(easting, northing):
    """Konversi koordinat UTM Zone 48S (meter) ke (lon, lat) derajat WGS84."""
    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    ep2 = e2 / (1.0 - e2)
    k0 = 0.9996
    lon0 = math.radians(105.0)  # Zone 48 central meridian = 105E

    x = easting - 500000.0
    y = northing - 10000000.0  # Southern hemisphere false northing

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


# ---------------------------------------------------------------------------
# Geometri: Shoelace area, Point-in-ring, dan Ramer-Douglas-Peucker iteratif
# ---------------------------------------------------------------------------
def ring_signed_area_shapefile(ring):
    """
    Dalam spesifikasi Shapefile, outer ring searah jarum jam (CW) sehingga
    shoelace standar negatif; fungsi ini mengembalikan nilai POSITIF untuk
    outer ring (CW) dan NEGATIF untuk hole (CCW) dalam meter persegi.
    """
    if len(ring) < 3:
        return 0.0
    x = ring[:, 0]
    y = ring[:, 1]
    return -0.5 * float(np.sum(x[:-1] * y[1:] - x[1:] * y[:-1]))


def point_in_ring(px, py, ring):
    """Uji ray-casting sederhana apakah titik (px, py) berada di dalam ring."""
    x0 = ring[:-1, 0]
    y0 = ring[:-1, 1]
    x1 = ring[1:, 0]
    y1 = ring[1:, 1]
    cond = (y0 > py) != (y1 > py)
    if not np.any(cond):
        return False
    x_int = x0[cond] + (py - y0[cond]) * (x1[cond] - x0[cond]) / (y1[cond] - y0[cond])
    return bool(np.sum(px < x_int) % 2 == 1)


def rdp_polyline(pts, tol):
    """Ramer-Douglas-Peucker iteratif pada array (N, 2) dalam satuan meter."""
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


def simplify_closed_ring(ring, tol=30.0):
    """Menyederhanakan ring tertutup dengan membelah di titik terjauh dari titik awal."""
    if len(ring) <= 5:
        return ring
    base = ring[:-1] if np.allclose(ring[0], ring[-1]) else ring
    if len(base) <= 4:
        return np.vstack([base, base[0:1]])
    d2 = (base[:, 0] - base[0, 0]) ** 2 + (base[:, 1] - base[0, 1]) ** 2
    far_idx = int(np.argmax(d2))
    if far_idx == 0 or far_idx == len(base) - 1:
        part = rdp_polyline(np.vstack([base, base[0:1]]), tol)
        return part
    h1 = rdp_polyline(base[: far_idx + 1], tol)
    h2 = rdp_polyline(np.vstack([base[far_idx:], base[0:1]]), tol)
    combined = np.vstack([h1[:-1], h2])
    if len(combined) < 4:
        # fallback bila terlalu agresif
        step = max(1, len(base) // 4)
        fallback = base[::step]
        combined = np.vstack([fallback, fallback[0:1]])
    return combined


def rings_to_geojson_wgs84(rings, tol=30.0):
    """Mengonversi ring UTM 48S suatu kecamatan menjadi GeoJSON Polygon/MultiPolygon EPSG:4326."""
    outers = []
    holes = []
    for r in rings:
        if len(r) < 4:
            continue
        area = ring_signed_area_shapefile(r)
        if area >= 0:
            outers.append((area, r, []))
        else:
            holes.append(r)

    # Pasangkan setiap hole ke outer ring terkecil yang melingkupinya
    for h in holes:
        hx, hy = float(h[0, 0]), float(h[0, 1])
        candidates = []
        for o_idx, (o_area, o_ring, _hlist) in enumerate(outers):
            if point_in_ring(hx, hy, o_ring):
                candidates.append((o_area, o_idx))
        if candidates:
            candidates.sort()
            outers[candidates[0][1]][2].append(h)

    def convert_ring(ring, want_ccw):
        simp = simplify_closed_ring(ring, tol=tol)
        # Dalam GeoJSON RFC 7946: outer ring CCW, hole CW
        # ring_signed_area_shapefile > 0 berarti CW (searah jarum jam)
        is_cw = ring_signed_area_shapefile(simp) > 0
        if want_ccw and is_cw:
            simp = simp[::-1]
        elif (not want_ccw) and (not is_cw):
            simp = simp[::-1]
        coords = []
        for x, y in simp:
            lon, lat = utm48s_to_wgs84(float(x), float(y))
            assert 104.0 <= lon <= 106.0 and -5.5 <= lat <= -4.0, (
                f"Koordinat di luar Lampung: lon={lon}, lat={lat}"
            )
            if not coords or coords[-1] != [lon, lat]:
                coords.append([lon, lat])
        if len(coords) >= 2 and coords[0] != coords[-1]:
            coords.append(coords[0])
        return coords

    polygons = []
    for _o_area, o_ring, hlist in outers:
        poly_coords = [convert_ring(o_ring, want_ccw=True)]
        for h in hlist:
            hc = convert_ring(h, want_ccw=False)
            if len(hc) >= 4:
                poly_coords.append(hc)
        if len(poly_coords[0]) >= 4:
            polygons.append(poly_coords)

    if len(polygons) == 1:
        return {"type": "Polygon", "coordinates": polygons[0]}
    return {"type": "MultiPolygon", "coordinates": polygons}


# ---------------------------------------------------------------------------
# Rasterizer scanline XOR super cepat (numpy) untuk agregasi luasan P4
# ---------------------------------------------------------------------------
def rasterize_rings_xor(rings_list, x0_grid, y0_grid, cell, nrows, ncols):
    """
    Rasterisasi sekumpulan ring (dari poligon-poligon interior-disjoint) pada grid
    menggunakan metode scanline even-odd XOR vektorisasi numpy.
    Mengembalikan array boolean (nrows, ncols).
    """
    if not rings_list:
        return np.zeros((nrows, ncols), dtype=bool)

    x0_parts, y0_parts, x1_parts, y1_parts = [], [], [], []
    for r in rings_list:
        if len(r) < 2:
            continue
        x0_parts.append(r[:-1, 0])
        y0_parts.append(r[:-1, 1])
        x1_parts.append(r[1:, 0])
        y1_parts.append(r[1:, 1])

    if not x0_parts:
        return np.zeros((nrows, ncols), dtype=bool)

    x0 = np.concatenate(x0_parts)
    y0 = np.concatenate(y0_parts)
    x1 = np.concatenate(x1_parts)
    y1 = np.concatenate(y1_parts)

    # Abaikan segmen horizontal
    dy = y1 - y0
    valid = dy != 0.0
    x0, y0, x1, y1, dy = x0[valid], y0[valid], x1[valid], y1[valid], dy[valid]

    ymin_s = np.minimum(y0, y1)
    ymax_s = np.maximum(y0, y1)

    # Offset irasional kecil agar garis scan tidak tepat mengenai simpul
    y_offset = 0.500137
    r_start = np.ceil((ymin_s - y0_grid) / cell - y_offset).astype(np.int32)
    r_end = np.floor((ymax_s - y0_grid) / cell - y_offset).astype(np.int32)
    r_start = np.maximum(r_start, 0)
    r_end = np.minimum(r_end, nrows - 1)

    keep = r_start <= r_end
    if not np.any(keep):
        return np.zeros((nrows, ncols), dtype=bool)

    x0 = x0[keep]
    y0 = y0[keep]
    x1 = x1[keep]
    dy = dy[keep]
    r_start = r_start[keep]
    r_end = r_end[keep]

    counts = r_end - r_start + 1
    seg_idx = np.repeat(np.arange(len(counts), dtype=np.int32), counts)
    # Hitung nomor baris untuk setiap titik potong secara vektorisasi
    offsets = np.arange(len(seg_idx), dtype=np.int32) - np.repeat(
        np.cumsum(counts) - counts, counts
    )
    rows = r_start[seg_idx] + offsets

    y_scan = y0_grid + (rows + y_offset) * cell
    t = (y_scan - y0[seg_idx]) / dy[seg_idx]
    x_cross = x0[seg_idx] + t * (x1[seg_idx] - x0[seg_idx])

    cols = np.ceil((x_cross - x0_grid) / cell - 0.5).astype(np.int32)
    in_bounds = cols < ncols
    rows = rows[in_bounds]
    cols = np.maximum(cols[in_bounds], 0)

    toggle = np.zeros((nrows, ncols), dtype=np.int32)
    np.add.at(toggle, (rows, cols), 1)
    return (np.cumsum(toggle, axis=1) & 1).astype(bool)


def aggregate_p4_by_kecamatan(shp_path, dbf_path, class_field, classes, kec_grid, x0_grid, y0_grid, cell):
    """
    Menghitung luas (Ha) tiap kelas dari shapefile P4 untuk masing-masing dari 23 kecamatan.
    - Poligon kecil (<= 1 sel grid) diakumulasi langsung via titik tengah bbox ke kec_grid.
    - Poligon besar (> 1 sel grid) dirasterisasi scanline XOR per kelas lalu di-intersect dengan kec_grid.
    """
    t0 = time.time()
    records = read_dbf(dbf_path)
    nrows, ncols = kec_grid.shape
    num_kec = 23
    class_to_idx = {c: i for i, c in enumerate(classes)}
    area_ha = np.zeros((num_kec, len(classes)), dtype=np.float64)
    large_rings_by_class = {c: [] for c in classes}

    small_cnt = 0
    large_cnt = 0
    cell_ha = (cell * cell) / 10000.0

    for idx, bbox, rings in iter_shp_polygons(shp_path):
        if idx >= len(records) or bbox is None:
            continue
        rec = records[idx]
        cls = rec.get(class_field, "").strip()
        if cls not in class_to_idx:
            continue
        xmin, ymin, xmax, ymax = bbox
        if (xmax - xmin) <= cell and (ymax - ymin) <= cell:
            # Poligon mikro (umumnya 0.01 - 0.25 Ha)
            cx = 0.5 * (xmin + xmax)
            cy = 0.5 * (ymin + ymax)
            col = int((cx - x0_grid) / cell)
            row = int((cy - y0_grid) / cell)
            if 0 <= row < nrows and 0 <= col < ncols:
                k_id = int(kec_grid[row, col])
                if k_id > 0:
                    ha = float(rec.get("luas_ha") or 0.0)
                    area_ha[k_id - 1, class_to_idx[cls]] += ha
            small_cnt += 1
        else:
            large_rings_by_class[cls].extend(rings)
            large_cnt += 1

    # Rasterisasi poligon besar per kelas
    for cls in classes:
        c_idx = class_to_idx[cls]
        mask = rasterize_rings_xor(large_rings_by_class[cls], x0_grid, y0_grid, cell, nrows, ncols)
        vals = kec_grid[mask]
        vals = vals[vals > 0]
        if len(vals) > 0:
            binc = np.bincount(vals, minlength=num_kec + 1)
            area_ha[:, c_idx] += binc[1 : num_kec + 1] * cell_ha

    elapsed = time.time() - t0
    print(
        f"  -> {os.path.basename(shp_path)}: {small_cnt} mikro + {large_cnt} besar "
        f"selesai dalam {elapsed:.2f} detik (total mentah={area_ha.sum():,.2f} Ha)"
    )
    return area_ha


def normalize_row_to_total(values, target_total):
    """
    Menyesuaikan proporsi nilai kelas agar pembulatan 2 desimal berjumlah
    tepat sama dengan target_total (luas_ha kecamatan).
    """
    target_cents = int(round(target_total * 100))
    s = float(np.sum(values))
    if s <= 0:
        out = [0.0] * len(values)
        out[0] = round(target_total, 2)
        return out
    scaled = [v / s * target_total for v in values]
    cents = [int(round(v * 100)) for v in scaled]
    diff = target_cents - sum(cents)
    if diff != 0:
        max_i = int(np.argmax(cents))
        cents[max_i] += diff
    return [c / 100.0 for c in cents]


def sql_str(s):
    """Escape string untuk SQL literal PostgreSQL."""
    return "'" + str(s).replace("'", "''") + "'"


# ---------------------------------------------------------------------------
# Main generator
# ---------------------------------------------------------------------------
def main():
    t_start = time.time()
    print("=== [1/5] Membaca batas 23 kecamatan (batas_kecamatan_lampura.shp) ===")
    kec_dbf = read_dbf(SHP_KEC[:-4] + ".dbf")
    kec_shapes = list(iter_shp_polygons(SHP_KEC))
    assert len(kec_dbf) == 23 and len(kec_shapes) == 23, (
        f"Jumlah kecamatan diharapkan 23, ditemukan DBF={len(kec_dbf)}, SHP={len(kec_shapes)}"
    )

    # Hitung bounding box global Lampung Utara dalam UTM 48S
    all_xmin = min(b[0] for _, b, _ in kec_shapes)
    all_ymin = min(b[1] for _, b, _ in kec_shapes)
    all_xmax = max(b[2] for _, b, _ in kec_shapes)
    all_ymax = max(b[3] for _, b, _ in kec_shapes)

    cell = 50.0  # 50 m x 50 m = 0.25 Ha per sel
    pad = 100.0
    x0_grid = all_xmin - pad
    y0_grid = all_ymin - pad
    ncols = int(math.ceil((all_xmax + pad - x0_grid) / cell))
    nrows = int(math.ceil((all_ymax + pad - y0_grid) / cell))
    print(f"  -> Grid UTM 48S: {ncols} x {nrows} sel (resolusi {cell:.0f} m)")

    kec_grid = np.zeros((nrows, ncols), dtype=np.uint8)
    kec_list = []

    for i, (rec, (_idx, _bbox, rings)) in enumerate(zip(kec_dbf, kec_shapes)):
        kode_kec = rec["kode_kec"].strip()
        nama_kec = rec["kecamata"].strip()
        # Luas eksak UTM (Ha) dari poligon asli sebelum simplifikasi
        area_m2 = sum(ring_signed_area_shapefile(r) for r in rings)
        luas_ha = round(abs(area_m2) / 10000.0, 2)

        # Rasterisasi ke kec_grid (ID = i + 1)
        mask = rasterize_rings_xor(rings, x0_grid, y0_grid, cell, nrows, ncols)
        kec_grid[mask] = i + 1

        # Sederhanakan & konversi ke GeoJSON WGS84
        geom = rings_to_geojson_wgs84(rings, tol=30.0)
        kec_list.append({
            "kode_kec": kode_kec,
            "nama_kecamatan": nama_kec,
            "luas_ha": luas_ha,
            "geom": geom,
        })

    total_luas = sum(k["luas_ha"] for k in kec_list)
    print(f"  -> 23 kecamatan selesai. Total luas eksak = {total_luas:,.2f} Ha")
    assert abs(total_luas - 266678.73) / 266678.73 < 0.01, (
        f"Total luas menyimpang > 1% dari 266.678,73 Ha: {total_luas}"
    )

    print("=== [2/5] Agregasi Kesesuaian Lahan Sawit (S1, S2, S3, N) per kecamatan ===")
    kes_classes = ["S1", "S2", "S3", "N"]
    kes_raw = aggregate_p4_by_kecamatan(
        SHP_KES, SHP_KES[:-4] + ".dbf", "kelas_kes", kes_classes, kec_grid, x0_grid, y0_grid, cell
    )

    print("=== [3/5] Agregasi Prioritas Intensifikasi Sawit (P1 - P4) per kecamatan ===")
    prio_classes = ["1", "2", "3", "4"]
    prio_raw = aggregate_p4_by_kecamatan(
        SHP_PRIO, SHP_PRIO[:-4] + ".dbf", "skor_prio", prio_classes, kec_grid, x0_grid, y0_grid, cell
    )

    for i, k in enumerate(kec_list):
        s1, s2, s3, n_ha = normalize_row_to_total(kes_raw[i], k["luas_ha"])
        p1, p2, p3, p4 = normalize_row_to_total(prio_raw[i], k["luas_ha"])
        k.update({
            "luas_s1_ha": s1,
            "luas_s2_ha": s2,
            "luas_s3_ha": s3,
            "luas_n_ha": n_ha,
            "luas_p1_ha": p1,
            "luas_p2_ha": p2,
            "luas_p3_ha": p3,
            "luas_p4_ha": p4,
        })

    # Ringkasan total kabupaten
    print(
        f"  -> Kesesuaian total: S1={sum(k['luas_s1_ha'] for k in kec_list):,.2f}, "
        f"S2={sum(k['luas_s2_ha'] for k in kec_list):,.2f}, "
        f"S3={sum(k['luas_s3_ha'] for k in kec_list):,.2f}, "
        f"N={sum(k['luas_n_ha'] for k in kec_list):,.2f} Ha"
    )
    print(
        f"  -> Prioritas total : P1={sum(k['luas_p1_ha'] for k in kec_list):,.2f}, "
        f"P2={sum(k['luas_p2_ha'] for k in kec_list):,.2f}, "
        f"P3={sum(k['luas_p3_ha'] for k in kec_list):,.2f}, "
        f"P4={sum(k['luas_p4_ha'] for k in kec_list):,.2f} Ha"
    )

    print(f"=== [4/5] Membaca 10 titik PKS ({os.path.basename(SHP_PKS)}) & 276 baris curah hujan ===")
    pks_dbf = read_dbf(SHP_PKS[:-4] + ".dbf")
    assert len(pks_dbf) == 10, f"Jumlah PKS diharapkan 10, ditemukan {len(pks_dbf)}"

    # Kapasitas referensi industri PKS (ton TBS/jam) berdasarkan skala pabrik di Lampung
    kapasitas_map = {
        "PT Agro Bumi Mas (PKS-3 TBLA)": 60.0,
        "PT Bumi Madu Mandiri (BMM)": 45.0,
        "PT Palm Lampung Persada (PLP)": 45.0,
        "PT Kencana Acidindo Perkasa (KAP)": 45.0,
        "PT Jala Ladang Kurnia": 30.0,
        "PT Budi Dharma Godam Perkasa": 30.0,
        "PT Jaya Agro Mandiri": 30.0,
        "PT Bangun Nusa Indah Lampung (BNIL)": 60.0,
        "PT Adi Karya Gemilang (AKG)": 45.0,
        "PT Tunas Baru Lampung (PKS-1 Way Kekah)": 60.0,
    }

    pks_list = []
    for rec in pks_dbf:
        nama = rec["nama_pks"].strip()
        kec = rec["kecamatan"].strip()
        kab = rec["kabupaten"].strip()
        desa = rec["desa_lokas"].strip()
        lat = round(float(rec["latitude"]), 6)
        lon = round(float(rec["longitude"]), 6)
        kategori = (
            "PKS Dalam Wilayah"
            if kab.lower() == "lampung utara"
            else "PKS Penyangga Perbatasan"
        )
        kap = kapasitas_map.get(nama, 30.0)
        ket = f"Lokasi: Desa {desa}, Kec. {kec}, Kab. {kab}"
        pks_list.append({
            "nama_pks": nama,
            "kategori": kategori,
            "kecamatan": kec,
            "kapasitas_ton_jam": kap,
            "status_operasional": "Beroperasi Aktif",
            "latitude": lat,
            "longitude": lon,
            "keterangan": ket,
        })

    rain_rows = []
    with open(CSV_RAIN, "r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            rain_rows.append({
                "nama_kecamatan": row["kecamata"].strip(),
                "periode": row["periode"].strip(),
                "ch_mm": round(float(row["ch_mm"]), 2),
                "status_iklim": row["status_sawit"].strip(),
            })
    assert len(rain_rows) == 276, f"Baris curah hujan diharapkan 276, ditemukan {len(rain_rows)}"
    print(f"  -> PKS: {len(pks_list)} titik, Curah Hujan: {len(rain_rows)} baris")

    print(f"=== [5/5] Menulis SQL ke {OUT_SQL} ===")
    os.makedirs(os.path.dirname(OUT_SQL), exist_ok=True)
    kec_list_sorted = sorted(kec_list, key=lambda x: x["kode_kec"])

    lines = [
        "-- =============================================================================",
        "-- Skema Database & Seed Data Asli WebGIS Kelapa Sawit Rakyat Kab. Lampung Utara",
        "-- Proyek : Kesesuaian Lahan, Aksesibilitas Jalan, dan Dinamika Curah Hujan",
        "--          untuk Intensifikasi Kelapa Sawit Rakyat di Kabupaten Lampung Utara",
        "-- Penyusun: Filut Ridho Aji (2417051061) & Rahmad Veri Apriansah (2417051036)",
        "--          Ilmu Komputer B, Fakultas MIPA, Universitas Lampung",
        "-- =============================================================================",
        "",
        "BEGIN;",
        "",
        "DROP TABLE IF EXISTS curah_hujan_bulanan CASCADE;",
        "DROP TABLE IF EXISTS lokasi_pks CASCADE;",
        "DROP TABLE IF EXISTS kecamatan CASCADE;",
        "",
        "-- 1. Tabel Kecamatan (23 Kecamatan + Statistik Kesesuaian S1-N & Prioritas P1-P4 + GeoJSON)",
        "CREATE TABLE kecamatan (",
        "    kode_kec VARCHAR(20) PRIMARY KEY,",
        "    nama_kecamatan VARCHAR(100) NOT NULL UNIQUE,",
        "    luas_ha NUMERIC(12,2) NOT NULL,",
        "    luas_s1_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_s2_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_s3_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_n_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_p1_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_p2_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_p3_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    luas_p4_ha NUMERIC(12,2) NOT NULL DEFAULT 0,",
        "    geom_geojson TEXT NOT NULL",
        ");",
        "",
        "-- 2. Tabel Lokasi Pabrik Kelapa Sawit (PKS) & Unit Koperasi Tani",
        "CREATE TABLE lokasi_pks (",
        "    id SERIAL PRIMARY KEY,",
        "    nama_pks VARCHAR(150) NOT NULL,",
        "    kategori VARCHAR(60) NOT NULL DEFAULT 'PKS Dalam Wilayah',",
        "    kecamatan VARCHAR(100) NOT NULL,",
        "    kapasitas_ton_jam NUMERIC(8,2) NOT NULL DEFAULT 30.00,",
        "    status_operasional VARCHAR(60) NOT NULL DEFAULT 'Beroperasi Aktif',",
        "    latitude DOUBLE PRECISION NOT NULL,",
        "    longitude DOUBLE PRECISION NOT NULL,",
        "    keterangan TEXT DEFAULT '',",
        "    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
        ");",
        "",
        "-- 3. Tabel Curah Hujan Bulanan (Open-Meteo ERA5-Land 23 Kecamatan x 12 Bulan)",
        "CREATE TABLE curah_hujan_bulanan (",
        "    id SERIAL PRIMARY KEY,",
        "    nama_kecamatan VARCHAR(100) NOT NULL,",
        "    periode VARCHAR(7) NOT NULL,",
        "    ch_mm NUMERIC(8,2) NOT NULL,",
        "    status_iklim VARCHAR(80) NOT NULL,",
        "    CONSTRAINT uq_curah_hujan_kec_periode UNIQUE (nama_kecamatan, periode)",
        ");",
        "",
        "CREATE INDEX idx_ch_periode ON curah_hujan_bulanan (periode);",
        "CREATE INDEX idx_ch_kecamatan ON curah_hujan_bulanan (nama_kecamatan);",
        "",
        "-- =============================================================================",
        "-- SEED DATA: 23 KECAMATAN KABUPATEN LAMPUNG UTARA",
        "-- =============================================================================",
    ]

    for k in kec_list_sorted:
        geom_str = json.dumps(k["geom"], separators=(",", ":"))
        lines.append(
            "INSERT INTO kecamatan (kode_kec, nama_kecamatan, luas_ha, "
            "luas_s1_ha, luas_s2_ha, luas_s3_ha, luas_n_ha, "
            "luas_p1_ha, luas_p2_ha, luas_p3_ha, luas_p4_ha, geom_geojson) VALUES ("
            f"{sql_str(k['kode_kec'])}, {sql_str(k['nama_kecamatan'])}, {k['luas_ha']:.2f}, "
            f"{k['luas_s1_ha']:.2f}, {k['luas_s2_ha']:.2f}, {k['luas_s3_ha']:.2f}, {k['luas_n_ha']:.2f}, "
            f"{k['luas_p1_ha']:.2f}, {k['luas_p2_ha']:.2f}, {k['luas_p3_ha']:.2f}, {k['luas_p4_ha']:.2f}, "
            f"{sql_str(geom_str)});"
        )

    lines.extend([
        "",
        "-- =============================================================================",
        "-- SEED DATA: 10 TITIK PABRIK KELAPA SAWIT (PKS) ASLI",
        "-- =============================================================================",
    ])
    for p in pks_list:
        lines.append(
            "INSERT INTO lokasi_pks (nama_pks, kategori, kecamatan, kapasitas_ton_jam, "
            "status_operasional, latitude, longitude, keterangan) VALUES ("
            f"{sql_str(p['nama_pks'])}, {sql_str(p['kategori'])}, {sql_str(p['kecamatan'])}, "
            f"{p['kapasitas_ton_jam']:.2f}, {sql_str(p['status_operasional'])}, "
            f"{p['latitude']:.6f}, {p['longitude']:.6f}, {sql_str(p['keterangan'])});"
        )

    lines.extend([
        "",
        "-- =============================================================================",
        "-- SEED DATA: 276 BARIS CURAH HUJAN BULANAN (2025-11 s.d. 2026-10)",
        "-- =============================================================================",
    ])
    for r in rain_rows:
        lines.append(
            "INSERT INTO curah_hujan_bulanan (nama_kecamatan, periode, ch_mm, status_iklim) VALUES ("
            f"{sql_str(r['nama_kecamatan'])}, {sql_str(r['periode'])}, {r['ch_mm']:.2f}, "
            f"{sql_str(r['status_iklim'])});"
        )

    lines.extend(["", "COMMIT;", ""])

    with open(OUT_SQL, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))

    size_kb = os.path.getsize(OUT_SQL) / 1024.0
    print(f"SELESAI! File {OUT_SQL} berhasil dibuat ({size_kb:.1f} KB) dalam {time.time() - t_start:.2f} detik.")


if __name__ == "__main__":
    main()
