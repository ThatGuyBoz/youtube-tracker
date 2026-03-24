'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');

// ─── SETUP ─────────────────────────────────────────────────────────────────

// Make sure the data folder exists
const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(path.join(dataDir, 'tracker.db'));

// Makes all reads/writes faster
db.pragma('journal_mode = WAL');


// ─── CREATE TABLES ─────────────────────────────────────────────────────────

db.exec(`

  -- One row per channel you track
  CREATE TABLE IF NOT EXISTS channels (
    id            TEXT PRIMARY KEY,   -- YouTube channel ID
    name          TEXT,
    handle        TEXT,
    description   TEXT,
    thumbnail_url TEXT,
    created_at    TEXT DEFAULT (datetime('now'))
  );

  -- Daily snapshot of channel-level stats
  CREATE TABLE IF NOT EXISTS channel_snapshots (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id       TEXT,
    snapshot_date    TEXT,
    subscribers      INTEGER,
    total_views      INTEGER,
    video_count      INTEGER,
    created_at       TEXT DEFAULT (datetime('now')),
    UNIQUE(channel_id, snapshot_date)
  );

  -- One row per video, updated when we resync
  CREATE TABLE IF NOT EXISTS videos (
    id            TEXT PRIMARY KEY,   -- YouTube video ID
    channel_id    TEXT,
    title         TEXT,
    description   TEXT,
    tags          TEXT,               -- stored as JSON array string
    thumbnail_url TEXT,
    published_at  TEXT,
    duration      TEXT,
    category_id   TEXT,
    updated_at    TEXT DEFAULT (datetime('now'))
  );

  -- Daily snapshot of video-level stats
  CREATE TABLE IF NOT EXISTS video_snapshots (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id         TEXT,
    channel_id       TEXT,
    snapshot_date    TEXT,
    views            INTEGER DEFAULT 0,
    likes            INTEGER DEFAULT 0,
    comments         INTEGER DEFAULT 0,
    -- Analytics API fields (only available for your own channel)
    watch_time_mins  REAL    DEFAULT 0,
    avg_view_duration REAL   DEFAULT 0,
    impressions      INTEGER DEFAULT 0,
    ctr              REAL    DEFAULT 0,
    subscribers_gained INTEGER DEFAULT 0,
    created_at       TEXT DEFAULT (datetime('now')),
    UNIQUE(video_id, snapshot_date)
  );

  -- Weekly AI strategy digests
  CREATE TABLE IF NOT EXISTS digests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id   TEXT,
    week_start   TEXT,
    content      TEXT,
    created_at   TEXT DEFAULT (datetime('now'))
  );

`);


// ─── CHANNEL FUNCTIONS ─────────────────────────────────────────────────────

function upsertChannel(channel) {
  const stmt = db.prepare(`
    INSERT INTO channels (id, name, handle, description, thumbnail_url)
    VALUES (@id, @name, @handle, @description, @thumbnail_url)
    ON CONFLICT(id) DO UPDATE SET
      name          = excluded.name,
      handle        = excluded.handle,
      description   = excluded.description,
      thumbnail_url = excluded.thumbnail_url
  `);
  return stmt.run(channel);
}

function getChannel(channelId) {
  return db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
}

function getAllChannels() {
  return db.prepare('SELECT * FROM channels ORDER BY name').all();
}

function saveChannelSnapshot(snapshot) {
  const stmt = db.prepare(`
    INSERT INTO channel_snapshots (channel_id, snapshot_date, subscribers, total_views, video_count)
    VALUES (@channel_id, @snapshot_date, @subscribers, @total_views, @video_count)
    ON CONFLICT(channel_id, snapshot_date) DO UPDATE SET
      subscribers  = excluded.subscribers,
      total_views  = excluded.total_views,
      video_count  = excluded.video_count
  `);
  return stmt.run(snapshot);
}

function getChannelSnapshots(channelId, days = 90) {
  return db.prepare(`
    SELECT * FROM channel_snapshots
    WHERE channel_id = ?
    AND snapshot_date >= date('now', '-' || ? || ' days')
    ORDER BY snapshot_date ASC
  `).all(channelId, days);
}


// ─── VIDEO FUNCTIONS ───────────────────────────────────────────────────────

function upsertVideo(video) {
  const stmt = db.prepare(`
    INSERT INTO videos (id, channel_id, title, description, tags, thumbnail_url, published_at, duration, category_id)
    VALUES (@id, @channel_id, @title, @description, @tags, @thumbnail_url, @published_at, @duration, @category_id)
    ON CONFLICT(id) DO UPDATE SET
      title         = excluded.title,
      description   = excluded.description,
      tags          = excluded.tags,
      thumbnail_url = excluded.thumbnail_url,
      duration      = excluded.duration,
      updated_at    = datetime('now')
  `);
  return stmt.run(video);
}

function getVideos(channelId) {
  return db.prepare(`
    SELECT * FROM videos
    WHERE channel_id = ?
    ORDER BY published_at DESC
  `).all(channelId);
}

function saveVideoSnapshot(snapshot) {
  const stmt = db.prepare(`
    INSERT INTO video_snapshots
      (video_id, channel_id, snapshot_date, views, likes, comments,
       watch_time_mins, avg_view_duration, impressions, ctr, subscribers_gained)
    VALUES
      (@video_id, @channel_id, @snapshot_date, @views, @likes, @comments,
       @watch_time_mins, @avg_view_duration, @impressions, @ctr, @subscribers_gained)
    ON CONFLICT(video_id, snapshot_date) DO UPDATE SET
      views              = excluded.views,
      likes              = excluded.likes,
      comments           = excluded.comments,
      watch_time_mins    = excluded.watch_time_mins,
      avg_view_duration  = excluded.avg_view_duration,
      impressions        = excluded.impressions,
      ctr                = excluded.ctr,
      subscribers_gained = excluded.subscribers_gained
  `);
  return stmt.run(snapshot);
}

function getVideoSnapshots(videoId, days = 30) {
  return db.prepare(`
    SELECT * FROM video_snapshots
    WHERE video_id = ?
    AND snapshot_date >= date('now', '-' || ? || ' days')
    ORDER BY snapshot_date ASC
  `).all(videoId, days);
}

// Get the latest snapshot for every video on a channel
function getLatestVideoSnapshots(channelId) {
  return db.prepare(`
    SELECT
      v.id,
      v.title,
      v.thumbnail_url,
      v.published_at,
      v.tags,
      vs.views,
      vs.likes,
      vs.comments,
      vs.watch_time_mins,
      vs.avg_view_duration,
      vs.impressions,
      vs.ctr,
      vs.subscribers_gained,
      vs.snapshot_date
    FROM videos v
    LEFT JOIN video_snapshots vs ON vs.video_id = v.id
    WHERE v.channel_id = ?
    AND (vs.snapshot_date = (
      SELECT MAX(snapshot_date)
      FROM video_snapshots
      WHERE video_id = v.id
    ) OR vs.snapshot_date IS NULL)
    ORDER BY v.published_at DESC
  `).all(channelId);
}

// Views gained in last N days per video (velocity)
function getVideoVelocity(channelId, days = 7) {
  return db.prepare(`
    SELECT
      v.id,
      v.title,
      v.published_at,
      MAX(vs.views) - MIN(vs.views) AS views_gained,
      MAX(vs.views) AS current_views,
      COUNT(vs.id)  AS snapshot_count
    FROM videos v
    JOIN video_snapshots vs ON vs.video_id = v.id
    WHERE v.channel_id = ?
    AND vs.snapshot_date >= date('now', '-' || ? || ' days')
    GROUP BY v.id
    ORDER BY views_gained DESC
  `).all(channelId, days);
}


// ─── DIGEST FUNCTIONS ──────────────────────────────────────────────────────

function saveDigest(digest) {
  const stmt = db.prepare(`
    INSERT INTO digests (channel_id, week_start, content)
    VALUES (@channel_id, @week_start, @content)
  `);
  return stmt.run(digest);
}

function getDigests(channelId, limit = 10) {
  return db.prepare(`
    SELECT * FROM digests
    WHERE channel_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(channelId, limit);
}


// ─── EXPORTS ───────────────────────────────────────────────────────────────

module.exports = {
  // channels
  upsertChannel,
  getChannel,
  getAllChannels,
  saveChannelSnapshot,
  getChannelSnapshots,
  // videos
  upsertVideo,
  getVideos,
  saveVideoSnapshot,
  getVideoSnapshots,
  getLatestVideoSnapshots,
  getVideoVelocity,
  // digests
  saveDigest,
  getDigests,
};