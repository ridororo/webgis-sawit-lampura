/* ============================================================================
   WebGIS Intensifikasi Kelapa Sawit — Kabupaten Lampung Utara
   Leaflet + Esri World Imagery + Turf.js + PostgreSQL REST API
   ============================================================================ */

const MONTH_NAMES = {
  '01': 'Januari',
  '02': 'Februari',
  '03': 'Maret',
  '04': 'April',
  '05': 'Mei',
  '06': 'Juni',
  '07': 'Juli',
  '08': 'Agustus',
  '09': 'September',
  '10': 'Oktober',
  '11': 'November',
  '12': 'Desember',
};

const state = {
  kecGeoJson: null,
  roadGeoJson: null,
  pksList: [],
  rainList: [],
  periods: [],
  rainIndex: {}, // { periode: { normKecName: row } }
  annualRainByKec: {}, // { normKecName: { totalMm, avgMonthlyMm, months, dryMonths } }
  currentPeriodIdx: 0,
  polygonMode: 'priority', // 'priority' | 'suitability' | 'rainfall'
  pickMode: null, // null | 'pks' | 'buffer'
  isAddPksMode: false,
  customBufferPoint: null,
  lastBufferResult: null,
};

// ============================================================================
// 1. INISIALISASI PETA LEAFLET (BASEMAP TUNGGAL: ESRI WORLD IMAGERY)
// ============================================================================
const esriWorldImagery = L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  {
    attribution: 'Tiles &copy; Esri &mdash; Esri, Maxar, Earthstar Geographics',
    maxZoom: 19,
  }
);

const map = L.map('map', {
  center: [-4.765, 104.79],
  zoom: 10,
  layers: [esriWorldImagery],
});

const controlPanelEl = document.getElementById('controlPanel');
if (controlPanelEl) {
  L.DomEvent.disableScrollPropagation(controlPanelEl);
  L.DomEvent.disableClickPropagation(controlPanelEl);
}

// Pane khusus jaringan jalan di atas poligon kecamatan dan di bawah marker PKS
map.createPane('roadPane');
map.getPane('roadPane').style.zIndex = 430;

const kecLayerGroup = L.layerGroup().addTo(map);
const roadLayerGroup = L.layerGroup();
const labelLayerGroup = L.layerGroup();
const bufferLayerGroup = L.layerGroup().addTo(map);
const pksLayerGroup = L.layerGroup().addTo(map);
const queryPinGroup = L.layerGroup().addTo(map);

let kecGeoJsonLayer = null;
let roadGeoJsonLayer = null;

// ============================================================================
// 2. UTILITAS FORMAT, KLASIFIKASI & PALET WARNA
// ============================================================================
function normKey(name) {
  return String(name || '').trim().toLowerCase();
}

function fmtNum(val, decimals = 2) {
  return Number(val || 0).toLocaleString('id-ID', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPeriode(ym) {
  if (!ym || !ym.includes('-')) return ym || '-';
  const [y, m] = ym.split('-');
  return `${MONTH_NAMES[m] || m} ${y}`;
}

/**
 * Skala warna 7 kelas curah hujan bulanan (mm) yang sensitif terhadap
 * musim kemarau (< 50 mm) maupun puncak musim hujan (300 - 613 mm).
 */
function getRainfallColor(mm) {
  if (mm === null || mm === undefined || Number.isNaN(Number(mm))) return '#94a3b8';
  const v = Number(mm);
  if (v <= 50) return '#d97706';
  if (v <= 100) return '#fbbf24';
  if (v <= 175) return '#7dd3fc';
  if (v <= 250) return '#0ea5e9';
  if (v <= 350) return '#0284c7';
  if (v <= 450) return '#1d4ed8';
  return '#1e3a8a';
}

function classifyRainfall(mm) {
  const v = Number(mm);
  if (v < 50) return { text: 'Defisit Air / Kering (S3-N)', color: '#b45309' };
  if (v < 100) return { text: 'Agak Kering / Margin (S2-S3)', color: '#a16207' };
  if (v <= 250) return { text: 'Optimal Sawit (S1)', color: '#15803d' };
  return { text: 'Basah / Tinggi (S1-S2)', color: '#1d4ed8' };
}

function getPriorityColor(code) {
  const colors = {
    1: '#15803d',
    2: '#65a30d',
    3: '#f59e0b',
    4: '#dc2626',
  };
  return colors[Number(code)] || '#64748b';
}

function getSuitabilityColor(cls) {
  const colors = {
    S1: '#16a34a',
    S2: '#84cc16',
    S3: '#f59e0b',
    N: '#ef4444',
  };
  return colors[cls] || '#64748b';
}

function getPksCategoryColor(kategori) {
  const k = (kategori || '').toLowerCase();
  if (k.includes('perbatasan') || k.includes('penyangga')) return '#9333ea';
  if (k.includes('rencana') || k.includes('baru')) return '#0284c7';
  return '#ea580c';
}

function getPksCategoryShort(kategori) {
  const k = (kategori || '').toLowerCase();
  if (k.includes('perbatasan') || k.includes('penyangga')) return 'B';
  if (k.includes('rencana') || k.includes('baru')) return 'R';
  return 'P';
}

function getRoadStyle(feature) {
  const tingkat = Number(feature.properties.tingkat || 4);
  if (tingkat === 1) {
    return { color: '#fde047', weight: 3.1, opacity: 0.95 };
  }
  if (tingkat === 2) {
    return { color: '#fb923c', weight: 2.3, opacity: 0.92 };
  }
  if (tingkat === 3) {
    return { color: '#fdba74', weight: 1.6, opacity: 0.85 };
  }
  return { color: '#fef3c7', weight: 1.15, opacity: 0.75 };
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : type === 'info' ? 'toast-info' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

// ============================================================================
// 3. PEMUATAN DATA DARI API POSTGRESQL & GEOJSON JARINGAN JALAN
// ============================================================================
async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || `Gagal memuat ${url} (HTTP ${res.status})`);
  }
  return payload;
}

function rebuildRainIndex() {
  state.rainIndex = {};
  state.annualRainByKec = {};
  const periodSet = new Set();

  state.rainList.forEach((row) => {
    const per = String(row.periode || '').trim();
    const kKey = normKey(row.nama_kecamatan);
    const mm = Number(row.ch_mm);

    periodSet.add(per);
    if (!state.rainIndex[per]) {
      state.rainIndex[per] = {};
    }
    state.rainIndex[per][kKey] = row;

    if (!state.annualRainByKec[kKey]) {
      state.annualRainByKec[kKey] = { totalMm: 0, months: 0, dryMonths: 0, avgMonthlyMm: 0 };
    }
    state.annualRainByKec[kKey].totalMm += mm;
    state.annualRainByKec[kKey].months += 1;
    if (mm < 60) {
      state.annualRainByKec[kKey].dryMonths += 1;
    }
  });

  Object.values(state.annualRainByKec).forEach((s) => {
    s.avgMonthlyMm = s.months > 0 ? s.totalMm / s.months : 0;
  });

  state.periods = Array.from(periodSet).sort();
  const slider = document.getElementById('timeSlider');
  if (state.periods.length > 0) {
    slider.min = 0;
    slider.max = state.periods.length - 1;
    if (state.currentPeriodIdx >= state.periods.length) {
      state.currentPeriodIdx = state.periods.length - 1;
    }
    slider.value = state.currentPeriodIdx;
    document.getElementById('periodStartLabel').textContent = state.periods[0];
    document.getElementById('periodEndLabel').textContent = state.periods[state.periods.length - 1];
  } else {
    slider.min = 0;
    slider.max = 0;
    slider.value = 0;
    state.currentPeriodIdx = 0;
  }
}

async function loadRoadNetwork() {
  try {
    const res = await fetch('/data/jaringan_jalan.geojson');
    if (!res.ok) return;
    state.roadGeoJson = await res.json();
    roadLayerGroup.clearLayers();
    roadGeoJsonLayer = L.geoJSON(state.roadGeoJson, {
      pane: 'roadPane',
      style: getRoadStyle,
      onEachFeature: (feature, layer) => {
        const p = feature.properties || {};
        layer.bindTooltip(
          `<strong>${escapeHtml(p.nama_jalan || 'Jalan Utama')}</strong><br/>${escapeHtml(p.kelas_jalan || '')}`,
          { sticky: true }
        );
      },
    }).addTo(roadLayerGroup);
    syncModeLayers();
  } catch (err) {
    console.warn('[Road GeoJSON]', err.message);
  }
}

async function loadAllData(preservePeriod = false) {
  const errBanner = document.getElementById('dbErrorBanner');

  try {
    const [kecData, pksData, rainData] = await Promise.all([
      apiFetch('/api/kecamatan'),
      apiFetch('/api/pks'),
      apiFetch('/api/curah-hujan'),
    ]);

    state.kecGeoJson = kecData;
    state.pksList = pksData.data || [];
    state.rainList = rainData.data || [];

    const prevPeriod = preservePeriod ? state.periods[state.currentPeriodIdx] : null;
    rebuildRainIndex();
    if (prevPeriod && state.periods.includes(prevPeriod)) {
      state.currentPeriodIdx = state.periods.indexOf(prevPeriod);
    } else if (!preservePeriod && state.periods.length > 0) {
      state.currentPeriodIdx = state.periods.length - 1;
    }
    document.getElementById('timeSlider').value = state.currentPeriodIdx;
    errBanner.classList.add('hidden');

    populateDropdowns();
    renderKabupatenSummary();
    renderKecamatanLayer();
    renderPksMarkers();
    renderPksList();
    renderRainList();
    syncModeLayers();
    updatePeriodStatsUI();

    if (!preservePeriod && kecGeoJsonLayer) {
      map.fitBounds(kecGeoJsonLayer.getBounds(), { padding: [36, 36] });
    }
  } catch (err) {
    console.error('[Load Error]', err);
    document.getElementById('dbErrorMsg').textContent = err.message;
    errBanner.classList.remove('hidden');
    showToast(err.message, 'error');
  }
}

async function refreshPksData() {
  const pksData = await apiFetch('/api/pks');
  state.pksList = pksData.data || [];
  populatePksDropdown();
  renderPksMarkers();
  renderPksList();
}

async function refreshRainData() {
  const prevPeriod = state.periods[state.currentPeriodIdx];
  const rainData = await apiFetch('/api/curah-hujan');
  state.rainList = rainData.data || [];
  rebuildRainIndex();
  if (prevPeriod && state.periods.includes(prevPeriod)) {
    state.currentPeriodIdx = state.periods.indexOf(prevPeriod);
  }
  document.getElementById('timeSlider').value = state.currentPeriodIdx;
  populateRainFilterDropdowns();
  renderRainList();
  restyleKecamatanLayer();
  updatePeriodStatsUI();
}

// ============================================================================
// 4. LAYER SPASIAL, SINKRONISASI MODE, POPUP & LEGENDA DINAMIS
// ============================================================================
function getActivePeriod() {
  return state.periods[state.currentPeriodIdx] || null;
}

function getRainfallForKec(namaKec, periode = getActivePeriod()) {
  if (!periode || !state.rainIndex[periode]) return null;
  return state.rainIndex[periode][normKey(namaKec)] || null;
}

function styleKecFeature(feature) {
  const p = feature.properties;
  let fillColor = '#64748b';

  if (state.polygonMode === 'rainfall') {
    const rec = getRainfallForKec(p.nama_kecamatan);
    fillColor = getRainfallColor(rec ? rec.ch_mm : null);
  } else if (state.polygonMode === 'priority') {
    fillColor = getPriorityColor(p.dominan_prioritas);
  } else {
    fillColor = getSuitabilityColor(p.dominan_kesesuaian);
  }

  return {
    fillColor,
    weight: 1.4,
    opacity: 0.92,
    color: '#ffffff',
    fillOpacity: state.polygonMode === 'rainfall' ? 0.68 : 0.6,
  };
}

function restyleKecamatanLayer() {
  if (kecGeoJsonLayer) {
    kecGeoJsonLayer.eachLayer((layer) => {
      if (layer.feature) {
        layer.setStyle(styleKecFeature(layer.feature));
      }
    });
  }
  updateDynamicLegend();
  updateMapOverlayBanner();
}

/**
 * Sinkronisasi visibilitas kontrol bulan curah hujan & layer jaringan jalan
 * mengikuti mode tampilan yang aktif.
 */
function syncModeLayers() {
  const isPriority = state.polygonMode === 'priority';
  const isRainfall = state.polygonMode === 'rainfall';

  // Panel kontrol bulan curah hujan HANYA tampil saat mode Dinamika Curah Hujan aktif
  document.getElementById('rainfallControlCard').classList.toggle('hidden', !isRainfall);

  // Layer jaringan jalan HANYA tampil pada mode Prioritas Intensifikasi Sawit
  const roadRow = document.getElementById('roadToggleRow');
  const roadCheck = document.getElementById('toggleRoadLayer');
  roadRow.classList.toggle('hidden', !isPriority);

  if (isPriority && roadCheck.checked) {
    if (!map.hasLayer(roadLayerGroup)) {
      roadLayerGroup.addTo(map);
    }
  } else if (map.hasLayer(roadLayerGroup)) {
    map.removeLayer(roadLayerGroup);
  }

  // Perbarui highlight radio mode
  document.querySelectorAll('.mode-option').forEach((lbl) => {
    const input = lbl.querySelector('input[type="radio"]');
    lbl.classList.toggle('active', input && input.value === state.polygonMode);
  });

  restyleKecamatanLayer();
  if (isRainfall) {
    updatePeriodStatsUI();
  }
}

function renderKecamatanLayer() {
  kecLayerGroup.clearLayers();
  labelLayerGroup.clearLayers();

  if (!state.kecGeoJson || !state.kecGeoJson.features) return;

  kecGeoJsonLayer = L.geoJSON(state.kecGeoJson, {
    style: styleKecFeature,
    onEachFeature: (feature, layer) => {
      try {
        const center = turf.pointOnFeature(feature);
        const [lon, lat] = center.geometry.coordinates;
        L.marker([lat, lon], { interactive: false, opacity: 0 })
          .bindTooltip(feature.properties.nama_kecamatan, {
            permanent: true,
            direction: 'center',
            className: 'kec-label-tooltip',
          })
          .addTo(labelLayerGroup);
      } catch (_e) {
        // lewati bila centroid gagal
      }

      layer.on('mouseover', () => {
        layer.setStyle({ weight: 2.6, color: '#facc15', fillOpacity: 0.76 });
      });

      layer.on('mouseout', () => {
        layer.setStyle(styleKecFeature(feature));
      });

      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        if (state.pickMode) {
          handleMapPickClick(e.latlng);
          return;
        }
        L.popup({ maxWidth: 320 })
          .setLatLng(e.latlng)
          .setContent(buildKecamatanPopupHtml(feature.properties))
          .openOn(map);
      });
    },
  }).addTo(kecLayerGroup);
}

function buildKecamatanPopupHtml(p) {
  const activePer = getActivePeriod();
  const rainRec = getRainfallForKec(p.nama_kecamatan, activePer);
  return `
    <div class="popup-box">
      <div class="popup-title">Kecamatan ${escapeHtml(p.nama_kecamatan)}</div>
      <div class="popup-sub">Kode: ${escapeHtml(p.kode_kec)} &bull; Luas: ${fmtNum(p.luas_ha, 2)} Ha</div>
      <div class="popup-grid">
        <div class="popup-stat">
          <span>Dominan Kesesuaian</span>
          <strong>${escapeHtml(p.dominan_kesesuaian_label || p.dominan_kesesuaian)}</strong>
        </div>
        <div class="popup-stat">
          <span>Dominan Prioritas</span>
          <strong>${escapeHtml(p.dominan_prioritas_label || `Prioritas ${p.dominan_prioritas}`)}</strong>
        </div>
        <div class="popup-stat">
          <span>Lahan Sesuai (S1+S2)</span>
          <strong>${fmtNum(Number(p.luas_s1_ha) + Number(p.luas_s2_ha), 1)} Ha</strong>
        </div>
        <div class="popup-stat">
          <span>Prioritas Utama (P1+P2)</span>
          <strong>${fmtNum(Number(p.luas_p1_ha) + Number(p.luas_p2_ha), 1)} Ha</strong>
        </div>
        ${
          rainRec
            ? `<div class="popup-stat" style="grid-column:1/-1;">
                <span>Curah Hujan (${escapeHtml(formatPeriode(activePer))})</span>
                <strong>${fmtNum(rainRec.ch_mm, 1)} mm &bull; ${escapeHtml(rainRec.status_iklim)}</strong>
              </div>`
            : ''
        }
      </div>
    </div>
  `;
}

function createPksIcon(pks) {
  const color = getPksCategoryColor(pks.kategori);
  const letter = getPksCategoryShort(pks.kategori);
  return L.divIcon({
    className: '',
    html: `<div class="pks-marker-icon" style="width:24px;height:24px;background:${color};">${letter}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -13],
  });
}

function buildPksPopupHtml(pks) {
  return `
    <div class="popup-box">
      <div class="popup-title">${escapeHtml(pks.nama_pks)}</div>
      <div class="popup-sub">${escapeHtml(pks.kategori)} &bull; ${escapeHtml(pks.status_operasional)}</div>
      <div class="popup-grid">
        <div class="popup-stat">
          <span>Kecamatan</span>
          <strong>${escapeHtml(pks.kecamatan)}</strong>
        </div>
        <div class="popup-stat">
          <span>Kapasitas</span>
          <strong>${fmtNum(pks.kapasitas_ton_jam, 1)} ton/jam</strong>
        </div>
        <div class="popup-stat" style="grid-column:1/-1;">
          <span>Koordinat</span>
          <strong>${Number(pks.latitude).toFixed(5)}, ${Number(pks.longitude).toFixed(5)}</strong>
        </div>
      </div>
      ${
        pks.keterangan
          ? `<div style="font-size:10.5px;color:#374151;margin-bottom:4px;">${escapeHtml(pks.keterangan)}</div>`
          : ''
      }
      <div class="popup-actions">
        <button class="btn btn-xs btn-primary" type="button" onclick="window.editPksById(${pks.id})">Edit</button>
        <button class="btn btn-xs btn-danger" type="button" onclick="window.deletePksById(${pks.id})">Hapus</button>
        <button class="btn btn-xs btn-secondary" type="button" onclick="window.bufferFromPksId(${pks.id})">Buffer</button>
      </div>
    </div>
  `;
}

function renderPksMarkers() {
  pksLayerGroup.clearLayers();
  state.pksList.forEach((pks) => {
    const marker = L.marker([pks.latitude, pks.longitude], {
      icon: createPksIcon(pks),
    });
    marker.bindPopup(buildPksPopupHtml(pks), { maxWidth: 320 });
    marker.on('click', (e) => {
      if (state.pickMode) {
        L.DomEvent.stopPropagation(e);
        marker.closePopup();
        handleMapPickClick(e.latlng);
      }
    });
    marker.addTo(pksLayerGroup);
  });
}

function updateDynamicLegend() {
  const titleEl = document.getElementById('legendTitle');
  const itemsEl = document.getElementById('legendItems');
  const rows = [];

  if (document.getElementById('toggleKecLayer').checked) {
    if (state.polygonMode === 'priority') {
      titleEl.textContent = 'Prioritas Intensifikasi Sawit';
      rows.push(
        { type: 'swatch', color: '#15803d', label: 'Prioritas 1 — Sangat Tinggi (S1/S2, dekat PKS)' },
        { type: 'swatch', color: '#65a30d', label: 'Prioritas 2 — Tinggi (S1/S2, akses sedang)' },
        { type: 'swatch', color: '#f59e0b', label: 'Prioritas 3 — Sedang (perlu penguatan akses)' },
        { type: 'swatch', color: '#dc2626', label: 'Prioritas 4 — Rendah (S3/N atau >30 km)' }
      );
    } else if (state.polygonMode === 'suitability') {
      titleEl.textContent = 'Kesesuaian Lahan Sawit';
      rows.push(
        { type: 'swatch', color: '#16a34a', label: 'S1 — Sangat Sesuai' },
        { type: 'swatch', color: '#84cc16', label: 'S2 — Cukup Sesuai' },
        { type: 'swatch', color: '#f59e0b', label: 'S3 — Sesuai Marginal' },
        { type: 'swatch', color: '#ef4444', label: 'N — Tidak Sesuai' }
      );
    } else {
      const per = getActivePeriod();
      titleEl.textContent = `Curah Hujan (${per ? formatPeriode(per) : 'mm/bln'})`;
      rows.push(
        { type: 'swatch', color: '#d97706', label: '≤ 50 mm — Kering / Defisit Air' },
        { type: 'swatch', color: '#fbbf24', label: '51 – 100 mm — Agak Kering' },
        { type: 'swatch', color: '#7dd3fc', label: '101 – 175 mm — Optimal Bawah' },
        { type: 'swatch', color: '#0ea5e9', label: '176 – 250 mm — Optimal Sawit' },
        { type: 'swatch', color: '#0284c7', label: '251 – 350 mm — Basah' },
        { type: 'swatch', color: '#1d4ed8', label: '351 – 450 mm — Sangat Basah' },
        { type: 'swatch', color: '#1e3a8a', label: '> 450 mm — Puncak Musim Hujan' }
      );
    }
  } else {
    titleEl.textContent = 'Legenda Peta';
  }

  // Legenda jaringan jalan hanya muncul saat mode Prioritas Intensifikasi aktif & dicentang
  if (state.polygonMode === 'priority' && document.getElementById('toggleRoadLayer').checked) {
    if (rows.length > 0) rows.push({ type: 'divider' });
    rows.push(
      { type: 'line', color: '#fde047', label: 'Jalan Arteri Primer (Lintas Sumatera)' },
      { type: 'line', color: '#fb923c', label: 'Jalan Kolektor Primer' },
      { type: 'line', color: '#fdba74', label: 'Jalan Kolektor Sekunder / Penghubung' }
    );
  }

  if (document.getElementById('togglePksLayer').checked) {
    if (rows.length > 0) rows.push({ type: 'divider' });
    rows.push(
      { type: 'dot', color: '#ea580c', label: 'P — PKS Dalam Wilayah' },
      { type: 'dot', color: '#9333ea', label: 'B — PKS Penyangga Perbatasan' },
      { type: 'dot', color: '#0284c7', label: 'R — PKS Baru / Rencana' }
    );
  }

  if (state.lastBufferResult && document.getElementById('toggleBufferLayer').checked) {
    rows.push({ type: 'divider' });
    rows.push({
      type: 'swatch',
      color: 'rgba(245, 158, 11, 0.35)',
      label: `Radius Buffer PKS (${state.lastBufferResult.radiusKm} km)`,
    });
  }

  itemsEl.innerHTML = rows
    .map((r) => {
      if (r.type === 'divider') return '<div class="legend-divider"></div>';
      if (r.type === 'dot') {
        return `<div class="legend-row"><span class="legend-dot" style="background:${r.color};"></span><span>${r.label}</span></div>`;
      }
      if (r.type === 'line') {
        return `<div class="legend-row"><span class="legend-line" style="background:${r.color};"></span><span>${r.label}</span></div>`;
      }
      return `<div class="legend-row"><span class="legend-swatch" style="background:${r.color};"></span><span>${r.label}</span></div>`;
    })
    .join('');
}

function updateMapOverlayBanner() {
  const modeEl = document.getElementById('mapOverlayMode');
  const subEl = document.getElementById('mapOverlayDetail');
  const periode = getActivePeriod();

  if (state.polygonMode === 'priority') {
    modeEl.textContent = 'Prioritas Intensifikasi Sawit';
    subEl.textContent = 'Zona Prioritas P1–P4 & Jaringan Jalan Utama · Kab. Lampung Utara';
  } else if (state.polygonMode === 'suitability') {
    modeEl.textContent = 'Kesesuaian Lahan Sawit';
    subEl.textContent = 'Klasifikasi S1, S2, S3, dan N · 23 Kecamatan';
  } else {
    modeEl.textContent = `Curah Hujan Bulanan — ${formatPeriode(periode)}`;
    const monthMap = periode ? state.rainIndex[periode] || {} : {};
    const vals = Object.values(monthMap).map((r) => Number(r.ch_mm));
    if (vals.length > 0) {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const minV = Math.min(...vals);
      const maxV = Math.max(...vals);
      subEl.textContent = `Rata-rata: ${fmtNum(avg, 1)} mm · Rentang: ${fmtNum(minV, 1)}–${fmtNum(maxV, 1)} mm`;
    } else {
      subEl.textContent = 'Data curah hujan periode ini belum tersedia';
    }
  }
}

// ============================================================================
// 5. STATISTIK KABUPATEN & KONTROL BULAN CURAH HUJAN (MANUAL)
// ============================================================================
function renderKabupatenSummary() {
  if (!state.kecGeoJson || !state.kecGeoJson.features) return;

  let total = 0;
  let s1 = 0, s2 = 0, s3 = 0, n = 0;
  let p1 = 0, p2 = 0, p3 = 0, p4 = 0;

  state.kecGeoJson.features.forEach((f) => {
    const p = f.properties;
    total += p.luas_ha;
    s1 += p.luas_s1_ha;
    s2 += p.luas_s2_ha;
    s3 += p.luas_s3_ha;
    n += p.luas_n_ha;
    p1 += p.luas_p1_ha;
    p2 += p.luas_p2_ha;
    p3 += p.luas_p3_ha;
    p4 += p.luas_p4_ha;
  });

  document.getElementById('statTotalLuas').textContent = `${fmtNum(total, 2)} Ha`;
  document.getElementById('statPrioUtama').textContent = `${fmtNum(p1 + p2, 0)} Ha`;

  const buildBars = (items) =>
    items
      .map((it) => {
        const pct = total > 0 ? (it.val / total) * 100 : 0;
        return `
          <div class="bar-row">
            <div class="bar-meta">
              <span>${it.label}</span>
              <span>${fmtNum(it.val, 1)} Ha (${fmtNum(pct, 1)}%)</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" style="width:${Math.min(100, pct).toFixed(1)}%;background:${it.color};"></div>
            </div>
          </div>
        `;
      })
      .join('');

  document.getElementById('kabSuitabilityBars').innerHTML = buildBars([
    { label: 'S1 — Sangat Sesuai', val: s1, color: '#16a34a' },
    { label: 'S2 — Cukup Sesuai', val: s2, color: '#84cc16' },
    { label: 'S3 — Sesuai Marginal', val: s3, color: '#f59e0b' },
    { label: 'N — Tidak Sesuai', val: n, color: '#ef4444' },
  ]);

  document.getElementById('kabPriorityBars').innerHTML = buildBars([
    { label: 'Prioritas 1 (Sangat Tinggi)', val: p1, color: '#15803d' },
    { label: 'Prioritas 2 (Tinggi)', val: p2, color: '#65a30d' },
    { label: 'Prioritas 3 (Sedang)', val: p3, color: '#f59e0b' },
    { label: 'Prioritas 4 (Rendah)', val: p4, color: '#dc2626' },
  ]);
}

function updatePeriodStatsUI() {
  const periode = getActivePeriod();
  document.getElementById('activePeriodLabel').textContent = formatPeriode(periode);
  document.getElementById('activePeriodBadge').textContent = periode || '-';

  const monthMap = periode ? state.rainIndex[periode] || {} : {};
  const entries = Object.values(monthMap);

  if (entries.length === 0) {
    document.getElementById('activeAvgRain').textContent = '- mm';
    document.getElementById('activeClimateStatus').textContent = '-';
    document.getElementById('kpiMaxRain').textContent = '-';
    document.getElementById('kpiMinRain').textContent = '-';
    updateMapOverlayBanner();
    return;
  }

  let sum = 0;
  let maxItem = entries[0];
  let minItem = entries[0];
  entries.forEach((it) => {
    sum += Number(it.ch_mm);
    if (Number(it.ch_mm) > Number(maxItem.ch_mm)) maxItem = it;
    if (Number(it.ch_mm) < Number(minItem.ch_mm)) minItem = it;
  });

  const avg = sum / entries.length;
  const cls = classifyRainfall(avg);

  document.getElementById('activeAvgRain').textContent = `${fmtNum(avg, 1)} mm`;
  const statusEl = document.getElementById('activeClimateStatus');
  statusEl.textContent = cls.text;
  statusEl.style.color = cls.color;
  document.getElementById('kpiMaxRain').textContent = `${maxItem.nama_kecamatan} (${fmtNum(maxItem.ch_mm, 1)} mm)`;
  document.getElementById('kpiMinRain').textContent = `${minItem.nama_kecamatan} (${fmtNum(minItem.ch_mm, 1)} mm)`;

  updateMapOverlayBanner();
}

function setPeriodIndex(newIdx) {
  if (state.periods.length === 0) return;
  const clamped = ((newIdx % state.periods.length) + state.periods.length) % state.periods.length;
  state.currentPeriodIdx = clamped;
  document.getElementById('timeSlider').value = clamped;
  restyleKecamatanLayer();
  updatePeriodStatsUI();
}

// ============================================================================
// 6. EVALUASI KELAYAKAN LOKASI OTOMATIS & ANALISIS SPASIAL TURF.JS
// ============================================================================
function detectKecamatanAt(lat, lng) {
  if (!state.kecGeoJson || !state.kecGeoJson.features) return null;
  const pt = turf.point([lng, lat]);
  for (const feat of state.kecGeoJson.features) {
    if (turf.booleanPointInPolygon(pt, feat)) {
      return feat;
    }
  }
  return null;
}

function findNearestPks(lat, lng, excludePksId = null) {
  if (!state.pksList || state.pksList.length === 0) return null;
  const pt = turf.point([lng, lat]);
  let best = null;
  let bestDist = Infinity;

  state.pksList.forEach((pks) => {
    if (excludePksId !== null && String(pks.id) === String(excludePksId)) return;
    const pksPt = turf.point([Number(pks.longitude), Number(pks.latitude)]);
    const d = turf.distance(pt, pksPt, { units: 'kilometers' });
    if (d < bestDist) {
      bestDist = d;
      best = pks;
    }
  });

  return best ? { pks: best, distKm: bestDist } : null;
}

function findNearestRoadKm(lat, lng) {
  if (!state.roadGeoJson || !state.roadGeoJson.features) return null;
  const pt = turf.point([lng, lat]);
  let minKm = Infinity;
  let nearestRoadName = null;

  for (const feat of state.roadGeoJson.features) {
    try {
      const geom = feat.geometry;
      if (!geom) continue;
      if (geom.type === 'LineString') {
        const d = turf.pointToLineDistance(pt, feat, { units: 'kilometers' });
        if (d < minKm) {
          minKm = d;
          nearestRoadName = feat.properties.nama_jalan || feat.properties.kelas_jalan;
        }
      } else if (geom.type === 'MultiLineString') {
        for (const coords of geom.coordinates) {
          const d = turf.pointToLineDistance(pt, turf.lineString(coords), { units: 'kilometers' });
          if (d < minKm) {
            minKm = d;
            nearestRoadName = feat.properties.nama_jalan || feat.properties.kelas_jalan;
          }
        }
      }
    } catch (_e) {
      // abaikan segmen bermasalah
    }
  }
  return Number.isFinite(minKm) ? { distKm: minKm, roadName: nearestRoadName } : null;
}

/**
 * Evaluasi kelayakan penanaman kelapa sawit & penempatan PKS berbasis Turf.js:
 * membaca kecamatan, % S1+S2, % Prioritas 1, curah hujan tahunan, dan jarak PKS terdekat.
 */
function evaluateSiteFeasibility(lat, lng, excludePksId = null) {
  const kecFeat = detectKecamatanAt(lat, lng);
  const nearestPks = findNearestPks(lat, lng, excludePksId);
  const nearestRoad = findNearestRoadKm(lat, lng);

  if (!kecFeat) {
    return {
      inside: false,
      lat,
      lng,
      nearestPks,
      nearestRoad,
      verdict: 'Di Luar Wilayah Kabupaten Lampung Utara',
      verdictClass: 'verdict-outside',
      reason: nearestPks
        ? `Koordinat berada di luar batas administratif 23 kecamatan Kabupaten Lampung Utara. Jarak ke PKS terdekat (${nearestPks.pks.nama_pks}) adalah ${fmtNum(nearestPks.distKm, 2)} km.`
        : 'Koordinat berada di luar batas administratif 23 kecamatan Kabupaten Lampung Utara.',
    };
  }

  const p = kecFeat.properties;
  const luas = Number(p.luas_ha) || 1;
  const pctS1 = (p.luas_s1_ha / luas) * 100;
  const pctS2 = (p.luas_s2_ha / luas) * 100;
  const pctS1S2 = pctS1 + pctS2;
  const pctS3N = ((p.luas_s3_ha + p.luas_n_ha) / luas) * 100;
  const pctP1 = (p.luas_p1_ha / luas) * 100;
  const pctP1P2 = ((p.luas_p1_ha + p.luas_p2_ha) / luas) * 100;

  const annualRain = state.annualRainByKec[normKey(p.nama_kecamatan)] || null;
  const annualMm = annualRain ? annualRain.totalMm : null;
  const avgMonthlyMm = annualRain ? annualRain.avgMonthlyMm : null;
  const activeRainRec = getRainfallForKec(p.nama_kecamatan);
  const distPksKm = nearestPks ? nearestPks.distKm : null;

  let verdict = '';
  let verdictClass = '';
  let reason = '';

  if (pctS1S2 < 45 || pctS3N > 55) {
    verdict = 'Kurang Ideal / Tidak Direkomendasikan';
    verdictClass = 'verdict-kurang';
    reason =
      `Dominasi lahan marginal/tidak sesuai (S3 + N mencapai ${fmtNum(pctS3N, 1)}%, sedangkan S1 + S2 hanya ${fmtNum(pctS1S2, 1)}%) akibat pembatas topografi lereng curam dan kesesuaian tanah rendah. ` +
      `Tidak direkomendasikan untuk perluasan sawit intensif maupun pembangunan PKS baru` +
      (distPksKm !== null ? ` (jarak ke PKS terdekat ${fmtNum(distPksKm, 1)} km).` : '.');
  } else if (pctS1S2 >= 75 && (pctP1 >= 30 || pctP1P2 >= 65)) {
    if (distPksKm !== null && distPksKm < 6.0) {
      verdict = 'Cukup Ideal (Optimal Tanam, Padat PKS)';
      verdictClass = 'verdict-cukup';
      reason =
        `Lahan sangat sesuai untuk intensifikasi sawit (S1 + S2 ${fmtNum(pctS1S2, 1)}%, Prioritas 1 sebesar ${fmtNum(pctP1, 1)}%) dengan curah hujan tahunan mendukung (${annualMm ? fmtNum(annualMm, 0) + ' mm/thn' : '-'}). ` +
        `Namun jarak ke ${nearestPks.pks.nama_pks} hanya ${fmtNum(distPksKm, 2)} km (< 6 km), sehingga penempatan PKS baru berpotensi tumpang tindih wilayah serapan TBS.`;
    } else {
      verdict = 'Sangat Ideal';
      verdictClass = 'verdict-ideal';
      reason =
        `Dominasi lahan sesuai sangat tinggi (S1 + S2 mencapai ${fmtNum(pctS1S2, 1)}%, Zona Prioritas 1 sebesar ${fmtNum(pctP1, 1)}%) dengan lereng relatif landai dan curah hujan tahunan mendukung (${annualMm ? fmtNum(annualMm, 0) + ' mm/thn' : '-'}). ` +
        (distPksKm !== null
          ? `Jarak ${fmtNum(distPksKm, 2)} km dari PKS terdekat (${nearestPks.pks.nama_pks}) sangat efektif untuk intensifikasi kebun rakyat dan penempatan PKS baru.`
          : 'Sangat potensial untuk intensifikasi kebun rakyat dan pengembangan PKS.');
    }
  } else {
    verdict = 'Cukup Ideal';
    verdictClass = 'verdict-cukup';
    if (pctS1S2 >= 70 && distPksKm !== null && distPksKm >= 12.0) {
      reason =
        `Potensi kesesuaian lahan cukup tinggi (S1 + S2 ${fmtNum(pctS1S2, 1)}%, Prioritas 1 sebesar ${fmtNum(pctP1, 1)}%), namun lokasi masih relatif jauh dari PKS eksisting (${fmtNum(distPksKm, 2)} km ke ${nearestPks.pks.nama_pks}). ` +
        `Penempatan PKS baru di sekitar area ini strategis untuk memangkas biaya angkut TBS petani.`;
    } else {
      reason =
        `Memiliki porsi lahan sesuai moderat (S1 + S2 ${fmtNum(pctS1S2, 1)}%, Prioritas 1 sebesar ${fmtNum(pctP1, 1)}%) dengan sebagian area berkelas marginal/lereng (S3 + N ${fmtNum(pctS3N, 1)}%). ` +
        `Layak dikembangkan secara selektif pada zona datar dengan dukungan akses jalan` +
        (distPksKm !== null ? ` (jarak PKS terdekat ${fmtNum(distPksKm, 2)} km).` : '.');
    }
  }

  return {
    inside: true,
    lat,
    lng,
    props: p,
    pctS1,
    pctS2,
    pctS1S2,
    pctS3N,
    pctP1,
    pctP1P2,
    annualMm,
    avgMonthlyMm,
    activeRainRec,
    nearestPks,
    nearestRoad,
    verdict,
    verdictClass,
    reason,
  };
}

function buildFeasibilityHtml(evalRes, headingLabel = null) {
  if (!evalRes.inside) {
    return `
      <div class="verdict-banner ${evalRes.verdictClass}">
        <div class="verdict-title">${escapeHtml(evalRes.verdict)}</div>
        <div class="verdict-reason">${escapeHtml(evalRes.reason)}</div>
      </div>
      <div style="font-size:10.5px;color:#4b5563;">
        Koordinat: <strong>${evalRes.lat.toFixed(5)}, ${evalRes.lng.toFixed(5)}</strong>
      </div>
    `;
  }

  const p = evalRes.props;
  const activePer = getActivePeriod();

  return `
    ${
      headingLabel
        ? `<div style="font-size:11px;font-weight:700;color:#111827;margin-bottom:5px;">${escapeHtml(headingLabel)}</div>`
        : ''
    }
    <div class="verdict-banner ${evalRes.verdictClass}">
      <div class="verdict-title">Kesimpulan: ${escapeHtml(evalRes.verdict)}</div>
      <div class="verdict-reason">${escapeHtml(evalRes.reason)}</div>
    </div>

    <table class="eval-table">
      <tbody>
        <tr>
          <td>Kecamatan</td>
          <td class="num"><strong>${escapeHtml(p.nama_kecamatan)}</strong> (${escapeHtml(p.kode_kec)})</td>
        </tr>
        <tr>
          <td>Lahan Sesuai (S1 + S2)</td>
          <td class="num"><strong>${fmtNum(evalRes.pctS1S2, 1)}%</strong> (${fmtNum(p.luas_s1_ha + p.luas_s2_ha, 0)} Ha)</td>
        </tr>
        <tr>
          <td>Proporsi Zona Prioritas 1</td>
          <td class="num"><strong>${fmtNum(evalRes.pctP1, 1)}%</strong> (${fmtNum(p.luas_p1_ha, 0)} Ha)</td>
        </tr>
        <tr>
          <td>Curah Hujan Tahunan</td>
          <td class="num"><strong>${evalRes.annualMm !== null ? `${fmtNum(evalRes.annualMm, 0)} mm/thn` : '-'}</strong> ${
            evalRes.avgMonthlyMm !== null ? `(${fmtNum(evalRes.avgMonthlyMm, 0)} mm/bln)` : ''
          }</td>
        </tr>
        ${
          evalRes.activeRainRec
            ? `<tr>
                <td>Curah Hujan (${escapeHtml(activePer || '-')})</td>
                <td class="num">${fmtNum(evalRes.activeRainRec.ch_mm, 1)} mm</td>
              </tr>`
            : ''
        }
        <tr>
          <td>Jarak ke PKS Terdekat</td>
          <td class="num"><strong>${
            evalRes.nearestPks ? `${fmtNum(evalRes.nearestPks.distKm, 2)} km` : '-'
          }</strong></td>
        </tr>
        ${
          evalRes.nearestPks
            ? `<tr>
                <td>PKS Terdekat</td>
                <td class="num">${escapeHtml(evalRes.nearestPks.pks.nama_pks)}</td>
              </tr>`
            : ''
        }
        ${
          evalRes.nearestRoad
            ? `<tr>
                <td>Jarak ke Jalan Utama</td>
                <td class="num">${fmtNum(evalRes.nearestRoad.distKm, 2)} km</td>
              </tr>`
            : ''
        }
      </tbody>
    </table>
  `;
}

function renderQueryPin(lat, lng, evalRes, openPopup = true) {
  queryPinGroup.clearLayers();
  const color = !evalRes.inside
    ? '#6b7280'
    : evalRes.verdictClass === 'verdict-ideal'
      ? '#16a34a'
      : evalRes.verdictClass === 'verdict-cukup'
        ? '#d97706'
        : '#dc2626';

  const pin = L.circleMarker([lat, lng], {
    radius: 7,
    color: '#ffffff',
    weight: 2.5,
    fillColor: color,
    fillOpacity: 1,
  }).addTo(queryPinGroup);

  if (openPopup) {
    const popupHtml = `
      <div class="popup-box">
        <div class="popup-title">${
          evalRes.inside ? `Kecamatan ${escapeHtml(evalRes.props.nama_kecamatan)}` : 'Luar Batas Lampung Utara'
        }</div>
        <div class="popup-sub">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>
        ${buildFeasibilityHtml(evalRes)}
      </div>
    `;
    pin.bindPopup(popupHtml, { maxWidth: 325 }).openPopup();
  }
}

// ============================================================================
// 7. ANALISIS BUFFER / RADIUS JANGKAUAN PKS (TURF.JS)
// ============================================================================
function computeIntersectionRatio(bufferFeat, kecFeat) {
  const kecArea = turf.area(kecFeat);
  if (kecArea <= 0) return 0;

  const b1 = turf.bbox(bufferFeat);
  const b2 = turf.bbox(kecFeat);
  if (b1[2] < b2[0] || b2[2] < b1[0] || b1[3] < b2[1] || b2[3] < b1[1]) {
    return 0;
  }

  try {
    const inter = turf.intersect(bufferFeat, kecFeat);
    if (!inter) return 0;
    return Math.min(1, Math.max(0, turf.area(inter) / kecArea));
  } catch (_err) {
    const steps = 18;
    const dx = (b2[2] - b2[0]) / steps;
    const dy = (b2[3] - b2[1]) / steps;
    let inKec = 0;
    let inBoth = 0;
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps; j++) {
        const pt = turf.point([b2[0] + (i + 0.5) * dx, b2[1] + (j + 0.5) * dy]);
        if (turf.booleanPointInPolygon(pt, kecFeat)) {
          inKec++;
          if (turf.booleanPointInPolygon(pt, bufferFeat)) inBoth++;
        }
      }
    }
    return inKec > 0 ? inBoth / inKec : 0;
  }
}

function runBufferAnalysis() {
  if (!state.kecGeoJson || !state.kecGeoJson.features) {
    showToast('Data poligon kecamatan belum dimuat.', 'error');
    return;
  }

  const sourceVal = document.getElementById('bufferSourceSelect').value;
  const radiusKm = Number(document.getElementById('bufferRadiusSlider').value);

  let centerLat, centerLng, centerLabel;

  if (sourceVal === '__custom__') {
    if (!state.customBufferPoint) {
      showToast('Klik "Pilih Titik Bebas di Peta" terlebih dahulu.', 'error');
      return;
    }
    centerLat = state.customBufferPoint.lat;
    centerLng = state.customBufferPoint.lng;
    centerLabel = `Titik Bebas (${centerLat.toFixed(4)}, ${centerLng.toFixed(4)})`;
  } else {
    const pks = state.pksList.find((p) => String(p.id) === String(sourceVal));
    if (!pks) {
      showToast('Pilih salah satu titik PKS terlebih dahulu.', 'error');
      return;
    }
    centerLat = Number(pks.latitude);
    centerLng = Number(pks.longitude);
    centerLabel = pks.nama_pks;
  }

  const bufferPoly = turf.buffer(turf.point([centerLng, centerLat]), radiusKm, {
    units: 'kilometers',
    steps: 64,
  });

  bufferLayerGroup.clearLayers();
  const polyLayer = L.geoJSON(bufferPoly, {
    style: {
      color: '#f59e0b',
      weight: 2.4,
      dashArray: '6, 4',
      fillColor: '#fbbf24',
      fillOpacity: 0.22,
    },
    interactive: false,
  }).addTo(bufferLayerGroup);

  L.circleMarker([centerLat, centerLng], {
    radius: 6,
    color: '#ffffff',
    weight: 2,
    fillColor: '#f59e0b',
    fillOpacity: 1,
  })
    .bindTooltip(`Pusat Buffer: ${centerLabel} (${radiusKm} km)`, { direction: 'top' })
    .addTo(bufferLayerGroup);

  const bufRow = document.getElementById('bufferToggleRow');
  const bufCheck = document.getElementById('toggleBufferLayer');
  bufRow.classList.remove('hidden');
  bufCheck.checked = true;
  if (!map.hasLayer(bufferLayerGroup)) {
    bufferLayerGroup.addTo(map);
  }

  map.fitBounds(polyLayer.getBounds(), { padding: [40, 40] });

  const covered = [];
  let sumLuas = 0, sumP1 = 0, sumP2 = 0, sumP3 = 0, sumP4 = 0;

  state.kecGeoJson.features.forEach((feat) => {
    const ratio = computeIntersectionRatio(bufferPoly, feat);
    if (ratio > 0.002) {
      const p = feat.properties;
      const luasIn = p.luas_ha * ratio;
      const p1In = p.luas_p1_ha * ratio;
      const p2In = p.luas_p2_ha * ratio;
      const p3In = p.luas_p3_ha * ratio;
      const p4In = p.luas_p4_ha * ratio;

      sumLuas += luasIn;
      sumP1 += p1In;
      sumP2 += p2In;
      sumP3 += p3In;
      sumP4 += p4In;

      covered.push({
        nama: p.nama_kecamatan,
        pct: ratio * 100,
        prioUtamaIn: p1In + p2In,
      });
    }
  });

  covered.sort((a, b) => b.pct - a.pct);
  state.lastBufferResult = { centerLabel, radiusKm, coveredCount: covered.length };
  updateDynamicLegend();

  const resBox = document.getElementById('bufferResultBox');
  resBox.classList.remove('hidden');

  if (covered.length === 0) {
    resBox.innerHTML = `Tidak ada kecamatan Lampung Utara yang terjangkau dalam radius ${radiusKm} km dari ${escapeHtml(centerLabel)}.`;
    return;
  }

  resBox.innerHTML = `
    <div style="font-weight:700;color:#14532d;margin-bottom:6px;">Buffer ${radiusKm} km — ${escapeHtml(centerLabel)}</div>
    <div class="metric-grid-2" style="margin-bottom:6px;">
      <div class="metric-box">
        <div class="metric-lbl">Kecamatan Terjangkau</div>
        <div class="metric-val">${covered.length} Kecamatan</div>
      </div>
      <div class="metric-box">
        <div class="metric-lbl">Total Luas Terjangkau</div>
        <div class="metric-val">${fmtNum(sumLuas, 1)} Ha</div>
      </div>
      <div class="metric-box" style="grid-column:1/-1;background:#ecfdf5;border-color:#86efac;">
        <div class="metric-lbl">Lahan Prioritas Intensifikasi Utama (P1 + P2)</div>
        <div class="metric-val text-emerald">${fmtNum(sumP1 + sumP2, 1)} Ha</div>
        <div style="font-size:10px;color:#374151;margin-top:2px;">
          P1: ${fmtNum(sumP1, 1)} · P2: ${fmtNum(sumP2, 1)} · P3: ${fmtNum(sumP3, 1)} · P4: ${fmtNum(sumP4, 1)} Ha
        </div>
      </div>
    </div>
    <table class="eval-table">
      <thead>
        <tr><th>Kecamatan</th><th class="num">Cakupan</th><th class="num">P1+P2 (Ha)</th></tr>
      </thead>
      <tbody>
        ${covered
          .map(
            (c) => `<tr><td>${escapeHtml(c.nama)}</td><td class="num">${fmtNum(c.pct, 1)}%</td><td class="num">${fmtNum(c.prioUtamaIn, 1)}</td></tr>`
          )
          .join('')}
      </tbody>
    </table>
  `;
}

function clearBufferAnalysis() {
  bufferLayerGroup.clearLayers();
  state.lastBufferResult = null;
  document.getElementById('bufferToggleRow').classList.add('hidden');
  document.getElementById('bufferResultBox').classList.add('hidden');
  document.getElementById('bufferResultBox').innerHTML = '';
  updateDynamicLegend();
}

// ============================================================================
// 8. MODE PILIH TITIK DI PETA & KELOLA DATA PKS / CURAH HUJAN
// ============================================================================
function openRightPanel() {
  document.body.classList.remove('panel-collapsed');
  document.getElementById('togglePanelText').textContent = 'Sembunyikan Panel';
  document.getElementById('togglePanelIcon').innerHTML = '&#10095;';
  document.getElementById('togglePanelBtn').setAttribute('aria-expanded', 'true');
}

function toggleRightPanel() {
  const collapsed = document.body.classList.toggle('panel-collapsed');
  document.getElementById('togglePanelText').textContent = collapsed
    ? 'Panel Kontrol'
    : 'Sembunyikan Panel';
  document.getElementById('togglePanelIcon').innerHTML = collapsed ? '&#10094;' : '&#10095;';
  document.getElementById('togglePanelBtn').setAttribute('aria-expanded', String(!collapsed));
  setTimeout(() => map.invalidateSize(), 260);
}

function startPickMode(mode) {
  state.pickMode = mode;
  document.getElementById('map').classList.add('pick-cursor');
  document.getElementById('pickModeText').textContent =
    mode === 'pks'
      ? 'Klik titik calon lokasi PKS di peta untuk mengisi koordinat & evaluasi kelayakan otomatis.'
      : 'Klik titik bebas di peta sebagai pusat Analisis Buffer.';
  document.getElementById('pickModeBanner').classList.remove('hidden');
}

function cancelPickMode() {
  state.pickMode = null;
  document.getElementById('map').classList.remove('pick-cursor');
  document.getElementById('pickModeBanner').classList.add('hidden');
}

function updatePksFormFeasibilityPreview(lat, lng) {
  const previewBox = document.getElementById('pksFeasibilityPreview');
  if (
    !state.isAddPksMode ||
    Number.isNaN(lat) ||
    Number.isNaN(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    previewBox.classList.add('hidden');
    previewBox.innerHTML = '';
    queryPinGroup.clearLayers();
    return;
  }
  const evalRes = evaluateSiteFeasibility(lat, lng, null);
  previewBox.innerHTML = buildFeasibilityHtml(evalRes, 'Evaluasi Kelayakan Calon Lokasi PKS');
  previewBox.classList.remove('hidden');
  renderQueryPin(lat, lng, evalRes, false);
}

function handleMapPickClick(latlng) {
  const lat = Number(latlng.lat.toFixed(6));
  const lng = Number(latlng.lng.toFixed(6));

  if (state.pickMode === 'pks') {
    document.getElementById('pksLat').value = lat;
    document.getElementById('pksLon').value = lng;
    const detectedKec = detectKecamatanAt(lat, lng);
    if (detectedKec) {
      document.getElementById('pksKecamatan').value = detectedKec.properties.nama_kecamatan;
    }
    if (state.isAddPksMode) {
      updatePksFormFeasibilityPreview(lat, lng);
      showToast(`Koordinat terpilih (${lat.toFixed(4)}, ${lng.toFixed(4)}) — evaluasi kelayakan diperbarui.`, 'info');
    } else {
      showToast(`Koordinat PKS diperbarui (${lat.toFixed(4)}, ${lng.toFixed(4)}).`, 'info');
      cancelPickMode();
    }
  } else if (state.pickMode === 'buffer') {
    state.customBufferPoint = { lat, lng };
    document.getElementById('bufferSourceSelect').value = '__custom__';
    const tag = document.getElementById('customBufferCoord');
    tag.textContent = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    tag.classList.remove('hidden');
    showToast(`Titik pusat buffer ditetapkan: ${lat.toFixed(4)}, ${lng.toFixed(4)}`, 'info');
    cancelPickMode();
  }
}

map.on('click', (e) => {
  if (state.pickMode) {
    handleMapPickClick(e.latlng);
  }
});

// Dropdowns
function populateDropdowns() {
  const kecNames = state.kecGeoJson
    ? state.kecGeoJson.features
        .map((f) => f.properties.nama_kecamatan)
        .sort((a, b) => a.localeCompare(b))
    : [];

  document.getElementById('kecamatanDatalist').innerHTML = kecNames
    .map((n) => `<option value="${escapeHtml(n)}"></option>`)
    .join('');

  document.getElementById('rainKecamatan').innerHTML = kecNames
    .map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)
    .join('');

  populatePksDropdown();
  populateRainFilterDropdowns();
}

function populatePksDropdown() {
  const sel = document.getElementById('bufferSourceSelect');
  const prev = sel.value;
  sel.innerHTML =
    state.pksList
      .map(
        (p) =>
          `<option value="${p.id}">${escapeHtml(p.nama_pks)} (${escapeHtml(p.kecamatan)})</option>`
      )
      .join('') + `<option value="__custom__">— Gunakan Titik Bebas di Peta —</option>`;
  if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
    sel.value = prev;
  }
}

function populateRainFilterDropdowns() {
  const perSel = document.getElementById('rainFilterPeriode');
  const kecSel = document.getElementById('rainFilterKecamatan');
  const prevPer = perSel.value;
  const prevKec = kecSel.value;

  perSel.innerHTML =
    `<option value="">Semua Periode (${state.periods.length})</option>` +
    state.periods
      .slice()
      .reverse()
      .map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)} (${formatPeriode(p)})</option>`)
      .join('');

  const kecNames = state.kecGeoJson
    ? state.kecGeoJson.features
        .map((f) => f.properties.nama_kecamatan)
        .sort((a, b) => a.localeCompare(b))
    : [];

  kecSel.innerHTML =
    `<option value="">Semua Kecamatan</option>` +
    kecNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');

  if (prevPer) perSel.value = prevPer;
  else if (state.periods.length > 0) perSel.value = state.periods[state.periods.length - 1];
  if (prevKec) kecSel.value = prevKec;
}

// --- FORM PKS ---
function resetPksForm() {
  document.getElementById('pksForm').reset();
  document.getElementById('pksId').value = '';
  document.getElementById('pksKapasitas').value = '30';
  document.getElementById('pksFormTitle').textContent = 'Tambah Pabrik Kelapa Sawit (PKS)';
  document.getElementById('savePksBtn').textContent = 'Simpan Lokasi PKS';
  document.getElementById('pksFeasibilityPreview').classList.add('hidden');
  document.getElementById('pksFeasibilityPreview').innerHTML = '';
  queryPinGroup.clearLayers();
}

function openAddPksForm() {
  openRightPanel();
  resetPksForm();
  state.isAddPksMode = true;
  const sec = document.getElementById('pksFormSection');
  sec.classList.remove('hidden');
  sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  startPickMode('pks');
}

function closePksForm() {
  state.isAddPksMode = false;
  cancelPickMode();
  resetPksForm();
  document.getElementById('pksFormSection').classList.add('hidden');
}

async function handlePksSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('pksId').value.trim();
  const payload = {
    nama_pks: document.getElementById('pksNama').value.trim(),
    kategori: document.getElementById('pksKategori').value,
    kecamatan: document.getElementById('pksKecamatan').value.trim(),
    kapasitas_ton_jam: Number(document.getElementById('pksKapasitas').value),
    status_operasional: document.getElementById('pksStatus').value,
    latitude: Number(document.getElementById('pksLat').value),
    longitude: Number(document.getElementById('pksLon').value),
    keterangan: document.getElementById('pksKet').value.trim(),
  };

  try {
    if (id) {
      await apiFetch(`/api/pks/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast(`PKS "${payload.nama_pks}" berhasil diperbarui.`);
    } else {
      await apiFetch('/api/pks', { method: 'POST', body: JSON.stringify(payload) });
      showToast(`PKS "${payload.nama_pks}" berhasil ditambahkan ke peta.`);
    }

    await refreshPksData();
    closePksForm();
    map.flyTo([payload.latitude, payload.longitude], 12, { duration: 0.7 });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderPksList() {
  document.getElementById('pksListCount').textContent = state.pksList.length;
  const container = document.getElementById('pksListContainer');
  if (state.pksList.length === 0) {
    container.innerHTML = '<div class="empty-note">Belum ada data PKS tersimpan.</div>';
    return;
  }

  container.innerHTML = state.pksList
    .map(
      (p) => `
      <div class="list-item">
        <div>
          <div class="list-item-title">${escapeHtml(p.nama_pks)}</div>
          <div class="list-item-meta">
            ${escapeHtml(p.kategori)} &bull; Kec. ${escapeHtml(p.kecamatan)} &bull; ${fmtNum(p.kapasitas_ton_jam, 1)} t/jam
          </div>
        </div>
        <div class="list-item-actions">
          <button class="btn btn-xs btn-secondary" type="button" onclick="window.zoomToPks(${p.id})">Peta</button>
          <button class="btn btn-xs btn-primary" type="button" onclick="window.editPksById(${p.id})">Edit</button>
          <button class="btn btn-xs btn-danger" type="button" onclick="window.deletePksById(${p.id})">Hapus</button>
        </div>
      </div>
    `
    )
    .join('');
}

// --- FORM CURAH HUJAN ---
function resetRainForm() {
  document.getElementById('rainForm').reset();
  document.getElementById('rainId').value = '';
  document.getElementById('rainPeriode').value = getActivePeriod() || '2026-10';
  document.getElementById('saveRainBtn').textContent = 'Simpan Curah Hujan';
  document.getElementById('resetRainFormBtn').classList.add('hidden');
}

function renderRainList() {
  const container = document.getElementById('rainListContainer');
  const fPer = document.getElementById('rainFilterPeriode').value;
  const fKec = document.getElementById('rainFilterKecamatan').value;

  const filtered = state.rainList.filter((r) => {
    if (fPer && r.periode !== fPer) return false;
    if (fKec && r.nama_kecamatan !== fKec) return false;
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = '<div class="empty-note">Tidak ada data curah hujan yang cocok.</div>';
    return;
  }

  container.innerHTML = filtered
    .slice(0, 48)
    .map(
      (r) => `
      <div class="list-item">
        <div>
          <div class="list-item-title">${escapeHtml(r.nama_kecamatan)} &bull; ${escapeHtml(r.periode)}</div>
          <div class="list-item-meta"><strong>${fmtNum(r.ch_mm, 1)} mm</strong> — ${escapeHtml(r.status_iklim)}</div>
        </div>
        <div class="list-item-actions">
          <button class="btn btn-xs btn-primary" type="button" onclick="window.editRainById(${r.id})">Edit</button>
          <button class="btn btn-xs btn-danger" type="button" onclick="window.deleteRainById(${r.id})">Hapus</button>
        </div>
      </div>
    `
    )
    .join('');
}

async function handleRainSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('rainId').value.trim();
  const chVal = Number(document.getElementById('rainMm').value);
  const customStatus = document.getElementById('rainStatus').value.trim();

  const payload = {
    nama_kecamatan: document.getElementById('rainKecamatan').value,
    periode: document.getElementById('rainPeriode').value.trim(),
    ch_mm: chVal,
    status_iklim: customStatus || classifyRainfall(chVal).text,
  };

  try {
    if (id) {
      await apiFetch(`/api/curah-hujan/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast(`Curah hujan ${payload.nama_kecamatan} (${payload.periode}) diperbarui.`);
    } else {
      await apiFetch('/api/curah-hujan', { method: 'POST', body: JSON.stringify(payload) });
      showToast(`Curah hujan ${payload.nama_kecamatan} (${payload.periode}) disimpan.`);
    }
    resetRainForm();
    await refreshRainData();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ============================================================================
// 9. HANDLER AKSI POPUP & DAFTAR
// ============================================================================
window.zoomToPks = (id) => {
  const pks = state.pksList.find((p) => p.id === id);
  if (!pks) return;
  map.flyTo([pks.latitude, pks.longitude], 13, { duration: 0.7 });
};

window.editPksById = (id) => {
  const pks = state.pksList.find((p) => p.id === id);
  if (!pks) return;
  openRightPanel();
  cancelPickMode();
  state.isAddPksMode = false;
  resetPksForm();

  const sec = document.getElementById('pksFormSection');
  sec.classList.remove('hidden');
  document.getElementById('pksId').value = pks.id;
  document.getElementById('pksNama').value = pks.nama_pks;
  document.getElementById('pksKategori').value = pks.kategori;
  document.getElementById('pksKecamatan').value = pks.kecamatan;
  document.getElementById('pksKapasitas').value = pks.kapasitas_ton_jam;
  document.getElementById('pksStatus').value = pks.status_operasional;
  document.getElementById('pksLat').value = pks.latitude;
  document.getElementById('pksLon').value = pks.longitude;
  document.getElementById('pksKet').value = pks.keterangan || '';
  document.getElementById('pksFormTitle').textContent = `Edit PKS #${pks.id}`;
  document.getElementById('savePksBtn').textContent = 'Perbarui Lokasi PKS';

  sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  map.closePopup();
};

window.deletePksById = async (id) => {
  const pks = state.pksList.find((p) => p.id === id);
  if (!pks) return;
  if (!window.confirm(`Hapus lokasi "${pks.nama_pks}" dari peta?`)) return;
  try {
    await apiFetch(`/api/pks/${id}`, { method: 'DELETE' });
    map.closePopup();
    if (document.getElementById('pksId').value === String(id)) {
      closePksForm();
    }
    await refreshPksData();
    showToast(`"${pks.nama_pks}" berhasil dihapus.`);
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.bufferFromPksId = (id) => {
  openRightPanel();
  document.getElementById('bufferAccordion').open = true;
  document.getElementById('bufferSourceSelect').value = String(id);
  map.closePopup();
  runBufferAnalysis();
  document.getElementById('bufferAccordion').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

window.editRainById = (id) => {
  const rec = state.rainList.find((r) => r.id === id);
  if (!rec) return;
  document.getElementById('rainId').value = rec.id;
  document.getElementById('rainKecamatan').value = rec.nama_kecamatan;
  document.getElementById('rainPeriode').value = rec.periode;
  document.getElementById('rainMm').value = rec.ch_mm;
  document.getElementById('rainStatus').value = rec.status_iklim;
  document.getElementById('saveRainBtn').textContent = 'Perbarui Curah Hujan';
  document.getElementById('resetRainFormBtn').classList.remove('hidden');
};

window.deleteRainById = async (id) => {
  const rec = state.rainList.find((r) => r.id === id);
  if (!rec) return;
  if (!window.confirm(`Hapus data curah hujan ${rec.nama_kecamatan} (${rec.periode})?`)) return;
  try {
    await apiFetch(`/api/curah-hujan/${id}`, { method: 'DELETE' });
    if (document.getElementById('rainId').value === String(id)) {
      resetRainForm();
    }
    await refreshRainData();
    showToast(`Data curah hujan ${rec.nama_kecamatan} (${rec.periode}) dihapus.`);
  } catch (err) {
    showToast(err.message, 'error');
  }
};

// ============================================================================
// 10. FULLSCREEN BROWSER & EVENT LISTENERS
// ============================================================================
function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {
      showToast('Browser tidak mengizinkan mode layar penuh.', 'info');
    });
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

document.addEventListener('fullscreenchange', () => {
  const isFs = Boolean(document.fullscreenElement);
  document.getElementById('fullscreenIcon').textContent = isFs ? '×' : '[ ]';
  document.getElementById('fullscreenBtn').title = isFs
    ? 'Keluar Layar Penuh'
    : 'Layar Penuh Browser';
  setTimeout(() => map.invalidateSize(), 180);
});

function bindEvents() {
  document.getElementById('fullscreenBtn').addEventListener('click', toggleFullscreen);
  document.getElementById('togglePanelBtn').addEventListener('click', toggleRightPanel);
  document.getElementById('retryLoadBtn').addEventListener('click', () => loadAllData(false));

  // Pilihan 3 Mode Layer Utama
  document.querySelectorAll('input[name="layerMode"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      state.polygonMode = e.target.value;
      syncModeLayers();
    });
  });

  // Checkbox visibilitas layer
  document.getElementById('toggleKecLayer').addEventListener('change', (e) => {
    if (e.target.checked) kecLayerGroup.addTo(map);
    else map.removeLayer(kecLayerGroup);
    updateDynamicLegend();
  });

  document.getElementById('toggleRoadLayer').addEventListener('change', () => {
    syncModeLayers();
  });

  document.getElementById('togglePksLayer').addEventListener('change', (e) => {
    if (e.target.checked) pksLayerGroup.addTo(map);
    else map.removeLayer(pksLayerGroup);
    updateDynamicLegend();
  });

  document.getElementById('toggleLabelLayer').addEventListener('change', (e) => {
    if (e.target.checked) labelLayerGroup.addTo(map);
    else map.removeLayer(labelLayerGroup);
  });

  document.getElementById('toggleBufferLayer').addEventListener('change', (e) => {
    if (e.target.checked) bufferLayerGroup.addTo(map);
    else map.removeLayer(bufferLayerGroup);
    updateDynamicLegend();
  });

  // Kontrol manual bulan curah hujan (<, slider, >) — tanpa Play/Pause
  const sliderEl = document.getElementById('timeSlider');
  sliderEl.addEventListener('input', (e) => {
    setPeriodIndex(parseInt(e.target.value, 10) || 0);
  });
  sliderEl.addEventListener('change', (e) => {
    setPeriodIndex(parseInt(e.target.value, 10) || 0);
  });

  document.getElementById('prevMonthBtn').addEventListener('click', () => {
    setPeriodIndex(state.currentPeriodIdx - 1);
  });

  document.getElementById('nextMonthBtn').addEventListener('click', () => {
    setPeriodIndex(state.currentPeriodIdx + 1);
  });

  // Tambah & kelola PKS
  document.getElementById('addPksBtn').addEventListener('click', openAddPksForm);
  document.getElementById('closePksFormBtn').addEventListener('click', closePksForm);
  document.getElementById('resetPksFormBtn').addEventListener('click', closePksForm);
  document.getElementById('pickPksCoordBtn').addEventListener('click', () => startPickMode('pks'));
  document.getElementById('pksForm').addEventListener('submit', handlePksSubmit);

  // Evaluasi otomatis saat user mengubah koordinat PKS secara manual dalam mode + Tambah PKS
  const onManualCoordChange = () => {
    const latVal = document.getElementById('pksLat').value.trim();
    const lonVal = document.getElementById('pksLon').value.trim();
    const lat = latVal === '' ? NaN : Number(latVal);
    const lng = lonVal === '' ? NaN : Number(lonVal);
    if (!Number.isNaN(lat) && !Number.isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      const det = detectKecamatanAt(lat, lng);
      if (det) {
        document.getElementById('pksKecamatan').value = det.properties.nama_kecamatan;
      }
      if (state.isAddPksMode) {
        updatePksFormFeasibilityPreview(lat, lng);
      }
    } else if (state.isAddPksMode) {
      updatePksFormFeasibilityPreview(NaN, NaN);
    }
  };
  document.getElementById('pksLat').addEventListener('input', onManualCoordChange);
  document.getElementById('pksLat').addEventListener('change', onManualCoordChange);
  document.getElementById('pksLon').addEventListener('input', onManualCoordChange);
  document.getElementById('pksLon').addEventListener('change', onManualCoordChange);

  // Buffer controls
  document.getElementById('bufferRadiusSlider').addEventListener('input', (e) => {
    document.getElementById('bufferRadiusLabel').textContent = `${e.target.value} km`;
  });
  document.getElementById('runBufferBtn').addEventListener('click', runBufferAnalysis);
  document.getElementById('clearBufferBtn').addEventListener('click', clearBufferAnalysis);
  document.getElementById('pickBufferPointBtn').addEventListener('click', () => {
    startPickMode('buffer');
  });

  document.getElementById('cancelPickBtn').addEventListener('click', cancelPickMode);

  // Form curah hujan
  document.getElementById('rainMm').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    if (!Number.isNaN(val) && e.target.value !== '') {
      document.getElementById('rainStatus').value = classifyRainfall(val).text;
    }
  });
  document.getElementById('rainForm').addEventListener('submit', handleRainSubmit);
  document.getElementById('resetRainFormBtn').addEventListener('click', resetRainForm);
  document.getElementById('rainFilterPeriode').addEventListener('change', renderRainList);
  document.getElementById('rainFilterKecamatan').addEventListener('change', renderRainList);
}

// ============================================================================
// BOOTSTRAP
// ============================================================================
bindEvents();
loadRoadNetwork();
loadAllData(false);
