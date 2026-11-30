const TOKEN_STORAGE_KEY = 'lumenvault_admin_token';
const THEME_STORAGE_KEY = 'lumenvault_theme';

const state = {
  items: [],
  filter: 'all',
  sort: 'newest',
  viewMode: 'grid', // 'grid' | 'list' | 'cards3d'
  search: '',
  token: localStorage.getItem(TOKEN_STORAGE_KEY) || '',
  unlocked: false,
  config: {
    ffmpeg_available: false,
    chunk_size_bytes: 8 * 1024 * 1024,
    max_upload_bytes: 2048 * 1024 * 1024,
  },
  activeItem: null,
  activeQuality: 'original',
  deleteConfirmArmed: false,
  variantPollTimer: null,
};

const els = {
  sidebarNav: document.getElementById('sidebarNav'),
  mobileMenuBtn: document.getElementById('mobileMenuBtn'),
  sectionHeading: document.getElementById('sectionHeading'),
  gridContainer: document.getElementById('gridContainer'),
  listContainer: document.getElementById('listContainer'),
  listTableBody: document.getElementById('listTableBody'),
  emptyPanel: document.getElementById('emptyPanel'),
  emptyDesc: document.getElementById('emptyDesc'),
  emptyUploadBtn: document.getElementById('emptyUploadBtn'),
  statsText: document.getElementById('statsText'),
  storageBarFill: document.getElementById('storageBarFill'),
  searchInput: document.getElementById('searchInput'),
  sortSelect: document.getElementById('sortSelect'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeToggleLabel: document.getElementById('themeToggleLabel'),
  authBtn: document.getElementById('authBtn'),
  authBtnLabel: document.getElementById('authBtnLabel'),
  openUploadBtn: document.getElementById('openUploadBtn'),
  uploadBackdrop: document.getElementById('uploadBackdrop'),
  closeUploadBtn: document.getElementById('closeUploadBtn'),
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('fileInput'),
  pickFilesBtn: document.getElementById('pickFilesBtn'),
  customTitleInput: document.getElementById('customTitleInput'),
  uploadNote: document.getElementById('uploadNote'),
  uploadQueue: document.getElementById('uploadQueue'),
  theaterDialog: document.getElementById('theaterDialog'),
  theaterStage: document.getElementById('theaterStage'),
  qualityBar: document.getElementById('qualityBar'),
  qualityPills: document.getElementById('qualityPills'),
  qualityStatus: document.getElementById('qualityStatus'),
  theaterTitle: document.getElementById('theaterTitle'),
  theaterSpecs: document.getElementById('theaterSpecs'),
  closeTheaterBtn: document.getElementById('closeTheaterBtn'),
  copyUrlBtn: document.getElementById('copyUrlBtn'),
  downloadLink: document.getElementById('downloadLink'),
  adminMediaActions: document.getElementById('adminMediaActions'),
  renameInput: document.getElementById('renameInput'),
  saveRenameBtn: document.getElementById('saveRenameBtn'),
  deleteMediaBtn: document.getElementById('deleteMediaBtn'),
  pinDialog: document.getElementById('pinDialog'),
  pinForm: document.getElementById('pinForm'),
  pinInput: document.getElementById('pinInput'),
  pinError: document.getElementById('pinError'),
  closePinBtn: document.getElementById('closePinBtn'),
  cancelPinBtn: document.getElementById('cancelPinBtn'),
  toastBanner: document.getElementById('toastBanner'),
};

let toastTimer = null;
function showToast(message, isError = false) {
  els.toastBanner.textContent = message;
  els.toastBanner.classList.toggle('is-error', isError);
  els.toastBanner.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toastBanner.hidden = true;
  }, 3600);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function authHeaders(extra = {}) {
  return state.token ? { ...extra, Authorization: `Bearer ${state.token}` } : extra;
}

function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
  els.themeToggleLabel.textContent = dark ? 'Giao diện sáng' : 'Giao diện tối';
}

function createMediaIconSvg(isVideo) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('aria-hidden', 'true');
  if (isVideo) {
    svg.innerHTML = '<polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2"></rect>';
  } else {
    svg.innerHTML = '<rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline>';
  }
  return svg;
}

async function loadConfigAndAuth() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      state.config = await res.json();
      els.uploadNote.textContent = state.config.ffmpeg_available
        ? 'Upload chia chunk 8 MB, tự nén thêm các mức 360p / 480p / 720p để xem mượt.'
        : 'Upload chia chunk 8 MB (cài ffmpeg trên server để bật nén chọn chất lượng).';
    }
  } catch (_) {}

  if (state.token) {
    try {
      const verify = await fetch('/api/auth/verify', { headers: authHeaders() });
      state.unlocked = verify.ok;
      if (!verify.ok) {
        state.token = '';
        localStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    } catch (_) {
      state.unlocked = false;
    }
  }
  syncAuthUI();
}

function syncAuthUI() {
  els.authBtn.classList.toggle('btn-unlocked', state.unlocked);
  els.authBtnLabel.textContent = state.unlocked ? 'Đã mở khóa' : 'Mở khóa PIN';
  if (state.activeItem) {
    els.adminMediaActions.hidden = !state.unlocked;
  }
}

async function fetchMedia() {
  const params = new URLSearchParams();
  if (state.filter !== 'all') params.set('kind', state.filter);
  if (state.search.trim()) params.set('q', state.search.trim());
  if (state.sort) params.set('sort', state.sort);

  const res = await fetch(`/api/media?${params.toString()}`);
  if (!res.ok) {
    showToast('Không thể tải danh sách tệp từ server.', true);
    return;
  }
  const data = await res.json();
  state.items = data.items || [];

  els.statsText.textContent = `${data.total_items} tệp (${data.image_count} ảnh, ${data.video_count} video) / ${formatBytes(data.total_bytes)}`;
  const pctFill = Math.min(1, Math.max(data.total_bytes > 0 ? 0.05 : 0, data.total_bytes / (2 * 1024 * 1024 * 1024)));
  els.storageBarFill.style.transform = `scaleX(${pctFill})`;

  const headings = { all: 'Kho của tôi', image: 'Hình ảnh', video: 'Video' };
  els.sectionHeading.textContent = headings[state.filter] || 'Kho của tôi';

  const isEmpty = state.items.length === 0;
  els.emptyPanel.hidden = !isEmpty;
  if (isEmpty && (state.search.trim() || state.filter !== 'all')) {
    els.emptyDesc.textContent = 'Không có tệp nào khớp với bộ lọc hiện tại.';
  } else {
    els.emptyDesc.textContent = 'Bấm nút Tải lên ở góc trái và mở khóa mã PIN để thêm ảnh hoặc video.';
  }

  renderCurrentView();
}

function renderCurrentView() {
  const isList = state.viewMode === 'list';
  els.gridContainer.hidden = isList || state.items.length === 0;
  els.listContainer.hidden = !isList || state.items.length === 0;
  els.gridContainer.classList.toggle('is-spatial-3d', state.viewMode === 'cards3d');

  if (isList) {
    renderList();
  } else {
    renderGrid();
  }
}

function attachSubtle3DTilt(card) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  card.addEventListener('pointermove', (e) => {
    if (state.viewMode !== 'cards3d') return;
    const rect = card.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    card.style.setProperty('--rx', `${(-y * 8).toFixed(2)}deg`);
    card.style.setProperty('--ry', `${(x * 8).toFixed(2)}deg`);
  });
  card.addEventListener('pointerleave', () => {
    card.style.removeProperty('--rx');
    card.style.removeProperty('--ry');
  });
}

function renderGrid() {
  els.gridContainer.replaceChildren();
  for (const item of state.items) {
    const isVideo = item.media_type === 'video';
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'drive-card';
    card.addEventListener('click', () => openTheater(item));
    attachSubtle3DTilt(card);

    const head = document.createElement('div');
    head.className = 'card-head';
    const iconWrap = document.createElement('span');
    iconWrap.className = 'card-type-icon';
    iconWrap.appendChild(createMediaIconSvg(isVideo));
    const titleEl = document.createElement('span');
    titleEl.className = 'card-title';
    titleEl.textContent = item.title;
    head.append(iconWrap, titleEl);

    const thumbBox = document.createElement('div');
    thumbBox.className = 'card-thumb';
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = item.title;
    img.src = `/api/thumbs/${item.id}`;
    img.onerror = () => {
      img.remove();
      const ph = document.createElement('div');
      ph.className = 'card-placeholder';
      ph.textContent = isVideo ? 'VIDEO' : 'IMG';
      thumbBox.prepend(ph);
    };
    thumbBox.appendChild(img);

    const dur = formatDuration(item.duration_sec);
    if (dur || isVideo) {
      const badge = document.createElement('span');
      badge.className = 'card-badge';
      badge.textContent = dur || 'VIDEO';
      thumbBox.appendChild(badge);
    }

    const foot = document.createElement('div');
    foot.className = 'card-foot mono-num';
    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = formatBytes(item.size_bytes);
    const rightSpan = document.createElement('span');
    if (isVideo && item.variants && item.variants.length > 0) {
      rightSpan.className = 'quality-pill-mini';
      rightSpan.textContent = item.variants.map((v) => v.quality).join(' / ');
    } else if (isVideo && (item.transcode_status === 'processing' || item.transcode_status === 'pending')) {
      rightSpan.textContent = 'Đang nén...';
    } else if (item.width && item.height) {
      rightSpan.textContent = `${item.width}x${item.height}`;
    }
    foot.append(sizeSpan, rightSpan);

    card.append(head, thumbBox, foot);
    els.gridContainer.appendChild(card);
  }
}

function renderList() {
  els.listTableBody.replaceChildren();
  for (const item of state.items) {
    const isVideo = item.media_type === 'video';
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.addEventListener('click', () => openTheater(item));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openTheater(item);
      }
    });

    const tdName = document.createElement('td');
    tdName.style.fontWeight = '500';
    tdName.textContent = item.title;

    const tdType = document.createElement('td');
    tdType.textContent = isVideo ? 'Video' : 'Hình ảnh';

    const tdQuality = document.createElement('td');
    tdQuality.className = 'mono-num';
    if (isVideo) {
      if (item.variants && item.variants.length > 0) {
        tdQuality.textContent = `${item.variants.map((v) => v.quality).join(', ')}, Gốc`;
      } else if (item.transcode_status === 'processing' || item.transcode_status === 'pending') {
        tdQuality.textContent = 'Đang nén...';
      } else {
        tdQuality.textContent = 'Gốc';
      }
    } else {
      tdQuality.textContent = item.width && item.height ? `${item.width}x${item.height}` : 'Gốc';
    }

    const tdSize = document.createElement('td');
    tdSize.className = 'mono-num';
    tdSize.textContent = formatBytes(item.size_bytes);

    const tdDate = document.createElement('td');
    tdDate.className = 'mono-num';
    tdDate.textContent = new Date(item.created_at).toLocaleString('vi-VN');

    tr.append(tdName, tdType, tdQuality, tdSize, tdDate);
    els.listTableBody.appendChild(tr);
  }
}

function pickInitialVideoQuality(item) {
  const variants = item.variants || [];
  for (const preferred of ['720p', '480p', '360p', '1080p']) {
    if (variants.some((v) => v.quality === preferred)) return preferred;
  }
  return 'original';
}

function buildStreamUrl(id, quality) {
  if (!quality || quality === 'original') return `/api/files/${id}`;
  return `/api/files/${id}?quality=${encodeURIComponent(quality)}`;
}

function renderQualityControls(item) {
  const isVideo = item.media_type === 'video';
  els.qualityBar.hidden = !isVideo;
  if (!isVideo) return;

  els.qualityPills.replaceChildren();
  const variants = item.variants || [];

  const options = [
    ...variants.map((v) => ({
      quality: v.quality,
      label: `${v.quality} (${formatBytes(v.size_bytes)})`,
      size: v.size_bytes,
    })),
    {
      quality: 'original',
      label: `Gốc (${formatBytes(item.size_bytes)})`,
      size: item.size_bytes,
    },
  ];

  for (const opt of options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `q-btn${state.activeQuality === opt.quality ? ' is-active' : ''}`;
    btn.textContent = opt.label;
    btn.addEventListener('click', () => switchVideoQuality(opt.quality));
    els.qualityPills.appendChild(btn);
  }

  if (item.transcode_status === 'processing' || item.transcode_status === 'pending') {
    els.qualityStatus.textContent = 'Đang nén thêm chất lượng nhẹ hơn...';
  } else if (variants.length > 0) {
    els.qualityStatus.textContent = `Đang phát: ${state.activeQuality === 'original' ? 'Bản gốc' : state.activeQuality}`;
  } else {
    els.qualityStatus.textContent = 'Đang phát: Bản gốc';
  }
}

function switchVideoQuality(nextQuality) {
  if (!state.activeItem || state.activeQuality === nextQuality) return;
  const video = els.theaterStage.querySelector('video');
  if (!video) return;

  const savedTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const wasPaused = video.paused;
  state.activeQuality = nextQuality;

  const nextUrl = buildStreamUrl(state.activeItem.id, nextQuality);
  els.downloadLink.href = nextUrl;

  video.pause();
  video.src = nextUrl;
  video.load();
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (savedTime > 0 && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(savedTime, Math.max(0, video.duration - 0.3));
      }
      if (!wasPaused) {
        video.play().catch(() => {});
      }
    },
    { once: true }
  );

  renderQualityControls(state.activeItem);
}

function startVariantPolling(itemId) {
  clearInterval(state.variantPollTimer);
  state.variantPollTimer = setInterval(async () => {
    if (!els.theaterDialog.open || !state.activeItem || state.activeItem.id !== itemId) {
      clearInterval(state.variantPollTimer);
      return;
    }
    try {
      const res = await fetch(`/api/media/${itemId}`);
      if (!res.ok) return;
      const fresh = await res.json();
      const oldCount = (state.activeItem.variants || []).length;
      state.activeItem = fresh;
      renderQualityControls(fresh);

      if ((fresh.variants || []).length > oldCount) {
        fetchMedia();
      }
      if (fresh.transcode_status !== 'pending' && fresh.transcode_status !== 'processing') {
        clearInterval(state.variantPollTimer);
      }
    } catch (_) {}
  }, 2500);
}

function openTheater(item) {
  state.activeItem = item;
  state.deleteConfirmArmed = false;
  els.deleteMediaBtn.textContent = 'Xóa tệp khỏi kho';
  els.theaterTitle.textContent = item.title;
  els.renameInput.value = item.title;
  els.adminMediaActions.hidden = !state.unlocked;

  state.activeQuality = item.media_type === 'video' ? pickInitialVideoQuality(item) : 'original';
  const fileUrl = buildStreamUrl(item.id, state.activeQuality);
  els.downloadLink.href = fileUrl;
  els.downloadLink.download = item.original_name || item.title;

  els.theaterStage.replaceChildren();
  if (item.media_type === 'video') {
    const video = document.createElement('video');
    video.src = fileUrl;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = 'auto';
    els.theaterStage.appendChild(video);
    renderQualityControls(item);

    if (item.transcode_status === 'pending' || item.transcode_status === 'processing') {
      startVariantPolling(item.id);
    }
  } else {
    els.qualityBar.hidden = true;
    const img = document.createElement('img');
    img.src = fileUrl;
    img.alt = item.title;
    els.theaterStage.appendChild(img);
  }

  const specs = [
    ['Tên gốc', item.original_name],
    ['Loại', item.media_type === 'video' ? 'Video' : 'Hình ảnh'],
    ['Dung lượng gốc', formatBytes(item.size_bytes)],
    ['Độ phân giải', item.width && item.height ? `${item.width} x ${item.height}` : 'Chưa rõ'],
    ['Thời lượng', formatDuration(item.duration_sec) || 'Không áp dụng'],
    ['Tải lên', new Date(item.created_at).toLocaleString('vi-VN')],
  ];
  els.theaterSpecs.replaceChildren();
  for (const [label, value] of specs) {
    const li = document.createElement('li');
    const k = document.createElement('span');
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'mono-num';
    v.textContent = value;
    li.append(k, v);
    els.theaterSpecs.appendChild(li);
  }

  els.theaterDialog.showModal();
}

function closeTheater() {
  clearInterval(state.variantPollTimer);
  const video = els.theaterStage.querySelector('video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  els.theaterDialog.close();
  state.activeItem = null;
}

function openPinDialog(afterAction = null) {
  els.pinError.hidden = true;
  els.pinInput.value = '';
  els.pinDialog.dataset.after = afterAction || '';
  els.pinDialog.showModal();
  els.pinInput.focus();
}

function openUploadDrawer() {
  if (!state.unlocked) {
    openPinDialog('upload');
    return;
  }
  els.uploadBackdrop.hidden = false;
}

function closeUploadDrawer() {
  els.uploadBackdrop.hidden = true;
}

async function extractMediaMetadataAndThumb(file) {
  const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv|ogv)$/i.test(file.name);
  if (isVideo) {
    return new Promise((resolve) => {
      const video = document.createElement('video');
      const objUrl = URL.createObjectURL(file);
      let settled = false;
      const done = (meta) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(objUrl);
        resolve(meta);
      };

      const timeout = setTimeout(() => done({ width: null, height: null, duration_sec: null, thumbBlob: null }), 4500);
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      video.onloadedmetadata = () => {
        const targetTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(1.2, video.duration * 0.25) : 0;
        video.currentTime = targetTime;
      };
      video.onseeked = () => {
        clearTimeout(timeout);
        const w = video.videoWidth || null;
        const h = video.videoHeight || null;
        const dur = Number.isFinite(video.duration) ? video.duration : null;
        if (w && h) {
          const canvas = document.createElement('canvas');
          const scale = Math.min(1, 720 / Math.max(w, h));
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(
            (blob) => done({ width: w, height: h, duration_sec: dur, thumbBlob: blob }),
            'image/jpeg',
            0.84
          );
          return;
        }
        done({ width: w, height: h, duration_sec: dur, thumbBlob: null });
      };
      video.onerror = () => {
        clearTimeout(timeout);
        done({ width: null, height: null, duration_sec: null, thumbBlob: null });
      };
      video.src = objUrl;
    });
  }

  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      const w = img.naturalWidth || null;
      const h = img.naturalHeight || null;
      URL.revokeObjectURL(objUrl);
      if (!w || !h) {
        resolve({ width: w, height: h, duration_sec: null, thumbBlob: null });
        return;
      }
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 720 / Math.max(w, h));
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => resolve({ width: w, height: h, duration_sec: null, thumbBlob: blob }),
        'image/jpeg',
        0.86
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve({ width: null, height: null, duration_sec: null, thumbBlob: null });
    };
    img.src = objUrl;
  });
}

function createQueueItemUI(file) {
  const wrap = document.createElement('div');
  wrap.className = 'queue-item';
  const row = document.createElement('div');
  row.className = 'queue-row';
  const name = document.createElement('span');
  name.className = 'queue-name';
  name.textContent = file.name;
  const pct = document.createElement('span');
  pct.className = 'mono-num';
  pct.textContent = '0%';
  row.append(name, pct);

  const track = document.createElement('div');
  track.className = 'progress-track';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  fill.style.transform = 'scaleX(0)';
  track.appendChild(fill);

  const note = document.createElement('div');
  note.className = 'field-label mono-num';
  note.style.margin = '0';
  note.textContent = `Đang chuẩn bị (${formatBytes(file.size)})...`;

  wrap.append(row, track, note);
  els.uploadQueue.prepend(wrap);

  return {
    setProgress(ratio, label) {
      const clamped = Math.max(0, Math.min(1, ratio));
      fill.style.transform = `scaleX(${clamped})`;
      pct.textContent = `${Math.round(clamped * 100)}%`;
      if (label) note.textContent = label;
    },
    setError(msg) {
      fill.style.backgroundColor = 'var(--color-danger)';
      note.style.color = 'var(--color-danger)';
      note.textContent = msg;
    },
    setDone(isVideo) {
      fill.style.transform = 'scaleX(1)';
      fill.style.backgroundColor = 'var(--color-success)';
      pct.textContent = '100%';
      note.textContent = isVideo
        ? 'Đã lưu! Đang nén thêm 360p / 480p / 720p ở nền...'
        : 'Tải lên hoàn tất!';
    },
  };
}

async function uploadSingleFile(file, customTitle) {
  const ui = createQueueItemUI(file);
  try {
    const meta = await extractMediaMetadataAndThumb(file);
    const chunkSize = state.config.chunk_size_bytes || 8 * 1024 * 1024;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

    const initRes = await fetch('/api/upload/init', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        filename: file.name,
        mime_type: file.type || null,
        total_size: file.size,
        total_chunks: totalChunks,
        title: customTitle || null,
        width: meta.width,
        height: meta.height,
        duration_sec: meta.duration_sec,
      }),
    });

    if (initRes.status === 401) {
      state.unlocked = false;
      syncAuthUI();
      throw new Error('Phiên PIN hết hạn. Vui lòng mở khóa lại.');
    }
    if (!initRes.ok) {
      const err = await initRes.json().catch(() => ({}));
      throw new Error(err.error || 'Không thể khởi tạo phiên tải lên.');
    }

    const { upload_id } = await initRes.json();

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const slice = file.slice(start, end);

      const chunkRes = await fetch(`/api/upload/${upload_id}/chunk/${idx}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/octet-stream' }),
        body: slice,
      });

      if (!chunkRes.ok) {
        const err = await chunkRes.json().catch(() => ({}));
        throw new Error(err.error || `Lỗi tải lên phần ${idx + 1}/${totalChunks}`);
      }
      ui.setProgress(
        (idx + 1) / (totalChunks + 0.15),
        `Đang tải ${formatBytes(end)} / ${formatBytes(file.size)} (chunk ${idx + 1}/${totalChunks})`
      );
    }

    if (meta.thumbBlob) {
      await fetch(`/api/upload/${upload_id}/thumb`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'image/jpeg' }),
        body: meta.thumbBlob,
      }).catch(() => {});
    }

    ui.setProgress(0.96, 'Đang hoàn tất trên server...');
    const doneRes = await fetch(`/api/upload/${upload_id}/complete`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!doneRes.ok) {
      const err = await doneRes.json().catch(() => ({}));
      throw new Error(err.error || 'Lỗi lưu tệp.');
    }

    const created = await doneRes.json();
    ui.setDone(created.media_type === 'video');
    await fetchMedia();
  } catch (err) {
    ui.setError(err.message || 'Tải lên thất bại.');
    showToast(err.message || 'Tải lên thất bại.', true);
  }
}

async function handleFilesSelected(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const customTitle = files.length === 1 ? els.customTitleInput.value.trim() : '';
  for (const file of files) {
    await uploadSingleFile(file, customTitle);
  }
  els.customTitleInput.value = '';
}

function bindEvents() {
  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      els.sidebarNav.classList.remove('is-open');
      fetchMedia();
    });
  });

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.view;
      document.querySelectorAll('[data-view]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      renderCurrentView();
    });
  });

  els.sortSelect.addEventListener('change', () => {
    state.sort = els.sortSelect.value;
    fetchMedia();
  });

  let searchTimer = null;
  els.searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = els.searchInput.value;
      fetchMedia();
    }, 180);
  });

  els.themeToggleBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  els.mobileMenuBtn.addEventListener('click', () => {
    els.sidebarNav.classList.toggle('is-open');
  });

  els.authBtn.addEventListener('click', () => {
    if (state.unlocked) {
      state.token = '';
      state.unlocked = false;
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      syncAuthUI();
      showToast('Đã khóa lại quyền quản trị.');
    } else {
      openPinDialog(null);
    }
  });

  els.openUploadBtn.addEventListener('click', openUploadDrawer);
  els.emptyUploadBtn.addEventListener('click', openUploadDrawer);
  els.closeUploadBtn.addEventListener('click', closeUploadDrawer);
  els.uploadBackdrop.addEventListener('click', (e) => {
    if (e.target === els.uploadBackdrop) closeUploadDrawer();
  });

  els.pickFilesBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    handleFilesSelected(e.target.files);
    els.fileInput.value = '';
  });

  els.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropzone.classList.add('is-dragover');
  });
  els.dropzone.addEventListener('dragleave', () => {
    els.dropzone.classList.remove('is-dragover');
  });
  els.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('is-dragover');
    handleFilesSelected(e.dataTransfer.files);
  });

  els.pinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.pinError.hidden = true;
    const pin = els.pinInput.value.trim();
    const res = await fetch('/api/auth/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      els.pinError.textContent = err.error || 'Mã PIN không đúng.';
      els.pinError.hidden = false;
      return;
    }
    const data = await res.json();
    state.token = data.token;
    state.unlocked = true;
    localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
    syncAuthUI();
    const nextAction = els.pinDialog.dataset.after;
    els.pinDialog.close();
    showToast('Đã mở khóa quyền quản trị.');
    if (nextAction === 'upload') {
      els.uploadBackdrop.hidden = false;
    }
  });

  els.closePinBtn.addEventListener('click', () => els.pinDialog.close());
  els.cancelPinBtn.addEventListener('click', () => els.pinDialog.close());
  els.closeTheaterBtn.addEventListener('click', closeTheater);
  els.theaterDialog.addEventListener('click', (e) => {
    if (e.target === els.theaterDialog) closeTheater();
  });

  els.copyUrlBtn.addEventListener('click', async () => {
    if (!state.activeItem) return;
    const fullUrl = `${window.location.origin}${buildStreamUrl(state.activeItem.id, state.activeQuality)}`;
    await navigator.clipboard.writeText(fullUrl).catch(() => {});
    showToast('Đã sao chép link phát trực tiếp.');
  });

  els.saveRenameBtn.addEventListener('click', async () => {
    if (!state.activeItem) return;
    const title = els.renameInput.value.trim();
    if (!title) return;
    const res = await fetch(`/api/media/${state.activeItem.id}`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.error || 'Không thể đổi tên.', true);
      return;
    }
    const updated = await res.json();
    state.activeItem = updated;
    els.theaterTitle.textContent = updated.title;
    showToast('Đã cập nhật tên.');
    fetchMedia();
  });

  els.deleteMediaBtn.addEventListener('click', async () => {
    if (!state.activeItem) return;
    if (!state.deleteConfirmArmed) {
      state.deleteConfirmArmed = true;
      els.deleteMediaBtn.textContent = 'Bấm lần nữa để xác nhận xóa';
      return;
    }
    const id = state.activeItem.id;
    const res = await fetch(`/api/media/${id}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.error || 'Xóa thất bại.', true);
      return;
    }
    closeTheater();
    showToast('Đã xóa tệp khỏi kho.');
    fetchMedia();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.uploadBackdrop.hidden) {
      closeUploadDrawer();
    }
  });
}

(async function bootstrap() {
  applyTheme(localStorage.getItem(THEME_STORAGE_KEY) || 'light');
  bindEvents();
  await loadConfigAndAuth();
  await fetchMedia();
})();
