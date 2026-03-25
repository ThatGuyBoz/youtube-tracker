'use strict';

// ─── STATE ─────────────────────────────────────────────────────────────────

let channelId = null;
let allVideos = [];
let filteredVids = [];
let subChart = null;
let activeRange = 7;

// ─── INIT ──────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  await loadInitialData();
});

async function loadInitialData() {
  const status = await apiFetch('/api/status');
  if (!status?.channels?.length) {
    setChannelName('No channel synced yet — click Sync Now');
    return;
  }
  channelId = status.channels[0].id;
  document.getElementById('digest-btn').disabled = false;
  await Promise.all([
    loadChannelData(),
    loadVideos(),
    loadVelocity(),
    loadDigests(),
  ]);
}

// ─── DATA LOADERS ──────────────────────────────────────────────────────────

async function loadChannelData() {
  if (!channelId) return;
  const data = await apiFetch(`/api/channel/${channelId}`);
  if (!data) return;
  setChannelName(data.channel.name);
  updateStatCards(data.stats);
  renderSubscriberChart(data.snapshots, activeRange);
}

async function loadVideos() {
  if (!channelId) return;
  const data = await apiFetch(`/api/channel/${channelId}/videos`);
  if (!data) return;
  allVideos = data.videos || [];
  filteredVids = [...allVideos];
  renderVideoTable(filteredVids);
}

async function loadVelocity() {
  if (!channelId) return;
  const data = await apiFetch(`/api/channel/${channelId}/velocity?days=7`);
  if (!data) return;
  renderVelocityList(data.velocity || []);
  updateTopVideoStat(data.velocity || []);
}

async function loadDigests() {
  if (!channelId) return;
  const data = await apiFetch(`/api/channel/${channelId}/digests`);
  if (!data) return;
  renderDigests(data.digests || []);
}

// ─── SYNC ──────────────────────────────────────────────────────────────────

async function triggerSync() {
  const btn = document.getElementById('sync-btn');
  btn.disabled = true;
  btn.textContent = 'Syncing...';
  setStatus('Connecting to YouTube...');
  showToast('Sync started — this may take a minute');

  const result = await apiFetch('/api/sync', { method: 'POST' });

  btn.disabled = false;
  btn.textContent = 'Sync Now';

  if (result?.success) {
    setStatus(`Last synced ${formatTime(new Date())}`);
    showToast(`✓ Synced ${result.videoCount} videos`);
    channelId = result.channel.id;
    await Promise.all([
      loadChannelData(),
      loadVideos(),
      loadVelocity(),
      loadDigests(),
    ]);
  } else {
    setStatus('Sync failed');
    showToast('Sync failed — check the terminal for details');
  }
}

// ─── RENDER: STAT CARDS ────────────────────────────────────────────────────

function updateStatCards(stats) {
  setText('stat-subscribers', formatNumber(stats.subscribers));
  setText('stat-views', formatNumber(stats.total_views));
  setText('stat-videos', formatNumber(stats.video_count));

  const subDelta = stats.subscribers_7d;
  if (subDelta != null) {
    const el = document.getElementById('stat-subscribers-delta');
    el.textContent =
      (subDelta >= 0 ? '+' : '') + formatNumber(subDelta) + ' this week';
    el.className = 'stat-delta ' + (subDelta >= 0 ? 'positive' : 'negative');
  }

  const viewDelta = stats.views_7d;
  if (viewDelta != null) {
    const el = document.getElementById('stat-views-delta');
    el.textContent =
      (viewDelta >= 0 ? '+' : '') + formatNumber(viewDelta) + ' this week';
    el.className = 'stat-delta ' + (viewDelta >= 0 ? 'positive' : 'negative');
  }
}

function updateTopVideoStat(velocity) {
  if (!velocity.length) return;
  const top = velocity[0];
  setText('stat-top-views', '+' + formatNumber(top.views_gained || 0));
  const titleEl = document.getElementById('stat-top-title');
  titleEl.textContent = top.title;
  titleEl.className = 'stat-delta';
}

// ─── RENDER: SUBSCRIBER CHART ──────────────────────────────────────────────

function renderSubscriberChart(snapshots, days = 30) {
  const ctx = document.getElementById('subscribers-chart');
  if (!ctx || !snapshots?.length) return;

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const filtered = snapshots.filter((s) => new Date(s.snapshot_date) >= cutoff);
  const labels = filtered.map((s) => formatShortDate(s.snapshot_date));
  const values = filtered.map((s) => s.subscribers);

  if (subChart) {
    subChart.data.labels = labels;
    subChart.data.datasets[0].data = values;
    subChart.update();
    return;
  }

  subChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Subscribers',
          data: values,
          borderColor: '#ff4444',
          backgroundColor: 'rgba(255,68,68,0.08)',
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.4,
          fill: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1e1e1e',
          borderColor: '#2a2a2a',
          borderWidth: 1,
          titleColor: '#e8e8e8',
          bodyColor: '#999',
          padding: 10,
          callbacks: {
            label: (ctx) => ' ' + formatNumber(ctx.raw) + ' subscribers',
          },
        },
      },
      scales: {
        x: {
          grid: { color: '#1e1e1e' },
          border: { display: false },
          ticks: { color: '#555', font: { size: 11 }, maxTicksLimit: 7 },
        },
        y: {
          grid: { color: '#1e1e1e' },
          border: { display: false },
          ticks: {
            color: '#555',
            font: { size: 11 },
            callback: (v) => formatNumber(v),
          },
        },
      },
    },
  });
}

// ─── RENDER: VELOCITY LIST ─────────────────────────────────────────────────

function renderVelocityList(velocity) {
  const container = document.getElementById('velocity-list');
  if (!velocity.length) {
    container.innerHTML =
      '<div class="empty-state">No velocity data yet — sync first</div>';
    return;
  }
  container.innerHTML = velocity
    .slice(0, 8)
    .map((v, i) => {
      const video = allVideos.find((vid) => vid.id === v.id);
      const thumb = video?.thumbnail_url || '';
      return `
      <div class="velocity-item">
        <span class="velocity-rank">${i + 1}</span>
        ${
          thumb
            ? `<img class="velocity-thumb" src="${escHtml(thumb)}" alt="" loading="lazy">`
            : '<div class="velocity-thumb"></div>'
        }
        <div class="velocity-info">
          <div class="velocity-title">${escHtml(v.title)}</div>
          <div class="velocity-views">+${formatNumber(v.views_gained || 0)} views</div>
        </div>
      </div>
    `;
    })
    .join('');
}

// ─── RENDER: VIDEO TABLE ───────────────────────────────────────────────────

function renderVideoTable(videos) {
  const tbody = document.getElementById('video-tbody');
  if (!videos.length) {
    tbody.innerHTML =
      '<tr><td colspan="8" class="empty-state">No videos found</td></tr>';
    return;
  }
  tbody.innerHTML = videos
    .map((v) => {
      const ctrClass =
        v.ctr > 0.07
          ? 'ctr-good'
          : v.ctr > 0.04
            ? 'ctr-ok'
            : v.ctr > 0
              ? 'ctr-low'
              : '';
      const duration = v.avg_view_duration
        ? formatDuration(v.avg_view_duration)
        : '—';
      const watchTime = v.watch_time_mins
        ? formatWatchTime(v.watch_time_mins)
        : '—';
      return `
      <tr>
        <td>
          <div class="video-cell">
            ${
              v.thumbnail_url
                ? `<img class="video-thumb" src="${escHtml(v.thumbnail_url)}" alt="" loading="lazy">`
                : '<div class="video-thumb"></div>'
            }
            <span class="video-title">${escHtml(v.title || '—')}</span>
          </div>
        </td>
        <td class="muted-cell">${formatDate(v.published_at)}</td>
        <td class="num-cell">${v.views ? formatNumber(v.views) : '—'}</td>
        <td class="num-cell">${v.likes ? formatNumber(v.likes) : '—'}</td>
        <td class="num-cell">${v.comments ? formatNumber(v.comments) : '—'}</td>
        <td class="ctr-cell ${ctrClass}">${v.ctr ? (v.ctr * 100).toFixed(1) + '%' : '—'}</td>
        <td class="muted-cell">${duration}</td>
        <td class="muted-cell">${watchTime}</td>
      </tr>
    `;
    })
    .join('');
}

// ─── RENDER: DIGESTS ───────────────────────────────────────────────────────

function renderDigests(digests) {
  const container = document.getElementById('digest-list');
  if (!digests.length) {
    container.innerHTML = `
      <div class="empty-state">
        No digests yet. Click Generate Digest to get your first strategy report.
      </div>
    `;
    return;
  }
  container.innerHTML = digests
    .map(
      (d) => `
    <div class="digest-item">
      <div class="digest-date">Week of ${formatDate(d.week_start)}</div>
      <div class="digest-content">${escHtml(d.content)}</div>
    </div>
  `
    )
    .join('');
}

// ─── EVENT LISTENERS ───────────────────────────────────────────────────────

function setupEventListeners() {
  // Nav toggle
  document.getElementById('nav-toggle').addEventListener('click', () => {
    const nav = document.getElementById('nav');
    const main = document.querySelector('.main');
    nav.classList.toggle('collapsed');
    main.classList.toggle('collapsed');
  });

  // Nav buttons
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = btn.dataset.page;

      // Switch active button
      document
        .querySelectorAll('.nav-btn')
        .forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');

      // Switch pages
      document
        .querySelectorAll('.page')
        .forEach((p) => p.classList.remove('active'));
      document.getElementById(`page-${page}`).classList.add('active');
    });
  });

  // Sync button
  document.getElementById('sync-btn').addEventListener('click', triggerSync);

  // Range buttons
  document.querySelectorAll('.range-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      document
        .querySelectorAll('.range-btn')
        .forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeRange = parseInt(btn.dataset.days);
      const data = await apiFetch(`/api/channel/${channelId}`);
      if (data) renderSubscriberChart(data.snapshots, activeRange);
    });
  });

  // Video search
  document.getElementById('video-search').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    filteredVids = allVideos.filter((v) => v.title?.toLowerCase().includes(q));
    renderVideoTable(filteredVids);
  });

  // Video sort
  document.getElementById('sort-select').addEventListener('change', (e) => {
    const key = e.target.value;
    filteredVids = [...filteredVids].sort((a, b) => {
      if (key === 'published_at')
        return new Date(b.published_at) - new Date(a.published_at);
      return (b[key] || 0) - (a[key] || 0);
    });
    renderVideoTable(filteredVids);
  });

  // Digest button
  document.getElementById('digest-btn').addEventListener('click', async () => {
    const btn = document.getElementById('digest-btn');
    btn.disabled = true;
    btn.textContent = 'Generating...';
    showToast('Asking Groq for strategy advice...');

    const result = await apiFetch(`/api/channel/${channelId}/digest`, {
      method: 'POST',
    });

    btn.disabled = false;
    btn.textContent = 'Generate Digest';

    if (result?.success) {
      showToast('✓ Digest generated');
      await loadDigests();
    } else {
      showToast('Failed — check terminal for details');
    }
  });
}

// ─── API HELPER ────────────────────────────────────────────────────────────

async function apiFetch(path, options = {}) {
  try {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  } catch (err) {
    console.error('API error:', path, err.message);
    return null;
  }
}

// ─── UI HELPERS ────────────────────────────────────────────────────────────

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setChannelName(name) {
  setText('channel-name', name);
}
function setStatus(msg) {
  setText('sync-status', msg);
}

let toastTimer;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

function escHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── FORMAT HELPERS ────────────────────────────────────────────────────────

function formatNumber(n) {
  if (n == null) return '—';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toLocaleString();
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatShortDate(dateStr) {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
  });
}

function formatTime(date) {
  return date.toLocaleTimeString('en-AU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(seconds) {
  if (!seconds) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatWatchTime(minutes) {
  if (!minutes) return '—';
  if (minutes >= 60) return (minutes / 60).toFixed(1) + 'h';
  return Math.round(minutes) + 'm';
}

function updatePage(choice) {
  const container = document.getElementById('content-container');

  // 1. Find the template based on the choice (e.g., 'tpl-home')
  const template = document.getElementById(`tpl-${choice}`);

  if (template && container) {
    // 2. Clear the container
    container.innerHTML = '';

    // 3. Clone the template content and inject it
    const clone = template.content.cloneNode(true);
    container.appendChild(clone);

    // 4. Update Active Button State
    document
      .querySelectorAll('nav button')
      .forEach((btn) => btn.classList.remove('active'));
    const activeBtn = document.getElementById(`${choice}-btn`);
    if (activeBtn) activeBtn.classList.add('active');
  }
}
