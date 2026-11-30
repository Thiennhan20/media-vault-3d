import { VaultStage3D } from '/static/js/vault-stage.js';

const TOKEN_STORAGE_KEY = 'lumenvault_admin_token';

const state = {
  items: [],
  filter: 'all',
  layout: 'ring',
  search: '',
  token: localStorage.getItem(TOKEN_STORAGE_KEY) || '',
  unlocked: false,
  config: {
    chunk_size_bytes: 8 * 1024 * 1024,
    max_upload_bytes: 2048 * 1024 * 1024,
  },
  activeItem: null,
  deleteConfirmArmed: false,
  stage3d: null,
};

const els = {
  canvas: document.getElementById('vaultCanvas'),
  gridOverlay: document.getElementById('gridOverlay'),
  mediaGrid: document.getElementById('mediaGrid'),
  emptyState: document.getElementById('emptyState'),
  emptyDesc: document.getElementById('emptyDesc'),
  emptyActionBtn: document.getElementById('emptyActionBtn'),
  hoverHud: document.getElementById('hoverHud'),
  hoverTitle: document.getElementById('hoverTitle'),
  hoverMeta: document.getElementById('hoverMeta'),
  statsText: document.getElementById('statsText'),
  searchInput: document.getElementById('searchInput'),
  authBtn: document.getElementById('authBtn'),
  authBtnLabel: document.getElementById('authBtnLabel'),
  openUploadBtn: document.getElementById('openUploadBtn'),
  uploadBackdrop: document.getElementById('uploadBackdrop'),
  closeUploadBtn: document.getElementById('closeUploadBtn'),
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('fileInput'),
  pickFilesBtn: document.getElementById('pickFilesBtn'),
  customTitleInput: document.getElementById('customTitleInput'),
  uploadQueue: document.getElementById('uploadQueue'),
  theaterDialog: document.getElementById('theaterDialog'),
  theaterStage: document.getElementById('theaterStage'),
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
  prevBtn: document.getElementById('prevBtn'),
  nextBtn: document.getElementById('nextBtn'),
  resetCamBtn: document.getElementById('resetCamBtn'),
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
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function authHeaders(extra = {}) {
  return state.token ? { ...extra, Authorization: `Bearer ${state.token}` } : extra;
}

async function initStage() {
  try {
    state.stage3d = new VaultStage3D(els.canvas, {
      onSelect: (item) => openTheater(item),
      onHover: (item) => {
        if (!item || state.layout === 'grid') {
          els.hoverHud.hidden = true;
          return;
        }
        els.hoverTitle.textContent = item.title;
        els.hoverMeta.textContent = `${item.media_type === 'video' ? 'VIDEO' : 'ẢNH'} (${formatBytes(item.size_bytes)})`;
        els.hoverHud.hidden = false;
      },
    });
  } catch (err) {
    console.warn('WebGL 3D không khả dụng, chuyển sang chế độ lưới:', err);
    setLayout('grid');
  }
}

async function loadConfigAndAuth() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      state.config = await res.json();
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

  const res = await fetch(`/api/media?${params.toString()}`);
  if (!res.ok) {
    showToast('Không thể tải danh sách tệp từ server.', true);
    return;
  }
  const data = await res.json();
  state.items = data.items || [];

  els.statsText.textContent = `${data.total_items} tệp (${data.image_count} ảnh, ${data.video_count} video) / ${formatBytes(data.total_bytes)}`;

  const isEmpty = state.items.length === 0;
  els.emptyState.hidden = !isEmpty;
  if (isEmpty && (state.search.trim() || state.filter !== 'all')) {
    els.emptyDesc.textContent = 'Không có tệp nào khớp với bộ lọc hiện tại.';
  } else {
    els.emptyDesc.textContent =
      'Mở khóa bằng mã PIN quản trị rồi kéo thả ảnh hoặc video vào để dựng không gian trưng bày 3D.';
  }

  if (state.stage3d) {
    state.stage3d.setItems(state.items);
  }
  renderGrid();
}

function renderGrid() {
  els.mediaGrid.replaceChildren();
  for (const item of state.items) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'grid-card';
    card.addEventListener('click', () => openTheater(item));

    const thumbBox = document.createElement('div');
    thumbBox.className = 'grid-thumb-box';

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = item.title;
    img.src = `/api/thumbs/${item.id}`;
    img.onerror = () => {
      img.remove();
      const ph = document.createElement('div');
      ph.className = 'grid-video-placeholder';
      ph.textContent = item.media_type === 'video' ? 'VIDEO' : 'IMG';
      thumbBox.prepend(ph);
    };
    thumbBox.appendChild(img);

    const badge = document.createElement('span');
    badge.className = 'media-kind-pill';
    badge.textContent = item.media_type === 'video' ? 'VIDEO' : 'ẢNH';
    thumbBox.appendChild(badge);

    const meta = document.createElement('div');
    meta.className = 'grid-card-meta';

    const titleEl = document.createElement('div');
    titleEl.className = 'grid-card-title';
    titleEl.textContent = item.title;

    const sub = document.createElement('div');
    sub.className = 'grid-card-sub mono-num';
    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = formatBytes(item.size_bytes);
    const dimSpan = document.createElement('span');
    const dur = formatDuration(item.duration_sec);
    dimSpan.textContent = dur || (item.width && item.height ? `${item.width}x${item.height}` : '');
    sub.append(sizeSpan, dimSpan);

    meta.append(titleEl, sub);
    card.append(thumbBox, meta);
    els.mediaGrid.appendChild(card);
  }
}

function setLayout(mode) {
  state.layout = mode;
  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.layout === mode);
  });

  const isGrid = mode === 'grid';
  els.gridOverlay.hidden = !isGrid;
  if (isGrid) {
    els.hoverHud.hidden = true;
  } else if (state.stage3d) {
    state.stage3d.setLayout(mode);
  }
}

function openPinDialog(afterUnlockCallback = null) {
  els.pinError.hidden = true;
  els.pinInput.value = '';
  els.pinDialog.dataset.after = afterUnlockCallback ? 'upload' : '';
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

function openTheater(item) {
  state.activeItem = item;
  state.deleteConfirmArmed = false;
  els.deleteMediaBtn.textContent = 'Xóa tệp khỏi kho';
  els.theaterTitle.textContent = item.title;
  els.renameInput.value = item.title;

  const fileUrl = `/api/files/${item.id}`;
  els.downloadLink.href = fileUrl;
  els.downloadLink.download = item.original_name || item.title;
  els.adminMediaActions.hidden = !state.unlocked;

  els.theaterStage.replaceChildren();
  if (item.media_type === 'video') {
    const video = document.createElement('video');
    video.src = fileUrl;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = 'metadata';
    els.theaterStage.appendChild(video);
  } else {
    const img = document.createElement('img');
    img.src = fileUrl;
    img.alt = item.title;
    els.theaterStage.appendChild(img);
  }

  const specs = [
    ['Tên gốc', item.original_name],
    ['Loại', item.media_type === 'video' ? 'Video' : 'Hình ảnh'],
    ['Dung lượng', formatBytes(item.size_bytes)],
    ['Độ phân giải', item.width && item.height ? `${item.width} × ${item.height}` : 'Không rõ'],
    ['Thời lượng', formatDuration(item.duration_sec) || '—'],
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
  const video = els.theaterStage.querySelector('video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  els.theaterDialog.close();
  state.activeItem = null;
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
        let thumbBlob = null;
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
        done({ width: w, height: h, duration_sec: dur, thumbBlob });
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
    setDone() {
      fill.style.transform = 'scaleX(1)';
      fill.style.backgroundColor = 'var(--color-success)';
      pct.textContent = '100%';
      note.textContent = 'Hoàn tất!';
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

    ui.setProgress(0.96, 'Đang ghép tệp trên server...');
    const doneRes = await fetch(`/api/upload/${upload_id}/complete`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!doneRes.ok) {
      const err = await doneRes.json().catch(() => ({}));
      throw new Error(err.error || 'Lỗi ghép tệp hoàn chỉnh.');
    }

    ui.setDone();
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
      fetchMedia();
    });
  });

  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => setLayout(btn.dataset.layout));
  });

  let searchTimer = null;
  els.searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = els.searchInput.value;
      fetchMedia();
    }, 180);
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
  els.emptyActionBtn.addEventListener('click', openUploadDrawer);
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
    const fullUrl = `${window.location.origin}/api/files/${state.activeItem.id}`;
    await navigator.clipboard.writeText(fullUrl).catch(() => {});
    showToast('Đã sao chép đường dẫn tệp.');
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

  els.prevBtn.addEventListener('click', () => {
    if (state.stage3d) {
      const focused = state.stage3d.focusStep(-1);
      if (focused) showToast(`Đang xem: ${focused.title}`);
    }
  });
  els.nextBtn.addEventListener('click', () => {
    if (state.stage3d) {
      const focused = state.stage3d.focusStep(1);
      if (focused) showToast(`Đang xem: ${focused.title}`);
    }
  });
  els.resetCamBtn.addEventListener('click', () => {
    if (state.stage3d) state.stage3d.resetCamera();
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea')) return;
    if (e.key === 'Escape' && !els.uploadBackdrop.hidden) {
      closeUploadDrawer();
    } else if (e.key === 'ArrowLeft' && !els.theaterDialog.open && state.layout !== 'grid') {
      els.prevBtn.click();
    } else if (e.key === 'ArrowRight' && !els.theaterDialog.open && state.layout !== 'grid') {
      els.nextBtn.click();
    }
  });
}

(async function bootstrap() {
  bindEvents();
  await initStage();
  await loadConfigAndAuth();
  await fetchMedia();
})();
