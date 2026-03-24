'use strict';

require('dotenv').config();

const express  = require('express');
const path     = require('path');
const cron     = require('node-cron');
const db       = require('./database');
const { syncChannel } = require('./sync');
const { generateDigest } = require('./ai');

const app  = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));


// ─── API ROUTES ────────────────────────────────────────────────────────────

// Status check
app.get('/api/status', (req, res) => {
  const channels = db.getAllChannels();
  res.json({
    ok:           true,
    channelCount: channels.length,
    channels:     channels.map((c) => ({ id: c.id, name: c.name })),
  });
});

// Trigger a manual sync
app.post('/api/sync', async (req, res) => {
  console.log('Manual sync triggered from dashboard');
  try {
    const result = await syncChannel();
    res.json(result);
  } catch (err) {
    console.error('Sync error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Get channel overview — latest snapshot + growth deltas
app.get('/api/channel/:channelId', (req, res) => {
  const { channelId } = req.params;

  const channel   = db.getChannel(channelId);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const snapshots = db.getChannelSnapshots(channelId, 90);
  const latest    = snapshots[snapshots.length - 1];
  const weekAgo   = snapshots.find((s) => {
    const diff = daysBetween(s.snapshot_date, latest?.snapshot_date);
    return diff >= 6 && diff <= 8;
  });
  const monthAgo = snapshots.find((s) => {
    const diff = daysBetween(s.snapshot_date, latest?.snapshot_date);
    return diff >= 28 && diff <= 32;
  });

  res.json({
    channel,
    stats: {
      subscribers:         latest?.subscribers      || 0,
      total_views:         latest?.total_views      || 0,
      video_count:         latest?.video_count      || 0,
      subscribers_7d:      delta(weekAgo?.subscribers,  latest?.subscribers),
      subscribers_30d:     delta(monthAgo?.subscribers, latest?.subscribers),
      views_7d:            delta(weekAgo?.total_views,  latest?.total_views),
      views_30d:           delta(monthAgo?.total_views, latest?.total_views),
    },
    snapshots,
  });
});

// Get all videos with their latest stats
app.get('/api/channel/:channelId/videos', (req, res) => {
  const { channelId } = req.params;
  const videos = db.getLatestVideoSnapshots(channelId);
  res.json({ videos });
});

// Get velocity — views gained per video in last N days
app.get('/api/channel/:channelId/velocity', (req, res) => {
  const { channelId } = req.params;
  const days     = parseInt(req.query.days) || 7;
  const velocity = db.getVideoVelocity(channelId, days);
  res.json({ velocity, days });
});

// Get historical snapshots for a single video
app.get('/api/video/:videoId/history', (req, res) => {
  const { videoId } = req.params;
  const days    = parseInt(req.query.days) || 30;
  const history = db.getVideoSnapshots(videoId, days);
  res.json({ history });
});

// Get saved digests
app.get('/api/channel/:channelId/digests', (req, res) => {
  const { channelId } = req.params;
  const digests = db.getDigests(channelId);
  res.json({ digests });
});

// Serve the dashboard for any unmatched route
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});


// ─── SCHEDULED SYNC ────────────────────────────────────────────────────────

// Runs every day at 8am
cron.schedule('0 8 * * *', async () => {
  console.log('\n── Scheduled sync starting ──');
  try {
    await syncChannel();
  } catch (err) {
    console.error('Scheduled sync failed:', err.message);
  }
});

console.log('✓ Daily sync scheduled for 8:00 AM');


// ─── START ─────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log('\n─────────────────────────────────────────────────────');
  console.log(`  YouTube Tracker running at http://localhost:${PORT}`);
  console.log('─────────────────────────────────────────────────────\n');
  console.log('  Commands:');
  console.log('  • Open http://localhost:' + PORT + ' in your browser');
  console.log('  • Click "Sync Now" to pull your YouTube data\n');
});


// ─── HELPERS ───────────────────────────────────────────────────────────────

function delta(from, to) {
  if (from == null || to == null) return null;
  return to - from;
}

function daysBetween(dateA, dateB) {
  if (!dateA || !dateB) return Infinity;
  const a = new Date(dateA);
  const b = new Date(dateB);
  return Math.abs((b - a) / (1000 * 60 * 60 * 24));
}

// Generate AI digest
app.post('/api/channel/:channelId/digest', async (req, res) => {
  const { channelId } = req.params;
  try {
    const content = await generateDigest(channelId);
    res.json({ success: true, content });
  } catch (err) {
    console.error('Digest error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});